using System.Globalization;
using System.Text.Json;
using Npgsql;
using NpgsqlTypes;

namespace BedsideAssistance;

internal static partial class IncidentApi
{
    private sealed record Input(string? DeviceId, string? BootId, string? CallId, string? EventId,
        string? Type, long? EventUptimeMs, long? SendAttemptUptimeMs, string? WifiAtTrigger, int? Attempt);
    private sealed record Entry(string EventId, string Type, long EventUptimeMs, long SendAttemptUptimeMs,
        string WifiAtTrigger, DateTimeOffset FirstServerReceiptAt, int Attempt);
    private sealed record Incident(string CallId, string DeviceId, string BootId, DateTimeOffset? AcknowledgedAt,
        Guid? CommandId, string? Result, DateTimeOffset? DeviceResultObservedAt, List<Entry> Events)
    {
        private Entry Created => Events[0];
        private Entry? Visit => Events.Find(e => e.Type == "ATTENDANCE_RECORDED");
        public bool Attended => Visit != null;
        public bool Escalated => Events.Exists(e => e.Type == "CALL_ESCALATED");
        public long WaitBeforeUploadMs => Created.SendAttemptUptimeMs - Created.EventUptimeMs;
        public long? CallToAttendanceMs => Visit?.EventUptimeMs - Created.EventUptimeMs;
        public long? CaregiverResponseMs => Elapsed(Created.FirstServerReceiptAt, AcknowledgedAt);
        public long? CommandConfirmationMs => Elapsed(AcknowledgedAt, DeviceResultObservedAt);
        private static long? Elapsed(DateTimeOffset? start, DateTimeOffset? end) =>
            end >= start ? (long)(end!.Value - start!.Value).TotalMilliseconds : null;
    }

    public static async Task MapAsync(WebApplication app)
    {
        var database = app.Services.GetRequiredService<NpgsqlDataSource>();
        await using var create = database.CreateCommand("""
            CREATE TABLE IF NOT EXISTS incidents (
                call_id TEXT PRIMARY KEY,
                device_id TEXT NOT NULL,
                boot_id TEXT NOT NULL,
                attended BOOLEAN NOT NULL DEFAULT FALSE,
                acknowledged_at TIMESTAMPTZ
            );
            CREATE TABLE IF NOT EXISTS incident_events (
                seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
                event_id TEXT UNIQUE NOT NULL,
                call_id TEXT NOT NULL REFERENCES incidents(call_id),
                kind TEXT NOT NULL,
                uptime BIGINT NOT NULL,
                send_uptime BIGINT NOT NULL,
                wifi TEXT NOT NULL,
                attempt INTEGER NOT NULL,
                received_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
                UNIQUE(call_id,kind)
            );
            """);
        await create.ExecuteNonQueryAsync();
        var api = app.MapGroup("/api/v1");
        api.MapPost("/events", Receive);
        api.MapGet("/devices/{deviceId}/incidents", async (string deviceId, HttpResponse response, CancellationToken ct) =>
        {
            response.Headers.CacheControl = "no-store";
            return Results.Ok(await Read(database, deviceId, null, ct));
        });
        // Slash-separated IDs are valid both as three path segments and URL-encoded.
        api.MapGet("/incidents/{**path}", async (string path, HttpResponse response, CancellationToken ct) =>
        {
            response.Headers.CacheControl = "no-store";
            var id = Uri.UnescapeDataString(path);
            return (await Read(database, null, id, ct)).SingleOrDefault() is { } incident
                ? Results.Ok(incident) : Results.NotFound();
        });
        api.MapPost("/incidents/{**path}", async (string path, NpgsqlDataSource db, CloudAi ai, HttpContext context, CancellationToken ct) =>
        {
            const string suffix = "/explanation";
            if (!path.EndsWith(suffix, StringComparison.Ordinal)) return await Acknowledge(path, db, ct);
            var id = Uri.UnescapeDataString(path[..^suffix.Length]);
            var incident = (await Read(db, null, id, ct)).SingleOrDefault();
            if (incident == null) return Results.NotFound();
            context.Response.Headers.CacheControl="no-store";
            var focus=context.Request.Query["focus"]=="delivery" ? "delivery" : "handover";
            // A cross-origin form submission cannot trigger paid requests.
            bool useCloud=context.Request.Headers["X-Bedside-AI"]=="generate";
            return await Explain(incident, ai, ct, focus, useCloud);
        });
    }

    private static bool Valid(Input e)
    {
        var suffix = e.Type switch {
            "CALL_CREATED" => "created", "CALL_ESCALATED" => "escalation",
            "ATTENDANCE_RECORDED" => "attendance", _ => null
        };
        var parts = e.CallId?.Split('/');
        return suffix != null && TelemetryApi.IsIdentifier(e.DeviceId) && TelemetryApi.IsIdentifier(e.BootId)
            && parts is { Length: 3 } && parts[0] == e.DeviceId && parts[1] == e.BootId
            && uint.TryParse(parts[2], NumberStyles.None, CultureInfo.InvariantCulture, out var seq)
            && seq > 0 && parts[2][0] != '0' && e.EventId == $"{e.CallId}/{suffix}"
            && e.EventUptimeMs >= 0 && e.SendAttemptUptimeMs >= e.EventUptimeMs
            && e.Attempt is null or > 0 && e.WifiAtTrigger is "CONNECTED" or "DISCONNECTED" or "UNKNOWN";
    }

    private static async Task<IResult> Receive(Input e, NpgsqlDataSource db, ILogger<Program> logger, CancellationToken ct)
    {
        if (!Valid(e)) return Results.BadRequest();
        await using var conn = await db.OpenConnectionAsync(ct);
        await using var tx = await conn.BeginTransactionAsync(ct);
        if (e.Type == "CALL_CREATED")
        {
            await using var insert = new NpgsqlCommand("""
                INSERT INTO incidents(call_id,device_id,boot_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING
                """, conn, tx);
            insert.Parameters.AddWithValue(e.CallId!);
            insert.Parameters.AddWithValue(e.DeviceId!);
            insert.Parameters.AddWithValue(e.BootId!);
            await insert.ExecuteNonQueryAsync(ct);
        }
        await using var gate = new NpgsqlCommand("SELECT attended FROM incidents WHERE call_id=$1 FOR UPDATE",conn,tx);
        gate.Parameters.AddWithValue(e.CallId!);
        if (await gate.ExecuteScalarAsync(ct) is not bool attended) return Results.Conflict();

        await using var previous = new NpgsqlCommand("""
            SELECT received_at, uptime, wifi FROM incident_events WHERE event_id=$1
            """,conn,tx);
        previous.Parameters.AddWithValue(e.EventId!);
        await using (var reader = await previous.ExecuteReaderAsync(ct))
        {
            if (await reader.ReadAsync(ct))
            {
                if (reader.GetInt64(1) != e.EventUptimeMs || reader.GetString(2) != e.WifiAtTrigger)
                {
                    logger.LogWarning("Conflicting event replay for {EventId}",e.EventId);
                    return Results.Conflict();
                }
                // This row was committed by the first delivery. Do not replace its send time.
                return Receipt(e.EventId!, reader.GetFieldValue<DateTimeOffset>(0));
            }
        }
        if (attended) return Results.Conflict();
        await using var append = new NpgsqlCommand("""
            INSERT INTO incident_events(event_id,call_id,kind,uptime,send_uptime,wifi,attempt)
            SELECT $1,$2,$3,$4,$5,$6,$7 WHERE NOT EXISTS (
                SELECT 1 FROM incident_events WHERE call_id=$2 AND uptime>$4)
            RETURNING received_at
            """,conn,tx);
        append.Parameters.AddWithValue(e.EventId!);
        append.Parameters.AddWithValue(e.CallId!);
        append.Parameters.AddWithValue(e.Type!);
        append.Parameters.AddWithValue(e.EventUptimeMs!.Value);
        append.Parameters.AddWithValue(e.SendAttemptUptimeMs!.Value);
        append.Parameters.AddWithValue(e.WifiAtTrigger!);
        append.Parameters.AddWithValue(e.Attempt ?? 1);
        if (await append.ExecuteScalarAsync(ct) is not DateTime received) return Results.Conflict();
        if (e.Type == "ATTENDANCE_RECORDED")
        {
            await using var close = new NpgsqlCommand("UPDATE incidents SET attended=TRUE WHERE call_id=$1",conn,tx);
            close.Parameters.AddWithValue(e.CallId!);
            await close.ExecuteNonQueryAsync(ct);
        }
        await tx.CommitAsync(ct);
        return Receipt(e.EventId!, received);
    }

    private static IResult Receipt(string eventId, DateTimeOffset firstServerReceiptAt) =>
        Results.Bytes(JsonSerializer.SerializeToUtf8Bytes(new {eventId, firstServerReceiptAt}), "application/json");

    private static async Task<IResult> Acknowledge(string path, NpgsqlDataSource db, CancellationToken ct)
    {
        const string suffix = "/acknowledgments";
        if (!path.EndsWith(suffix,StringComparison.Ordinal)) return Results.NotFound();
        var id = Uri.UnescapeDataString(path[..^suffix.Length]);
        // A single atomic statement locks the incident and inserts at most one command.
        // A first acknowledgment after attendance is retained only for audit.
        await using var cmd = db.CreateCommand("""
            WITH accepted AS (
                UPDATE incidents SET acknowledged_at=COALESCE(acknowledged_at,clock_timestamp())
                WHERE call_id=$1 RETURNING device_id, call_id, attended, acknowledged_at
            ), queued AS (
                INSERT INTO device_commands(command_id,device_id,call_id,requested_at)
                SELECT $2,device_id,call_id,acknowledged_at FROM accepted WHERE NOT attended
                ON CONFLICT (call_id) DO NOTHING
            )
            SELECT call_id FROM accepted
            """);
        cmd.Parameters.AddWithValue(id);
        cmd.Parameters.AddWithValue(Guid.NewGuid());
        if (await cmd.ExecuteScalarAsync(ct) == null) return Results.NotFound();
        return Results.Ok((await Read(db,null,id,ct)).Single());
    }

    private static async Task<List<Incident>> Read(NpgsqlDataSource db, string? device, string? id, CancellationToken ct)
    {
        await using var query = db.CreateCommand("""
            SELECT i.call_id, i.device_id, i.boot_id, i.acknowledged_at, c.command_id, c.status, c.observed_at,
                   e.event_id, e.kind, e.uptime, e.send_uptime, e.wifi, e.received_at, e.attempt
            FROM incidents i JOIN incident_events e USING (call_id)
            LEFT JOIN device_commands c ON i.call_id=c.call_id
            WHERE ($1 IS NULL OR i.device_id=$1) AND ($2 IS NULL OR i.call_id=$2)
            ORDER BY i.attended, i.call_id, e.seq
            """);
        query.Parameters.AddWithValue(NpgsqlDbType.Text,(object?)device ?? DBNull.Value);
        query.Parameters.AddWithValue(NpgsqlDbType.Text,(object?)id ?? DBNull.Value);
        var list = new List<Incident>();
        await using var r = await query.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct))
        {
            if (list.Count==0 || list[^1].CallId!=r.GetString(0))
                list.Add(new Incident(r.GetString(0), r.GetString(1), r.GetString(2),
                    r.IsDBNull(3)?null:r.GetFieldValue<DateTimeOffset>(3), r.IsDBNull(4)?null:r.GetGuid(4),
                    r.IsDBNull(5)?null:r.GetString(5), r.IsDBNull(6)?null:r.GetFieldValue<DateTimeOffset>(6), []));
            list[^1].Events.Add(new Entry(r.GetString(7),r.GetString(8),r.GetInt64(9),r.GetInt64(10),
                r.GetString(11),r.GetFieldValue<DateTimeOffset>(12),r.GetInt32(13)));
        }
        return list.OrderBy(i=>i.Attended).ThenByDescending(i=>i.Events[0].FirstServerReceiptAt).ToList();
    }
}
