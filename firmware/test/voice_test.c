#include "voice.h"
#include <assert.h>
#include <string.h>

static const char id[]="P6-01/demo/1";
#define SESSION "{\"commandId\":\"11223344-1234-1234-1234-123456789012\",\"seconds\":"
static int16_t samples[PCM_FRAME_SAMPLES];
static voice_part_t p;
static void start(void)
{
    voice_edge(EDGE_SILENCE_TAPPED,NULL,true,20);
    assert(!voice_recording());
    voice_edge(0,id,true,1100);
    assert(!voice_recording());
    voice_edge(EDGE_SILENCE_TAPPED,NULL,true,1200);
    assert(voice_recording());
    voice_frame(samples);
}
int main(void)
{
    assert(!voice_session(SESSION "301}"));
    voice_edge(EDGE_ATTENDANCE_HELD,NULL,true,10);
    voice_edge(EDGE_SILENCE_TAPPED,NULL,true,20);
    assert(!voice_recording());
    voice_edge(0,id,true,UINT32_MAX-10);
    voice_edge(EDGE_SILENCE_TAPPED,NULL,true,120000);
    assert(!voice_recording());
    voice_edge(0,id,true,200);
    voice_edge(EDGE_CALL_PRESSED,NULL,true,250);
    voice_edge(EDGE_SILENCE_TAPPED,NULL,true,300);
    assert(!voice_recording());
    start();
    assert(voice_session(SESSION "60}"));
    voice_edge(0,NULL,true,61200);
    assert(!voice_recording() && !voice_next(&p));
    start();
    for (unsigned i=0;i<14;i++) voice_frame(samples);
    voice_edge(EDGE_SILENCE_TAPPED,NULL,true,2000);
    assert(!voice_recording());
    assert(voice_next(&p) && p.index==0 && p.size==6400 && !strcmp(p.call,id));
    assert(voice_session(SESSION "180}"));
    assert(voice_next(&p) && p.index==0);
    voice_receipt(&p);
    assert(voice_next(&p) && p.index==1 && p.size==2560);
    voice_receipt(&p);
    assert(voice_next(&p) && p.index==2 && !p.data);
    voice_receipt(&p);
    start();
    voice_frame(samples);
    voice_edge(EDGE_CALL_PRESSED,NULL,true,1300);
    assert(!voice_recording() && voice_next(&p) && p.size==640);
    voice_receipt(&p);
    assert(voice_next(&p) && !p.data);
    voice_receipt(&p);
    assert(!voice_recording() && !voice_next(&p));
    start();
    voice_edge(0,NULL,false,1310);
    assert(voice_recording());
    for (unsigned i=0;i<501;i++) voice_frame(samples);
    assert(!voice_recording());
    for (unsigned i=0;i<50;i++)
    {
        assert(voice_next(&p) && p.index==i && p.size==6400);
        voice_receipt(&p);
    }
    assert(voice_next(&p) && !p.data && p.partial && p.index==50);
    voice_receipt(&p);
    start();
    for (unsigned i=0;i<9000;i++)
    {
        samples[0]=(int16_t)i;
        voice_frame(samples);
        if (i%10==9)
        {
            assert(voice_next(&p) && p.index==i/10 && p.size==6400);
            assert(*(const int16_t *)p.data==(int16_t)(i-9));
            voice_receipt(&p);
        }
    }
    assert(!voice_recording() && voice_next(&p) && p.index==900 && !p.data);
    voice_receipt(&p);
    assert(!voice_next(&p));
}
