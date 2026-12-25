using Npgsql;
using System.Text.Json;

namespace BedsideAssistance;

internal static class ExperimentApi
{
    private record Start(string? Name);
    private record Run(Guid Id, string Name, DateTimeOffset StartedAt, DateTimeOffset? StoppedAt);

    public static async Task MapAsync(WebApplication app)
    {
        var db = app.Services.GetRequiredService<NpgsqlDataSource>();
        await using var schema = db.CreateCommand("""
            CREATE TABLE IF NOT EXISTS experiments (
                id uuid PRIMARY KEY, device_id text NOT NULL, name text NOT NULL,
                started_at timestamptz NOT NULL DEFAULT clock_timestamp(), stopped_at timestamptz
            );
            CREATE UNIQUE INDEX IF NOT EXISTS one_active_experiment
                ON experiments(device_id) WHERE stopped_at IS NULL;
            CREATE TABLE IF NOT EXISTS experiment_samples (
                seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
                run_id uuid NOT NULL REFERENCES experiments(id), sample jsonb NOT NULL
            );
            CREATE INDEX IF NOT EXISTS samples_by_run ON experiment_samples(run_id,seq);
            """);
        await schema.ExecuteNonQueryAsync();
        var api = app.MapGroup("/api/v1/devices/{deviceId}/experiments");
        api.MapPost("", async (string deviceId, Start input, CancellationToken ct) =>
        {
            if (!TelemetryApi.IsIdentifier(deviceId) || input.Name?.Trim() is not {Length: >0 and <=80} name)
                return Results.BadRequest();
            var id = Guid.NewGuid();
            await using var cmd = db.CreateCommand("""
                INSERT INTO experiments(id,device_id,name)
                SELECT $1,$2,$3 WHERE EXISTS(SELECT FROM telemetry WHERE device_id=$2)
                ON CONFLICT DO NOTHING
                """);
            cmd.Parameters.AddWithValue(id);
            cmd.Parameters.AddWithValue(deviceId);
            cmd.Parameters.AddWithValue(name);
            return await cmd.ExecuteNonQueryAsync(ct)==1 ? Results.Ok(new {id}) : Results.Conflict();
        });
        api.MapPost("/{id:guid}/stop", async (string deviceId, Guid id, CancellationToken ct) =>
        {
            await using var cmd=db.CreateCommand("""
                UPDATE experiments SET stopped_at=clock_timestamp()
                WHERE device_id=$1 AND id=$2 AND stopped_at IS NULL
                """);
            cmd.Parameters.AddWithValue(deviceId);
            cmd.Parameters.AddWithValue(id);
            return await cmd.ExecuteNonQueryAsync(ct)==1 ? Results.Ok(new {id}) : Results.Conflict();
        });
        api.MapGet("", async (string deviceId, HttpResponse response, CancellationToken ct) =>
        {
            response.Headers.CacheControl="no-store";
            await using var cmd=db.CreateCommand("""
                SELECT id,name,started_at,stopped_at FROM experiments WHERE device_id=$1 ORDER BY started_at DESC
                """);
            cmd.Parameters.AddWithValue(deviceId);
            await using var reader=await cmd.ExecuteReaderAsync(ct);
            var runs=new List<Run>();
            while (await reader.ReadAsync(ct))
                runs.Add(new(reader.GetGuid(0),reader.GetString(1),reader.GetFieldValue<DateTimeOffset>(2),
                    reader.IsDBNull(3) ? null : reader.GetFieldValue<DateTimeOffset>(3)));
            return runs;
        });
        api.MapGet("/{id:guid}", async (string deviceId, Guid id, HttpResponse response, CancellationToken ct) =>
        {
            response.Headers.CacheControl="no-store";
            await using var cmd=db.CreateCommand("""
                SELECT s.sample FROM experiment_samples s JOIN experiments e ON e.id=s.run_id
                WHERE e.device_id=$1 AND e.id=$2 ORDER BY s.seq
                """);
            cmd.Parameters.AddWithValue(deviceId);
            cmd.Parameters.AddWithValue(id);
            await using var reader=await cmd.ExecuteReaderAsync(ct);
            var samples=new List<JsonElement>();
            while (await reader.ReadAsync(ct)) samples.Add(reader.GetFieldValue<JsonElement>(0));
            return samples;
        });
    }
}
