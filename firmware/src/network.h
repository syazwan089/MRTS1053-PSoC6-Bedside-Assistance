#ifndef BEDSIDE_NETWORK_H
#define BEDSIDE_NETWORK_H

#include "incident.h"
#include "FreeRTOS.h"
#include "queue.h"
#include "task.h"

typedef struct
{
    char call_id[CALL_SIZE];
    edge_led_mode_t mode;
    bool recording;
    uint32_t mode_started_ms;
    uint32_t calls;
    uint32_t silences;
    uint32_t holds;
    uint32_t warnings;
    uint16_t sound_threshold_rms, recommended_rms;
} edge_status_t;

#ifdef BEDSIDE_WIFI
#define REMOTE_COMMAND (1u << 5)
typedef struct
{
    TaskHandle_t edge;
    outbox_t outbox;
    char boot[17];
    atomic_bool connected;
    QueueHandle_t status, sensors, request, response;
} network_config_t;

void network_task(void *context);
void network_diagnostics(void);
#endif
#endif
