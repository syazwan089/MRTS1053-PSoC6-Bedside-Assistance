using System.Data;
using Npgsql;
using NpgsqlTypes;

namespace BedsideAssistance;

internal sealed class TelemetryStore(NpgsqlDataSource database)
{
    private const int HistoryLimit = 120;

    public async Task InitializeAsync()
    {
        await using var command = database.CreateCommand("""
            CREATE TABLE IF NOT EXISTS telemetry (
                id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
                device_id TEXT NOT NULL,
                boot_id TEXT NOT NULL,
                device_uptime_ms BIGINT NOT NULL,
                temperature_c DOUBLE PRECISION,
                sound_rms INTEGER,
                sound_threshold_rms INTEGER NOT NULL,
                state TEXT NOT NULL,
                led_mode TEXT NOT NULL,
                wifi_connected BOOLEAN NOT NULL,
                active_call_id TEXT,
                received_at TIMESTAMPTZ NOT NULL
            );
            ALTER TABLE telemetry ADD COLUMN IF NOT EXISTS recommended_rms INTEGER NOT NULL DEFAULT 0;
            ALTER TABLE telemetry ADD COLUMN IF NOT EXISTS queue_pressure BIGINT NOT NULL DEFAULT 0;
            CREATE INDEX IF NOT EXISTS telemetry_by_device ON telemetry (device_id, id DESC);
            """);
        await command.ExecuteNonQueryAsync();
    }

    public async Task AppendAsync(TelemetrySample sample, CancellationToken cancellationToken)
    {
        await using var connection = await database.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(IsolationLevel.ReadCommitted, cancellationToken);
        // Serialize insert and pruning for each device so concurrent uploads obey the same history limit.
        await using (var deviceLock = new NpgsqlCommand(
            "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", connection, transaction))
        {
            deviceLock.Parameters.AddWithValue(sample.DeviceId);
            await deviceLock.ExecuteNonQueryAsync(cancellationToken);
        }

        await using var command = connection.CreateCommand();
        command.Transaction = transaction;
        command.CommandText = """
            INSERT INTO telemetry (
                device_id, boot_id, device_uptime_ms, temperature_c, sound_rms, sound_threshold_rms,
                state, led_mode, wifi_connected, active_call_id, received_at, queue_pressure, recommended_rms
            ) VALUES (@device, @boot, @uptime, @temp, @rms, @threshold, @state, @led, @wifi, @call, @receipt, @pressure, @recommended);

            INSERT INTO experiment_samples(run_id,sample)
            SELECT id,@sample FROM experiments WHERE device_id=@device
                AND stopped_at IS NULL AND started_at<=@receipt FOR SHARE;

            DELETE FROM telemetry WHERE device_id = @device AND id < (
                SELECT id FROM telemetry WHERE device_id = @device ORDER BY id DESC LIMIT 1 OFFSET @offset
            );
            """;
        command.Parameters.AddWithValue("device", sample.DeviceId);
        command.Parameters.AddWithValue("boot", sample.BootId);
        command.Parameters.AddWithValue("uptime", sample.DeviceUptimeMs);
        command.Parameters.AddWithValue("temp", NpgsqlDbType.Double, (object?)sample.TemperatureC ?? DBNull.Value);
        command.Parameters.AddWithValue("rms", NpgsqlDbType.Integer, (object?)sample.SoundRms ?? DBNull.Value);
        command.Parameters.AddWithValue("threshold", sample.SoundThresholdRms);
        command.Parameters.AddWithValue("state", sample.State);
        command.Parameters.AddWithValue("led", sample.LedMode);
        command.Parameters.AddWithValue("wifi", sample.WifiConnected);
        command.Parameters.AddWithValue("call", NpgsqlDbType.Text, (object?)sample.ActiveCallId ?? DBNull.Value);
        command.Parameters.AddWithValue("receipt", sample.ReceivedAt);
        command.Parameters.AddWithValue("recommended", sample.RecommendedRms);
        command.Parameters.AddWithValue("pressure", (long)sample.QueuePressure);
        command.Parameters.AddWithValue("sample", NpgsqlDbType.Jsonb,
            System.Text.Json.JsonSerializer.Serialize(sample, System.Text.Json.JsonSerializerOptions.Web));
        command.Parameters.AddWithValue("offset", HistoryLimit - 1);
        await command.ExecuteNonQueryAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
    }

    public async Task<IReadOnlyList<TelemetrySample>> ReadHistoryAsync(string deviceId, CancellationToken cancellationToken)
    {
        await using var command = database.CreateCommand("""
            SELECT device_id, boot_id, device_uptime_ms, temperature_c, sound_rms, sound_threshold_rms,
                   state, led_mode, wifi_connected, active_call_id, received_at, queue_pressure, recommended_rms
            FROM telemetry WHERE device_id = $1 ORDER BY id DESC LIMIT $2
            """);
        command.Parameters.AddWithValue(deviceId);
        command.Parameters.AddWithValue(HistoryLimit);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        var samples = new List<TelemetrySample>();
        while (await reader.ReadAsync(cancellationToken))
        {
            samples.Add(new TelemetrySample(
                reader.GetString(0), reader.GetString(1), reader.GetInt64(2),
                reader.IsDBNull(3) ? null : reader.GetDouble(3),
                reader.IsDBNull(4) ? null : reader.GetInt32(4),
                reader.GetInt32(5), reader.GetString(6), reader.GetString(7), reader.GetBoolean(8),
                reader.IsDBNull(9) ? null : reader.GetString(9), reader.GetFieldValue<DateTimeOffset>(10), (uint)reader.GetInt64(11), reader.GetInt32(12)));
        }

        samples.Reverse();
        return samples;
    }
}
