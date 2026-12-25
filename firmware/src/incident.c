#include "incident.h"
#include "threshold_command.h"
#include <inttypes.h>
#include <stdio.h>
#include <string.h>

char bedside_id[20]="P6-01";

unsigned outbox_count(const outbox_t *box)
{
    unsigned head = box->head;
    return box->tail - head;
}

const incident_event_t *outbox_front(const outbox_t *box)
{
    unsigned head = box->head;
    return head == box->tail ? NULL : &box->slots[head % OUTBOX_LIMIT];
}

bool accept_receipt(outbox_t *box, const char *body)
{
    const incident_event_t *event = outbox_front(box);
    if (!event) return false;
    char prefix[128];
    snprintf(prefix, sizeof(prefix), "{\"eventId\":\"%s\",\"firstServerReceiptAt\":\"", event->event_id);
    size_t n = strlen(prefix);
    if (strncmp(body, prefix, n) || strlen(body+n) < 21 || strcmp(body+strlen(body)-2, "\"}"))
        return false;
    if (strcspn(body+n, "\"") != strlen(body+n)-2) return false;
    ++box->head;
    return true;
}

static void publish(outbox_t *box, const incident_event_t *event)
{
    unsigned tail = box->tail;
    box->slots[tail % OUTBOX_LIMIT] = *event;
    box->tail = tail + 1;
}

static void record(call_state_t *call, outbox_t *box, event_kind_t kind, uint32_t now, bool wifi)
{
    static const char *const suffix[] = {"created", "escalation", "attendance"};
    incident_event_t event = { .kind = kind, .uptime = now, .wifi = wifi };
    strcpy(event.call_id, call->active);
    snprintf(event.event_id, sizeof(event.event_id), "%s/%s", call->active, suffix[kind]);
    if (call->admitted) publish(box, &event);
    else call->deferred[call->deferred_count++] = event;
}

bool call_update(call_state_t *call, outbox_t *box, const edge_controller_t *edge,
                 const char *boot, uint32_t now, bool wifi)
{
    bool changed = false;
    /* A single active call owns all three reserved entries. If the ring fills,
       stage one whole call separately until the consumer has freed space. */
    if (call->deferred_count && outbox_count(box) <= OUTBOX_LIMIT-3)
    {
        for (unsigned i=0; i<call->deferred_count; ++i) publish(box, &call->deferred[i]);
        call->deferred_count = 0;
        call->admitted = true;
        if (call->overflow)
        {
            call->overflow = false;
            call->admitted = false;
            record(call, box, CREATED, call->started, call->initial_wifi);
        }
        changed = true;
    }
    if (edge->call_active && !call->active[0])
    {
        snprintf(call->active, sizeof(call->active), "%s/%.16s/%" PRIu32, bedside_id, boot, edge->calls);
        call->started = now;
        call->escalated = false;
        call->admitted = outbox_count(box) <= OUTBOX_LIMIT-3;
        if (!call->admitted) ++box->pressure;
        call->initial_wifi = wifi;
        // Never evict unreceipted data. Retain the active ID and retry admission
        // when capacity returns. A visit during full exhaustion stays local.
        call->overflow = call->deferred_count != 0;
        if (call->overflow) return true;
        record(call, box, CREATED, now, wifi);
        return true;
    }
    if (!edge->call_active && call->active[0])
    {
        if (!call->overflow) record(call, box, ATTENDED, now, wifi);
        call->overflow = false;
        strcpy(call->recent, call->active);
        call->active[0] = 0;
        return true;
    }
    if (edge->call_active && !call->overflow && !call->escalated && now-call->started >= 10000u)
    {
        call->escalated = true;
        record(call, box, ESCALATED, now, wifi);
        return true;
    }
    return changed;
}

bool parse_command(const char *json, board_command_t *cmd)
{
    threshold_command_t threshold;
    *cmd = (board_command_t){0};
    if (parse_threshold(json, &threshold))
    {
        strcpy(cmd->id, threshold.id);
        cmd->rms = threshold.rms;
        return true;
    }
    static const char middle[] = "\",\"type\":\"ACKNOWLEDGE_CALL\",\"callId\":\"";
    const char *p = command_payload(json, cmd->id);
    if (!p || strncmp(p,middle,sizeof(middle)-1)) return false;
    p += sizeof(middle)-1;
    size_t n = strspn(p, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-/");
    if (n == 0 || n >= sizeof(cmd->call_id)) return false;
    if (strcmp(p+n,"\"}")) return false;
    memcpy(cmd->call_id, p, n);
    return true;
}

command_result_t apply_command(edge_controller_t *edge, const call_state_t *call,
                               const board_command_t *cmd)
{
    if (!cmd->call_id[0]) return edge_set_threshold(edge, cmd->rms) ? APPLIED : REJECTED;
    if (edge->call_active && !strcmp(cmd->call_id, call->active))
    {
        edge->acknowledged = true;
        return APPLIED;
    }
    return !strcmp(cmd->call_id, call->recent) ? ALREADY_ATTENDED : REJECTED;
}
