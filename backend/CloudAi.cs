namespace BedsideAssistance;

internal sealed class CloudAi(IConfiguration config, HttpClient client)
{
    internal HttpClient Client => client;
    internal string? Model => config["AI_MODEL"];
    internal Uri? Endpoint => Uri.TryCreate(config["AI_ENDPOINT"],UriKind.Absolute,out var url) &&
        url.Scheme=="https" ? url : null;

    // Read just this one setting on demand. Never import a dotenv file into the app configuration.
    internal string? Key()
    {
        if (Endpoint==null || string.IsNullOrWhiteSpace(Model)) return null;
        const string prefix="OPENAI_API_KEY=";
        var key=config["AI_KEY"];
        if (Endpoint.AbsoluteUri=="https://api.openai.com/v1/chat/completions" && string.IsNullOrWhiteSpace(key))
        {
            key=config["OPENAI_API_KEY"];
            if (string.IsNullOrWhiteSpace(key) && config["OPENAI_ENV_FILE"] is string path)
            {
                try
                {
                    var line=File.ReadLines(path).FirstOrDefault(x=>x.StartsWith(prefix,StringComparison.Ordinal));
                    key=line?[prefix.Length..].Trim().Trim('"','\'');
                }
                catch (Exception e) when(e is IOException or UnauthorizedAccessException) { return null; }
            }
        }
        return string.IsNullOrWhiteSpace(key) || key.Any(char.IsWhiteSpace) ? null : key;
    }
}
