using Npgsql;
using NpgsqlTypes;

namespace BedsideAssistance;

// The browser bench has its own event stream. It never writes board telemetry.
internal sealed record SimulatorInput(Guid EventId, Guid BootId, long? UptimeMs, string Kind,
    Guid? CallId = null, string? BedId = null, int? Threshold = null);
internal sealed record SimulatorEvent(Guid EventId, Guid BootId, long UptimeMs, string Kind,
    Guid? CallId, int? Threshold, DateTimeOffset ReceivedAt, string BedId);

internal static class SimulatorApi
{
    private const string Fields = "event_id, boot_id, uptime_ms, kind, call_id, threshold, received_at, bed_id";

    public static async Task MapAsync(WebApplication app)
    {
        var database = app.Services.GetRequiredService<NpgsqlDataSource>();
        await using var command = database.CreateCommand("""
            CREATE TABLE IF NOT EXISTS simulator_events (
                sequence BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE,
                event_id UUID PRIMARY KEY,
                boot_id UUID NOT NULL,
                uptime_ms BIGINT NOT NULL CHECK (uptime_ms >= 0),
                kind TEXT NOT NULL,
                call_id UUID REFERENCES calls(id),
                threshold INTEGER,
                received_at TIMESTAMPTZ NOT NULL,
                UNIQUE (call_id, kind)
            );
            ALTER TABLE simulator_events ADD COLUMN IF NOT EXISTS bed_id TEXT;
            UPDATE simulator_events e SET bed_id = COALESCE(
                (SELECT c.bed_id FROM calls c WHERE c.id=e.call_id), 'BED-01')
                WHERE e.bed_id IS NULL;
            ALTER TABLE simulator_events ALTER COLUMN bed_id SET NOT NULL;
            """);
        await command.ExecuteNonQueryAsync();
        var group = app.MapGroup("/api/simulator/events");
        group.MapGet("/", Read);
        group.MapPost("/", Append);
    }

    private static SimulatorEvent Event(NpgsqlDataReader row) => new(
        row.GetGuid(0), row.GetGuid(1), row.GetInt64(2), row.GetString(3),
        row.IsDBNull(4) ? null : row.GetGuid(4), row.IsDBNull(5) ? null : row.GetInt32(5),
        row.GetFieldValue<DateTimeOffset>(6), row.GetString(7));

    private static async Task<IResult> Read(NpgsqlDataSource database, HttpResponse response, CancellationToken ct)
    {
        response.Headers.CacheControl = "no-store";
        await using var query = database.CreateCommand($"SELECT {Fields} FROM simulator_events ORDER BY sequence DESC");
        await using var reader = await query.ExecuteReaderAsync(ct);
        var events = new List<SimulatorEvent>();
        while (await reader.ReadAsync(ct)) events.Add(Event(reader));
        return Results.Ok(events);
    }

    private static async Task<IResult> Append(SimulatorInput input, NpgsqlDataSource database,
        TimeProvider clock, CancellationToken ct)
    {
        var bed = input.BedId?.Trim().ToUpperInvariant();
        if (bed != null && (bed.Length is < 1 or > 20 || !char.IsAsciiLetterOrDigit(bed[0]) ||
            !bed.All(c => char.IsAsciiLetterOrDigit(c) || c == '-'))) return Results.BadRequest();
        var valid = input.Kind switch
        {
            "call" => input.CallId is null && bed != null,
            "silence" or "attend" or "escalate" => input.CallId.HasValue,
            "threshold" => input.CallId is null && input.Threshold is >= 20 and <= 200,
            "sound" or "warm" or "reset" => input.CallId is null,
            _ => false
        };
        if (!valid || input.EventId == Guid.Empty || input.BootId == Guid.Empty ||
            input.UptimeMs is null or < 0 || (input.Kind != "threshold" && input.Threshold.HasValue))
            return Results.BadRequest();

        await using var connection = await database.OpenConnectionAsync(ct);
        await using var transaction = await connection.BeginTransactionAsync(ct);
        // Serialize writes, including lost-response retries from competing tabs.
        await using var gate = new NpgsqlCommand("SELECT pg_advisory_xact_lock(1053, 1)", connection, transaction);
        await gate.ExecuteNonQueryAsync(ct);
        if (input.CallId is Guid target)
        {
            await using var owner = new NpgsqlCommand("SELECT bed_id FROM calls WHERE id=$1", connection, transaction);
            owner.Parameters.AddWithValue(target);
            if (await owner.ExecuteScalarAsync(ct) is not string name || (bed != null && name != bed))
                return Results.Conflict();
            bed = name;
        }
        bed ??= "BED-01"; // Original single-bed sensor events omitted this field.
        await using var retry = new NpgsqlCommand(
            $"""
                SELECT {Fields}
                FROM simulator_events WHERE event_id = $1
                """, connection, transaction);
        retry.Parameters.AddWithValue(input.EventId);
        await using (var reader = await retry.ExecuteReaderAsync(ct))
        {
            if (await reader.ReadAsync(ct))
            {
                var stored = Event(reader);
                return stored.BootId == input.BootId && stored.UptimeMs == input.UptimeMs &&
                    stored.Kind == input.Kind && stored.Threshold == input.Threshold &&
                    stored.BedId == bed && (input.Kind == "call" || stored.CallId == input.CallId)
                    ? Results.Ok(stored) : Results.Conflict();
            }
        }

        var now = clock.GetUtcNow();
        var callId = input.CallId;
        if (input.Kind == "call" || callId.HasValue)
        {
            await using var check = new NpgsqlCommand("""
                SELECT c.call_id FROM simulator_events c
                WHERE c.kind = 'call' AND c.bed_id = $1 AND NOT EXISTS (
                    SELECT 1 FROM simulator_events e WHERE e.call_id = c.call_id AND e.kind = 'attend')
                """, connection, transaction);
            check.Parameters.AddWithValue(bed);
            var active = (Guid?)await check.ExecuteScalarAsync(ct);
            if (active != callId) return Results.Conflict();

            if (input.Kind == "call")
            {
                callId = Guid.NewGuid();
                await using var create = new NpgsqlCommand(
                    "INSERT INTO calls (id, bed_id, created_at) VALUES ($1, $2, $3)", connection, transaction);
                create.Parameters.AddWithValue(callId.Value);
                create.Parameters.AddWithValue(bed);
                create.Parameters.AddWithValue(now);
                await create.ExecuteNonQueryAsync(ct);
            }
        }

        await using var append = new NpgsqlCommand($"""
            INSERT INTO simulator_events ({Fields}) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
            ON CONFLICT (call_id, kind) DO NOTHING RETURNING {Fields}
            """, connection, transaction);
        append.Parameters.AddWithValue(input.EventId);
        append.Parameters.AddWithValue(input.BootId);
        append.Parameters.AddWithValue(input.UptimeMs.Value);
        append.Parameters.AddWithValue(input.Kind);
        append.Parameters.AddWithValue(NpgsqlDbType.Uuid, (object?)callId ?? DBNull.Value);
        append.Parameters.AddWithValue(NpgsqlDbType.Integer, (object?)input.Threshold ?? DBNull.Value);
        append.Parameters.AddWithValue(now);
        append.Parameters.AddWithValue(bed);
        SimulatorEvent result;
        await using (var reader = await append.ExecuteReaderAsync(ct))
        {
            if (!await reader.ReadAsync(ct)) return Results.Conflict();
            result = Event(reader);
        }
        await transaction.CommitAsync(ct);
        return Results.Ok(result);
    }
}
