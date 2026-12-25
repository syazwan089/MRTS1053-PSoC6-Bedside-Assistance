#include "button_filter.h"
#include "edge_controller.h"
#include "sensor_acquisition.h"
#include "network.h"
#include "voice.h"
#include "pairing.h"
#include "cybsp.h"
#include "cycfg.h"
#include "cycfg_capsense.h"
#include "cyhal.h"
#include "cy_retarget_io.h"
#include "FreeRTOS.h"
#include "queue.h"
#include "task.h"

#include <inttypes.h>
#include <stdio.h>
#include <string.h>

#define BOARD_UART_BAUD 115200u
#define CAPSENSE_PERIOD_MS 20u
#define CAPSENSE_INTERRUPT_PRIORITY ((1u << __NVIC_PRIO_BITS) - 1u)
#define DIAGNOSTICS_PERIOD_MS 1000u
#define LED_PULSE_MS 100u
#define WARNING_PULSE_MS 500u
#define SILENCED_CYCLE_MS 1200u

#define SLIDER_UPDATED (1u << 3)
#define SOUND_UPDATED (1u << 4)
#define SCAN_COMPLETED (1u << 0)

_Static_assert(configTICK_RATE_HZ == 1000u, "Button timing uses 1 ms ticks");
_Static_assert(sizeof(TickType_t) == sizeof(uint32_t), "Button timing uses 32-bit ticks");
_Static_assert(configMAX_PRIORITIES >= 6, "Reserve priorities for edge, CapSense, sensors, REST and UART");

#ifdef BEDSIDE_WIFI
static TaskHandle_t network_handle;
static network_config_t network;
#endif

typedef struct
{
    uint32_t scans;
    uint32_t scan_errors, btn1_last_ms;
    bool btn1_active;
    uint32_t init_error;
    unsigned int slider_percent;
    bool slider_touched;
} touch_status_t;

static TaskHandle_t edge_handle;
static TaskHandle_t capsense_handle;
static QueueHandle_t edge_status_queue;
static QueueHandle_t touch_status_queue;
static QueueHandle_t sensor_status_queue;
static sensor_task_config_t sensor_config;

static void stop_on_error(void)
{
    __disable_irq();
    for (;;)
    {
    }
}

static void capsense_isr(void)
{
    Cy_CapSense_InterruptHandler(CYBSP_CSD_HW, &cy_capsense_context);
}

static void scan_completed(cy_stc_capsense_active_scan_sns_t *scan)
{
    (void)scan;
    BaseType_t task_woken = pdFALSE;
    xTaskNotifyFromISR(capsense_handle, SCAN_COMPLETED, eSetBits, &task_woken);
    portYIELD_FROM_ISR(task_woken);
}

static uint32_t init_capsense(void)
{
    static const cy_stc_sysint_t interrupt = {
        .intrSrc = csd_interrupt_IRQn,
        .intrPriority = CAPSENSE_INTERRUPT_PRIORITY
    };

    uint32_t status = Cy_CapSense_Init(&cy_capsense_context);
    if (status != CY_CAPSENSE_STATUS_SUCCESS)
    {
        return status;
    }

    status = Cy_SysInt_Init(&interrupt, capsense_isr);
    if (status != CY_SYSINT_SUCCESS)
    {
        return status;
    }
    NVIC_ClearPendingIRQ(csd_interrupt_IRQn);
    NVIC_EnableIRQ(csd_interrupt_IRQn);

    status = Cy_CapSense_Enable(&cy_capsense_context);
    if (status != CY_CAPSENSE_STATUS_SUCCESS)
    {
        return status;
    }
    return Cy_CapSense_RegisterCallback(CY_CAPSENSE_END_OF_SCAN_E, scan_completed, &cy_capsense_context);
}

static void publish_touch(button_filter_t *call_button, button_gesture_t *attendance_button, touch_status_t *status)
{
    const bool btn0 = Cy_CapSense_IsSensorActive(CY_CAPSENSE_BUTTON0_WDGT_ID,
                                                CY_CAPSENSE_BUTTON0_SNS0_ID, &cy_capsense_context);
    const bool btn1 = Cy_CapSense_IsSensorActive(CY_CAPSENSE_BUTTON1_WDGT_ID,
                                                CY_CAPSENSE_BUTTON1_SNS0_ID, &cy_capsense_context);
    uint32_t events = button_filter_sample(call_button, btn0) ? EDGE_CALL_PRESSED : 0u;
    switch (button_gesture_sample(attendance_button, btn1, xTaskGetTickCount()))
    {
        case BUTTON_GESTURE_TAP: events |= EDGE_SILENCE_TAPPED; break;
        case BUTTON_GESTURE_HOLD: events |= EDGE_ATTENDANCE_HELD; break;
        case BUTTON_GESTURE_NONE: break;
    }

    if (status->btn1_active && !attendance_button->filter.pressed)
        status->btn1_last_ms=attendance_button->transition_started_ms-attendance_button->pressed_since_ms;
    status->btn1_active=attendance_button->filter.pressed;
    const cy_stc_capsense_touch_t *slider =
        Cy_CapSense_GetTouchInfo(CY_CAPSENSE_LINEARSLIDER0_WDGT_ID, &cy_capsense_context);
    const bool was_touched = status->slider_touched;
    status->slider_touched = slider->numPosition != 0u;
    if (status->slider_touched)
    {
        const uint16_t resolution = cy_capsense_context.ptrWdConfig[CY_CAPSENSE_LINEARSLIDER0_WDGT_ID].xResolution;
        status->slider_percent = ((uint32_t)slider->ptrPosition->x * 100u) / resolution;
    }
    if (status->slider_touched || was_touched)
    {
        events |= SLIDER_UPDATED;
    }
    ++status->scans;
    xQueueOverwrite(touch_status_queue, status);
    if (events != 0u)
    {
        xTaskNotify(edge_handle, events, eSetBits);
    }
}

static void capsense_task(void *context)
{
    (void)context;
    button_filter_t call_button = BUTTON_FILTER_INITIAL_STATE;
    button_gesture_t attendance_button = BUTTON_GESTURE_INITIAL_STATE;
    touch_status_t status = { .init_error = init_capsense() };
    xQueueOverwrite(touch_status_queue, &status);
    if (status.init_error != CY_CAPSENSE_STATUS_SUCCESS)
    {
        vTaskSuspend(NULL);
    }

    const TickType_t period = pdMS_TO_TICKS(CAPSENSE_PERIOD_MS);
    TickType_t last_scan = xTaskGetTickCount();
    bool scan_in_progress = false;
    for (;;)
    {
        if (!scan_in_progress)
        {
            scan_in_progress = Cy_CapSense_ScanAllWidgets(&cy_capsense_context) == CY_CAPSENSE_STATUS_SUCCESS;
        }
        if (scan_in_progress && xTaskNotifyWait(0u, SCAN_COMPLETED, NULL, period) == pdTRUE)
        {
            scan_in_progress = false;
            if (Cy_CapSense_ProcessAllWidgets(&cy_capsense_context) == CY_CAPSENSE_STATUS_SUCCESS)
            {
                publish_touch(&call_button, &attendance_button, &status);
            }
            else
            {
                ++status.scan_errors;
                xQueueOverwrite(touch_status_queue, &status);
            }
        }
        else
        {
            ++status.scan_errors;
            xQueueOverwrite(touch_status_queue, &status);
        }
        xTaskDelayUntil(&last_scan, period);
    }
}

static bool led_is_on(edge_led_mode_t mode, TickType_t age)
{
    if (mode == EDGE_LED_SLOW)
    {
        return (age % pdMS_TO_TICKS(2u * WARNING_PULSE_MS)) < pdMS_TO_TICKS(WARNING_PULSE_MS);
    }
    if (mode == EDGE_LED_FAST)
    {
        return (age % pdMS_TO_TICKS(2u * LED_PULSE_MS)) < pdMS_TO_TICKS(LED_PULSE_MS);
    }
    if (mode == EDGE_LED_SILENCED || mode == EDGE_LED_ACKNOWLEDGED)
    {
        const TickType_t phase = age % pdMS_TO_TICKS(SILENCED_CYCLE_MS);
        const unsigned pulses = mode == EDGE_LED_ACKNOWLEDGED ? 5u : 3u;
        return phase < pdMS_TO_TICKS(pulses * LED_PULSE_MS) &&
               (phase % pdMS_TO_TICKS(2u * LED_PULSE_MS)) < pdMS_TO_TICKS(LED_PULSE_MS);
    }
    return false;
}

static void notify_sound_updated(void)
{
    xTaskNotify(edge_handle, SOUND_UPDATED, eSetBits);
}

static void edge_task(void *context)
{
    (void)context;
    static edge_controller_t edge = EDGE_CONTROLLER_INITIAL_STATE;
    edge_status_t status = { .sound_threshold_rms = edge.sound_threshold_rms };
#ifdef BEDSIDE_WIFI
    static call_state_t call;
    cyhal_trng_t trng;
    if (cyhal_trng_init(&trng) != CY_RSLT_SUCCESS) stop_on_error();
    uint32_t first = cyhal_trng_generate(&trng);
    snprintf(network.boot, sizeof(network.boot), "%08" PRIx32 "%08" PRIx32,
             first, cyhal_trng_generate(&trng));
    cyhal_trng_free(&trng);
#endif
    bool led_on = false;
    xQueueOverwrite(edge_status_queue, &status);
    for (;;)
    {
        uint32_t events = 0u;
        const TickType_t wait = pdMS_TO_TICKS(CAPSENSE_PERIOD_MS);
        xTaskNotifyWait(0u, UINT32_MAX, &events, wait);
        const TickType_t now = xTaskGetTickCount();
        bool swiped = false;
        (void)swiped;
        edge_apply_buttons(&edge, events);
        if ((events & SLIDER_UPDATED) != 0u)
        {
            touch_status_t touch;
            xQueuePeek(touch_status_queue, &touch, 0u);
            if (edge_observe_slider(&edge, touch.slider_touched, touch.slider_percent, now * portTICK_PERIOD_MS)
                && !(events & EDGE_CALL_PRESSED))
            {
                swiped = true;
                edge_apply_buttons(&edge, EDGE_ATTENDANCE_HELD);
            }
        }
        if ((events & SOUND_UPDATED) != 0u)
        {
            sensor_status_t sensors;
            xQueuePeek(sensor_status_queue, &sensors, 0u);
            edge_observe_sound(&edge, sensors.sound_valid, sensors.sound_rms);
        }

#ifdef BEDSIDE_WIFI
        const bool attending = call.active[0] && !edge.call_active && !call.overflow;
        // A BTN1 press already down at the swipe cannot start a note on release.
        static bool wait_release;
        touch_status_t buttons = {0};
        if (attending || wait_release)
        {
            xQueuePeek(touch_status_queue, &buttons, 0u);
            if (attending) wait_release = buttons.btn1_active;
            else if (!buttons.btn1_active)
            {
                events &= ~EDGE_SILENCE_TAPPED;
                wait_release = false;
            }
        }
        voice_edge(events, (attending && swiped) ? call.active : NULL, network.connected, now);
        status.recording = voice_recording();
        bool changed = call_update(&call, &network.outbox, &edge, network.boot, now, network.connected);
        if ((events & REMOTE_COMMAND) != 0u)
        {
            board_command_t command;
            if (xQueueReceive(network.request, &command, 0u) == pdPASS)
            {
                const command_result_t result = apply_command(&edge, &call, &command);
                xQueueOverwrite(network.response, &result);
                changed = true;
            }
        }
        if (changed)
        {
            strcpy(status.call_id, call.active);
            xTaskNotifyGive(network_handle);
        }
#endif

        const edge_led_mode_t mode = edge_led_mode(&edge);
        if (mode != status.mode)
        {
            status.mode = mode;
            status.mode_started_ms = now;
            if (mode == EDGE_LED_SLOW)
            {
                ++status.warnings;
            }
        }
#ifdef BEDSIDE_RECORD_LED
        cyhal_gpio_write(BEDSIDE_RECORD_LED, status.recording);
        bool next_led_on = led_is_on(mode, now - status.mode_started_ms);
#else
        bool next_led_on = status.recording ? (now % 1000u < 920u) :
            led_is_on(mode, now - status.mode_started_ms);
#endif
#ifdef BEDSIDE_WIFI
        if (!edge.call_active && !status.recording) pairing_light(now,&next_led_on);
#endif
        if (next_led_on != led_on)
        {
            led_on = next_led_on;
            cyhal_gpio_write(CYBSP_LED4, led_on ? CYBSP_LED_STATE_ON : CYBSP_LED_STATE_OFF);
        }
        if (events != 0u)
        {
            status.calls = edge.calls;
            status.silences = edge.silences;
            status.holds = edge.holds;
            status.recommended_rms = edge.recommended_rms;
            status.sound_threshold_rms = edge.sound_threshold_rms;
            xQueueOverwrite(edge_status_queue, &status);

        }
    }
}

static void diagnostics_task(void *context)
{
    (void)context;
    const char *const mode_names[] = { "OFF", "SLOW", "FAST", "SILENCED", "ACKNOWLEDGED" };
    const char *const state_names[] = { "NORMAL", "WARNING", "CRITICAL", "CRITICAL", "CRITICAL" };
    TickType_t last_report = xTaskGetTickCount();
    puts("MRTS1053 edge bench | CY8CPROTO-062-4343W | " __DATE__ " " __TIME__);
    for (;;)
    {
        edge_status_t edge = {0};
        touch_status_t touch = {0};
        sensor_status_t sensors = {0};
        xQueuePeek(edge_status_queue, &edge, 0u);
        xQueuePeek(touch_status_queue, &touch, 0u);
        xQueuePeek(sensor_status_queue, &sensors, 0u);
        printf("uptimeMs=%" PRIu32 " state=%s led=%s calls=%" PRIu32 " taps=%" PRIu32
               " holds=%" PRIu32 " scans=%" PRIu32 " scanErrors=%" PRIu32
               " btn1Active=%u btn1LastMs=%" PRIu32 " capSenseInit=0x%08" PRIx32 " sliderTouched=%u sliderPercent=%u"
               " soundThresholdRms=%u warnings=%" PRIu32 " ledModeSinceMs=%" PRIu32 "\r\n",
               (uint32_t)xTaskGetTickCount(), state_names[edge.mode],
               edge.recording ? "RECORDING" : mode_names[edge.mode], edge.calls, edge.silences, edge.holds, touch.scans,
               touch.scan_errors, (unsigned)touch.btn1_active, touch.btn1_last_ms, touch.init_error, (unsigned int)touch.slider_touched,
               touch.slider_percent, (unsigned int)edge.sound_threshold_rms, edge.warnings,
               edge.mode_started_ms);
        printf("adcStatus=0x%08" PRIx32 " adc=%" PRId32 " temperatureValid=%u temperatureSamples=%" PRIu32
               " temperatureRawMc=%" PRId32 " temperatureFilteredMc=%" PRId32
               " pdmStatus=0x%08" PRIx32 " soundValid=%u soundRms=%u pcmFrames=%" PRIu32
               " pcmErrors=%" PRIu32 "\r\n",
               sensors.adc_status, sensors.thermistor_adc,
               (unsigned int)sensors.temperature_valid, sensors.temperature_samples,
               sensors.temperature_raw_mc, sensors.temperature_filtered_mc, sensors.pcm_status,
               (unsigned int)sensors.sound_valid, (unsigned int)sensors.sound_rms,
               sensors.pcm_frames, sensors.pcm_errors);
#ifdef BEDSIDE_WIFI
        printf("outbox=%u queuePressure=%u edgeStackWords=%u\r\n",
               outbox_count(&network.outbox), (unsigned)network.outbox.pressure,
               (unsigned)uxTaskGetStackHighWaterMark(edge_handle));
        network_diagnostics();
#endif
        xTaskDelayUntil(&last_report, pdMS_TO_TICKS(DIAGNOSTICS_PERIOD_MS));
    }
}

int main(void)
{
    if (cybsp_init() != CY_RSLT_SUCCESS ||
        cy_retarget_io_init(CYBSP_DEBUG_UART_TX, CYBSP_DEBUG_UART_RX, BOARD_UART_BAUD) != CY_RSLT_SUCCESS ||
#ifdef BEDSIDE_RECORD_LED
        cyhal_gpio_init(BEDSIDE_RECORD_LED, CYHAL_GPIO_DIR_OUTPUT, CYHAL_GPIO_DRIVE_STRONG, false) != CY_RSLT_SUCCESS ||
#endif
        cyhal_gpio_init(CYBSP_LED4, CYHAL_GPIO_DIR_OUTPUT, CYHAL_GPIO_DRIVE_STRONG,
                        CYBSP_LED_STATE_OFF) != CY_RSLT_SUCCESS)
    {
        stop_on_error();
    }

    edge_status_queue = xQueueCreate(1u, sizeof(edge_status_t));
    touch_status_queue = xQueueCreate(1u, sizeof(touch_status_t));
    sensor_status_queue = xQueueCreate(1u, sizeof(sensor_status_t));
    sensor_config.status_queue = sensor_status_queue;
    sensor_config.sound_updated = notify_sound_updated;
    if (edge_status_queue == NULL || touch_status_queue == NULL || sensor_status_queue == NULL ||
        xTaskCreate(edge_task, "Edge", 1024u, NULL, configMAX_PRIORITIES - 1u, &edge_handle) != pdPASS ||
        xTaskCreate(capsense_task, "CapSense", 512u, NULL, configMAX_PRIORITIES - 2u, &capsense_handle) != pdPASS ||
        xTaskCreate(sensor_task, "Sensors", 512u, &sensor_config, configMAX_PRIORITIES - 3u, NULL) != pdPASS ||
        xTaskCreate(diagnostics_task, "UART", 512u, NULL, tskIDLE_PRIORITY + 1u, NULL) != pdPASS)
    {
        stop_on_error();
    }

#ifdef BEDSIDE_WIFI
    pairing_init();
    network.edge = edge_handle;
    network.status = edge_status_queue;
    network.sensors = sensor_status_queue;
    network.request = xQueueCreate(1u, sizeof(board_command_t));
    network.response = xQueueCreate(1u, sizeof(command_result_t));
    if (!network.request || !network.response ||
        xTaskCreate(network_task, "REST", 3072u, &network, tskIDLE_PRIORITY + 2u, &network_handle) != pdPASS)
    {
        stop_on_error();
    }
#endif
    __enable_irq();
    vTaskStartScheduler();
    stop_on_error();
}
