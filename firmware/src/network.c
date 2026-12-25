#ifdef BEDSIDE_WIFI
#include "network.h"
#include "voice.h"
#include "pairing.h"
#include "sensor_acquisition.h"
#include "cybsp.h"
#include "cyhal.h"
#include "cy_retarget_io.h"
#include "cy_wcm.h"
#include "lwip/sockets.h"
#include "lwip/inet.h"

#include <inttypes.h>
#include <stdio.h>
#include <string.h>

#define PORT 5080u
#define IO_MS 1500u
#define SAMPLE_MS 5000u
#define POLL_MS 3000u

static char host[16], response[1024];
static network_config_t *queues;
static volatile uint32_t wifi_status, samples_sent, polls, results_sent, stack_free;
static volatile int http_status, event_http;
static const char *volatile link_state = "STARTING";

void network_diagnostics(void)
{
    printf("deviceId=%s link=%s wifiStatus=%08" PRIx32 " http=%d sent=%" PRIu32 " polls=%" PRIu32
           " results=%" PRIu32 " restStackWords=%" PRIu32 " eventHttp=%d\r\n",
           bedside_id, pairing_active() ? "SETUP" : link_state, wifi_status, http_status, samples_sent, polls, results_sent, stack_free, event_http);
}

static void erase(uint8_t *buffer, size_t length)
{
    volatile uint8_t *p = buffer;
    while (length--) *p++ = 0;
}

/* Temporary settings via KitProg UART. No terminal echo or flash storage.
 * Frame: magic, IPv4 octets, two lengths, SSID, passphrase, CRC-16/CCITT. */
static bool provision(cy_wcm_connect_params_t *settings, bool *registered)
{
    uint8_t frame[10+32+63+2] = {0};
    size_t n = 0, end = 10;
    TickType_t last = xTaskGetTickCount();
    bool valid = false;
    while (n < end)
    {
        if (n && xTaskGetTickCount()-last > 1500u) goto done;
        if (cyhal_uart_readable(&cy_retarget_io_uart_obj) == 0u)
        {
            vTaskDelay(pdMS_TO_TICKS(2u));
            continue;
        }
        if (cyhal_uart_getc(&cy_retarget_io_uart_obj, &frame[n], 5) != CY_RSLT_SUCCESS) goto done;
        last = xTaskGetTickCount();
        ++n;
        if (n<=2 && frame[n-1]!=(uint8_t)"BD"[n-1]) goto done;
        if (n==4)
        {
            if (!memcmp(frame,"BDK1",4)) end=38;
            else if (memcmp(frame,"BDS5",4)) goto done;
        }
        if (n == 10 && end==10)
        {
            if (!frame[8] || frame[8] > 32 || frame[9] < 8 || frame[9] > 63) goto done;
            end += frame[8]+frame[9]+2u;
        }
    }
    uint16_t crc = 0xffff;
    for (size_t i = 0; i < end-2; ++i)
    {
        crc ^= (uint16_t)frame[i] << 8;
        for (unsigned bit = 0; bit < 8; ++bit)
            crc = (uint16_t)((crc << 1) ^ ((crc & 0x8000) ? 0x1021 : 0));
    }
    if (crc != ((uint16_t)frame[end-2] << 8 | frame[end-1])) goto done;
    if (!memcmp(frame,"BDK1",4))
    {
        *registered=pairing_enroll(frame+4);
        if (*registered) printf("enrolled=%s\r\n",bedside_id);
        goto done;
    }
    snprintf(host, sizeof(host), "%u.%u.%u.%u", frame[4],frame[5],frame[6],frame[7]);
    memset(settings, 0, sizeof(*settings));
    memcpy(settings->ap_credentials.SSID, frame+10, frame[8]);
    memcpy(settings->ap_credentials.password, frame+10+frame[8], frame[9]);
    settings->ap_credentials.security = CY_WCM_SECURITY_WPA2_AES_PSK;
    valid = true;
done:
    erase(frame, sizeof(frame));
    return valid;
}

static bool ready(int fd, bool write_ready, TickType_t started)
{
    const uint32_t elapsed = xTaskGetTickCount()-started;
    if (elapsed >= IO_MS) return false;
    uint32_t remaining = IO_MS-elapsed;
    struct timeval timeout = { .tv_sec = remaining/1000, .tv_usec = (remaining%1000)*1000 };
    fd_set set;
    FD_ZERO(&set);
    FD_SET(fd, &set);
    return lwip_select(fd+1, write_ready ? NULL : &set, write_ready ? &set : NULL, NULL, &timeout) == 1;
}

/* Single short HTTP/1.0 exchange. Kestrel closes after each response. */
static int exchange_bytes(const char *path, const void *body, unsigned length, bool pcm)
{
    char request[720];
    int len = snprintf(request, sizeof(request),
        "%s %s HTTP/1.0\r\nHost: %s:%u\r\nContent-Type: application/%s\r\n"
        "Content-Length: %u\r\nConnection: close\r\n\r\n", body ? "POST" : "GET",
        path, host, PORT, pcm ? "octet-stream" : "json", length);
    if (len <= 0 || (size_t)len >= sizeof(request)) return -1;
    int fd = lwip_socket(AF_INET, SOCK_STREAM, 0);
    if (fd < 0) return -2;
    int code = -3;
    const TickType_t started = xTaskGetTickCount();
    struct sockaddr_in addr = { .sin_family = AF_INET, .sin_port = htons(PORT) };
    addr.sin_addr.s_addr = inet_addr(host);
    int error = 0;
    socklen_t size = sizeof(error);
    if (lwip_fcntl(fd, F_SETFL, O_NONBLOCK) < 0) goto done;
    if (lwip_connect(fd, (struct sockaddr *)&addr, sizeof(addr)) != 0 &&
        (!ready(fd, true, started) || lwip_getsockopt(fd, SOL_SOCKET, SO_ERROR, &error, &size) || error)) goto done;
    code = -4;
    for (int sent = 0; sent < len;)
    {
        if (!ready(fd, true, started)) goto done;
        int n = lwip_send(fd, request+sent, len-sent, 0);
        if (n <= 0) goto done;
        sent += n;
    }
    for (unsigned sent = 0; sent < length;)
    {
        if (!ready(fd, true, started)) goto done;
        int n = lwip_send(fd, (const char *)body+sent, length-sent, 0);
        if (n <= 0) goto done;
        sent += (unsigned)n;
    }
    code = -5;
    size_t pos = 0;
    while (pos < sizeof(response)-1)
    {
        if (!ready(fd, false, started)) goto done;
        int n = lwip_recv(fd, response+pos, sizeof(response)-1-pos, 0);
        if (n < 0) goto done;
        if (n == 0)
        {
            response[pos] = 0;
            if (pos > 12 && !strncmp(response, "HTTP/1.", 7) && strstr(response, "\r\n\r\n"))
                code = (response[9]-'0')*100 + (response[10]-'0')*10 + response[11]-'0';
            break;
        }
        pos += (size_t)n;
    }
done:
    lwip_close(fd);
    return code;
}

static int exchange(const char *path, const char *body)
{
    return exchange_bytes(path,body,body ? (unsigned)strlen(body) : 0u,false);
}

static bool send_voice(void)
{
    static unsigned failures;
    static TickType_t retry;
    if (failures && (int32_t)(xTaskGetTickCount()-retry)<0) return false;
    voice_part_t part;
    if (!voice_next(&part)) { failures=0; return false; }
    int code;
    if (!part.clip[0])
    {
        char body[96];
        snprintf(body,sizeof body,"{\"callId\":\"%s\"}",part.call);
        code=exchange("/api/v1/voice/start",body);
        if (code!=200 || !voice_session(strstr(response,"\r\n\r\n")+4)) goto failed;
    }
    char path[96];
    const char *op=part.data ? "chunks" : (part.partial ? "partial" : "finish");
    snprintf(path,sizeof path,"/api/v1/voice/%s/%s/%u",part.clip,op,part.index);
    code=part.data ? exchange_bytes(path,part.data,part.size,true) : exchange(path,"");
    if (code==204) { voice_receipt(&part); failures=0; return true; }
failed:
    if ((code>=400 && code<500 && code!=408 && code!=429) || ++failures>=12)
    {
        voice_abort();
        failures=0;
    }
    else retry=xTaskGetTickCount()+pdMS_TO_TICKS(failures<5 ? 100u*failures : 1000u);
    return false;
    /* A lost response retries the very same part. Never block incident retries. */
}

static bool upload(void)
{
    static const char *const modes[] = {"OFF","SLOW","FAST","SILENCED","ACKNOWLEDGED"};
    static const char *const states[] = {"NORMAL","WARNING","CRITICAL","CRITICAL","CRITICAL"};
    edge_status_t edge = {0};
    sensor_status_t sensors = {0};
    xQueuePeek(queues->status, &edge, 0);
    xQueuePeek(queues->sensors, &sensors, 0);
    char temperature[20] = "null", sound[12] = "null", body[448];
    if (sensors.temperature_valid)
    {
        int32_t mc = sensors.temperature_filtered_mc;
        uint32_t magnitude = mc < 0 ? -(uint32_t)mc : (uint32_t)mc;
        snprintf(temperature, sizeof(temperature), "%s%" PRIu32 ".%03" PRIu32,
                 mc < 0 ? "-" : "", magnitude/1000, magnitude%1000);
    }
    if (sensors.sound_valid) snprintf(sound, sizeof(sound), "%u", sensors.sound_rms);
    char binding[CALL_SIZE+4] = "null";
    if (edge.call_id[0]) snprintf(binding, sizeof(binding), "\"%s\"", edge.call_id);
    int n = snprintf(body, sizeof(body),
        "{\"deviceId\":\"%s\",\"bootId\":\"%s\",\"deviceUptimeMs\":%" PRIu32
        ",\"temperatureC\":%s,\"soundRms\":%s,\"soundThresholdRms\":%u,"
        "\"state\":\"%s\",\"ledMode\":\"%s\",\"wifiConnected\":true,\"activeCallId\":%s,\"queuePressure\":%u,\"recommendedRms\":%u}",
        bedside_id, queues->boot, (uint32_t)xTaskGetTickCount(), temperature, sound, edge.sound_threshold_rms,
        states[edge.mode], edge.recording ? "RECORDING" : modes[edge.mode], binding, (unsigned)queues->outbox.pressure, edge.recommended_rms);
    if (n <= 0 || (size_t)n >= sizeof(body)) return false;
    http_status = exchange("/api/v1/telemetry", body);
    if (http_status != 204) return false;
    ++samples_sent;
    return true;
}

static bool deliver_event(void)
{
    static const char *const types[] = {"CALL_CREATED","CALL_ESCALATED","ATTENDANCE_RECORDED"};
    static uint32_t attempts;
    const incident_event_t *event = outbox_front(&queues->outbox);
    if (!event) return true;
    char body[480];
    int n = snprintf(body, sizeof(body),
        "{\"deviceId\":\"%s\",\"bootId\":\"%s\",\"callId\":\"%s\",\"eventId\":\"%s\","
        "\"type\":\"%s\",\"eventUptimeMs\":%" PRIu32 ",\"sendAttemptUptimeMs\":%" PRIu32
        ",\"attempt\":%" PRIu32 ",\"wifiAtTrigger\":\"%s\"}",
        bedside_id, queues->boot, event->call_id, event->event_id, types[event->kind],
        event->uptime, (uint32_t)xTaskGetTickCount(), ++attempts,
        event->wifi ? "CONNECTED" : "DISCONNECTED");
    if (n <= 0 || (size_t)n >= sizeof(body)) return false;
    event_http = http_status = exchange("/api/v1/events", body);
    if (http_status != 200 || !accept_receipt(&queues->outbox, strstr(response, "\r\n\r\n")+4))
        return false;
    attempts = 0;
    return true;
}

static bool poll_command(void)
{
    typedef struct { board_command_t command; command_result_t result; } entry_t;
    static entry_t cache[4];
    static unsigned next;
    char path[96];
    snprintf(path,sizeof path,"/api/v1/commands?deviceId=%s",bedside_id);
    http_status = exchange(path,NULL);
    if (http_status != 200 && http_status != 204) return false;
    ++polls;
    if (http_status == 204)
    {
        return true;
    }
    board_command_t cmd;
    if (!parse_command(strstr(response, "\r\n\r\n")+4, &cmd)) return false;
    entry_t *entry = NULL;
    for (unsigned i=0; i<4; ++i)
        if (!strcmp(cmd.id, cache[i].command.id)) entry = &cache[i];
    if (!entry)
    {
        command_result_t status;
        xQueueReset(queues->response);
        xQueueOverwrite(queues->request, &cmd);
        xTaskNotify(queues->edge, REMOTE_COMMAND, eSetBits);
        if (xQueueReceive(queues->response, &status, pdMS_TO_TICKS(100u)) != pdPASS) return false;
        entry = &cache[next++ % 4];
        *entry = (entry_t){cmd, status};
    }
    // A repeated arm poll confirms the lease without extending it or reapplying it.
    if (cmd.rms != entry->command.rms || strcmp(cmd.call_id,entry->command.call_id)) return false;
    static const char *const names[] = {"applied","already_attended","rejected"};
    char detail[90] = "", result[260];
    if (cmd.call_id[0])
        snprintf(detail,sizeof(detail),",\"callId\":\"%s\"",cmd.call_id);
    else if (entry->result == APPLIED)
        snprintf(detail,sizeof(detail),",\"appliedThresholdRms\":%u",cmd.rms);
    snprintf(result,sizeof(result),"{\"commandId\":\"%s\",\"deviceId\":\"%s"
             "\",\"status\":\"%s\"%s}",cmd.id,bedside_id,names[entry->result],detail);
    http_status = exchange("/api/v1/command-results", result);
    if (http_status != 204) return false;
    ++results_sent;
    return true;
}

void network_task(void *context)
{
    queues = context;
    cy_wcm_config_t config = { .interface = CY_WCM_INTERFACE_TYPE_AP_STA };
    wifi_status = cy_wcm_init(&config);
    if (wifi_status != CY_RSLT_SUCCESS)
    {
        link_state = "WCM_ERROR";
        vTaskSuspend(NULL);
    }
    cy_wcm_connect_params_t settings;
    wifi_profile_t profile={0};
    bool registered=false;
    while (!pairing_load(&profile))
    {
        link_state="WAIT_USB";
        registered=false;
        while (!registered && !provision(&settings,&registered)) { }
        if (!registered) { profile.ssid[0]=0; break; }
    }
    if (profile.ssid[0])
    {
        memset(&settings,0,sizeof settings);
        strcpy(host,profile.host);
        memcpy(settings.ap_credentials.SSID,profile.ssid,strlen(profile.ssid));
        memcpy(settings.ap_credentials.password,profile.pass,strlen(profile.pass));
        settings.ap_credentials.security=CY_WCM_SECURITY_WPA2_AES_PSK;
    }
    erase((uint8_t *)&profile,sizeof profile);
    uint32_t backoff = 1000;
    TickType_t next_sample = 0, next_poll = 0;
    bool immediate = true;
    TickType_t retry_at = 0;
    unsigned event_backoff = 0;
    for (;;)
    {
        stack_free = uxTaskGetStackHighWaterMark(NULL);
        if (!cy_wcm_is_connected_to_ap())
        {
            queues->connected = false;
            link_state = "JOINING";
            cy_wcm_ip_address_t address;
            wifi_status = cy_wcm_connect_ap(&settings, &address);
            if (wifi_status != CY_RSLT_SUCCESS)
            {
                link_state = "WIFI_DOWN";
                vTaskDelay(pdMS_TO_TICKS(backoff));
                if (backoff < 8000) backoff *= 2;
                continue;
            }
            next_sample = next_poll = xTaskGetTickCount();
        }

        queues->connected = true;
        TickType_t now = xTaskGetTickCount();
        bool ok = true;
        if (outbox_front(&queues->outbox) && (!event_backoff || (int32_t)(now-retry_at) >= 0))
        {
            if (deliver_event()) event_backoff = 0;
            else
            {
                event_backoff = event_backoff ? event_backoff * 2u : 1000u;
                if (event_backoff > 8000u || event_http >= 400) event_backoff = 8000u;
                retry_at = xTaskGetTickCount() + event_backoff;
            }
        }
        if (immediate || (int32_t)(now-next_sample) >= 0)
        {
            immediate = false;
            next_sample = now + SAMPLE_MS;
            if (ok) ok = upload();
        }
        if (ok && (int32_t)(now-next_poll) >= 0)
        {
            next_poll = now + POLL_MS;
            ok = poll_command();
        }
        if (!ok)
        {
            link_state = "REST_DOWN";
            vTaskDelay(pdMS_TO_TICKS(backoff));
            next_sample = next_poll = xTaskGetTickCount();
            if (backoff < 8000) backoff *= 2;
            continue;
        }
        bool draining = !outbox_front(&queues->outbox) && send_voice();
        link_state = "ONLINE";
        backoff = 1000;
        immediate = ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(draining ? 2u : 25u)) != 0;
    }
}
#else
typedef int bedside_wifi_disabled_t;
#endif
