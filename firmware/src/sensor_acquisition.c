#include "sensor_acquisition.h"
#include "voice.h"
#include "sensor_processing.h"

#include "cybsp.h"
#include "cyhal.h"
#include "FreeRTOS.h"
#include "queue.h"
#include "task.h"

/* Use RT1 as the lower leg of the divider so its voltage falls as it warms. */
#define THERMISTOR_EXCITE P10_0
#define THERMISTOR_RETURN P10_3
#define THERMISTOR_INPUT P10_2
#define THERMISTOR_PERIOD_MS 200u
#define THERMISTOR_SETTLE_US 100u
#define SENSOR_IRQ_PRIORITY ((1u << __NVIC_PRIO_BITS) - 1u)
#define PDM_PLL_HZ 98304000u
#define PDM_HF_DIVIDER 4u
#define PDM_DECIMATION 64u
#define PCM_TIMEOUT_MS (3u * PCM_FRAME_MS)

#define ADC_COMPLETE (1u << 0)
#define PCM_COMPLETE (1u << 1)
#define PCM_OVERFLOW (1u << 2)

static cyhal_adc_t adc;
static cyhal_adc_channel_t thermistor_channel;
static cyhal_pdm_pcm_t pdm;
static cyhal_clock_t pdm_pll;
static cyhal_clock_t pdm_hf;
static int32_t adc_result;
static int16_t pcm_frames[2][PCM_FRAME_SAMPLES];

static void notify_sensor_task(TaskHandle_t task, uint32_t events)
{
    /* An async PDM read can also finish synchronously from a full FIFO. */
    if (__get_IPSR() == 0u)
    {
        xTaskNotify(task, events, eSetBits);
        return;
    }

    BaseType_t task_woken = pdFALSE;
    xTaskNotifyFromISR(task, events, eSetBits, &task_woken);
    portYIELD_FROM_ISR(task_woken);
}

static void adc_callback(void *task, cyhal_adc_event_t event)
{
    if ((event & CYHAL_ADC_ASYNC_READ_COMPLETE) != 0u)
    {
        notify_sensor_task(task, ADC_COMPLETE);
    }
}

static void pdm_callback(void *task, cyhal_pdm_pcm_event_t event)
{
    uint32_t ready = (event & CYHAL_PDM_PCM_ASYNC_COMPLETE) != 0u ? PCM_COMPLETE : 0u;
    if ((event & CYHAL_PDM_PCM_RX_OVERFLOW) != 0u)
    {
        ready |= PCM_OVERFLOW;
    }
    if (ready != 0u)
    {
        notify_sensor_task(task, ready);
    }
}

static cy_rslt_t init_thermistor(TaskHandle_t task)
{
    const cyhal_adc_config_t config = {
        .continuous_scanning = false,
        .resolution = 12u,
        .average_count = 16u,
        .average_mode_flags = CYHAL_ADC_AVG_MODE_AVERAGE,
        .vneg = CYHAL_ADC_VNEG_VSSA,
        .vref = CYHAL_ADC_REF_VDDA,
        .ext_vref = NC,
        .bypass_pin = NC
    };
    const cyhal_adc_channel_config_t channel = {
        .enabled = true,
        .enable_averaging = true,
        .min_acquisition_ns = 20000u
    };

    cy_rslt_t result = cyhal_gpio_init(THERMISTOR_RETURN, CYHAL_GPIO_DIR_OUTPUT, CYHAL_GPIO_DRIVE_STRONG, false);
    if (result == CY_RSLT_SUCCESS)
    {
        result = cyhal_gpio_init(THERMISTOR_EXCITE, CYHAL_GPIO_DIR_OUTPUT, CYHAL_GPIO_DRIVE_STRONG, false);
    }
    if (result == CY_RSLT_SUCCESS)
    {
        result = cyhal_adc_init(&adc, THERMISTOR_INPUT, NULL);
    }
    if (result == CY_RSLT_SUCCESS)
    {
        result = cyhal_adc_configure(&adc, &config);
    }
    if (result == CY_RSLT_SUCCESS)
    {
        result = cyhal_adc_channel_init_diff(&thermistor_channel, &adc, THERMISTOR_INPUT, CYHAL_ADC_VNEG, &channel);
    }
    if (result == CY_RSLT_SUCCESS)
    {
        cyhal_adc_register_callback(&adc, adc_callback, task);
        cyhal_adc_enable_event(&adc, CYHAL_ADC_ASYNC_READ_COMPLETE, SENSOR_IRQ_PRIORITY, true);
    }
    return result;
}

static cy_rslt_t init_microphone(TaskHandle_t task)
{
    const cyhal_pdm_pcm_cfg_t config = {
        .sample_rate = PCM_SAMPLE_RATE_HZ,
        .decimation_rate = PDM_DECIMATION,
        .mode = CYHAL_PDM_PCM_MODE_LEFT,
        .word_length = 16u,
        .left_gain = 0,
        .right_gain = 0
    };

    cy_rslt_t result = cyhal_clock_reserve(&pdm_pll, &CYHAL_CLOCK_PLL[0]);
    if (result == CY_RSLT_SUCCESS)
    {
        result = cyhal_clock_set_frequency(&pdm_pll, PDM_PLL_HZ, &CYHAL_CLOCK_TOLERANCE_1_P);
    }
    if (result == CY_RSLT_SUCCESS)
    {
        result = cyhal_clock_set_enabled(&pdm_pll, true, true);
    }
    if (result == CY_RSLT_SUCCESS)
    {
        result = cyhal_clock_reserve(&pdm_hf, &CYHAL_CLOCK_HF[1]);
    }
    if (result == CY_RSLT_SUCCESS)
    {
        result = cyhal_clock_set_source(&pdm_hf, &pdm_pll);
    }
    if (result == CY_RSLT_SUCCESS)
    {
        result = cyhal_clock_set_divider(&pdm_hf, PDM_HF_DIVIDER);
    }
    if (result == CY_RSLT_SUCCESS)
    {
        result = cyhal_clock_set_enabled(&pdm_hf, true, true);
    }
    if (result == CY_RSLT_SUCCESS)
    {
        result = cyhal_pdm_pcm_init(&pdm, CYBSP_PDM_DATA, CYBSP_PDM_CLK, &pdm_hf, &config);
    }
    if (result == CY_RSLT_SUCCESS)
    {
        cyhal_pdm_pcm_register_callback(&pdm, pdm_callback, task);
        cyhal_pdm_pcm_enable_event(&pdm, CYHAL_PDM_PCM_ASYNC_COMPLETE | CYHAL_PDM_PCM_RX_OVERFLOW,
                                  SENSOR_IRQ_PRIORITY, true);
        result = cyhal_pdm_pcm_start(&pdm);
    }
    return result;
}

static void finish_temperature_sample(temperature_filter_t *filter, sensor_status_t *status)
{
    /* Ground-referenced readings occupy the positive half of the signed SAR range. */
    status->thermistor_adc = adc_result;
    status->temperature_valid = adc_result > 0 && adc_result < (int32_t)THERMISTOR_ADC_FULL_SCALE &&
        thermistor_sample(filter, (uint16_t)adc_result, &status->temperature_raw_mc,
                          &status->temperature_filtered_mc);
    if (status->temperature_valid)
    {
        ++status->temperature_samples;
    }
}

static cy_rslt_t restart_microphone(void)
{
    (void)cyhal_pdm_pcm_abort_async(&pdm);
    (void)cyhal_pdm_pcm_stop(&pdm);
    (void)cyhal_pdm_pcm_clear(&pdm);
    /* A completion from the aborted transfer must not qualify the next frame. */
    ulTaskNotifyValueClear(NULL, PCM_COMPLETE | PCM_OVERFLOW);
    return cyhal_pdm_pcm_start(&pdm);
}

void sensor_task(void *context)
{
    const sensor_task_config_t *config = context;
    const TickType_t thermistor_period = pdMS_TO_TICKS(THERMISTOR_PERIOD_MS);
    const TickType_t pcm_timeout = pdMS_TO_TICKS(PCM_TIMEOUT_MS);
    const TaskHandle_t self = xTaskGetCurrentTaskHandle();
    sensor_status_t status = {
        .adc_status = init_thermistor(self),
        .pcm_status = init_microphone(self)
    };
    temperature_filter_t temperature_filter = {0};
    TickType_t last_temperature = xTaskGetTickCount() - thermistor_period;
    TickType_t pcm_started = 0u;
    unsigned int pcm_buffer = 0u;
    bool adc_pending = false;
    bool adc_expired = false;
    bool pcm_pending = false;
    uint32_t events = 0u;

    for (;;)
    {
        const TickType_t now = xTaskGetTickCount();
        if ((events & ADC_COMPLETE) != 0u && adc_pending)
        {
            cyhal_gpio_write(THERMISTOR_EXCITE, false);
            adc_pending = false;
            if (!adc_expired)
            {
                finish_temperature_sample(&temperature_filter, &status);
            }
        }
        if (status.adc_status == CY_RSLT_SUCCESS && now - last_temperature >= thermistor_period)
        {
            if (!adc_pending)
            {
                last_temperature = now;
                adc_expired = false;
                cyhal_gpio_write(THERMISTOR_EXCITE, true);
                cyhal_system_delay_us(THERMISTOR_SETTLE_US);
                status.adc_status = cyhal_adc_read_async(&adc, 1u, &adc_result);
                adc_pending = status.adc_status == CY_RSLT_SUCCESS;
            }
            if (!adc_pending || now - last_temperature >= thermistor_period)
            {
                cyhal_gpio_write(THERMISTOR_EXCITE, false);
                adc_expired = true;
                status.temperature_valid = false;
            }
        }

        const bool sound_was_valid = status.sound_valid;
        const bool frame_ready = pcm_pending && (events & PCM_COMPLETE) != 0u &&
                                 (events & PCM_OVERFLOW) == 0u;
        const unsigned int completed_buffer = pcm_buffer;
        if (frame_ready)
        {
            pcm_pending = false;
            pcm_buffer ^= 1u;
        }
        else if (pcm_pending && ((events & PCM_OVERFLOW) != 0u || now - pcm_started >= pcm_timeout))
        {
            pcm_pending = false;
            status.sound_valid = false;
            if (voice_recording()) voice_interrupt();
            ++status.pcm_errors;
            status.pcm_status = restart_microphone();
        }
        if (status.pcm_status == CY_RSLT_SUCCESS && !pcm_pending)
        {
            pcm_started = now;
            status.pcm_status = cyhal_pdm_pcm_read_async(&pdm, pcm_frames[pcm_buffer], PCM_FRAME_SAMPLES);
            pcm_pending = status.pcm_status == CY_RSLT_SUCCESS;
        }
        if (frame_ready)
        {
            if (pcm_pending) voice_frame(pcm_frames[completed_buffer]);
            else if (voice_recording()) voice_interrupt();
            status.sound_rms = pcm_frame_rms(pcm_frames[completed_buffer]);
            status.sound_valid = pcm_pending;
            ++status.pcm_frames;
        }

        xQueueOverwrite(config->status_queue, &status);
        if (frame_ready || sound_was_valid != status.sound_valid)
        {
            config->sound_updated();
        }
        events = 0u;
        xTaskNotifyWait(0u, UINT32_MAX, &events, pdMS_TO_TICKS(PCM_FRAME_MS));
    }
}
