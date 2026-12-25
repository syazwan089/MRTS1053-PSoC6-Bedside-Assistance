using System.Net.Http.Json;
using System.Text.Json;
using Xunit;
namespace BedsideAssistance.Tests;

public class ExplanationTests
{
    [Theory]
    [InlineData("F3 F1 F2",true)]
    [InlineData("F2 F1 F4 F3",false)]
    [InlineData("F2 F1",false)]
    [InlineData("F1 F3",false)]
    [InlineData("F1 F2 F5",false)]
    [InlineData("F1 F2 F3 F3",false)]
    public void Summary_accepts_only_complete_ledger_fact_sets(string selection,bool valid)
    {
        Assert.Equal(valid,IncidentApi.ValidSelection(selection.Split(' '),["F1","F2","F3"]));
    }

    [Theory]
    [InlineData(0,false,false)]
    [InlineData(0,true,false)]
    [InlineData(0,false,true)]
    [InlineData(0,true,true)]
    [InlineData(48000,false,false)]
    [InlineData(48000,true,false)]
    [InlineData(48000,false,true)]
    [InlineData(48000,true,true)]
    [InlineData(8500,false,false)]
    [InlineData(8500,true,false)]
    [InlineData(8500,false,true)]
    [InlineData(8500,true,true)]
    public async Task Local_facts_follow_committed_clocks_and_do_not_modify_incident(int wait,bool visit,bool ack)
    {
        using var db=new TestApiDatabase();
        using var app=db.StartApi();
        using var client=app.CreateClient();
        const string id="P6-01/demo/1", path="/api/v1/incidents/"+id;
        async Task Send(string type,string suffix,int at) =>
            (await client.PostAsJsonAsync("/api/v1/events",new {deviceId="P6-01",bootId="demo",callId=id,
                eventId=id+"/"+suffix,type,eventUptimeMs=at,sendAttemptUptimeMs=at+wait,
                wifiAtTrigger=wait>0?"DISCONNECTED":"CONNECTED"})).EnsureSuccessStatusCode();
        await Send("CALL_CREATED","created",2000);
        if (visit) await Send("ATTENDANCE_RECORDED","attendance",24000);
        if (ack) (await client.PostAsync(path+"/acknowledgments",null)).EnsureSuccessStatusCode();
        var before=await client.GetStringAsync(path);
        var response=await client.PostAsync(path+"/explanation",null);
        var result=await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(visit?"ATTENDED":ack?"ACKNOWLEDGED":"OPEN",result.GetProperty("summaryCategory").GetString());
        var facts=result.GetProperty("facts");
        Assert.EndsWith($"{wait} ms",facts[2].GetProperty("text").GetString());
        Assert.EndsWith(visit?"22000 ms":"unknown",facts[8].GetProperty("text").GetString());
        Assert.Equal(!ack,facts[5].GetProperty("unknown").GetBoolean());
        Assert.Equal(before,await client.GetStringAsync(path));
    }
}
