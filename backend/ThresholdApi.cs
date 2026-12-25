using Npgsql;
using NpgsqlTypes;

namespace BedsideAssistance;

internal static class ThresholdApi
{
    private sealed record Change(Guid CommandId, int SoundThresholdRms);
    private sealed record Report(Guid CommandId, string DeviceId, string Status, int? AppliedThresholdRms, string? CallId);

    public static async Task MapAsync(WebApplication app)
    {
        var database = app.Services.GetRequiredService<NpgsqlDataSource>();
        await using var create = database.CreateCommand("""
            DO $$
            BEGIN
                IF to_regclass('threshold_commands') IS NOT NULL AND to_regclass('device_commands') IS NULL THEN
                    ALTER TABLE threshold_commands RENAME TO device_commands;
                    ALTER TABLE device_commands ALTER COLUMN threshold DROP NOT NULL,
                        ADD COLUMN call_id TEXT UNIQUE REFERENCES incidents(call_id),
                        DROP CONSTRAINT threshold_commands_status_check,
                        ADD CHECK (status IN ('applied','already_attended','rejected')),
                        ADD CHECK ((threshold IS NULL) <> (call_id IS NULL));
                END IF;
            END $$;
            CREATE TABLE IF NOT EXISTS device_commands (
                seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
                command_id UUID UNIQUE NOT NULL,
                device_id TEXT NOT NULL,
                threshold INTEGER CHECK (threshold BETWEEN 20 AND 200),
                call_id TEXT UNIQUE REFERENCES incidents(call_id),
                CHECK ((threshold IS NULL) <> (call_id IS NULL)),
                requested_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
                status TEXT CHECK (status IN ('applied','already_attended','rejected')),
                observed_at TIMESTAMPTZ
            );
            CREATE INDEX IF NOT EXISTS threshold_pending
                ON device_commands(device_id,seq) WHERE status IS NULL;
            """);
        await create.ExecuteNonQueryAsync();
        var api = app.MapGroup("/api/v1");
        api.MapPost("/devices/{deviceId}/threshold", Enqueue);
        api.MapGet("/devices/{deviceId}/threshold", Latest);
        api.MapGet("/commands", Poll);
        api.MapPost("/command-results", Complete);
    }

    private static async Task<IResult> Enqueue(string deviceId, Change change, NpgsqlDataSource db, CancellationToken ct)
    {
        if (!TelemetryApi.IsIdentifier(deviceId) || change.CommandId == Guid.Empty ||
            change.SoundThresholdRms is < 20 or > 200) return Results.BadRequest();
        await using var insert = db.CreateCommand("""
            INSERT INTO device_commands(command_id,device_id,threshold) VALUES ($1,$2,$3)
            ON CONFLICT (command_id) DO UPDATE SET command_id = EXCLUDED.command_id
            WHERE device_commands.device_id = EXCLUDED.device_id AND device_commands.threshold = EXCLUDED.threshold
            RETURNING command_id
            """);
        insert.Parameters.AddWithValue(change.CommandId);
        insert.Parameters.AddWithValue(deviceId);
        insert.Parameters.AddWithValue(change.SoundThresholdRms);
        return await insert.ExecuteScalarAsync(ct) == null ? Results.Conflict() : Results.Accepted(value: change);
    }

    private static async Task<IResult> Latest(string deviceId, NpgsqlDataSource db, HttpResponse response, CancellationToken ct)
    {
        response.Headers.CacheControl = "no-store";
        if (!TelemetryApi.IsIdentifier(deviceId)) return Results.BadRequest();
        await using var query = db.CreateCommand("""
            SELECT command_id,threshold,status,requested_at,observed_at FROM device_commands
            WHERE device_id=$1 AND call_id IS NULL ORDER BY seq DESC LIMIT 1
            """);
        query.Parameters.AddWithValue(deviceId);
        await using var reader = await query.ExecuteReaderAsync(ct);
        if (!await reader.ReadAsync(ct)) return Results.Ok(new { status = "none" });
        return Results.Ok(new {
            commandId = reader.GetGuid(0), soundThresholdRms = reader.GetInt32(1),
            status = reader.IsDBNull(2) ? "pending" : reader.GetString(2),
            requestedAt = reader.GetFieldValue<DateTimeOffset>(3),
            observedAt = reader.IsDBNull(4) ? (DateTimeOffset?)null : reader.GetFieldValue<DateTimeOffset>(4)
        });
    }

    private static async Task<IResult> Poll(string deviceId, NpgsqlDataSource db, HttpResponse response, CancellationToken ct)
    {
        response.Headers.CacheControl = "no-store";
        if (!TelemetryApi.IsIdentifier(deviceId)) return Results.BadRequest();
        await using var query = db.CreateCommand("""
            SELECT command_id,threshold,call_id FROM device_commands
            WHERE device_id=$1 AND status IS NULL ORDER BY seq LIMIT 1
            """);
        query.Parameters.AddWithValue(deviceId);
        await using var row = await query.ExecuteReaderAsync(ct);
        if (!await row.ReadAsync(ct))
        {
            await row.DisposeAsync();
            return Results.NoContent();
        }
        // Fixed, compact wire format for the bounded parser on the MCU.
        if (!row.IsDBNull(2))
        {
            var ack = new { commandId = row.GetGuid(0), type = "ACKNOWLEDGE_CALL", callId = row.GetString(2) };
            return Results.Bytes(System.Text.Json.JsonSerializer.SerializeToUtf8Bytes(ack), "application/json");
        }
        var body = System.Text.Json.JsonSerializer.SerializeToUtf8Bytes(new {
            commandId = row.GetGuid(0), type = "SET_THRESHOLD", soundThresholdRms = row.GetInt32(1)
        });
        return Results.Bytes(body, "application/json");
    }

    private static async Task<IResult> Complete(Report report, NpgsqlDataSource db, CancellationToken ct)
    {
        if (!TelemetryApi.IsIdentifier(report.DeviceId) || report.CommandId == Guid.Empty ||
            report.Status is not ("applied" or "rejected" or "already_attended") ||
            (report.Status=="already_attended" && report.CallId==null) ||
            (report.CallId != null ? report.AppliedThresholdRms.HasValue :
            (report.Status == "applied") != report.AppliedThresholdRms.HasValue))
            return Results.BadRequest();

        await using var update = db.CreateCommand("""
            UPDATE device_commands SET status=$3, observed_at=COALESCE(observed_at,clock_timestamp())
            WHERE command_id=$1 AND device_id=$2 AND (status IS NULL OR status=$3)
              AND call_id IS NOT DISTINCT FROM $5 AND (call_id IS NOT NULL OR $3='rejected' OR threshold=$4)
            RETURNING command_id
            """);
        update.Parameters.AddWithValue(report.CommandId);
        update.Parameters.AddWithValue(report.DeviceId);
        update.Parameters.AddWithValue(report.Status);
        update.Parameters.AddWithValue(NpgsqlDbType.Integer, (object?)report.AppliedThresholdRms ?? DBNull.Value);
        update.Parameters.AddWithValue(NpgsqlDbType.Text, (object?)report.CallId ?? DBNull.Value);
        if (await update.ExecuteScalarAsync(ct)!=null) return Results.NoContent();
        return Results.Conflict();
    }
}
