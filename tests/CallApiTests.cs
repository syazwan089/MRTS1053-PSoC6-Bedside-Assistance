using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Xunit;

namespace BedsideAssistance.Tests;

public sealed class CallApiTests : IDisposable
{
    private readonly TestApiDatabase database = new();

    public static IEnumerable<object[]> FixtureIds =>
        Directory.GetFiles(FixtureDirectory, "v7-*.json")
            .Order(StringComparer.Ordinal)
            .Select(file => new object[] { Path.GetFileNameWithoutExtension(file) });

    private static string FixtureDirectory => Path.Combine(AppContext.BaseDirectory, "fixtures", "v7");

    [Fact]
    public void Fixture_set_contains_all_twelve_v7_cases()
    {
        Assert.Equal(
            Enumerable.Range(1, 12).Select(number => $"v7-{number:00}"),
            FixtureIds.Select(row => Assert.IsType<string>(row[0])));
    }

    [Theory]
    [MemberData(nameof(FixtureIds))]
    public async Task V7_fixture_checks_call_intake(string fixtureId)
    {
        var fixture = JsonSerializer.Deserialize<Fixture>(
            File.ReadAllText(Path.Combine(FixtureDirectory, fixtureId + ".json")),
            JsonSerializerOptions.Web)!;
        Assert.Equal(fixtureId, fixture.Id);
        Assert.False(string.IsNullOrWhiteSpace(fixture.Prompt));
        using var factory = database.StartApi();
        using var client = factory.CreateClient();

        using var response = await client.PostAsJsonAsync("/api/calls", fixture.Request);
        Assert.Equal(fixture.Expected.HttpStatus, (int)response.StatusCode);
        var calls = await client.GetFromJsonAsync<Call[]>("/api/calls");

        if (fixture.Expected.BedId is null)
        {
            Assert.Empty(calls!);
            using var problem = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
            Assert.True(problem.RootElement.GetProperty("errors").TryGetProperty("bedId", out _));
            return;
        }

        var call = Assert.Single(calls!);
        Assert.Equal(fixture.Expected.BedId, call.BedId);
        Assert.Null(call.AcknowledgedAt);
        Assert.Equal($"/api/calls/{call.Id}", response.Headers.Location?.OriginalString);
        Assert.Equal(call, await client.GetFromJsonAsync<Call>(response.Headers.Location));
    }

    [Fact]
    public async Task Acknowledgement_survives_restart_and_retries()
    {
        Call acknowledged;
        using (var factory = database.StartApi())
        using (var client = factory.CreateClient())
        {
            using var created = await client.PostAsJsonAsync("/api/calls", new { bedId = "BED-01" });
            Assert.Equal(HttpStatusCode.Created, created.StatusCode);
            var call = (await created.Content.ReadFromJsonAsync<Call>())!;
            var url = $"/api/calls/{call.Id}/acknowledgement";

            using var first = await client.PutAsync(url, null);
            first.EnsureSuccessStatusCode();
            acknowledged = (await first.Content.ReadFromJsonAsync<Call>())!;
            Assert.NotNull(acknowledged.AcknowledgedAt);
            Assert.True(acknowledged.AcknowledgedAt >= call.CreatedAt);
        }

        using var restarted = database.StartApi();
        using var restartedClient = restarted.CreateClient();
        using var repeated = await restartedClient.PutAsync($"/api/calls/{acknowledged.Id}/acknowledgement", null);
        repeated.EnsureSuccessStatusCode();
        Assert.Equal(acknowledged, await repeated.Content.ReadFromJsonAsync<Call>());
        Assert.Equal(acknowledged, Assert.Single((await restartedClient.GetFromJsonAsync<Call[]>("/api/calls"))!));
    }

    [Fact]
    public async Task Unknown_call_cannot_be_acknowledged()
    {
        using var factory = database.StartApi();
        using var client = factory.CreateClient();

        using var response = await client.PutAsync($"/api/calls/{Guid.NewGuid()}/acknowledgement", null);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Empty((await client.GetFromJsonAsync<Call[]>("/api/calls"))!);
    }

    [Fact]
    public async Task Dashboard_and_script_are_served()
    {
        using var factory = database.StartApi();
        using var client = factory.CreateClient();

        Assert.Contains("Simulate a call", await client.GetStringAsync("/"));
        Assert.Contains("/api/calls", await client.GetStringAsync("/dashboard.js"));
    }

    public void Dispose() => database.Dispose();

    private sealed record Call(Guid Id, string BedId, DateTimeOffset CreatedAt, DateTimeOffset? AcknowledgedAt);
    private sealed record Fixture(string Id, string Prompt, JsonElement Request, ExpectedResult Expected);
    private sealed record ExpectedResult(int HttpStatus, string? BedId);
}
