#include "incident.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

#define UUID "cf3d9e73-bbcb-4c22-a198-e66af6b14649"
#define BOOT "0123456789abcdef"
#define CALL "P6-01/" BOOT "/1"
#define ACK "{\"commandId\":\"" UUID "\",\"type\":\"ACKNOWLEDGE_CALL\",\"callId\":\"" CALL "\"}"

static void receipt(outbox_t *box)
{
    char body[160];
    snprintf(body, sizeof(body), "{\"eventId\":\"%s\",\"firstServerReceiptAt\":\"2026-12-15T14:00:00Z\"}",
             outbox_front(box)->event_id);
    assert(accept_receipt(box, body));
}

int main(void)
{
    edge_controller_t edge = EDGE_CONTROLLER_INITIAL_STATE;
    call_state_t call = {0};
    outbox_t box = {0};
    edge_apply_buttons(&edge, EDGE_CALL_PRESSED);
    assert(call_update(&call,&box,&edge,BOOT,100,true));
    const incident_event_t *first = outbox_front(&box);
    assert(!strcmp(first->event_id, CALL "/created") && first->uptime == 100 && first->wifi);
    edge_apply_buttons(&edge, EDGE_CALL_PRESSED);
    assert(!call_update(&call,&box,&edge,BOOT,101,true));
    assert(!accept_receipt(&box,"{\"eventId\":\"" CALL "/attendance\",\"firstServerReceiptAt\":\"2026-12-15T14:00:00Z\"}"));
    assert(outbox_front(&box) == first);
    board_command_t cmd;
    assert(!parse_command(ACK "x", &cmd));
    assert(parse_command(ACK, &cmd));
    assert(apply_command(&edge,&call,&cmd) == APPLIED);
    edge_apply_buttons(&edge, EDGE_SILENCE_TAPPED);
    assert(edge_led_mode(&edge)==EDGE_LED_ACKNOWLEDGED);
    assert(!call_update(&call,&box,&edge,BOOT,10099,false));
    assert(call_update(&call,&box,&edge,BOOT,10100,false));
    assert(!call_update(&call,&box,&edge,BOOT,10101,false));
    edge_apply_buttons(&edge,EDGE_ATTENDANCE_HELD);
    assert(call_update(&call,&box,&edge,BOOT,11100,false));
    assert(outbox_count(&box)==3 && edge_led_mode(&edge)==EDGE_LED_OFF);
    receipt(&box);
    assert(outbox_front(&box)->kind==ESCALATED);
    receipt(&box);
    assert(!strcmp(outbox_front(&box)->event_id,CALL "/attendance"));
    receipt(&box);
    assert(!outbox_front(&box));
    for (unsigned i=0;i<8;i++)
    {
        edge_apply_buttons(&edge,EDGE_CALL_PRESSED);
        call_update(&call,&box,&edge,BOOT,12000+i*100,false);
        if (!i)
        {
            assert(apply_command(&edge,&call,&cmd)==ALREADY_ATTENDED);
            cmd.call_id[6]='x';
            assert(apply_command(&edge,&call,&cmd)==REJECTED);
            assert(edge_led_mode(&edge)==EDGE_LED_FAST);
        }
        edge_apply_buttons(&edge,EDGE_ATTENDANCE_HELD);
        call_update(&call,&box,&edge,BOOT,12050+i*100,false);
    }
    assert(outbox_count(&box)==14 && box.pressure==1 && call.deferred_count==2);
    edge_apply_buttons(&edge,EDGE_CALL_PRESSED);
    call_update(&call,&box,&edge,BOOT,13000,false);
    assert(call.overflow && edge.call_active && box.pressure==2);
    receipt(&box);
    assert(call_update(&call,&box,&edge,BOOT,13002,true));
    while(outbox_front(&box)) receipt(&box);
    assert(call_update(&call,&box,&edge,BOOT,13003,true));
    assert(outbox_front(&box)->uptime==13000 && !outbox_front(&box)->wifi);
    strcpy(bedside_id,"P6-0123456789ABCDEF");
    box=(outbox_t){0};
    call=(call_state_t){0};
    edge.calls=UINT32_MAX;
    edge.call_active=true;
    assert(call_update(&call,&box,&edge,BOOT,20000,true));
    assert(!strcmp(call.active,"P6-0123456789ABCDEF/" BOOT "/4294967295"));
    receipt(&box);
    edge_apply_buttons(&edge,EDGE_ATTENDANCE_HELD);
    assert(call_update(&call,&box,&edge,BOOT,30000,true));
    assert(!strcmp(outbox_front(&box)->event_id,"P6-0123456789ABCDEF/" BOOT "/4294967295/attendance"));
    receipt(&box);
    return 0;
}
