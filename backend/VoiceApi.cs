using Npgsql;

namespace BedsideAssistance;

internal static class VoiceApi
{
    private sealed record Start(string CallId);
    private sealed record Duration(int Seconds);
    private sealed record Edit(string Text);

    internal static NpgsqlCommand Query(NpgsqlDataSource db, string sql, params object[] args)
    {
        var cmd = db.CreateCommand(sql);
        foreach (var arg in args) cmd.Parameters.AddWithValue(arg);
        return cmd;
    }

    public static async Task MapAsync(WebApplication app)
    {
        await using var schema = app.Services.GetRequiredService<NpgsqlDataSource>().CreateCommand("""
            CREATE TABLE IF NOT EXISTS voice_notes (
                clip UUID PRIMARY KEY, call_id TEXT UNIQUE NOT NULL REFERENCES incidents(call_id),
                state TEXT NOT NULL DEFAULT 'ready', transcript TEXT, chunks INT NOT NULL DEFAULT 0,
                short_tail BOOLEAN NOT NULL DEFAULT FALSE, result TEXT,
                expires TIMESTAMPTZ NOT NULL DEFAULT now()+interval '90 seconds',
                lease TIMESTAMPTZ
            );
            ALTER TABLE voice_notes ADD COLUMN IF NOT EXISTS seconds INT NOT NULL DEFAULT 180;
            ALTER TABLE voice_notes ADD COLUMN IF NOT EXISTS speech_language TEXT NOT NULL DEFAULT 'auto';
            ALTER TABLE voice_notes ADD COLUMN IF NOT EXISTS original_text TEXT;
            UPDATE voice_notes SET original_text=transcript WHERE original_text IS NULL AND transcript IS NOT NULL;
            CREATE TABLE IF NOT EXISTS recording_settings (
                singleton BOOLEAN PRIMARY KEY CHECK(singleton),
                seconds INT NOT NULL CHECK(seconds BETWEEN 60 AND 300 AND seconds%60=0)
            );
            INSERT INTO recording_settings VALUES (TRUE,180) ON CONFLICT DO NOTHING;
            CREATE TABLE IF NOT EXISTS voice_chunks (
                clip UUID REFERENCES voice_notes ON DELETE CASCADE, part INT, pcm BYTEA NOT NULL,
                PRIMARY KEY(clip,part)
            );
            """);
        await schema.ExecuteNonQueryAsync();
        var api = app.MapGroup("/api/v1/voice");
        api.MapGet("", async (string callId, HttpResponse response, NpgsqlDataSource db, CancellationToken ct) =>
        {
            response.Headers.CacheControl = "no-store";
            await using var cmd = Query(db, """
                SELECT clip,state,transcript,
                    greatest(0,ceil(extract(epoch from expires-now()))::int-5), seconds, chunks, speech_language,
                    EXISTS(SELECT 1 FROM voice_chunks c WHERE c.clip=voice_notes.clip),original_text
                FROM voice_notes WHERE call_id=$1 AND expires>now()
                """,callId);
            await using var row = await cmd.ExecuteReaderAsync(ct);
            if (!await row.ReadAsync(ct)) return Results.Ok(new {state="off"});
            var draft=row.IsDBNull(2)?"":row.GetString(2);
            return Results.Ok(new {original=row.IsDBNull(8)?"":row.GetString(8),findings=CareApi.Findings(draft),clip=row.GetGuid(0),state=row.GetString(1),remaining=row.GetString(1)=="ready"?row.GetInt32(3):0,
                language=row.GetString(6),hasAudio=row.GetBoolean(7),seconds=row.GetInt32(4), chunks=row.GetInt32(5), text=row.IsDBNull(2) ? "" : row.GetString(2)});
        });
        api.MapGet("/duration", async (NpgsqlDataSource db, HttpResponse response, CancellationToken ct) =>
        {
            response.Headers.CacheControl="no-store";
            await using var cmd=db.CreateCommand("SELECT seconds FROM recording_settings");
            return Results.Ok(new Duration((int)(await cmd.ExecuteScalarAsync(ct))!));
        });
        api.MapPut("/duration", async (Duration duration, NpgsqlDataSource db, CancellationToken ct) =>
        {
            if (duration.Seconds is <60 or >300 || duration.Seconds%60!=0) return Results.BadRequest();
            await using var cmd=Query(db,"UPDATE recording_settings SET seconds=$1",duration.Seconds);
            await cmd.ExecuteNonQueryAsync(ct);
            return Results.Ok(duration);
        });
        // Device requests an upload ID only after its physical start gesture.
        api.MapPost("/start", async (Start start, NpgsqlDataSource db, CancellationToken ct) =>
        {
            if (string.IsNullOrWhiteSpace(start.CallId)) return Results.BadRequest();
            await using var cmd=Query(db,"""
                INSERT INTO voice_notes(clip,call_id,seconds,state,expires)
                SELECT $1,i.call_id,s.seconds,'ready',now()+interval '60 seconds'
                FROM incidents i JOIN incident_events e USING(call_id) CROSS JOIN recording_settings s
                WHERE i.call_id=$2 AND i.attended AND e.kind='ATTENDANCE_RECORDED'
                    AND e.received_at>now()-interval '125 seconds'
                ON CONFLICT(call_id) DO UPDATE SET call_id=excluded.call_id
                    WHERE voice_notes.state='ready' AND voice_notes.expires>now()
                RETURNING clip,seconds
                """,Guid.NewGuid(),start.CallId);
            await using var row=await cmd.ExecuteReaderAsync(ct);
            if (!await row.ReadAsync(ct)) return Results.Conflict();
            return Results.Ok(new {commandId=row.GetGuid(0),seconds=row.GetInt32(1)});
        });
        api.MapPost("/{clip:guid}/chunks/{part:int}", Upload);
        api.MapPost("/{clip:guid}/finish/{count:int}", async (Guid clip,int count,NpgsqlDataSource db,CancellationToken ct) =>
        {
            await using var cmd=Query(db,"""
                UPDATE voice_notes SET state=CASE WHEN state='uploading' THEN 'queued' ELSE state END,
                    expires=CASE WHEN state='uploading' THEN now()+interval '24 hours' ELSE expires END
                WHERE clip=$1 AND chunks=$2 AND chunks>0 AND expires>now()
                    AND state IN ('uploading','queued','transcribing','failed','review','approved')
                """,clip,count);
            return await cmd.ExecuteNonQueryAsync(ct)==1 ? Results.NoContent() : Results.Conflict();
        });
        api.MapPost("/{clip:guid}/partial/{count:int}",async (Guid clip,int count,NpgsqlDataSource db,CancellationToken ct) =>
        {
            await using var cmd=Query(db,"""
                UPDATE voice_notes SET state='partial',expires=CASE WHEN state='uploading'
                    THEN now()+interval '24 hours' ELSE expires END
                WHERE clip=$1 AND chunks=$2 AND chunks>0 AND state IN ('uploading','partial') AND expires>now()
                """,clip,count);
            return await cmd.ExecuteNonQueryAsync(ct)==1 ? Results.NoContent() : Results.Conflict();
        });
        api.MapGet("/{clip:guid}/audio.wav", Download);
        api.MapPost("/{clip:guid}/approve", async (Guid clip,Edit edit,NpgsqlDataSource db,CancellationToken ct) =>
        {
            if (string.IsNullOrWhiteSpace(edit.Text) || edit.Text.Length>4000) return Results.BadRequest();
            return await CareApi.Save(db,clip,edit.Text.Trim(),true,ct) ? Results.Ok(new {state="approved"}) : Results.Conflict();
        });
        api.MapPost("/{clip:guid}/retry", async (Guid clip,string? language,NpgsqlDataSource db,CancellationToken ct) =>
        {
            language ??= "auto";
            if (language is not ("auto" or "ms" or "en")) return Results.BadRequest();
            await using var cmd=Query(db,"""
                UPDATE voice_notes SET state='queued',speech_language=$2
                WHERE clip=$1 AND state IN ('failed','review') AND expires>now() RETURNING clip
                """,clip,language);
            return await cmd.ExecuteNonQueryAsync(ct)==1 ? Results.Ok(new {state="queued"}) : Results.Conflict();
        });
        api.MapDelete("/{clip:guid}", async (Guid clip,NpgsqlDataSource db,CancellationToken ct) =>
        {
            await using var cmd=Query(db,"DELETE FROM voice_notes WHERE clip=$1",clip);
            await cmd.ExecuteNonQueryAsync(ct);
            return Results.Ok(new {state="off"});
        });
    }

    private static async Task<IResult> Download(Guid clip,HttpRequest request,HttpResponse response,NpgsqlDataSource db,CancellationToken ct)
    {
        response.Headers.CacheControl="private, no-store";
        if (request.Host.Host is not ("localhost" or "127.0.0.1" or "[::1]")) return Results.NotFound();
        await using var cmd=Query(db,"""
            SELECT n.state,string_agg(c.pcm,''::bytea ORDER BY part)
            FROM voice_notes n JOIN voice_chunks c USING(clip)
            WHERE n.clip=$1 AND n.expires>now() AND n.state NOT IN ('ready','uploading')
            GROUP BY n.state,n.chunks HAVING count(*)=n.chunks
            """,clip);
        await using var row=await cmd.ExecuteReaderAsync(ct);
        if (!await row.ReadAsync(ct)) return Results.NotFound();
        var pcm=row.GetFieldValue<byte[]>(1);
        using var stream=new MemoryStream(44+pcm.Length);
        using var writer=new BinaryWriter(stream);
        writer.Write("RIFF"u8); writer.Write(36+pcm.Length); writer.Write("WAVEfmt "u8);
        writer.Write(16); writer.Write((short)1); writer.Write((short)1);
        writer.Write(16000); writer.Write(32000); writer.Write((short)2); writer.Write((short)16);
        writer.Write("data"u8); writer.Write(pcm.Length); writer.Write(pcm);
        var suffix=row.GetString(0)=="partial" ? "-partial" : "";
        return Results.File(stream.GetBuffer(),"audio/wav",$"bedside-{clip:N}{suffix}.wav",enableRangeProcessing:true);
    }

    private static async Task<IResult> Upload(Guid clip,int part,HttpRequest req,NpgsqlDataSource db,CancellationToken ct)
    {
        if (part is <0 or >=1500 || req.ContentLength is not (>=640 and <=6400) ||
            req.ContentLength%640!=0 || req.ContentType!="application/octet-stream") return Results.BadRequest();
        byte[] bytes=new byte[req.ContentLength.Value];
        await req.Body.ReadExactlyAsync(bytes,ct);
        // Advance the cursor and store PCM atomically. A lost receipt can replay only identical bytes.
        await using var cmd=Query(db,"""
            WITH advance AS (
                UPDATE voice_notes n SET state='uploading',chunks=chunks+1,short_tail=octet_length($3::bytea)<6400,
                    expires=now()+interval '60 seconds'
                FROM incidents i WHERE i.call_id=n.call_id AND i.attended AND n.clip=$1 AND chunks=$2
                    AND chunks < seconds*5 AND state IN ('ready','uploading') AND NOT short_tail AND expires>now()
                RETURNING n.clip
            ), saved AS (
                INSERT INTO voice_chunks SELECT clip,$2,$3 FROM advance RETURNING clip
            )
            SELECT clip FROM saved UNION ALL SELECT clip FROM voice_chunks WHERE clip=$1 AND part=$2 AND pcm=$3
            """,clip,part,bytes);
        return await cmd.ExecuteScalarAsync(ct)!=null ? Results.NoContent() : Results.Conflict();
    }
}

internal sealed class Transcriber(NpgsqlDataSource db,IConfiguration config,ILogger<Transcriber> log) : BackgroundService
{
    internal const string WorkerUrl="http://transcription:8090/transcribe";
    private static readonly HttpClient Speech = new(new HttpClientHandler {AllowAutoRedirect=false,UseProxy=false,UseCookies=false})
        {Timeout=TimeSpan.FromMinutes(5)};
    private sealed record Draft(string Text);

    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            try
            {
                await using var sweep=db.CreateCommand("""
                    UPDATE voice_notes SET state='partial',expires=now()+interval '24 hours'
                        WHERE state='uploading' AND chunks>0 AND expires<=now();
                    DELETE FROM voice_notes WHERE expires<=now() AND state<>'uploading';
                    """);
                await sweep.ExecuteNonQueryAsync(ct);
                if (config["SPEECH_URL"] == WorkerUrl) await Process(ct);
            }
            catch (Exception ex) when (!ct.IsCancellationRequested)
            {
                log.LogWarning("Voice queue unavailable ({Kind})",ex.GetType().Name);
            }
            await Task.Delay(2000,ct);
        }
    }

    private async Task Process(CancellationToken ct)
    {
        await using var claim=db.CreateCommand("""
            UPDATE voice_notes SET state='transcribing',lease=now()+interval '6 minutes'
            WHERE clip=(SELECT clip FROM voice_notes WHERE expires>now() AND
                (state='queued' OR (state='transcribing' AND lease<now()))
                ORDER BY expires LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING clip,speech_language
            """);
        Guid id;
        string language;
        await using (var row=await claim.ExecuteReaderAsync(ct))
        {
            if (!await row.ReadAsync(ct)) return;
            id=row.GetGuid(0);
            language=row.GetString(1);
        }
        await using var audio=VoiceApi.Query(db,"SELECT string_agg(pcm,''::bytea ORDER BY part) FROM voice_chunks WHERE clip=$1",id);
        if (await audio.ExecuteScalarAsync(ct) is not byte[] bytes) return;
        string? text=null;
        try
        {
            using var body=new ByteArrayContent(bytes);
            body.Headers.Add("X-Speech-Language",language);
            using var result=await Speech.PostAsync(WorkerUrl,body,ct);
            result.EnsureSuccessStatusCode();
            text=(await result.Content.ReadFromJsonAsync<Draft>(ct))?.Text;
        }
        catch (Exception) when (!ct.IsCancellationRequested) { /* Retry explicitly from review. */ }
        if (text!=null)
        {
            await CareApi.Save(db,id,text,false,ct);
            return;
        }
        await using var save=VoiceApi.Query(db,"UPDATE voice_notes SET state='failed' WHERE clip=$1 AND state='transcribing'",id);
        await save.ExecuteNonQueryAsync(ct);
    }
}
