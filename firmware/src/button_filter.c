#include "button_filter.h"

#define STABLE_SAMPLES 4u
#define HOLD_DURATION_MS 1000u

bool button_filter_sample(button_filter_t *filter, bool pressed)
{
    if (pressed == filter->pressed)
    {
        filter->different_samples = 0u;
        return false;
    }

    ++filter->different_samples;
    if (filter->different_samples < STABLE_SAMPLES)
    {
        return false;
    }

    filter->pressed = pressed;
    filter->different_samples = 0u;
    return pressed;
}

button_gesture_event_t button_gesture_sample(button_gesture_t *gesture, bool pressed, uint32_t now_ms)
{
    const bool was_pressed = gesture->filter.pressed;
    if (pressed != was_pressed && gesture->filter.different_samples == 0u)
    {
        gesture->transition_started_ms = now_ms;
    }

    if (button_filter_sample(&gesture->filter, pressed))
    {
        gesture->pressed_since_ms = gesture->transition_started_ms;
        gesture->tracking_press = true;
    }
    if (!gesture->tracking_press)
    {
        return BUTTON_GESTURE_NONE;
    }

    if (!gesture->filter.pressed)
    {
        gesture->tracking_press = false;
        return gesture->transition_started_ms - gesture->pressed_since_ms >= HOLD_DURATION_MS
            ? BUTTON_GESTURE_HOLD : BUTTON_GESTURE_TAP;
    }

    /* Let a possible release settle before classifying a near-threshold hold. */
    if (pressed && now_ms - gesture->pressed_since_ms >= HOLD_DURATION_MS)
    {
        gesture->tracking_press = false;
        return BUTTON_GESTURE_HOLD;
    }

    return BUTTON_GESTURE_NONE;
}
