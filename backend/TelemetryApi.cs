using System.Globalization;

namespace BedsideAssistance;

internal sealed record TelemetrySample(
    string DeviceId, string BootId, long DeviceUptimeMs, double? TemperatureC, int? SoundRms,
    int SoundThresholdRms, string State, string LedMode, bool WifiConnected, string? ActiveCallId,
    DateTimeOffset ReceivedAt, uint QueuePressure = 0, int RecommendedRms = 0);

internal sealed record TelemetryHistory(DateTimeOffset ServerTime, IReadOnlyList<TelemetrySample> Samples);

internal sealed record TelemetryRequest(
    string? DeviceId, string? BootId, long? DeviceUptimeMs, double? TemperatureC, int? SoundRms,
    int? SoundThresholdRms, string? State, string? LedMode, bool? WifiConnected, string? ActiveCallId, uint QueuePressure = 0, int RecommendedRms = 0);

internal static class TelemetryApi
{
    private const int MaximumRms = 32768;

    public static void Map(RouteGroupBuilder api)
    {
        api.MapGet("/devices", async (Npgsql.NpgsqlDataSource db, HttpResponse response, CancellationToken ct) =>
        {
            response.Headers.CacheControl = "no-store";
            await using var query = db.CreateCommand("""
                SELECT DISTINCT device_id FROM telemetry
                UNION SELECT device_id FROM incidents ORDER BY device_id
                """);
            await using var rows = await query.ExecuteReaderAsync(ct);
            var devices = new List<string>();
            while (await rows.ReadAsync(ct)) devices.Add(rows.GetString(0));
            return Results.Ok(devices);
        });
        api.MapPost("/telemetry", Receive);
        api.MapGet("/devices/{deviceId}/telemetry", Read);
    }

    private static async Task<IResult> Receive(
        TelemetryRequest request, TelemetryStore store, TimeProvider clock, CancellationToken cancellationToken)
    {
        var errors = Validate(request);
        if (errors.Count != 0)
        {
            return Results.ValidationProblem(errors);
        }

        await store.AppendAsync(new TelemetrySample(
            request.DeviceId!, request.BootId!, request.DeviceUptimeMs!.Value,
            request.TemperatureC, request.SoundRms, request.SoundThresholdRms!.Value,
            request.State!, request.LedMode!, request.WifiConnected!.Value, request.ActiveCallId,
            clock.GetUtcNow(), request.QueuePressure, request.RecommendedRms), cancellationToken);
        return Results.NoContent();
    }

    private static async Task<IResult> Read(
        string deviceId, TelemetryStore store, TimeProvider clock, HttpResponse response, CancellationToken cancellationToken)
    {
        response.Headers.CacheControl = "no-store";
        if (!IsIdentifier(deviceId))
        {
            return Results.ValidationProblem(new Dictionary<string, string[]> { ["deviceId"] = [IdentifierError] });
        }

        var samples = await store.ReadHistoryAsync(deviceId, cancellationToken);
        return Results.Ok(new TelemetryHistory(clock.GetUtcNow(), samples));
    }

    private static Dictionary<string, string[]> Validate(TelemetryRequest request)
    {
        var errors = new Dictionary<string, string[]>();
        if (!IsIdentifier(request.DeviceId))
            errors["deviceId"] = [IdentifierError];
        if (!IsIdentifier(request.BootId))
            errors["bootId"] = [IdentifierError];
        if (request.DeviceUptimeMs is null or < 0)
            errors["deviceUptimeMs"] = ["Provide a nonnegative uptime in milliseconds."];
        if (request.TemperatureC is { } temperature && (!double.IsFinite(temperature) || temperature is < -40 or > 125))
            errors["temperatureC"] = ["Use a temperature from −40 to 125 °C, or null if unavailable."];
        if (request.RecommendedRms != 0 && request.RecommendedRms is < 20 or > 200)
            errors["recommendedRms"] = ["Expected 20–200 RMS or zero when unavailable."];
        if (request.SoundRms is < 0 or > MaximumRms)
            errors["soundRms"] = ["Use an RMS value from 0 to 32768, or null if unavailable."];
        if (request.SoundThresholdRms is null or < 1 or > MaximumRms)
            errors["soundThresholdRms"] = ["Provide an RMS threshold from 1 to 32768."];
        if (request.State is not ("NORMAL" or "WARNING" or "CRITICAL"))
            errors["state"] = ["Use NORMAL, WARNING, or CRITICAL."];
        else if (!LedMatchesState(request.State, request.LedMode))
            errors["ledMode"] = ["Provide a LED mode that matches the device state."];
        if (request.WifiConnected is null)
            errors["wifiConnected"] = ["Provide the board's Wi-Fi status."];
        if (request.ActiveCallId is not null && !HasMatchingCallId(request))
            errors["activeCallId"] = ["Use deviceId/bootId/sequence for an active CRITICAL call."];
        return errors;
    }

    private const string IdentifierError = "Use 1 to 64 ASCII letters, digits, hyphens, or underscores.";

    internal static bool IsIdentifier(string? value) =>
        value is { Length: >= 1 and <= 64 } &&
        value.All(character => char.IsAsciiLetterOrDigit(character) || character is '-' or '_');

    private static bool LedMatchesState(string state, string? ledMode) => state switch
    {
        "NORMAL" => ledMode is "OFF" or "RECORDING",
        "WARNING" => ledMode is "SLOW" or "RECORDING",
        "CRITICAL" => ledMode is "FAST" or "SILENCED" or "ACKNOWLEDGED",
        _ => false
    };

    private static bool HasMatchingCallId(TelemetryRequest request)
    {
        if (request.State != "CRITICAL" || request.ActiveCallId is not { Length: <= 150 } callId)
        {
            return false;
        }

        var parts = callId.Split('/');
        return parts.Length == 3 && parts[0] == request.DeviceId && parts[1] == request.BootId &&
            ulong.TryParse(parts[2], NumberStyles.None, CultureInfo.InvariantCulture, out var sequence) && sequence > 0;
    }
}
