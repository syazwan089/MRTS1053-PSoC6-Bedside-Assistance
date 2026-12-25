#include "threshold_command.h"
#include <string.h>

/* Accept only the compact SET_THRESHOLD representation from ThresholdApi. */
const char *command_payload(const char *json, char output[37])
{
    static const char prefix[] = "{\"commandId\":\"";
    if (strncmp(json, prefix, sizeof(prefix)-1u) != 0) return NULL;
    const char *id = json + sizeof(prefix)-1u;
    for (unsigned i = 0; i < 36; ++i)
    {
        const bool separator = i == 8 || i == 13 || i == 18 || i == 23;
        if (!id[i] || (separator ? id[i] != '-' : !strchr("0123456789abcdef", id[i]))) return NULL;
    }
    memcpy(output, id, 36);
    output[36] = 0;
    return id + 36;
}

bool parse_threshold(const char *json, threshold_command_t *command)
{
    static const char middle[] = "\",\"type\":\"SET_THRESHOLD\",\"soundThresholdRms\":";
    const char *payload = command_payload(json, command->id);
    if (!payload || strncmp(payload, middle, sizeof(middle)-1u) != 0) return false;
    const char *p = payload + sizeof(middle)-1u;
    if (*p < '1' || *p > '9') return false;
    uint32_t value = 0;
    while (*p >= '0' && *p <= '9')
    {
        value = value * 10u + (uint32_t)(*p++ - '0');
        if (value > UINT16_MAX) return false;
    }
    if (strcmp(p, "}") != 0) return false;
    command->rms = (uint16_t)value;
    return true;
}
