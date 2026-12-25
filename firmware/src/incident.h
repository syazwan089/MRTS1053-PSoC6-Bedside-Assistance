#ifndef BEDSIDE_INCIDENT_H
#define BEDSIDE_INCIDENT_H

#include "edge_controller.h"
#include <stdatomic.h>

extern char bedside_id[20];
#define CALL_SIZE 48
#define OUTBOX_LIMIT 16u

typedef enum { CREATED, ESCALATED, ATTENDED } event_kind_t;
typedef struct {
    char call_id[CALL_SIZE], event_id[64];
    uint32_t uptime;
    event_kind_t kind;
    bool wifi;
} incident_event_t;

/* One producer (Edge) and one consumer (REST). Publish a fully written record. */
typedef struct {
    incident_event_t slots[OUTBOX_LIMIT];
    atomic_uint head, tail;
    atomic_uint pressure;
} outbox_t;

typedef struct {
    char active[CALL_SIZE], recent[CALL_SIZE];
    uint32_t started;
    bool escalated, admitted, overflow, initial_wifi;
    incident_event_t deferred[3];
    unsigned deferred_count;
} call_state_t;

typedef struct {
    char id[37], call_id[CALL_SIZE];
    uint16_t rms;
} board_command_t;
typedef enum { APPLIED, ALREADY_ATTENDED, REJECTED } command_result_t;

unsigned outbox_count(const outbox_t *box);
const incident_event_t *outbox_front(const outbox_t *box);
bool accept_receipt(outbox_t *box, const char *body);
bool call_update(call_state_t *call, outbox_t *box, const edge_controller_t *edge,
                 const char *boot, uint32_t now, bool wifi);
bool parse_command(const char *json, board_command_t *cmd);
command_result_t apply_command(edge_controller_t *edge, const call_state_t *call,
                               const board_command_t *cmd);
#endif
