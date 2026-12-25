#ifndef BEDSIDE_SENSOR_PROCESSING_H
#define BEDSIDE_SENSOR_PROCESSING_H

#include <stdbool.h>
#include <stdint.h>

#define THERMISTOR_ADC_FULL_SCALE 2048u
#define TEMPERATURE_WINDOW_SIZE 4u
#define PCM_SAMPLE_RATE_HZ 16000u
#define PCM_FRAME_MS 20u
#define PCM_FRAME_SAMPLES (PCM_SAMPLE_RATE_HZ * PCM_FRAME_MS / 1000u)

typedef struct
{
    int32_t samples[TEMPERATURE_WINDOW_SIZE];
    int32_t sum;
    uint8_t count;
    uint8_t next;
} temperature_filter_t;

bool thermistor_sample(temperature_filter_t *filter, uint16_t adc,
                       int32_t *raw_millicelsius, int32_t *filtered_millicelsius);
uint16_t pcm_frame_rms(const int16_t samples[PCM_FRAME_SAMPLES]);

#endif
