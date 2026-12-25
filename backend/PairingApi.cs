using Npgsql;

namespace BedsideAssistance;

internal static class PairingApi
{
    // Only probe the fixed setup page on an explicit wizard action.
    private static readonly HttpClient Portal = new(new HttpClientHandler {
        AllowAutoRedirect=false, UseProxy=false, UseCookies=false
    }) { Timeout=TimeSpan.FromSeconds(4), MaxResponseContentBufferSize=4096 };

    internal static bool IsBoardPage(string page) =>
        page.Contains("<title>Bedside setup</title>",StringComparison.Ordinal) &&
        page.Contains("<form method=post action=/join autocomplete=off>",StringComparison.Ordinal) &&
        page.Contains("name=host required",StringComparison.Ordinal);

    private sealed record Assignment(string DeviceId,string BootId,int Bed);
    private sealed record Removal(string DeviceId,int Bed,Guid Version);
    public static async Task MapAsync(WebApplication app)
    {
        await using var create=app.Services.GetRequiredService<NpgsqlDataSource>().CreateCommand("""
            CREATE TABLE IF NOT EXISTS bed_assignments (
                device_id TEXT PRIMARY KEY, bed INTEGER UNIQUE NOT NULL CHECK (bed BETWEEN 1 AND 999)
            );
            -- A null bed keeps a disconnected board out of the ward until explicit setup.
            ALTER TABLE bed_assignments ALTER COLUMN bed DROP NOT NULL;
            ALTER TABLE bed_assignments ADD COLUMN IF NOT EXISTS assignment_version uuid NOT NULL DEFAULT gen_random_uuid();
            """);
        await create.ExecuteNonQueryAsync();
        var api=app.MapGroup("/api/v1/setup");
        api.MapPost("/hotspot",async (HttpRequest request,HttpResponse response,CancellationToken ct) =>
        {
            response.Headers.CacheControl="no-store";
            if (request.Host.Host is not ("localhost" or "127.0.0.1" or "[::1]") ||
                request.Headers["X-Bedside-Setup"]!="check") return Results.BadRequest();
            try
            {
                using var result=await Portal.GetAsync("http://192.168.4.1/",ct);
                return Results.Ok(new {detected=result.IsSuccessStatusCode &&
                    IsBoardPage(await result.Content.ReadAsStringAsync(ct))});
            }
            catch (Exception error) when (!ct.IsCancellationRequested &&
                error is HttpRequestException or OperationCanceledException)
            {
                return Results.Ok(new {detected=false});
            }
        });
        api.MapGet("",async (NpgsqlDataSource db,IConfiguration config,HttpResponse response,CancellationToken ct) =>
        {
            response.Headers.CacheControl="no-store";
            await using var cmd=db.CreateCommand("SELECT device_id,bed,assignment_version FROM bed_assignments ORDER BY bed");
            await using var row=await cmd.ExecuteReaderAsync(ct);
            var beds=new Dictionary<string,int>();
            var disconnected=new List<string>();
            var versions=new Dictionary<string,Guid>();
            while (await row.ReadAsync(ct))
            {
                var id=row.GetString(0);
                if(row.IsDBNull(1)) disconnected.Add(id);
                else
                {
                    beds.Add(id,row.GetInt32(1));
                    versions.Add(id,row.GetGuid(2));
                }
            }
            return Results.Ok(new {host=config["BEDSIDE_LAB_IP"],beds,disconnected,versions});
        });
        api.MapPost("/disconnect",async (Removal removal,NpgsqlDataSource db,HttpRequest request,CancellationToken ct) =>
        {
            if(request.Headers["X-Bedside-Setup"]!="disconnect" || !TelemetryApi.IsIdentifier(removal.DeviceId)
                || removal.Bed is <1 or >999 || removal.Version==Guid.Empty) return Results.BadRequest();
            await using var cmd=db.CreateCommand("""
                UPDATE bed_assignments SET bed=NULL,assignment_version=gen_random_uuid()
                WHERE device_id=$1 AND bed=$2 AND assignment_version=$3
                  AND NOT EXISTS(SELECT FROM incidents WHERE device_id=$1 AND NOT attended)
                  AND NOT EXISTS(SELECT FROM voice_notes n JOIN incidents i USING(call_id)
                    WHERE i.device_id=$1 AND n.state IN ('ready','uploading','queued','transcribing') AND n.expires>now())
                  AND NOT EXISTS(SELECT FROM experiments WHERE device_id=$1 AND stopped_at IS NULL)
                  AND NOT EXISTS(SELECT FROM (SELECT state,led_mode,received_at FROM telemetry
                    WHERE device_id=$1 ORDER BY id DESC LIMIT 1) t
                    WHERE received_at>now()-interval '15 seconds' AND (state='CRITICAL' OR led_mode='RECORDING'))
                """);
            cmd.Parameters.AddWithValue(removal.DeviceId);
            cmd.Parameters.AddWithValue(removal.Bed);
            cmd.Parameters.AddWithValue(removal.Version);
            return await cmd.ExecuteNonQueryAsync(ct)==1 ? Results.Ok(new {disconnected=true}) : Results.Conflict();
        });
        api.MapPost("",async (Assignment a,NpgsqlDataSource db,CancellationToken ct) =>
        {
            if (a.DeviceId is not {Length:19} || !a.DeviceId.StartsWith("P6-",StringComparison.Ordinal)
                || !a.DeviceId[3..].All(char.IsAsciiHexDigitUpper) || !TelemetryApi.IsIdentifier(a.BootId)
                || a.Bed is <1 or >999) return Results.BadRequest();
            // A stale history or a different boot cannot complete a new setup.
            await using var assign=db.CreateCommand("""
                INSERT INTO bed_assignments (device_id,bed)
                SELECT $1,$2 FROM (
                    SELECT boot_id,received_at,wifi_connected FROM telemetry WHERE device_id=$1 ORDER BY id DESC LIMIT 1
                ) latest WHERE boot_id=$3 AND wifi_connected AND received_at>now()-interval '15 seconds'
                AND NOT EXISTS (SELECT 1 FROM incidents WHERE device_id=$1 AND NOT attended)
                ON CONFLICT (device_id) DO UPDATE SET bed=EXCLUDED.bed,assignment_version=gen_random_uuid()
                """);
            assign.Parameters.AddWithValue(a.DeviceId);
            assign.Parameters.AddWithValue(a.Bed);
            assign.Parameters.AddWithValue(a.BootId);
            try
            {
                return await assign.ExecuteNonQueryAsync(ct)==1 ? Results.Ok(a) : Results.Conflict();
            }
            catch (PostgresException e) when (e.SqlState==PostgresErrorCodes.UniqueViolation)
            {
                return Results.Conflict();
            }
        });
    }
}
