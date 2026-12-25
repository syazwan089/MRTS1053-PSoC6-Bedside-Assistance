#include "voice.h"
#include "threshold_command.h"
#include <string.h>

#define SLOTS 50u  /* 10 s, 320 KB static PCM */

enum phase { IDLE, READY, STARTING, RECORDING, DRAINING, PARTIAL, ABORTED };
static atomic_int state;
static atomic_uint frames, sent;
static uint32_t attended_at, started;
static atomic_uint limit_ms;
static char clip[37], call_id[CALL_SIZE];
static int16_t ring[SLOTS][VOICE_FRAMES_PER_PART][PCM_FRAME_SAMPLES];

/* Only the REST task binds the clip. A response cannot start capture. */
bool voice_session(const char *json)
{
    char id[37];
    const char *tail=command_payload(json,id);
    static const char prefix[]="\",\"seconds\":";
    if (!tail || strncmp(tail,prefix,sizeof(prefix)-1)) return false;
    tail+=sizeof(prefix)-1;
    unsigned seconds=0;
    size_t digits=strspn(tail,"0123456789");
    if (digits<2 || digits>3 || strcmp(tail+digits,"}")) return false;
    for (size_t i=0;i<digits;i++) seconds=seconds*10u+(unsigned)(tail[i]-'0');
    if (seconds<60 || seconds>300 || seconds%60) return false;
    strcpy(clip,id);
    limit_ms=seconds*1000u;
    return true;
}

bool voice_recording(void)
{
    return state==STARTING || state==RECORDING;
}

void voice_abort(void)
{
    int old=state;
    while (old!=IDLE && old!=ABORTED && !atomic_compare_exchange_weak(&state,&old,ABORTED)) { }
}

// Keep captured frames if a sensor fault or full ring stops capture.
void voice_interrupt(void)
{
    int expected=RECORDING;
    if (!atomic_compare_exchange_strong(&state,&expected,PARTIAL) && expected==STARTING)
        atomic_compare_exchange_strong(&state,&expected,PARTIAL);
}

void voice_edge(uint32_t events, const char *swiped_call, bool online, uint32_t now)
{
    // Never begin offline. A short outage during capture can drain on reconnect.
    if (!online && state==READY) state=IDLE;
    if (events & EDGE_CALL_PRESSED)
    {
        if (voice_recording()) state=DRAINING;
        else if (state==READY) state=IDLE;
        return;
    }
    if (online && swiped_call && state==IDLE)
    {
        strcpy(call_id,swiped_call);
        clip[0]=0;
        limit_ms=180000u;
        attended_at=now;
        state=READY;
    }
    else if (state==READY)
    {
        if (now-attended_at>=120000u) state=IDLE;
        else if (events & EDGE_SILENCE_TAPPED)
        {
            started=now;
            int expected=READY;
            atomic_compare_exchange_strong(&state,&expected,STARTING);
        }
    }
    else if (voice_recording() && ((events & (EDGE_SILENCE_TAPPED|EDGE_ATTENDANCE_HELD))
             || now-started>=limit_ms)) state=DRAINING;
}

void voice_frame(const int16_t *pcm)
{
    int expected=STARTING;
    /* The in-flight DMA frame may include sound from before the start tap. */
    if (atomic_compare_exchange_strong(&state,&expected,RECORDING)) return;
    if (state!=RECORDING) return;
    unsigned f=frames, part=f/VOICE_FRAMES_PER_PART;
    if (part-sent>=SLOTS) { voice_interrupt(); return; }
    memcpy(ring[part%SLOTS][f%VOICE_FRAMES_PER_PART],pcm,sizeof(ring[0][0]));
    if (state!=RECORDING) return;
    frames=f+1;
    expected=RECORDING;
    if (f+1>=limit_ms/PCM_FRAME_MS) atomic_compare_exchange_strong(&state,&expected,DRAINING);
}

static void reset(void)
{
    memset(ring,0,sizeof ring);
    frames=sent=0;
    state=IDLE;
}

bool voice_next(voice_part_t *part)
{
    int current=state;
    unsigned count=frames, index=sent;
    bool draining=current==DRAINING || current==PARTIAL;
    if (current==ABORTED || (draining && !count)) { reset(); return false; }
    if (current!=RECORDING && !draining) return false;
    unsigned consumed=index*VOICE_FRAMES_PER_PART;
    unsigned available=count>consumed ? count-consumed : 0u;
    if (available<VOICE_FRAMES_PER_PART && !draining) return false;
    if (available>VOICE_FRAMES_PER_PART) available=VOICE_FRAMES_PER_PART;
    *part=(voice_part_t){clip,call_id,index,available*sizeof(ring[0][0]),current==PARTIAL,available?ring[index%SLOTS]:NULL};
    return true;
}

void voice_receipt(const voice_part_t *part)
{
    if (!part->data) reset();
    else
    {
        memset(ring[part->index%SLOTS],0,sizeof ring[0]);
        ++sent;
    }
}
