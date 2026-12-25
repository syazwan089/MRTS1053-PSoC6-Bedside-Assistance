#ifndef BEDSIDE_PAIRING_H
#define BEDSIDE_PAIRING_H
#include <stdint.h>
#include <stdbool.h>

typedef struct {
    char ssid[33], pass[64], host[16];
    bool remember;
} wifi_profile_t;
bool parse_profile(const char *form,wifi_profile_t *profile);
bool pin_light(const char code[9],uint32_t elapsed);
#ifdef BEDSIDE_WIFI
void pairing_init(void);
bool pairing_active(void);
bool pairing_enroll(const uint8_t *key);
bool pairing_load(wifi_profile_t *profile);
bool pairing_light(uint32_t now,bool *light);
#endif
#endif
