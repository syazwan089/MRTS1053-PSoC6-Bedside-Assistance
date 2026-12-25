#include "edge_controller.h"
#include "threshold_command.h"

#include <assert.h>
#include <string.h>

#define ID "cf3d9e73-bbcb-4c22-a198-e66af6b14649"
#define COMMAND "{\"commandId\":\"" ID "\",\"type\":\"SET_THRESHOLD\",\"soundThresholdRms\":"

int main(void)
{
    threshold_command_t command;
    assert(!parse_threshold("", &command));
    assert(!parse_threshold("{\"commandId\":\"abc", &command));
    assert(!parse_threshold(COMMAND "42.0}", &command));
    assert(!parse_threshold(COMMAND "44}x", &command));
    assert(!parse_threshold(COMMAND "1000000}", &command));
    assert(parse_threshold(COMMAND "64}", &command));
    assert(strcmp(command.id, ID) == 0 && command.rms == 64);
    edge_controller_t edge = EDGE_CONTROLLER_INITIAL_STATE;
    edge_apply_buttons(&edge, EDGE_CALL_PRESSED);
    assert(!edge_set_threshold(&edge, command.rms));
    assert(edge_led_mode(&edge) == EDGE_LED_FAST);
    edge_apply_buttons(&edge, EDGE_ATTENDANCE_HELD);
    assert(edge_set_threshold(&edge, command.rms));
    assert(!edge_set_threshold(&edge, 19));
    assert(!edge_set_threshold(&edge, 201));
    assert(edge.sound_threshold_rms == 64);
    assert(edge_set_threshold(&edge, 20));
    assert(edge_set_threshold(&edge, 200));
    edge_apply_buttons(&edge, EDGE_CALL_PRESSED);
    assert(edge_led_mode(&edge) == EDGE_LED_FAST);
    return 0;
}
