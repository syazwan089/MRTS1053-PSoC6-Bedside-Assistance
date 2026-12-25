using System.Net;
using System.Net.Http.Json;
using Xunit;

namespace BedsideAssistance.Tests;

public sealed class SimulatorApiTests : IDisposable
{
    private const string Path = "/api/simulator/events";
    private readonly TestApiDatabase database = new();

    [Fact]
    public async Task Concurrent_calls_latch_one_record_and_retry_returns_original_receipt()
    {
        using var app = database.StartApi();
        using var client = app.CreateClient();
        var input = new Input(Guid.NewGuid(), Guid.NewGuid(), 4000, "call", BedId: "bed-12");
        var replies = await Task.WhenAll(client.PostAsJsonAsync(Path, input), client.PostAsJsonAsync(Path, input));
        Assert.All(replies, r => r.EnsureSuccessStatusCode());
        var receipt = await replies[0].Content.ReadAsStringAsync();
        Assert.Equal(receipt, await replies[1].Content.ReadAsStringAsync());
        Assert.Equal(HttpStatusCode.Conflict, (await client.PostAsJsonAsync(Path, input with { BedId = "bed-11" })).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await client.PostAsJsonAsync(Path, input with { EventId = Guid.NewGuid() })).StatusCode);
        var call = Assert.Single((await client.GetFromJsonAsync<Call[]>("/api/calls"))!);
        var record = Assert.Single((await client.GetFromJsonAsync<Record[]>(Path))!);
        Assert.Equal(call.Id, record.CallId);
        Assert.Equal(call.CreatedAt, record.ReceivedAt);
        Assert.Equal("BED-12", call.BedId);
        Assert.Equal(4000, record.UptimeMs);
        Assert.Equal(input.BootId, record.BootId);
    }

    [Fact]
    public async Task Attendance_is_terminal_even_when_acknowledgment_arrives_later()
    {
        using var app = database.StartApi();
        using var client = app.CreateClient();
        var start = new Input(Guid.NewGuid(), Guid.NewGuid(), 2500, "call", BedId: "A");
        var created = (await (await client.PostAsJsonAsync(Path, start)).Content.ReadFromJsonAsync<Record>())!;
        var end = new Input(Guid.NewGuid(), Guid.NewGuid(), 300, "attend", created.CallId);
        (await client.PostAsJsonAsync(Path, end)).EnsureSuccessStatusCode();
        (await client.PutAsync($"/api/calls/{created.CallId}/acknowledgement", null)).EnsureSuccessStatusCode();
        var late = end with { EventId = Guid.NewGuid(), Kind = "silence" };
        Assert.Equal(HttpStatusCode.Conflict, (await client.PostAsJsonAsync(Path, late)).StatusCode);
        var records = (await client.GetFromJsonAsync<Record[]>(Path))!;
        Assert.Equal(2, records.Length);
        Assert.Equal("attend", records[0].Kind);
        Assert.NotEqual(records[0].BootId, records[1].BootId);
        (await client.PostAsJsonAsync(Path, start with { EventId = Guid.NewGuid() })).EnsureSuccessStatusCode();
    }

    [Fact]
    public async Task Simulator_settings_validate_the_range_and_leave_board_history_untouched()
    {
        using var app = database.StartApi();
        using var client = app.CreateClient();
        var setting = new Input(Guid.NewGuid(), Guid.NewGuid(), 0, "threshold", Threshold: 201);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsJsonAsync(Path, setting)).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsJsonAsync(Path, setting with { Threshold = 19 })).StatusCode);
        (await client.PostAsJsonAsync(Path, setting with { Threshold = 60 })).EnsureSuccessStatusCode();
        Assert.Empty((await client.GetFromJsonAsync<Call[]>("/api/calls"))!);
        Assert.Contains("\"samples\":[]", await client.GetStringAsync("/api/v1/devices/P6-01/telemetry"));
    }

    [Fact]
    public async Task Ward_beds_can_call_together_but_cannot_close_each_others_calls()
    {
        using var app = database.StartApi();
        using var client = app.CreateClient();
        var boot = Guid.NewGuid();
        async Task<Record> Send(string bed, string kind, Guid? id = null, int? rms = null)
        {
            var reply = await client.PostAsJsonAsync(Path, new Input(Guid.NewGuid(),boot,100,kind,id,bed,rms));
            reply.EnsureSuccessStatusCode();
            return (await reply.Content.ReadFromJsonAsync<Record>())!;
        }
        var calls = await Task.WhenAll(Send("BED-02","call"), Send("BED-03","call"));
        Assert.NotEqual(calls[0].CallId,calls[1].CallId);
        var wrong = new Input(Guid.NewGuid(),boot,200,"attend",calls[0].CallId,"BED-03");
        Assert.Equal(HttpStatusCode.Conflict,(await client.PostAsJsonAsync(Path,wrong)).StatusCode);
        await Send("BED-02","attend",calls[0].CallId);
        await Send("BED-03","silence",calls[1].CallId);
        await Send("BED-02","threshold",rms:88);
        var events = await client.GetFromJsonAsync<Record[]>(Path);
        Assert.Equal("BED-02", events![0].BedId);
        Assert.Equal("BED-03", events[1].BedId);
        Assert.Empty((await client.GetFromJsonAsync<string[]>("/api/v1/devices"))!);
    }

    public void Dispose() => database.Dispose();
    private sealed record Input(Guid EventId, Guid BootId, long UptimeMs, string Kind, Guid? CallId = null,
        string? BedId = null, int? Threshold = null);
    private sealed record Record(Guid BootId, long UptimeMs, string Kind, Guid? CallId, DateTimeOffset ReceivedAt, string BedId);
    private sealed record Call(Guid Id, string BedId, DateTimeOffset CreatedAt);
}
