using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Xunit;
namespace BedsideAssistance.Tests;

public class CloudAiTests
{
    private sealed class Stub(string scenario) : HttpMessageHandler
    {
        public int Requests;
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request,CancellationToken ct)
        {
            Requests++;
            Assert.Equal("api.openai.com",request.RequestUri!.Host);
            Assert.Equal("Bearer test-only",request.Headers.Authorization!.ToString());
            var body=await request.Content!.ReadAsStringAsync(ct);
            Assert.DoesNotContain("P6-01",body);
            Assert.DoesNotContain("test-only",body);
            Assert.DoesNotContain("private-transcript",body);
            Assert.DoesNotContain("private-original",body);
            using var doc=JsonDocument.Parse(body);
            Assert.False(doc.RootElement.GetProperty("store").GetBoolean());
            Assert.Equal("gpt-6-luna",doc.RootElement.GetProperty("model").GetString());
            Assert.True(doc.RootElement.GetProperty("response_format").GetProperty("json_schema").GetProperty("strict").GetBoolean());
            if(scenario=="quota") return new(HttpStatusCode.TooManyRequests);
            var content=JsonSerializer.Serialize(new {
                summaryCategory="OPEN", orderedFactIds=new[]{"F3","F1","F2","F4","F5","F6","F7","F8",scenario=="invalid"?"F99":"F9"},
                unknownFactIds=new[]{"F6","F7","F8","F9"},possibleCauseFactIds=Array.Empty<string>()
            });
            return new(HttpStatusCode.OK) {Content=JsonContent.Create(new {
                choices=new[]{new {finish_reason="stop",message=new {content}}}
            })};
        }
    }

    [Theory]
    [InlineData("valid","AI summary")]
    [InlineData("invalid","Local summary")]
    [InlineData("quota","Local summary")]
    public async Task Key_reload_and_provider_validation(string scenario,string status)
    {
        var file=Path.GetTempFileName();
        try
        {
            using var database=new TestApiDatabase();
            var config=new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string,string?> {
                ["AI_ENDPOINT"]="https://api.openai.com/v1/chat/completions", ["AI_MODEL"]="gpt-6-luna",["OPENAI_ENV_FILE"]=file
            }).Build();
            var stub=new Stub(scenario);
            using var http=new HttpClient(stub);
            using var factory=database.StartApi();
            using var app=factory.WithWebHostBuilder(b=>b.ConfigureServices(services=>
                services.AddSingleton(new CloudAi(config,http))));
            using var client=app.CreateClient();
            const string id="P6-01/demo/1", path="/api/v1/incidents/"+id+"/explanation?focus=delivery&includeNote=true";
            (await client.PostAsJsonAsync("/api/v1/events",new {deviceId="P6-01",bootId="demo",callId=id,
                eventId=id+"/created",type="CALL_CREATED",eventUptimeMs=20,sendAttemptUptimeMs=25,
                wifiAtTrigger="CONNECTED"})).EnsureSuccessStatusCode();
            await using var conn=new Npgsql.NpgsqlConnection(database.ConnectionString);
            await conn.OpenAsync();
            await using var seed=new Npgsql.NpgsqlCommand("""
                INSERT INTO voice_notes(clip,call_id,state,transcript,original_text)
                VALUES(gen_random_uuid(),'P6-01/demo/1','approved','private-transcript','private-original')
                """,conn);
            await seed.ExecuteNonQueryAsync();
            client.DefaultRequestHeaders.Add("X-Bedside-AI","generate");
            (await client.PostAsync(path,null)).EnsureSuccessStatusCode();
            Assert.Equal(0,stub.Requests);
            File.WriteAllText(file,"OPENAI_API_KEY=test-only\n");
            var result=await (await client.PostAsync(path,null)).Content.ReadAsStringAsync();
            Assert.Equal(1,stub.Requests);
            Assert.DoesNotContain("test-only",result);
            Assert.DoesNotContain("private-transcript",result);
            using var parsed=JsonDocument.Parse(result);
            Assert.StartsWith(status,parsed.RootElement.GetProperty("status").GetString());
            Assert.Equal(scenario=="valid"?"F3":"F1",parsed.RootElement.GetProperty("facts")[0].GetProperty("id").GetString());
            client.DefaultRequestHeaders.Clear();
            (await client.PostAsync(path,null)).EnsureSuccessStatusCode();
            Assert.Equal(1,stub.Requests);
        }
        finally {File.Delete(file);}
    }
}
