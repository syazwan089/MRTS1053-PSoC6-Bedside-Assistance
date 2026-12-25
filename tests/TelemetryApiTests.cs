using System.Net;
using System.Net.Http.Json;
using Npgsql;
using Xunit;

namespace BedsideAssistance.Tests;

public sealed class TelemetryApiTests : IDisposable
{
    private const string IngestUrl = "/api/v1/telemetry";
    private const string HistoryUrl = "/api/v1/devices/P6-01/telemetry";
    private readonly TestApiDatabase database = new();

    [Fact]
    public async Task Telemetry_updates_history_without_changing_a_call()
    {
        using var factory = database.StartApi();
        using var client = factory.CreateClient();
        using var call = await client.PostAsJsonAsync("/api/calls", new { bedId = "BED-01" });
        call.EnsureSuccessStatusCode();
        var queueBefore = await client.GetStringAsync("/api/calls");

        using var first = await client.PostAsJsonAsync(IngestUrl, Sample());
        Assert.Equal(HttpStatusCode.NoContent, first.StatusCode);
        using var critical = await client.PostAsJsonAsync(IngestUrl, Sample() with
        {
            DeviceUptimeMs = 5000, State = "CRITICAL", LedMode = "FAST",
            ActiveCallId = "P6-01/demo-boot/1", TemperatureC = null, SoundRms = null
        });
        Assert.Equal(HttpStatusCode.NoContent, critical.StatusCode);

        using var response = await client.GetAsync(HistoryUrl);
        Assert.True(response.Headers.CacheControl?.NoStore);
        var history = (await response.Content.ReadFromJsonAsync<History>())!;
        Assert.Equal(2, history.Samples.Length);
        Assert.Equal(24.2, history.Samples[0].TemperatureC);
        Assert.Equal(26, history.Samples[0].SoundRms);
        Assert.Equal("CRITICAL", history.Samples[1].State);
        Assert.Equal("P6-01/demo-boot/1", history.Samples[1].ActiveCallId);
        Assert.Null(history.Samples[1].TemperatureC);
        Assert.Null(history.Samples[1].SoundRms);
        Assert.True(history.Samples[0].ReceivedAt <= history.Samples[1].ReceivedAt);
        Assert.True(history.Samples[1].ReceivedAt <= history.ServerTime);
        Assert.Equal(queueBefore, await client.GetStringAsync("/api/calls"));
    }

    [Fact]
    public async Task Invalid_state_and_call_binding_are_rejected()
    {
        using var factory = database.StartApi();
        using var client = factory.CreateClient();
        using var response = await client.PostAsJsonAsync(IngestUrl, Sample() with
        {
            State = "WARNING", LedMode = "OFF", ActiveCallId = "P6-02/demo-boot/1"
        });
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Empty((await client.GetFromJsonAsync<History>(HistoryUrl))!.Samples);
    }

    [Fact]
    public async Task Concurrent_uploads_keep_only_the_latest_120_samples_for_each_device()
    {
        using var factory = database.StartApi();
        using var client = factory.CreateClient();
        using var other = await client.PostAsJsonAsync(IngestUrl, Sample() with { DeviceId = "P6-02" });
        other.EnsureSuccessStatusCode();

        await Parallel.ForEachAsync(Enumerable.Range(0, 128), async (index, cancellation) =>
        {
            using var response = await client.PostAsJsonAsync(IngestUrl,
                Sample() with { DeviceUptimeMs = index * 5000L }, cancellation);
            response.EnsureSuccessStatusCode();
        });

        await using var connection = new NpgsqlConnection(database.ConnectionString);
        await connection.OpenAsync();
        await using var command = new NpgsqlCommand("SELECT device_id, count(*) FROM telemetry GROUP BY device_id ORDER BY device_id", connection);
        await using var reader = await command.ExecuteReaderAsync();
        Assert.True(await reader.ReadAsync());
        Assert.Equal("P6-01", reader.GetString(0));
        Assert.Equal(120L, reader.GetInt64(1));
        Assert.True(await reader.ReadAsync());
        Assert.Equal("P6-02", reader.GetString(0));
        Assert.Equal(1L, reader.GetInt64(1));
        Assert.False(await reader.ReadAsync());
    }

    [Fact]
    public async Task Ward_discovers_boards_and_routes_commands_only_to_the_selected_device()
    {
        using var app = database.StartApi();
        using var client = app.CreateClient();
        foreach (var id in new[] {"P6-02","P6-01","P6-02"})
            (await client.PostAsJsonAsync(IngestUrl, Sample() with {DeviceId=id})).EnsureSuccessStatusCode();
        var list = await client.GetAsync("/api/v1/devices");
        Assert.True(list.Headers.CacheControl?.NoStore);
        Assert.Equal(new[] {"P6-01","P6-02"}, await list.Content.ReadFromJsonAsync<string[]>());
        var command = new {commandId=Guid.NewGuid(), soundThresholdRms=80};
        (await client.PostAsJsonAsync("/api/v1/devices/P6-02/threshold", command)).EnsureSuccessStatusCode();
        Assert.Equal(HttpStatusCode.NoContent, (await client.GetAsync("/api/v1/commands?deviceId=P6-01")).StatusCode);
        Assert.Contains(command.commandId.ToString(), await client.GetStringAsync("/api/v1/commands?deviceId=P6-02"));
    }

    [Fact]
    public async Task Ambient_recommendation_is_optional_and_bounded()
    {
        using var factory = database.StartApi();
        using var client = factory.CreateClient();
        foreach (int rms in new[] { 19, 201 })
            Assert.Equal(HttpStatusCode.BadRequest,
                (await client.PostAsJsonAsync(IngestUrl, Sample() with { RecommendedRms = rms })).StatusCode);
        (await client.PostAsJsonAsync(IngestUrl, Sample() with { RecommendedRms = 57 })).EnsureSuccessStatusCode();
        var sample = Assert.Single((await client.GetFromJsonAsync<History>(HistoryUrl))!.Samples);
        Assert.Equal(57, sample.RecommendedRms);
    }

    public void Dispose() => database.Dispose();

    [Fact]
    public async Task Experiment_is_per_device_and_survives_rolling_history_and_stop()
    {
        using var factory=database.StartApi();
        using var client=factory.CreateClient();
        const string path="/api/v1/devices/P6-01/experiments";
        (await client.PostAsJsonAsync(IngestUrl,Sample())).EnsureSuccessStatusCode();
        var input=new {name="V6"};
        var start=await client.PostAsJsonAsync(path,input);
        start.EnsureSuccessStatusCode();
        var run=(await client.GetFromJsonAsync<System.Text.Json.JsonElement[]>(path))!.Single();
        var url=path+"/"+run.GetProperty("id").GetString();
        Assert.Equal(HttpStatusCode.Conflict,(await client.PostAsJsonAsync(path,input)).StatusCode);
        (await client.PostAsJsonAsync(IngestUrl,Sample() with {DeviceId="P6-02"})).EnsureSuccessStatusCode();
        for (var i=1;i<=121;i++)
            (await client.PostAsJsonAsync(IngestUrl,Sample() with {DeviceUptimeMs=i})).EnsureSuccessStatusCode();
        Assert.Equal(HttpStatusCode.Conflict,(await client.PostAsync(url.Replace("P6-01","P6-02")+"/stop",null)).StatusCode);
        (await client.PostAsync(url+"/stop",null)).EnsureSuccessStatusCode();
        (await client.PostAsJsonAsync(IngestUrl,Sample())).EnsureSuccessStatusCode();
        var samples=await client.GetFromJsonAsync<System.Text.Json.JsonElement[]>(url);
        Assert.Equal(121,samples!.Length);
        Assert.Equal(1,samples[0].GetProperty("deviceUptimeMs").GetInt32());
        Assert.Empty((await client.GetFromJsonAsync<System.Text.Json.JsonElement[]>(url.Replace("P6-01","P6-02")))!);
    }

    private static Telemetry Sample() => new("P6-01", "demo-boot", 0, 24.2, 26, 40, "NORMAL", "OFF", true, null);

    private sealed record Telemetry(string DeviceId, string BootId, long DeviceUptimeMs, double? TemperatureC,
        int? SoundRms, int SoundThresholdRms, string State, string LedMode, bool WifiConnected, string? ActiveCallId, int RecommendedRms = 0);

    private sealed record History(DateTimeOffset ServerTime, StoredSample[] Samples);

    private sealed record StoredSample(string State, string? ActiveCallId, double? TemperatureC,
        int? SoundRms, DateTimeOffset ReceivedAt, int RecommendedRms);
}
