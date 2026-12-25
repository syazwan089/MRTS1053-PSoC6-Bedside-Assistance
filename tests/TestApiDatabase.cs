using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using Npgsql;

namespace BedsideAssistance.Tests;

internal sealed class TestApiDatabase : IDisposable
{
    private readonly string schema = $"test_{Guid.NewGuid():N}";
    private readonly string adminConnectionString;

    public TestApiDatabase()
    {
        var configured = Environment.GetEnvironmentVariable("ConnectionStrings__Bedside")
            ?? throw new InvalidOperationException("Run the integration tests with docker compose run --rm --build tests.");
        var settings = new NpgsqlConnectionStringBuilder(configured) { Pooling = false, SearchPath = null };
        adminConnectionString = settings.ConnectionString;
        ExecuteSchemaStatement($"CREATE SCHEMA {schema}");
        settings.SearchPath = schema;
        ConnectionString = settings.ConnectionString;
    }

    public string ConnectionString { get; }

    public WebApplicationFactory<Program> StartApi() =>
        new WebApplicationFactory<Program>().WithWebHostBuilder(builder =>
            builder.ConfigureAppConfiguration((_, configuration) => configuration.AddInMemoryCollection(
                new Dictionary<string, string?> { ["ConnectionStrings:Bedside"] = ConnectionString })));

    private void ExecuteSchemaStatement(string sql)
    {
        using var connection = new NpgsqlConnection(adminConnectionString);
        connection.Open();
        using var command = new NpgsqlCommand(sql, connection);
        command.ExecuteNonQuery();
    }

    public void Dispose() => ExecuteSchemaStatement($"DROP SCHEMA {schema} CASCADE");
}
