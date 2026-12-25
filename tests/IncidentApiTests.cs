using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Xunit;

namespace BedsideAssistance.Tests;

public sealed class IncidentApiTests : IDisposable
{
    private readonly TestApiDatabase db = new();
    private const string Events = "/api/v1/events";
    private const string Poll = "/api/v1/commands?deviceId=P6-01";
    private const string Result = "/api/v1/command-results";
    private const string Id = "P6-01/b8a23f40/7";
    private const string Detail = "/api/v1/incidents/"+Id;
    private const string Ack = Detail+"/acknowledgments";
    private const string List = "/api/v1/devices/P6-01/incidents";
    private sealed record Input(string EventId, string Type, long EventUptimeMs,
        long SendAttemptUptimeMs=50000, string CallId=Id, string DeviceId="P6-01",
        string BootId="b8a23f40", string WifiAtTrigger="DISCONNECTED");
    private static readonly Input Start = new(Id+"/created","CALL_CREATED",2000);
    private static readonly Input Visit = new(Id+"/attendance","ATTENDANCE_RECORDED",22000,50150);

    [Fact]
    public async Task Lost_response_retries_preserve_first_attempt_and_one_incident()
    {
        using var app = db.StartApi();
        using var client = app.CreateClient();
        var first = await client.PostAsJsonAsync(Events,Start);
        first.EnsureSuccessStatusCode();
        var receipt = await first.Content.ReadAsStringAsync();
        Assert.StartsWith($"{{\"eventId\":\"{Id}/created\",\"firstServerReceiptAt\":\"",receipt);
        await Task.WhenAll(Enumerable.Range(0,8).Select(async i =>
        {
            var retry = await client.PostAsJsonAsync(Events,Start with {SendAttemptUptimeMs=60000+i});
            Assert.Equal(receipt,await retry.Content.ReadAsStringAsync());
        }));
        Assert.Equal(HttpStatusCode.Conflict,(await client.PostAsJsonAsync(Events,Start with {EventUptimeMs=3})).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest,(await client.PostAsJsonAsync(Events,Start with {BootId="other"})).StatusCode);
        var incident = Assert.Single((await client.GetFromJsonAsync<JsonElement[]>(List))!);
        Assert.Equal(48000,incident.GetProperty("waitBeforeUploadMs").GetInt64());
        Assert.Equal(1,incident.GetProperty("events").GetArrayLength());
        Assert.Equal(await client.GetStringAsync(Detail),await client.GetStringAsync("/api/v1/incidents/"+Uri.EscapeDataString(Id)));
    }

    [Fact]
    public async Task Concurrent_acknowledgments_queue_one_command_and_wait_for_exact_result()
    {
        using var app = db.StartApi();
        using var client = app.CreateClient();
        (await client.PostAsJsonAsync(Events,Start)).EnsureSuccessStatusCode();
        (await client.PostAsJsonAsync("/api/v1/devices/P6-01/threshold",
            new {commandId=Guid.NewGuid(),soundThresholdRms=66})).EnsureSuccessStatusCode();
        var clicks = await Task.WhenAll(Enumerable.Range(0,6).Select(_=> client.PostAsync(Ack,null)));
        foreach (var c in clicks) c.EnsureSuccessStatusCode();
        var pending = await client.GetFromJsonAsync<JsonElement>(Detail);
        Assert.Equal(JsonValueKind.Null,pending.GetProperty("result").ValueKind);
        var threshold = await client.GetFromJsonAsync<JsonElement>(Poll);
        Assert.Equal("SET_THRESHOLD",threshold.GetProperty("type").GetString());
        (await client.PostAsJsonAsync(Result,new {commandId=threshold.GetProperty("commandId").GetGuid(),
            deviceId="P6-01",status="applied",appliedThresholdRms=66})).EnsureSuccessStatusCode();
        var commandId = pending.GetProperty("commandId").GetGuid();
        var wire = $"{{\"commandId\":\"{commandId}\",\"type\":\"ACKNOWLEDGE_CALL\",\"callId\":\"{Id}\"}}";
        Assert.Equal(wire,await client.GetStringAsync(Poll));
        var result = new {commandId,deviceId="P6-01",callId=Id,status="applied"};
        Assert.Equal(HttpStatusCode.Conflict,(await client.PostAsJsonAsync(Result,result with {callId="other"})).StatusCode);
        Assert.Equal(wire,await client.GetStringAsync(Poll));
        (await client.PostAsJsonAsync(Result,result)).EnsureSuccessStatusCode();
        var confirmed = await client.GetStringAsync(Detail);
        Assert.Contains("\"result\":\"applied\"",confirmed);
        (await client.PostAsJsonAsync(Result,result)).EnsureSuccessStatusCode();
        Assert.Equal(confirmed,await client.GetStringAsync(Detail));
        Assert.Equal(HttpStatusCode.NoContent,(await client.GetAsync(Poll)).StatusCode);
    }

    [Fact]
    public async Task Attendance_is_terminal_even_for_late_clicks_or_late_command_results()
    {
        using var app = db.StartApi();
        using var client = app.CreateClient();
        Assert.Equal(HttpStatusCode.Conflict,(await client.PostAsJsonAsync(Events,Visit)).StatusCode);
        (await client.PostAsJsonAsync(Events,Start)).EnsureSuccessStatusCode();
        (await client.PostAsJsonAsync(Events,new Input(Id+"/escalation","CALL_ESCALATED",12000))).EnsureSuccessStatusCode();
        (await client.PostAsJsonAsync(Events,Visit)).EnsureSuccessStatusCode();
        (await client.PostAsJsonAsync(Events,Start)).EnsureSuccessStatusCode();
        (await client.PostAsync(Ack,null)).EnsureSuccessStatusCode();
        var terminal = await client.GetFromJsonAsync<JsonElement>(Detail);
        Assert.True(terminal.GetProperty("attended").GetBoolean());
        Assert.Equal(20000,terminal.GetProperty("callToAttendanceMs").GetInt64());
        Assert.Equal(3,terminal.GetProperty("events").GetArrayLength());
        Assert.Equal(HttpStatusCode.NoContent,(await client.GetAsync(Poll)).StatusCode);
        const string next = "P6-01/b8a23f40/8";
        (await client.PostAsJsonAsync(Events,Start with {CallId=next,EventId=next+"/created"})).EnsureSuccessStatusCode();
        (await client.PostAsync("/api/v1/incidents/"+next+"/acknowledgments",null)).EnsureSuccessStatusCode();
        (await client.PostAsJsonAsync(Events,Visit with {CallId=next,EventId=next+"/attendance"})).EnsureSuccessStatusCode();
        var cmd = await client.GetFromJsonAsync<JsonElement>(Poll);
        (await client.PostAsJsonAsync(Result,new { commandId=cmd.GetProperty("commandId").GetGuid(),
            deviceId="P6-01",callId=next,status="already_attended" })).EnsureSuccessStatusCode();
        var late = await client.GetFromJsonAsync<JsonElement>("/api/v1/incidents/"+next);
        Assert.True(late.GetProperty("attended").GetBoolean());
        Assert.Equal("already_attended",late.GetProperty("result").GetString());
    }

    public void Dispose() => db.Dispose();
}
