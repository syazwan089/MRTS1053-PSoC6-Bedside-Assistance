#ifndef BEDSIDE_VOICE_H
#define BEDSIDE_VOICE_H
#include "incident.h"
#include "sensor_processing.h"

#define VOICE_FRAMES_PER_PART 10u
#define VOICE_PART_BYTES (VOICE_FRAMES_PER_PART * PCM_FRAME_SAMPLES * sizeof(int16_t))

/* Edge owns the attendance window and physical gestures. The sensor task publishes complete
 * frames. Only the lower-priority REST task retires or resets the buffer. */
void voice_edge(uint32_t events, const char *swiped_call, bool online, uint32_t now);
bool voice_session(const char *json);
bool voice_recording(void);
void voice_frame(const int16_t *pcm);
void voice_abort(void);
void voice_interrupt(void);
typedef struct {
    const char *clip, *call;
    unsigned index, size;
    bool partial;
    const void *data; /* NULL means commit the completed stream. */
} voice_part_t;
bool voice_next(voice_part_t *part);
void voice_receipt(const voice_part_t *part);
#endif
