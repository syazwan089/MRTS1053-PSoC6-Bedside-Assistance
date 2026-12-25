#ifdef BEDSIDE_WIFI
#include "pairing.h"
#include "network.h"
#include "cybsp.h"
#include "cyhal.h"
#include "cy_wcm.h"
#include "cy_flash.h"
#include "lwip/sockets.h"
#include "lwip/inet.h"
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <strings.h>
#include <string.h>

static bool requested;
static char code[9];
static bool enrolled;
static uint32_t began;
static atomic_bool pairing;
static const char form[]=
    "<!doctype html><meta name=viewport content='width=device-width,initial-scale=1'>"
    "<title>Bedside setup</title><style>body{font:17px system-ui;background:#f1f4fb;max-width:25rem;"
    "margin:6vh auto;padding:1rem}input,button{display:block;border:0;border-radius:14px;font:inherit;"
    "padding:14px;margin:6px 0 18px;width:100%;box-sizing:border-box}button{background:#076cf0;color:white}"
    "input[type=checkbox]{display:inline;width:auto}</style><h2>Connect this board</h2>"
    "<form method=post action=/join autocomplete=off>"
    "<label>2.4 GHz Wi-Fi name<input name=ssid required maxlength=32></label>"
    "<label>WPA2 password<input type=password name=pass required minlength=8 maxlength=63></label>"
    "<label>Dashboard IPv4 address<input name=host required maxlength=15 placeholder='192.168.x.x'></label>"
    "<label><input type=checkbox name=remember value=yes> Remember on this board</label>"
    "<p>Lab only. Remembering stores the Wi-Fi password in unencrypted board data flash. "
    "Leave unchecked to clear saved settings and use this connection until reset.</p>"
    "<button>Connect</button></form>";

_Static_assert(sizeof form<1750u,"Setup page must fit the bounded response");

static void wipe(void *ptr,size_t length)
{
    volatile uint8_t *bytes=ptr;
    while (length--) *bytes++=0;
}

/* Reserved user configuration row in the BSP's separate em_eeprom bank.
 * No provisioning data is embedded in the application image. */
typedef union {
    uint32_t words[CY_FLASH_SIZEOF_ROW/4];
    struct { uint32_t magic,check; wifi_profile_t profile; } record;
} row_t;
_Static_assert(sizeof(row_t)==CY_FLASH_SIZEOF_ROW,"Wi-Fi profile must fit one flash row");

static uint32_t checksum(const void *profile,size_t length)
{
    const unsigned char *p=(const unsigned char *)profile;
    uint32_t crc=0xffffffffu;
    for (size_t i=0;i<length;i++)
    {
        crc^=p[i];
        for (int b=0;b<8;b++) crc=(crc>>1)^((crc&1u)?0xedb88320u:0u);
    }
    return ~crc;
}

/* A second, separate data row is provisioned only via a physical USB cable.
 * Never transmit its contents back over UART, telemetry or the setup portal. */
#define PAIRING_ROW (CY_EM_EEPROM_BASE + CY_FLASH_SIZEOF_ROW)
typedef union {
    uint32_t words[CY_FLASH_SIZEOF_ROW/4];
    struct { uint32_t magic,check; uint8_t key[32]; } record;
} key_row_t;

static bool load_key(uint8_t *out)
{
    key_row_t row;
    memcpy(&row,(const void *)PAIRING_ROW,sizeof row);
    bool valid=row.record.magic==0x42444b31u &&
        row.record.check==checksum(row.record.key,sizeof row.record.key);
    if (valid && out) memcpy(out,row.record.key,sizeof row.record.key);
    wipe(&row,sizeof row);
    return valid;
}

bool pairing_enroll(const uint8_t *key)
{
    key_row_t row={0};
    for (unsigned i=0;i<32;i++)
        if (!((key[i]>='0' && key[i]<='9') || (key[i]>='a' && key[i]<='f'))) return false;
    row.record.magic=0x42444b31u;
    memcpy(row.record.key,key,32);
    row.record.check=checksum(key,32);
    bool ok=Cy_Flash_WriteRow(PAIRING_ROW,row.words)==CY_FLASH_DRV_SUCCESS;
    wipe(&row,sizeof row);
    return ok && load_key(NULL);
}

static bool save_profile(const wifi_profile_t *profile)
{
    row_t row={0};
    if (profile->remember)
    {
        row.record.magic=0x42445337u;
        row.record.profile=*profile;
        row.record.check=checksum(profile,sizeof *profile);
    }
    bool ok=Cy_Flash_WriteRow(CY_EM_EEPROM_BASE,row.words)==CY_FLASH_DRV_SUCCESS;
    wipe(&row,sizeof row);
    return ok;
}

void pairing_init(void)
{
    /* The Arm nano C library has no long-long printf conversion. */
    const uint64_t chip=Cy_SysLib_GetUniqueId();
    snprintf(bedside_id,sizeof bedside_id,"P6-%08" PRIX32 "%08" PRIX32,
             (uint32_t)(chip>>32),(uint32_t)chip);
    /* SW2 shares the WLAN wake pin. Sample and release it before WCM starts. */
    if (cyhal_gpio_init(CYBSP_SW2,CYHAL_GPIO_DIR_INPUT,CYHAL_GPIO_DRIVE_PULLUP,true)==CY_RSLT_SUCCESS)
    {
        Cy_SysLib_DelayUs(100u);
        requested=cyhal_gpio_read(CYBSP_SW2)==CYBSP_BTN_PRESSED;
        cyhal_gpio_free(CYBSP_SW2);
    }
}

bool pairing_active(void) { return pairing; }

bool pairing_light(uint32_t now,bool *light)
{
    if (!pairing) return false;
    *light=enrolled ? ((now-began)%2000u<120u) : pin_light(code,now-began);
    return true;
}

static bool serve(int client,wifi_profile_t *profile)
{
    static char buffer[2048];
    size_t used=0;
    bool accepted=false;
    const char *reply=form;
    uint32_t start=xTaskGetTickCount();
    if (lwip_fcntl(client,F_SETFL,O_NONBLOCK)<0) return false;
    while (used<sizeof(buffer)-1 && xTaskGetTickCount()-start<3000u)
    {
        int n=lwip_recv(client,buffer+used,sizeof(buffer)-1-used,0);
        if (!n) break;
        if (n<0) { vTaskDelay(pdMS_TO_TICKS(20)); continue; }
        used+=(unsigned)n;
        buffer[used]=0;
        char *body=strstr(buffer,"\r\n\r\n");
        if (!body) continue;
        if (strncmp(buffer,"POST /join HTTP/1.",18)) break;
        reply="Invalid setup. Check the Wi-Fi name, password and private IPv4 address. <a href=/>Retry</a>";
        char *p=strstr(buffer,"\r\n")+2;
        unsigned length=0;
        bool valid_host=false;
        while (p<body)
        {
            char *end=strstr(p,"\r\n");
            if (!strncasecmp(p,"Content-Length: ",16)) length=(unsigned)strtoul(p+16,NULL,10);
            if (!strncasecmp(p,"Host: 192.168.4.1\r\n",19)) valid_host=true;
            p=end+2;
        }
        body+=4;
        if (!valid_host || !length || length>400) break;
        if (used-(size_t)(body-buffer)<length) continue;
        body[length]=0;
        if (!parse_profile(body,profile)) break;
        accepted=save_profile(profile);
        reply=accepted ? "Settings accepted. Return to the lab network and verify this board in Bedside." :
            "Could not write board settings. <a href=/>Retry</a>";
        break;
    }
    wipe(buffer,sizeof buffer);
    int length=snprintf(buffer,sizeof buffer,
        "HTTP/1.0 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\n"
        "Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'\r\n"
        "Content-Length: %u\r\nConnection: close\r\n\r\n%s",(unsigned)strlen(reply),reply);
    if (length>0 && (size_t)length<sizeof buffer)
    {
        for (int offset=0;offset<length;)
        {
            int sent=lwip_send(client,buffer+offset,length-offset,0);
            if (sent<=0) break;
            offset+=sent;
        }
    }
    return accepted;
}

static bool hotspot(wifi_profile_t *profile)
{
    cy_wcm_ap_config_t ap={0};
    snprintf((char *)ap.ap_credentials.SSID,sizeof ap.ap_credentials.SSID,"Bedside-%s",bedside_id+3);
    enrolled=load_key(ap.ap_credentials.password);
    if (!enrolled)
    {
        cyhal_trng_t trng;
        if (cyhal_trng_init(&trng)!=CY_RSLT_SUCCESS) return false;
        for (int i=0;i<8;i++) code[i]=(char)('1'+(cyhal_trng_generate(&trng)&7u));
        cyhal_trng_free(&trng);
        memcpy(ap.ap_credentials.password,code,sizeof code);
    }
    ap.ap_credentials.security=CY_WCM_SECURITY_WPA2_AES_PSK;
    ap.band=CY_WCM_WIFI_BAND_2_4GHZ;
    ap.channel=6;
    cy_rslt_t result=cy_wcm_set_ap_ip_setting(&ap.ip_settings,"192.168.4.1","255.255.255.0","192.168.4.1",CY_WCM_IP_VER_V4);
    if (result==CY_RSLT_SUCCESS) result=cy_wcm_start_ap(&ap);
    wipe(&ap,sizeof ap);
    if (result!=CY_RSLT_SUCCESS) { wipe(code,sizeof code); return false; }
    struct sockaddr_in addr={.sin_family=AF_INET,.sin_port=htons(80)};
    addr.sin_addr.s_addr=inet_addr("192.168.4.1");
    int fd=lwip_socket(AF_INET,SOCK_STREAM,0);
    bool accepted=false;
    if (fd>=0 && !lwip_bind(fd,(struct sockaddr *)&addr,sizeof addr) &&
        !lwip_listen(fd,1) && !lwip_fcntl(fd,F_SETFL,O_NONBLOCK))
    {
        began=xTaskGetTickCount();
        pairing=true;
        while (!accepted && xTaskGetTickCount()-began<300000u)
        {
            int client=lwip_accept(fd,NULL,NULL);
            if (client>=0)
            {
                accepted=serve(client,profile);
                lwip_close(client);
            }
            vTaskDelay(pdMS_TO_TICKS(50));
        }
        pairing=false;
    }
    if (fd>=0) lwip_close(fd);
    wipe(code,sizeof code);
    if (accepted) vTaskDelay(pdMS_TO_TICKS(750));
    cy_wcm_stop_ap();
    return accepted;
}

bool pairing_load(wifi_profile_t *profile)
{
    row_t row;
    memcpy(&row,(const void *)CY_EM_EEPROM_BASE,sizeof row);
    bool valid=row.record.magic==0x42445337u && row.record.check==checksum(&row.record.profile,sizeof row.record.profile)
        && row.record.profile.host[15]==0 && row.record.profile.ssid[32]==0 && row.record.profile.pass[63]==0;
    if ((requested || (!valid && load_key(NULL))) && hotspot(profile))
    {
        wipe(&row,sizeof row);
        return true;
    }
    if (valid) *profile=row.record.profile;
    wipe(&row,sizeof row);
    return valid;
}
#else
typedef int bedside_portal_disabled_t;
#endif
