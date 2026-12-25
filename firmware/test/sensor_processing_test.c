#include "sensor_processing.h"

#include <assert.h>

static void checks_temperature_reference_and_moving_average(void)
{
    const uint16_t codes[] = { 1024u, 1125u, 975u, 800u, 700u };
    temperature_filter_t filter = {0};
    int32_t raw[5] = {0};
    int32_t average = 0;

    assert(thermistor_sample(&filter, codes[0], &raw[0], &average));
    assert(raw[0] >= 24900 && raw[0] <= 25100);
    assert(average == raw[0]);

    assert(thermistor_sample(&filter, codes[1], &raw[1], &average));
    assert(raw[1] < raw[0]);
    assert(average == (raw[0] + raw[1]) / 2);
    assert(!thermistor_sample(&filter, 0u, &raw[2], &average));
    assert(!thermistor_sample(&filter, THERMISTOR_ADC_FULL_SCALE, &raw[2], &average));
    assert(!thermistor_sample(&filter, 1u, &raw[2], &average));

    assert(thermistor_sample(&filter, codes[2], &raw[2], &average));
    assert(raw[2] > raw[0]);
    assert(average == (raw[0] + raw[1] + raw[2]) / 3);
    assert(thermistor_sample(&filter, codes[3], &raw[3], &average));
    assert(thermistor_sample(&filter, codes[4], &raw[4], &average));
    assert(average == (raw[1] + raw[2] + raw[3] + raw[4]) / 4);
}

static void checks_rms_without_dc_offset(void)
{
    int16_t frame[PCM_FRAME_SAMPLES];
    for (unsigned int i = 0u; i < PCM_FRAME_SAMPLES; ++i)
        frame[i] = INT16_MIN;
    assert(pcm_frame_rms(frame) == 0u);

    for (unsigned int i = 0u; i < PCM_FRAME_SAMPLES; ++i)
        frame[i] = i % 2u == 0u ? 30000 : 30002;
    assert(pcm_frame_rms(frame) == 1u);

    for (unsigned int i = 0u; i < PCM_FRAME_SAMPLES; ++i)
        frame[i] = i % 2u == 0u ? INT16_MIN : INT16_MAX;
    assert(pcm_frame_rms(frame) == 32768u);
}

int main(void)
{
    checks_temperature_reference_and_moving_average();
    checks_rms_without_dc_offset();
}
