using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

namespace BedsideAssistance.Tests;

public class WorkspaceTests
{
    private sealed class Stub:HttpMessageHandler
    {
        public string Body="";
        public string Pick="F1";
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage req,CancellationToken ct)
        {
            Body=await req.Content!.ReadAsStringAsync(ct);
            var content=JsonSerializer.Serialize(new {
                summaryCategory="ASK", orderedFactIds=new[]{Pick},
                unknownFactIds=Array.Empty<string>(),possibleCauseFactIds=Array.Empty<string>()
            });
            return new(HttpStatusCode.OK){Content=JsonContent.Create(new {
                choices=new[]{new {finish_reason="stop",message=new {content}}}
            })};
        }
    }
    [Fact]
    public async Task Workspace_scopes_clocks_and_sends_only_selected_unchanged_context()
    {
        using var db=new TestApiDatabase();
        var stub=new Stub();
        using var http=new HttpClient(stub);
        var config=new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string,string?> {
            ["AI_ENDPOINT"]="https://api.openai.com/v1/chat/completions",["AI_MODEL"]="gpt-6-luna",["AI_KEY"]="test-only"
        }).Build();
        using var factory=db.StartApi();
        using var app=factory.WithWebHostBuilder(b=>b.ConfigureServices(s=>s.AddSingleton(new CloudAi(config,http))));
        using var client=app.CreateClient();
        const string path="/api/v1/intelligence?hours=8";
        async Task Send(string device,int n,string type,string suffix,int at)
        {
            var id=device+"/demo/"+n;
            (await client.PostAsJsonAsync("/api/v1/events",new {deviceId=device,bootId="demo",callId=id,
                eventId=id+"/"+suffix,type,eventUptimeMs=at,sendAttemptUptimeMs=at+1500,
                wifiAtTrigger="CONNECTED"})).EnsureSuccessStatusCode();
        }
        await Send("P6-01",1,"CALL_CREATED","created",10);
        await Send("P6-01",1,"ATTENDANCE_RECORDED","attendance",3010);
        await Send("P6-01",2,"CALL_CREATED","created",4000);
        await Send("P6-02",1,"CALL_CREATED","created",100);
        await using var conn=new Npgsql.NpgsqlConnection(db.ConnectionString);
        await conn.OpenAsync();
        await using var seed=new Npgsql.NpgsqlCommand("""
            INSERT INTO voice_notes(clip,call_id,state,transcript,original_text)
            VALUES(gen_random_uuid(),'P6-01/demo/1','approved','chosen-text','private-original'),
                  (gen_random_uuid(),'P6-01/demo/2','review','private-draft','private-original');
            INSERT INTO care_items(id,device_id,body,due)
            VALUES(gen_random_uuid(),'P6-01','private-note',null),(gen_random_uuid(),'P6-02','private-reminder',now());
            """,conn);
        await seed.ExecuteNonQueryAsync();
        var snapshot=await client.GetFromJsonAsync<JsonElement>(path);
        Assert.Equal(3,snapshot.GetProperty("total").GetInt32());
        Assert.Equal(3,snapshot.GetProperty("median").GetDouble());
        Assert.Equal(2,snapshot.GetProperty("open").GetInt32());
        Assert.Contains("Repeated calls",snapshot.ToString());
        Assert.DoesNotContain("private-",snapshot.ToString());
        var bed=await client.GetFromJsonAsync<JsonElement>(path+"&device=P6-02");
        Assert.Equal(1,bed.GetProperty("total").GetInt32());
        var items=await client.GetFromJsonAsync<JsonElement[]>(path+"&preview=true");
        Assert.Equal(3,items!.Length);
        var text=items.Single(i=>i.GetProperty("text").GetString()=="chosen-text");
        var ask=new {mode="ask",question="Which calls?",include=new[]{text}};
        (await client.PostAsJsonAsync(path,ask)).EnsureSuccessStatusCode();
        Assert.Empty(stub.Body);
        client.DefaultRequestHeaders.Add("X-Bedside-AI","generate");
        Assert.Equal(HttpStatusCode.Conflict,(await client.PostAsJsonAsync(path+"&device=P6-02",ask)).StatusCode);
        Assert.Empty(stub.Body);
        var result=await (await client.PostAsJsonAsync(path,ask)).Content.ReadAsStringAsync();
        Assert.Contains("Verified selections",result);
        Assert.Contains("chosen-text",stub.Body);
        Assert.DoesNotContain("private-",stub.Body);
        Assert.DoesNotContain("P6-01",stub.Body);
        stub.Pick="F999";
        var invalid=await (await client.PostAsJsonAsync(path,new {mode="ask",question="Which calls?"})).Content.ReadAsStringAsync();
        Assert.Contains("Local summary",invalid);
        Assert.DoesNotContain("chosen-text",stub.Body);
        await using var expire=new Npgsql.NpgsqlCommand("UPDATE voice_notes SET expires=now()",conn);
        await expire.ExecuteNonQueryAsync();
        Assert.Equal(HttpStatusCode.Conflict,(await client.PostAsJsonAsync(path,ask)).StatusCode);
    }
}
