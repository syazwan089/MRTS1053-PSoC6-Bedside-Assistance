#ifndef BEDSIDE_THRESHOLD_COMMAND_H
#define BEDSIDE_THRESHOLD_COMMAND_H

#include <stdbool.h>
#include <stdint.h>

typedef struct {
    char id[37];
    uint16_t rms;
} threshold_command_t;

const char *command_payload(const char *json, char id[37]);
bool parse_threshold(const char *json, threshold_command_t *command);

#endif
