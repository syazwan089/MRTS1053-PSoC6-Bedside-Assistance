#include "pairing.h"
#include <assert.h>
#include <string.h>

int main(void)
{
    wifi_profile_t p;
    assert(parse_profile("ssid=lab+wi%2Dfi&pass=demo%2B%26%25%3F&host=192.168.100.61&remember=yes",&p));
    assert(p.remember && !strcmp(p.host,"192.168.100.61") && !strcmp(p.ssid,"lab wi-fi") && !strcmp(p.pass,"demo+&%?"));
    assert(parse_profile("ssid=1&pass=synthetic&host=10.0.0.1",&p) && !p.remember);
    assert(!parse_profile("ssid=lab&pass=short&host=10.0.0.1",&p));
    assert(!parse_profile("ssid=lab&pass=synthetic&host=10.0.00.1",&p));
    assert(!parse_profile("ssid=lab&pass=synthetic&host=172.32.0.1",&p));
    assert(!parse_profile("ssid=lab&pass=synthetic&host=192.168.0.256",&p));
    assert(!parse_profile("ssid=lab&pass=synthetic&host=192.168.0.1&extra=1",&p));
    assert(!parse_profile("ssid=lab&pass=synthetic%00&host=10.1.2.3",&p));
    assert(!parse_profile("ssid=%&pass=synthetic&host=10.1.2.3",&p));
    for (unsigned group=0;group<8;group++)
    {
        unsigned pulses=0;
        for (unsigned t=0;t<3800;t+=350)
            pulses+=pin_light("12345678",3000+group*3800+t);
        assert(pulses==group+1);
    }
    assert(pin_light("12345678",36000));
}
