using Npgsql;

namespace BedsideAssistance;

internal sealed record BedCall(Guid Id, string BedId, DateTimeOffset CreatedAt, DateTimeOffset? AcknowledgedAt);

internal sealed class CallStore(NpgsqlDataSource database)
{
    public async Task InitializeAsync()
    {
        await using var command = database.CreateCommand("""
            CREATE TABLE IF NOT EXISTS calls (
                id UUID PRIMARY KEY,
                bed_id TEXT NOT NULL,
                created_at TIMESTAMPTZ NOT NULL,
                acknowledged_at TIMESTAMPTZ
            );
            """);
        await command.ExecuteNonQueryAsync();
    }

    public async Task<BedCall> CreateAsync(string bedId, DateTimeOffset now, CancellationToken cancellationToken)
    {
        await using var command = database.CreateCommand("""
            INSERT INTO calls (id, bed_id, created_at)
            VALUES ($1, $2, $3)
            RETURNING id, bed_id, created_at, acknowledged_at
            """);
        command.Parameters.AddWithValue(Guid.NewGuid());
        command.Parameters.AddWithValue(bedId);
        command.Parameters.AddWithValue(now);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        // Use the stored timestamp so the creation response matches subsequent reads.
        if (!await reader.ReadAsync(cancellationToken))
            throw new InvalidOperationException("The call insert did not return a row.");
        return ReadCall(reader);
    }

    public async Task<IReadOnlyList<BedCall>> ListAsync(CancellationToken cancellationToken)
    {
        await using var command = database.CreateCommand("""
            SELECT id, bed_id, created_at, acknowledged_at
            FROM calls
            ORDER BY created_at DESC, id
            """);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        var calls = new List<BedCall>();
        while (await reader.ReadAsync(cancellationToken))
        {
            calls.Add(ReadCall(reader));
        }

        return calls;
    }

    public async Task<BedCall?> FindAsync(Guid id, CancellationToken cancellationToken)
    {
        await using var command = database.CreateCommand("""
            SELECT id, bed_id, created_at, acknowledged_at FROM calls WHERE id = $1
            """);
        command.Parameters.AddWithValue(id);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        return await reader.ReadAsync(cancellationToken) ? ReadCall(reader) : null;
    }

    public async Task<BedCall?> AcknowledgeAsync(Guid id, DateTimeOffset now, CancellationToken cancellationToken)
    {
        await using var command = database.CreateCommand("""
            UPDATE calls
            SET acknowledged_at = COALESCE(acknowledged_at, $2)
            WHERE id = $1
            RETURNING id, bed_id, created_at, acknowledged_at
            """);
        command.Parameters.AddWithValue(id);
        command.Parameters.AddWithValue(now);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        return await reader.ReadAsync(cancellationToken) ? ReadCall(reader) : null;
    }

    private static BedCall ReadCall(NpgsqlDataReader reader) =>
        new(reader.GetGuid(0), reader.GetString(1), reader.GetFieldValue<DateTimeOffset>(2),
            reader.IsDBNull(3) ? null : reader.GetFieldValue<DateTimeOffset>(3));
}
