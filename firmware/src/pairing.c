#include "pairing.h"
#include <string.h>
#include <stdio.h>

static int hex_digit(char ch)
{
    if (ch>='0' && ch<='9') return ch-'0';
    if (ch>='A' && ch<='F') return ch-'A'+10;
    if (ch>='a' && ch<='f') return ch-'a'+10;
    return -1;
}

static bool field(const char **source,const char *key,char *out,size_t capacity)
{
    const char *s=*source;
    if (strncmp(s,key,strlen(key))) return false;
    s+=strlen(key);
    size_t used=0;
    while (*s && *s!='&')
    {
        unsigned char ch=(unsigned char)*s++;
        if (ch=='+') ch=' ';
        else if (ch=='%')
        {
            if (!s[0] || !s[1] || hex_digit(s[0])<0 || hex_digit(s[1])<0) return false;
            ch=(unsigned char)(hex_digit(s[0])*16+hex_digit(s[1]));
            s+=2;
        }
        if (ch<32 || ch==127 || used+1>=capacity) return false;
        out[used++]=(char)ch;
    }
    out[used]=0;
    *source=s;
    return used>0;
}

bool parse_profile(const char *form,wifi_profile_t *profile)
{
    memset(profile,0,sizeof(*profile));
    if (!field(&form,"ssid=",profile->ssid,sizeof profile->ssid) ||
        !field(&form,"&pass=",profile->pass,sizeof profile->pass) ||
        !field(&form,"&host=",profile->host,sizeof profile->host) ||
        strlen(profile->pass)<8) return false;
    profile->remember=!strcmp(form,"&remember=yes");
    if (*form && !profile->remember) return false;
    unsigned octet[4]={0};
    const char *s=profile->host;
    for (int i=0;i<4;i++)
    {
        if (i && *s++!='.') return false;
        const char *start=s;
        while (*s>='0' && *s<='9')
        {
            if (s-start>=3 || (s!=start && *start=='0')) return false;
            octet[i]=octet[i]*10u+(unsigned)(*s++-'0');
        }
        if (s==start || octet[i]>255u) return false;
    }
    return !*s && (octet[0]==10 || (octet[0]==192 && octet[1]==168) ||
        (octet[0]==172 && octet[1]>=16 && octet[1]<=31));
}

/* One long marker, eight short pulse groups, then a dark pause. */
bool pin_light(const char code[9],uint32_t elapsed)
{
    uint32_t phase=elapsed%36000u;
    if (phase<3000u) return phase<1600u;
    phase-=3000u;
    unsigned digit=phase/3800u;
    if (digit>=8u) return false;
    uint32_t within=phase%3800u;
    return within<(uint32_t)(code[digit]-'0')*350u && within%350u<175u;
}
