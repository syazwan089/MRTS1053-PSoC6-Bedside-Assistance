#ifndef BEDSIDE_BUTTON_FILTER_H
#define BEDSIDE_BUTTON_FILTER_H

#include <stdbool.h>
#include <stdint.h>

typedef struct
{
    bool pressed;
    uint8_t different_samples;
} button_filter_t;

/* Require a stable release before accepting the first press after boot. */
#define BUTTON_FILTER_INITIAL_STATE { .pressed = true, .different_samples = 0u }

bool button_filter_sample(button_filter_t *filter, bool pressed);

typedef enum
{
    BUTTON_GESTURE_NONE,
    BUTTON_GESTURE_TAP,
    BUTTON_GESTURE_HOLD
} button_gesture_event_t;

typedef struct
{
    button_filter_t filter;
    uint32_t transition_started_ms;
    uint32_t pressed_since_ms;
    bool tracking_press;
} button_gesture_t;

#define BUTTON_GESTURE_INITIAL_STATE { .filter = BUTTON_FILTER_INITIAL_STATE }

button_gesture_event_t button_gesture_sample(button_gesture_t *gesture, bool pressed, uint32_t now_ms);

#endif
