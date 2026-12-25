#include "sensor_processing.h"

#include <math.h>

#define REFERENCE_KELVIN 298.15f
#define KELVIN_OFFSET 273.15f
#define THERMISTOR_BETA_K 3380.0f

bool thermistor_sample(temperature_filter_t *filter, uint16_t adc,
                       int32_t *raw_millicelsius, int32_t *filtered_millicelsius)
{
    if (adc == 0u || adc >= THERMISTOR_ADC_FULL_SCALE)
    {
        return false;
    }

    /* RT1 and R39 are both 10 kΩ at the 25 °C reference point. */
    const float resistance_ratio = (float)adc / (float)(THERMISTOR_ADC_FULL_SCALE - adc);
    const float kelvin = 1.0f / (1.0f / REFERENCE_KELVIN + logf(resistance_ratio) / THERMISTOR_BETA_K);
    const float celsius = kelvin - KELVIN_OFFSET;
    if (celsius < -40.0f || celsius > 125.0f)
    {
        return false;
    }

    *raw_millicelsius = lroundf(celsius * 1000.0f);
    filter->sum += *raw_millicelsius - filter->samples[filter->next];
    filter->samples[filter->next] = *raw_millicelsius;
    filter->next = (filter->next + 1u) % TEMPERATURE_WINDOW_SIZE;
    if (filter->count < TEMPERATURE_WINDOW_SIZE)
    {
        ++filter->count;
    }
    *filtered_millicelsius = filter->sum / filter->count;
    return true;
}

uint16_t pcm_frame_rms(const int16_t samples[PCM_FRAME_SAMPLES])
{
    int32_t sum = 0;
    uint64_t squares = 0u;
    for (unsigned int i = 0u; i < PCM_FRAME_SAMPLES; ++i)
    {
        const int32_t sample = samples[i];
        sum += sample;
        squares += (uint32_t)(sample * sample);
    }

    /* Keep N * sum(x²) - sum(x)² exact even for a quiet frame with DC offset. */
    const uint64_t variance_numerator = PCM_FRAME_SAMPLES * squares - (uint64_t)((int64_t)sum * sum);
    const float rms = sqrtf((float)variance_numerator) / PCM_FRAME_SAMPLES;
    return (uint16_t)(rms + 0.5f);
}
