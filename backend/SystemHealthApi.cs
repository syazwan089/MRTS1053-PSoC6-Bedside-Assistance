using Npgsql;

namespace BedsideAssistance;

internal static class SystemHealthApi
{
    private static readonly HttpClient Client = new(new HttpClientHandler {
        AllowAutoRedirect = false, UseCookies = false
    }) { Timeout = TimeSpan.FromSeconds(2) };

    public static void Map(WebApplication app)
    {
        app.MapGet("/api/v1/health", async (HttpContext context, NpgsqlDataSource db,
            IConfiguration config, CloudAi ai, CancellationToken ct) =>
        {
            context.Response.Headers.CacheControl = "no-store";
            var internet = Probe(new Uri("https://www.gstatic.com/generate_204"), 204, ct);
            var speech = config["SPEECH_URL"] == Transcriber.WorkerUrl
                ? Probe(new Uri(new Uri(Transcriber.WorkerUrl), "/healthz"), 200, ct) : null;
            int? total = null, fresh = null;
            bool busy = false;
            using var limit = CancellationTokenSource.CreateLinkedTokenSource(ct);
            limit.CancelAfter(TimeSpan.FromSeconds(2));
            try
            {
                await using var cmd = db.CreateCommand("""
                    WITH devices AS (
                        SELECT device_id FROM bed_assignments WHERE bed IS NOT NULL
                        UNION SELECT device_id FROM telemetry
                        WHERE device_id='P6-01' AND received_at > now()-interval '15 seconds'
                    )
                    SELECT count(*)::int,
                        (count(*) FILTER (WHERE t.wifi_connected AND t.received_at > now()-interval '15 seconds'))::int,
                        EXISTS(SELECT FROM voice_notes WHERE state='transcribing')
                    FROM devices d LEFT JOIN LATERAL (
                        SELECT received_at,wifi_connected FROM telemetry
                        WHERE device_id=d.device_id ORDER BY id DESC LIMIT 1
                    ) t ON true
                    """);
                await using var reader = await cmd.ExecuteReaderAsync(limit.Token);
                await reader.ReadAsync(limit.Token);
                total = reader.GetInt32(0);
                fresh = reader.GetInt32(1);
                busy = reader.GetBoolean(2);
            }
            catch (Exception ex) when (ex is NpgsqlException or TimeoutException or OperationCanceledException)
            {
                ct.ThrowIfCancellationRequested();
            }
            var cloudConfigured = ai.Key()!=null;
            return Results.Ok(new {
                database = total.HasValue, total, fresh, internet = await internet,
                speech = speech == null ? "disabled" : await speech ? "ready" : busy ? "busy" : "unreachable",
                cloudConfigured, cloudModel=ai.Model
            });
        });
    }

    private static async Task<bool> Probe(Uri target, int expected, CancellationToken ct)
    {
        try
        {
            using var response = await Client.GetAsync(target, HttpCompletionOption.ResponseHeadersRead, ct);
            return (int)response.StatusCode == expected;
        }
        catch (Exception ex) when (ex is HttpRequestException or OperationCanceledException)
        {
            return false;
        }
    }
}
