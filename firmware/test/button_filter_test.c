#include "button_filter.h"

#include <assert.h>

static unsigned int count_events(button_filter_t *filter, bool pressed, unsigned int samples)
{
    unsigned int events = 0u;
    for (unsigned int sample = 0u; sample < samples; ++sample)
    {
        if (button_filter_sample(filter, pressed))
        {
            ++events;
        }
    }
    return events;
}

static void debounces_press_and_release(void)
{
    button_filter_t filter = BUTTON_FILTER_INITIAL_STATE;

    assert(count_events(&filter, true, 8u) == 0u);
    assert(count_events(&filter, false, 3u) == 0u);
    assert(count_events(&filter, true, 4u) == 0u);
    assert(count_events(&filter, false, 4u) == 0u);
    assert(count_events(&filter, true, 3u) == 0u);
    assert(count_events(&filter, false, 1u) == 0u);
    assert(count_events(&filter, true, 3u) == 0u);
    assert(count_events(&filter, true, 10u) == 1u);
    assert(count_events(&filter, false, 4u) == 0u);
    assert(count_events(&filter, true, 4u) == 1u);
}

static void expect_no_gesture(button_gesture_t *gesture, bool pressed, uint32_t first_ms, unsigned int samples)
{
    for (unsigned int i = 0u; i < samples; ++i)
    {
        assert(button_gesture_sample(gesture, pressed, first_ms + 20u * i) == BUTTON_GESTURE_NONE);
    }
}

static void ignores_a_boot_held_button_and_waits_for_a_stable_tap_release(void)
{
    button_gesture_t gesture = BUTTON_GESTURE_INITIAL_STATE;
    expect_no_gesture(&gesture, true, 0u, 60u);
    expect_no_gesture(&gesture, false, 1200u, 4u);
    expect_no_gesture(&gesture, true, 1280u, 5u);
    expect_no_gesture(&gesture, false, 1380u, 1u);
    expect_no_gesture(&gesture, true, 1400u, 1u);
    expect_no_gesture(&gesture, false, 1420u, 3u);
    assert(button_gesture_sample(&gesture, false, 1480u) == BUTTON_GESTURE_TAP);
    expect_no_gesture(&gesture, false, 1500u, 5u);
}

static void emits_one_hold_even_when_ticks_wrap(void)
{
    const uint32_t start = UINT32_MAX - 399u;
    button_gesture_t gesture = BUTTON_GESTURE_INITIAL_STATE;
    expect_no_gesture(&gesture, false, start - 80u, 4u);
    expect_no_gesture(&gesture, true, start, 50u);
    assert(button_gesture_sample(&gesture, true, start + 1000u) == BUTTON_GESTURE_HOLD);
    expect_no_gesture(&gesture, true, start + 1020u, 60u);
    expect_no_gesture(&gesture, false, start + 2220u, 4u);
    expect_no_gesture(&gesture, true, start + 2300u, 4u);
    expect_no_gesture(&gesture, false, start + 2380u, 3u);
    assert(button_gesture_sample(&gesture, false, start + 2440u) == BUTTON_GESTURE_TAP);
}

static void uses_the_start_of_release_at_the_hold_boundary(void)
{
    button_gesture_t just_short = BUTTON_GESTURE_INITIAL_STATE;
    expect_no_gesture(&just_short, false, 0u, 4u);
    expect_no_gesture(&just_short, true, 80u, 49u);
    expect_no_gesture(&just_short, false, 1060u, 3u);
    assert(button_gesture_sample(&just_short, false, 1120u) == BUTTON_GESTURE_TAP);

    button_gesture_t at_threshold = BUTTON_GESTURE_INITIAL_STATE;
    expect_no_gesture(&at_threshold, false, 0u, 4u);
    expect_no_gesture(&at_threshold, true, 80u, 50u);
    expect_no_gesture(&at_threshold, false, 1080u, 3u);
    assert(button_gesture_sample(&at_threshold, false, 1140u) == BUTTON_GESTURE_HOLD);
    expect_no_gesture(&at_threshold, false, 1160u, 4u);
}

static void checks_each_twenty_ms_press_length(void)
{
    /* From the shortest stable touch through a prolonged hold, classify
       exactly once and never emit a tap before a stable release. */
    for (uint32_t duration = 80u; duration <= 2000u; duration += 20u)
    {
        button_gesture_t gesture = BUTTON_GESTURE_INITIAL_STATE;
        expect_no_gesture(&gesture, false, 0u, 4u);
        unsigned int taps = 0u, holds = 0u;
        for (uint32_t elapsed = 0u; elapsed <= duration + 200u; elapsed += 20u)
        {
            button_gesture_event_t event =
                button_gesture_sample(&gesture, elapsed < duration, elapsed + 80u);
            if (event == BUTTON_GESTURE_TAP)
            {
                assert(elapsed == duration + 60u);
                ++taps;
            }
            if (event == BUTTON_GESTURE_HOLD)
            {
                assert(elapsed >= 1000u);
                ++holds;
            }
        }
        assert(taps == (duration < 1000u ? 1u : 0u));
        assert(holds == (duration >= 1000u ? 1u : 0u));
    }
}

int main(void)
{
    debounces_press_and_release();
    ignores_a_boot_held_button_and_waits_for_a_stable_tap_release();
    emits_one_hold_even_when_ticks_wrap();
    uses_the_start_of_release_at_the_hold_boundary();
    checks_each_twenty_ms_press_length();
}
