#ifndef BEDSIDE_SENSOR_ACQUISITION_H
#define BEDSIDE_SENSOR_ACQUISITION_H

#include <stdbool.h>
#include <stdint.h>

#include "FreeRTOS.h"
#include "queue.h"

typedef struct
{
    uint32_t adc_status;
    uint32_t pcm_status;
    uint32_t temperature_samples;
    uint32_t pcm_frames;
    uint32_t pcm_errors;
    int32_t temperature_raw_mc;
    int32_t temperature_filtered_mc;
    int32_t thermistor_adc;
    uint16_t sound_rms;
    bool temperature_valid;
    bool sound_valid;
} sensor_status_t;

typedef struct
{
    QueueHandle_t status_queue;
    void (*sound_updated)(void);
} sensor_task_config_t;

void sensor_task(void *context);

#endif
