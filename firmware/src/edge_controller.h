#ifndef BEDSIDE_EDGE_CONTROLLER_H
#define BEDSIDE_EDGE_CONTROLLER_H

#include <stdbool.h>
#include <stdint.h>

#define SOUND_THRESHOLD_MIN_RMS 20u
#define SOUND_THRESHOLD_MAX_RMS 200u
#define SOUND_THRESHOLD_DEFAULT_RMS 40u

typedef enum
{
    EDGE_LED_OFF,
    EDGE_LED_SLOW,
    EDGE_LED_FAST,
    EDGE_LED_SILENCED,
    EDGE_LED_ACKNOWLEDGED
} edge_led_mode_t;

typedef enum
{
    EDGE_CALL_PRESSED = 1u << 0,
    EDGE_SILENCE_TAPPED = 1u << 1,
    EDGE_ATTENDANCE_HELD = 1u << 2
} edge_button_event_t;

typedef struct
{
    uint32_t calls;
    uint32_t silences;
    uint32_t holds;
    uint16_t sound_threshold_rms;
    uint16_t slider_candidate_rms, recommended_rms;
    uint32_t touch_start, last_touch;
    unsigned int origin;
    bool touching, blocked, moved, swipe;
    unsigned int peak;
    uint8_t ambient[500];
    uint16_t histogram[202], frames, cursor;
    uint8_t qualifying_frames;
    bool acknowledged;
    bool call_active;
    bool call_silenced;
    bool sound_warning;
} edge_controller_t;

#define EDGE_CONTROLLER_INITIAL_STATE { .sound_threshold_rms = SOUND_THRESHOLD_DEFAULT_RMS }

void edge_apply_buttons(edge_controller_t *edge, uint32_t events);
bool edge_set_threshold(edge_controller_t *edge, uint16_t rms);
bool edge_observe_slider(edge_controller_t *edge, bool touched, unsigned int percent, uint32_t now_ms);
void edge_observe_sound(edge_controller_t *edge, bool valid, uint16_t rms);
edge_led_mode_t edge_led_mode(const edge_controller_t *edge);

#endif
