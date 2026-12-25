#include "edge_controller.h"

#include <assert.h>

static void sound_requires_consecutive_frames_and_clears_below_hysteresis(void)
{
    edge_controller_t edge = EDGE_CONTROLLER_INITIAL_STATE;
    edge_observe_sound(&edge, true, 45u);
    edge_observe_sound(&edge, true, 40u);
    edge_observe_sound(&edge, true, 45u);
    assert(edge_led_mode(&edge) == EDGE_LED_OFF);
    edge_observe_sound(&edge, true, 45u);
    assert(edge_led_mode(&edge) == EDGE_LED_SLOW);

    for (unsigned int i = 0; i < 4u; ++i)
    {
        edge_observe_sound(&edge, true, 30u);
    }
    edge_observe_sound(&edge, true, 31u);
    assert(edge_led_mode(&edge) == EDGE_LED_SLOW);
    for (unsigned int i = 0; i < 4u; ++i)
    {
        edge_observe_sound(&edge, true, 30u);
    }
    assert(edge_led_mode(&edge) == EDGE_LED_SLOW);
    edge_observe_sound(&edge, true, 30u);
    assert(edge_led_mode(&edge) == EDGE_LED_OFF);
}

static void a_call_takes_precedence_and_attendance_restores_the_current_sound_state(void)
{
    edge_controller_t edge = EDGE_CONTROLLER_INITIAL_STATE;
    edge_observe_sound(&edge, true, 45u);
    edge_observe_sound(&edge, true, 45u);
    edge_apply_buttons(&edge, EDGE_SILENCE_TAPPED | EDGE_ATTENDANCE_HELD);
    assert(edge_led_mode(&edge) == EDGE_LED_SLOW);
    assert(edge.silences == 0u && edge.holds == 0u);

    edge_apply_buttons(&edge, EDGE_CALL_PRESSED);
    edge_apply_buttons(&edge, EDGE_CALL_PRESSED);
    assert(edge_led_mode(&edge) == EDGE_LED_FAST);
    assert(edge.calls == 1u);
    edge_apply_buttons(&edge, EDGE_SILENCE_TAPPED);
    assert(edge_led_mode(&edge) == EDGE_LED_SILENCED);
    assert(edge.silences == 1u);
    edge_apply_buttons(&edge, EDGE_ATTENDANCE_HELD);
    assert(edge_led_mode(&edge) == EDGE_LED_SLOW);
    assert(edge.holds == 1u);

    edge_apply_buttons(&edge, EDGE_CALL_PRESSED);
    edge_observe_sound(&edge, false, 0u);
    assert(edge_led_mode(&edge) == EDGE_LED_FAST);
    edge_apply_buttons(&edge, EDGE_ATTENDANCE_HELD);
    assert(edge_led_mode(&edge) == EDGE_LED_OFF);
}

static void slider_confirms_a_band_and_release_keeps_it(void)
{
    edge_controller_t edge = EDGE_CONTROLLER_INITIAL_STATE;
    for (unsigned i=0;i<500;i++) edge_observe_sound(&edge,true,i<90 ? 400 : 40);
    assert(edge.recommended_rms==60);
    for (unsigned i=0;i<=3000;i+=20) edge_observe_slider(&edge,true,50,i);
    edge_observe_slider(&edge,false,0,3020);
    assert(edge.sound_threshold_rms==60);
    for (unsigned i=0;i<=1200;i+=20) edge_observe_slider(&edge,true,i<200?50:100,i);
    edge_observe_slider(&edge,false,0,1220);
    assert(edge.sound_threshold_rms==60);
    for (unsigned i=0;i<=1200;i+=20) edge_observe_slider(&edge,true,i<1100?50:100,i);
    assert(edge.sound_threshold_rms==60);
    edge_observe_slider(&edge,false,0,1220);
    assert(edge.sound_threshold_rms==20);
    edge_apply_buttons(&edge,EDGE_CALL_PRESSED);
    assert(!edge_set_threshold(&edge,80) && !edge.recommended_rms);
    edge_apply_buttons(&edge,EDGE_ATTENDANCE_HELD);
    for (unsigned i=0;i<=1200;i+=20) edge_observe_slider(&edge,true,i<1100?50:0,i);
    edge_observe_slider(&edge,false,0,1220);
    assert(edge.sound_threshold_rms==200);
    edge_observe_sound(&edge,false,0);
    edge_observe_sound(&edge, true, 45u);
    edge_observe_sound(&edge, true, 45u);
    assert(edge_led_mode(&edge) == EDGE_LED_OFF);
}

int main(void)
{
    sound_requires_consecutive_frames_and_clears_below_hysteresis();
    a_call_takes_precedence_and_attendance_restores_the_current_sound_state();
    slider_confirms_a_band_and_release_keeps_it();
    edge_controller_t e=EDGE_CONTROLLER_INITIAL_STATE;
    edge_apply_buttons(&e,EDGE_CALL_PRESSED);
    assert(!edge_observe_slider(&e,true,90,0));
    assert(!edge_observe_slider(&e,true,10,20));
    assert(!edge_observe_slider(&e,false,0,40));
    assert(!edge_observe_slider(&e,true,10,60));
    assert(!edge_observe_slider(&e,true,85,80));
    assert(!edge_observe_slider(&e,false,0,100));
    assert(!edge_observe_slider(&e,true,10,120));
    assert(!edge_observe_slider(&e,true,50,180));
    assert(edge_observe_slider(&e,true,85,240));
    edge_apply_buttons(&e,EDGE_ATTENDANCE_HELD);
    assert(!edge_observe_slider(&e,true,90,260));
    assert(!edge_observe_slider(&e,false,0,280));
    assert(!e.call_active && e.holds==1 && e.sound_threshold_rms==40);
}
