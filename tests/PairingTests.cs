using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Xunit;

namespace BedsideAssistance.Tests;

public class PairingTests
{
    [Fact]
    public async Task Setup_checks_require_explicit_action_and_board_form()
    {
        Assert.False(PairingApi.IsBoardPage("<title>Wireless router</title>"));
        Assert.False(PairingApi.IsBoardPage("<title>Bedside setup</title>"));
        Assert.True(PairingApi.IsBoardPage("<title>Bedside setup</title><form method=post action=/join autocomplete=off><input name=host required>"));
        using var db=new TestApiDatabase();
        using var app=db.StartApi();
        using var client=app.CreateClient();
        Assert.Equal(HttpStatusCode.BadRequest,(await client.PostAsync("/api/v1/setup/hotspot",null)).StatusCode);
    }

    [Fact]
    public async Task Beds_require_distinct_live_hardware_and_current_boot()
    {
        using var db=new TestApiDatabase();
        using var app=db.StartApi();
        using var client=app.CreateClient();
        const string url="/api/v1/setup",a="P6-0123456789ABCDEF",b="P6-ABCD123456789012";
        async Task Sample(string deviceId) =>
            (await client.PostAsJsonAsync("/api/v1/telemetry",new {deviceId,bootId="live",deviceUptimeMs=1000,
                temperatureC=24,soundRms=24,soundThresholdRms=40,state="NORMAL",ledMode="OFF",wifiConnected=true})).EnsureSuccessStatusCode();
        async Task<HttpStatusCode> Assign(string deviceId,int bed,string bootId="live") =>
            (await client.PostAsJsonAsync(url,new {deviceId,bootId,bed})).StatusCode;
        Assert.Equal(HttpStatusCode.Conflict,await Assign(a,1));
        await Sample(a);
        await Sample(b);
        Assert.Equal(HttpStatusCode.Conflict,await Assign(a,1,"old"));
        Assert.Equal(HttpStatusCode.BadRequest,await Assign(a,0));
        Assert.Equal(HttpStatusCode.OK,await Assign(a,1));
        Assert.Equal(HttpStatusCode.Conflict,await Assign(b,1));
        Assert.Equal(HttpStatusCode.OK,await Assign(b,2));
        var beds=(await client.GetFromJsonAsync<JsonElement>(url)).GetProperty("beds");
        Assert.Equal(1,beds.GetProperty(a).GetInt32());
        Assert.Equal(2,beds.GetProperty(b).GetInt32());

        async Task<JsonElement> Setup()=>await client.GetFromJsonAsync<JsonElement>(url);
        var version=(await Setup()).GetProperty("versions").GetProperty(a).GetGuid();
        async Task<HttpStatusCode> Remove(string id,int number)=>
            (await client.PostAsJsonAsync(url+"/disconnect",new {deviceId=id,bed=number,version})).StatusCode;
        Assert.Equal(HttpStatusCode.BadRequest,await Remove(a,1));
        client.DefaultRequestHeaders.Add("X-Bedside-Setup","disconnect");
        Assert.Equal(HttpStatusCode.Conflict,await Remove(a,2));
        Assert.Equal(HttpStatusCode.Conflict,await Remove(b,2));
        var experiment=await client.PostAsJsonAsync("/api/v1/devices/"+a+"/experiments",new {name="test"});
        var run=(await experiment.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetGuid();
        Assert.Equal(HttpStatusCode.Conflict,await Remove(a,1));
        (await client.PostAsync($"/api/v1/devices/{a}/experiments/{run}/stop",null)).EnsureSuccessStatusCode();
        async Task Send(string type,string suffix,long uptime) =>
            (await client.PostAsJsonAsync("/api/v1/events",new {deviceId=a,bootId="live",callId=a+"/live/1",
                eventId=a+"/live/1/"+suffix,type,eventUptimeMs=uptime,sendAttemptUptimeMs=uptime,
                wifiAtTrigger="CONNECTED"})).EnsureSuccessStatusCode();
        await Send("CALL_CREATED","created",100);
        Assert.Equal(HttpStatusCode.Conflict,await Remove(a,1));
        await Send("ATTENDANCE_RECORDED","attendance",800);
        Assert.Equal(HttpStatusCode.OK,await Remove(a,1));
        await Sample(a);
        var removed=await Setup();
        Assert.False(removed.GetProperty("beds").TryGetProperty(a,out _));
        Assert.Equal(a,removed.GetProperty("disconnected")[0].GetString());
        Assert.Equal(2,removed.GetProperty("beds").GetProperty(b).GetInt32());
        Assert.Single((await client.GetFromJsonAsync<JsonElement[]>("/api/v1/devices/"+a+"/incidents"))!);
        Assert.Equal(HttpStatusCode.OK,await Assign(b,1));
        Assert.Equal(HttpStatusCode.OK,await Assign(b,2));
        Assert.Equal(HttpStatusCode.OK,await Assign(a,1));
        Assert.Equal(0,(await Setup()).GetProperty("disconnected").GetArrayLength());
        Assert.Equal(HttpStatusCode.Conflict,await Remove(a,1));
    }
}
