#include "edge_controller.h"

#define WARNING_FRAMES 2u
#define CLEAR_FRAMES 5u
#define SLIDER_STEP_RMS 20u
#define SLIDER_STEPS ((SOUND_THRESHOLD_MAX_RMS - SOUND_THRESHOLD_MIN_RMS) / SLIDER_STEP_RMS)

void edge_apply_buttons(edge_controller_t *edge, uint32_t events)
{
    if ((events & EDGE_CALL_PRESSED) != 0u && !edge->call_active)
    {
        edge->call_active = true;
        edge->blocked = edge->touching;
        edge->frames = edge->recommended_rms = 0;
        ++edge->calls;
    }
    else if ((events & EDGE_ATTENDANCE_HELD) != 0u && edge->call_active)
    {
        edge->call_active = false;
        edge->acknowledged = false;
        edge->call_silenced = false;
        ++edge->holds;
    }
    else if ((events & EDGE_SILENCE_TAPPED) != 0u && edge->call_active)
    {
        edge->call_silenced = true;
        ++edge->silences;
    }
}

bool edge_set_threshold(edge_controller_t *edge, uint16_t rms)
{
    if (edge->call_active || rms < SOUND_THRESHOLD_MIN_RMS || rms > SOUND_THRESHOLD_MAX_RMS) return false;
    edge->blocked = edge->touching;
    if (edge->sound_threshold_rms != rms)
    {
        edge->sound_threshold_rms = rms;
        edge->qualifying_frames = 0u;
    }
    return true;
}

bool edge_observe_slider(edge_controller_t *edge, bool touched, unsigned int percent, uint32_t now_ms)
{
    if (percent > 100u) percent = 100u;
    if (!edge->touching)
    {
        if (!touched) return false;
        edge->touching = true;
        edge->origin = edge->peak = percent;
        edge->swipe = edge->call_active && percent <= 20u;
        edge->touch_start = edge->last_touch = now_ms;
        edge->blocked = edge->moved = false;
        edge->slider_candidate_rms = 0;
    }
    if (now_ms - edge->last_touch > 100u) edge->blocked = true;
    if (edge->call_active || edge->swipe)
    {
        edge->last_touch = now_ms;
        if (!touched) edge->touching = false;
        if (!edge->call_active || !edge->swipe || !touched || percent + 8u < edge->peak ||
            now_ms - edge->touch_start > 2000u) edge->blocked = true;
        if (edge->blocked) return false;
        // Require a sampled middle position, not a jump between endpoints.
        if (percent >= 80u)
        {
            edge->blocked = true;
            return edge->peak >= 30u && edge->peak <= 79u;
        }
        if (percent > edge->peak) edge->peak = percent;
        return false;
    }
    edge->last_touch = now_ms;
    uint32_t age = now_ms - edge->touch_start;
    if (!touched)
    {
        edge->touching = false;
        if (edge->blocked) return false;
        if (edge->moved) edge_set_threshold(edge, edge->slider_candidate_rms);
        else if (age >= 3000u && edge->origin >= 40u && edge->origin <= 60u)
            edge_set_threshold(edge, edge->recommended_rms);
        return false;
    }
    unsigned int delta = percent > edge->origin ? percent - edge->origin : edge->origin - percent;
    if (delta >= 10u)
    {
        if (age < 1000u) edge->blocked = true;
        edge->moved = true;
    }
    // Right means greater sensitivity, hence a lower threshold.
    unsigned int step = ((100u - percent) * SLIDER_STEPS + 50u) / 100u;
    edge->slider_candidate_rms = SOUND_THRESHOLD_MIN_RMS + step * SLIDER_STEP_RMS;
    return false;
}

// Rolling 10 seconds of 20 ms levels. Never store PCM here. Recompute
// once per second with bounded work, ignoring isolated loud transients.
static void ambient_frame(edge_controller_t *edge, bool valid, uint16_t rms)
{
    if (!valid || edge->call_active)
    {
        edge->frames = edge->recommended_rms = 0;
        return;
    }
    if (!edge->frames)
    {
        edge->cursor = 0;
        for (unsigned i=0; i<202; ++i) edge->histogram[i] = 0;
    }
    if (edge->frames == 500) --edge->histogram[edge->ambient[edge->cursor]];
    else ++edge->frames;
    unsigned bin = rms > 200 ? 201 : rms;
    edge->ambient[edge->cursor] = (uint8_t)bin;
    ++edge->histogram[bin];
    edge->cursor = (edge->cursor + 1u) % 500u;
    if (edge->frames < 500 || edge->cursor % 50u) return;
    unsigned total = 0;
    for (unsigned i=0; i<202; ++i)
    {
        total += edge->histogram[i];
        if (total < 400) continue;
        unsigned target = (3u*i + 1u)/2u;
        edge->recommended_rms = target > 200 ? 0 : target < 20 ? 20 : target;
        break;
    }
}

void edge_observe_sound(edge_controller_t *edge, bool valid, uint16_t rms)
{
    ambient_frame(edge, valid, rms);
    if (!valid)
    {
        edge->sound_warning = false;
        edge->qualifying_frames = 0u;
        return;
    }

    const uint16_t threshold = edge->sound_threshold_rms;
    const bool qualifies = edge->sound_warning ? rms <= (threshold * 3u) / 4u : rms > threshold;
    if (!qualifies)
    {
        edge->qualifying_frames = 0u;
        return;
    }

    const unsigned int required = edge->sound_warning ? CLEAR_FRAMES : WARNING_FRAMES;
    if (++edge->qualifying_frames == required)
    {
        edge->sound_warning = !edge->sound_warning;
        edge->qualifying_frames = 0u;
    }
}

edge_led_mode_t edge_led_mode(const edge_controller_t *edge)
{
    if (edge->call_active)
    {
        if (edge->acknowledged) return EDGE_LED_ACKNOWLEDGED;
        return edge->call_silenced ? EDGE_LED_SILENCED : EDGE_LED_FAST;
    }
    return edge->sound_warning ? EDGE_LED_SLOW : EDGE_LED_OFF;
}
