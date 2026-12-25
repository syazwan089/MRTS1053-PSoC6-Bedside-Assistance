using System.Net;
using System.Net.Http.Json;
using Xunit;

namespace BedsideAssistance.Tests;

public sealed class ThresholdApiTests : IDisposable
{
    private readonly TestApiDatabase database = new();
    private const string Set = "/api/v1/devices/P6-01/threshold";
    private const string Poll = "/api/v1/commands?deviceId=P6-01";
    private const string Result = "/api/v1/command-results";

    [Fact]
    public async Task Poll_replays_oldest_until_matching_result_and_retains_first_confirmation()
    {
        using var app = database.StartApi();
        using var client = app.CreateClient();
        var id = Guid.NewGuid();
        var update = new { commandId = id, soundThresholdRms = 64 };
        Assert.Equal(HttpStatusCode.NoContent, (await client.GetAsync(Poll)).StatusCode);
        foreach (var attempt in Enumerable.Range(0,2))
            Assert.Equal(HttpStatusCode.Accepted, (await client.PostAsJsonAsync(Set,update)).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await client.PostAsJsonAsync(Set,
            new { commandId = id, soundThresholdRms = 70 })).StatusCode);
        var second = Guid.NewGuid();
        (await client.PostAsJsonAsync(Set,new { commandId = second, soundThresholdRms = 20 })).EnsureSuccessStatusCode();
        var response = await client.GetAsync(Poll);
        Assert.True(response.Headers.CacheControl?.NoStore);
        var body = await response.Content.ReadAsStringAsync();
        Assert.Equal($"{{\"commandId\":\"{id}\",\"type\":\"SET_THRESHOLD\",\"soundThresholdRms\":64}}",body);
        Assert.Equal(HttpStatusCode.NoContent, (await client.GetAsync(Poll+"A")).StatusCode);
        var wrong = new { commandId = id, deviceId = "P6-01", status = "applied", appliedThresholdRms = 65 };
        Assert.Equal(HttpStatusCode.Conflict,(await client.PostAsJsonAsync(Result,wrong)).StatusCode);
        Assert.Equal(body, await client.GetStringAsync(Poll));
        var ok = wrong with { appliedThresholdRms = 64 };
        Assert.Equal(HttpStatusCode.Conflict,(await client.PostAsJsonAsync(Result,ok with {deviceId="OTHER"})).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent,(await client.PostAsJsonAsync(Result,ok)).StatusCode);
        Assert.Contains(second.ToString(),await client.GetStringAsync(Poll));
        var final = ok with { commandId=second, appliedThresholdRms=20 };
        (await client.PostAsJsonAsync(Result,final)).EnsureSuccessStatusCode();
        var first = await client.GetStringAsync(Set);
        Assert.Contains("\"status\":\"applied\"",first);
        (await client.PostAsJsonAsync(Result,final)).EnsureSuccessStatusCode();
        Assert.Equal(first,await client.GetStringAsync(Set));
        Assert.Equal(HttpStatusCode.NoContent,(await client.GetAsync(Poll)).StatusCode);
        Assert.Equal("[]",await client.GetStringAsync("/api/calls"));
    }

    [Fact]
    public async Task Threshold_range_and_rejections_are_enforced()
    {
        using var app = database.StartApi();
        using var client = app.CreateClient();
        var id = Guid.NewGuid();
        foreach (var value in new[]{19,201})
            Assert.Equal(HttpStatusCode.BadRequest,(await client.PostAsJsonAsync(Set,
                new { commandId=id, soundThresholdRms=value })).StatusCode);
        (await client.PostAsJsonAsync(Set,new { commandId=id, soundThresholdRms=200 })).EnsureSuccessStatusCode();
        var reject = new {commandId=id,deviceId="P6-01",status="rejected"};
        (await client.PostAsJsonAsync(Result,reject)).EnsureSuccessStatusCode();
        Assert.Contains("\"status\":\"rejected\"",await client.GetStringAsync(Set));
        Assert.Equal(HttpStatusCode.NoContent,(await client.GetAsync(Poll)).StatusCode);
    }

    public void Dispose() => database.Dispose();
}
