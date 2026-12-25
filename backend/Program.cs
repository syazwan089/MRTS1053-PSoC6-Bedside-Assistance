using BedsideAssistance;
using Npgsql;

var builder = WebApplication.CreateBuilder(args);
builder.WebHost.UseUrls(builder.Configuration["urls"] ?? "http://127.0.0.1:5080");

builder.Services.AddSingleton(services =>
    BedsideDatabase.CreateDataSource(services.GetRequiredService<IConfiguration>()));
builder.Services.AddSingleton<CallStore>();
builder.Services.AddSingleton<TelemetryStore>();
builder.Services.AddSingleton(TimeProvider.System);
builder.Services.AddHttpClient<CloudAi>(client => {
    client.Timeout = TimeSpan.FromSeconds(12);
    client.MaxResponseContentBufferSize = 65536;
}).ConfigurePrimaryHttpMessageHandler(()=>new HttpClientHandler {AllowAutoRedirect=false, UseCookies=false})
  .RemoveAllLoggers();
builder.Services.AddHostedService<Transcriber>();

var app = builder.Build();
await app.Services.GetRequiredService<CallStore>().InitializeAsync();
await app.Services.GetRequiredService<TelemetryStore>().InitializeAsync();
app.UseDefaultFiles();
app.UseStaticFiles(new StaticFileOptions
{
    OnPrepareResponse = context => context.Context.Response.Headers.CacheControl = "no-cache"
});

var calls = app.MapGroup("/api/calls");

calls.MapGet("/", (CallStore store, CancellationToken cancellationToken) => store.ListAsync(cancellationToken));

calls.MapGet("/{id:guid}", async (Guid id, CallStore store, CancellationToken cancellationToken) =>
    await store.FindAsync(id, cancellationToken) is { } call ? Results.Ok(call) : Results.NotFound());

calls.MapPost("/", async (CreateCall request, CallStore store, TimeProvider clock, CancellationToken cancellationToken) =>
{
    var bedId = request.BedId?.Trim();
    if (bedId is not { Length: >= 1 and <= 20 } || !char.IsAsciiLetterOrDigit(bedId[0]) ||
        bedId.Any(character => !char.IsAsciiLetterOrDigit(character) && character != '-'))
    {
        return Results.ValidationProblem(new Dictionary<string, string[]>
        {
            ["bedId"] = ["Use 1 to 20 ASCII letters, digits, or hyphens. Start with a letter or digit."]
        });
    }

    var call = await store.CreateAsync(bedId.ToUpperInvariant(), clock.GetUtcNow(), cancellationToken);
    return Results.Created($"/api/calls/{call.Id}", call);
});

calls.MapPut("/{id:guid}/acknowledgement", async (
    Guid id, CallStore store, TimeProvider clock, CancellationToken cancellationToken) =>
    await store.AcknowledgeAsync(id, clock.GetUtcNow(), cancellationToken) is { } call
        ? Results.Ok(call) : Results.NotFound());

TelemetryApi.Map(app.MapGroup("/api/v1"));
await SimulatorApi.MapAsync(app);
await IncidentApi.MapAsync(app);
await ThresholdApi.MapAsync(app);
await VoiceApi.MapAsync(app);
await CareApi.MapAsync(app);
await PairingApi.MapAsync(app);
await ExperimentApi.MapAsync(app);
IncidentApi.MapWorkspace(app);
SystemHealthApi.Map(app);

app.MapGet("/healthz", async (NpgsqlDataSource database, CancellationToken cancellationToken) =>
{
    try
    {
        await using var command = database.CreateCommand("SELECT 1");
        await command.ExecuteScalarAsync(cancellationToken);
        return Results.Ok();
    }
    catch (NpgsqlException)
    {
        return Results.StatusCode(StatusCodes.Status503ServiceUnavailable);
    }
});

await app.RunAsync();

internal sealed record CreateCall(string? BedId);

public partial class Program;
