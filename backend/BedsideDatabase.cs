using Npgsql;

namespace BedsideAssistance;

internal static class BedsideDatabase
{
    public static NpgsqlDataSource CreateDataSource(IConfiguration configuration) =>
        NpgsqlDataSource.Create(configuration.GetConnectionString("Bedside")
            ?? throw new InvalidOperationException("Configure ConnectionStrings:Bedside or start the app with Docker Compose."));
}
