using Npgsql;
using System.Text.RegularExpressions;

namespace BedsideAssistance;

internal static class CareApi
{
    private sealed record Entry(string DeviceId,string Body,int? Minutes);
    private sealed record Change(string Action);
    internal sealed record Finding(string Key,string Summary,string Task);
    // Only explicit review prompts. Never infer treatment, dose, delivery or a diagnosis.
    internal static Finding[] Findings(string text)
    {
        var found=new Dictionary<string,Finding>();
        foreach (var clause in Regex.Split(text.ToLowerInvariant(),@"[.!?;\n]+"))
        {
            bool Has(string terms)=>Regex.IsMatch(clause,@"\b(?:"+terms+@")\b",RegexOptions.CultureInvariant);
            if (Has("not|no|never|denies|without|doesn.t|don.t|tidak|tak|tiada|bukan|sudah|dah|refused|declined|given|gave|provided|resolved|already|if|kalau|jangan")) continue;
            if (Has("pain|sakit|kesakitan"))
                found["pain"]=new("pain","Pain mentioned.","Check the reported pain with the caregiver.");
            if (Has("requires?|needs?|wants?|request(s|ed)?|asking for|nak|mahu|ingin(kan)?|minta|perlukan|perlu|tolong|please|bring|follow up|follow-up|check back|semak semula"))
            {
                if (Has("medication|medicines?|meds|ubat|painkillers?"))
                    found["medication"]=new("medication","Medication requested.","Verify the medication request with the responsible clinician.");
                if ((Has("water") || (Has("air") && Has("nak|mahu|ingin(kan)?|minta|minum|suam|perlukan"))) &&
                    !Has("air conditioning|air con|air kencing|air mata|air mandi|water bottle changed|water pressure|water leak"))
                    found["water"]=new("water","Water requested.","Check the water request with the patient.");
                if (Has("toilet|bathroom|tandas"))
                    found["toilet"]=new("toilet","Bathroom assistance requested.","Check whether bathroom assistance is needed.");
                if (Has("pillow|bantal|reposition|ubah posisi"))
                    found["position"]=new("position","Comfort request mentioned.","Check positioning or pillow needs.");
                if (Has("follow up|follow-up|check back|semak semula") &&
                    !Has("pain|sakit|medication|medicines?|meds|ubat|water|air|toilet|bathroom|tandas|pillow|bantal|reposition"))
                    found["other"]=new("other","Follow-up mentioned.","Review the recording for the requested follow-up.");
            }
        }
        return found.Values.ToArray();
    }

    internal static async Task MapAsync(WebApplication app)
    {
        await using var schema=app.Services.GetRequiredService<NpgsqlDataSource>().CreateCommand("""
            CREATE TABLE IF NOT EXISTS care_items(
                id UUID PRIMARY KEY,device_id TEXT NOT NULL,body TEXT NOT NULL,
                clip UUID REFERENCES voice_notes(clip) ON DELETE CASCADE,reason TEXT,
                created TIMESTAMPTZ NOT NULL DEFAULT now(),due TIMESTAMPTZ,done BOOLEAN NOT NULL DEFAULT false,
                UNIQUE(clip,reason)
            );
            """);
        await schema.ExecuteNonQueryAsync();
        var api=app.MapGroup("/api/v1/care");
        api.MapGet("",async (NpgsqlDataSource db,HttpResponse res,CancellationToken ct)=>{
            res.Headers.CacheControl="no-store";
            await using var q=db.CreateCommand("""
                SELECT c.id,c.device_id,c.body,c.created,c.due,c.done,n.call_id,n.state,c.due<=now()
                FROM care_items c LEFT JOIN voice_notes n USING(clip)
                WHERE c.clip IS NULL OR n.expires>now()
                ORDER BY c.done,c.due NULLS LAST,c.created DESC,c.id
                """);
            var items=new List<object>();
            await using var r=await q.ExecuteReaderAsync(ct);
            while(await r.ReadAsync(ct)) items.Add(new {id=r.GetGuid(0),device=r.GetString(1),body=r.GetString(2),
                created=r.GetDateTime(3),due=r.IsDBNull(4)?(DateTime?)null:r.GetDateTime(4),done=r.GetBoolean(5),
                callId=r.IsDBNull(6)?null:r.GetString(6),draft=!r.IsDBNull(7)&&r.GetString(7)!="approved",
                dueNow=!r.IsDBNull(8)&&r.GetBoolean(8)});
            return Results.Ok(items);
        });
        api.MapPost("",async (Entry e,NpgsqlDataSource db,CancellationToken ct)=>{
            if (!TelemetryApi.IsIdentifier(e.DeviceId)||string.IsNullOrWhiteSpace(e.Body)||e.Body.Length>500||e.Minutes is <0 or >10080)
                return Results.BadRequest();
            await using var q=VoiceApi.Query(db,"""
                INSERT INTO care_items(id,device_id,body,due)
                VALUES ($1,$2,$3,CASE WHEN $4>=0 THEN now()+$4*interval '1 minute' END)
                """,Guid.NewGuid(),e.DeviceId,e.Body.Trim(),e.Minutes??-1);
            await q.ExecuteNonQueryAsync(ct);
            return Results.Ok(new {saved=true});
        });
        api.MapPost("/{id:guid}",async(Guid id,Change change,NpgsqlDataSource db,CancellationToken ct)=>{
            var sql=change.Action switch {
                "done"=>"UPDATE care_items SET done=true WHERE id=$1 AND due IS NOT NULL",
                "snooze"=>"UPDATE care_items SET done=false,due=now()+interval '5 minutes' WHERE id=$1 AND due IS NOT NULL",
                "delete"=>"DELETE FROM care_items WHERE id=$1 AND clip IS NULL",
                _=>null
            };
            if(sql==null) return Results.BadRequest();
            await using var q=VoiceApi.Query(db,sql,id);
            return await q.ExecuteNonQueryAsync(ct)==1?Results.Ok(new {saved=true}):Results.NotFound();
        });
    }

    // Write the draft and its review reminders in the same transaction.
    internal static async Task<bool> Save(NpgsqlDataSource db,Guid clip,string text,bool approve,CancellationToken ct)
    {
        await using var conn=await db.OpenConnectionAsync(ct);
        await using var tx=await conn.BeginTransactionAsync(ct);
        await using var update=new NpgsqlCommand("""
            UPDATE voice_notes n SET state=$2,original_text=coalesce(n.original_text,n.transcript,$3),transcript=$3
            FROM incidents i WHERE n.clip=$1 AND n.call_id=i.call_id AND n.state=$4 AND expires>now()
            RETURNING i.device_id
            """,conn,tx);
        update.Parameters.AddWithValue(clip);
        update.Parameters.AddWithValue(approve?"approved":"review");
        update.Parameters.AddWithValue(text);
        update.Parameters.AddWithValue(approve?"review":"transcribing");
        if(await update.ExecuteScalarAsync(ct) is not string device) return false;
        var findings=Findings(text);
        await using var retire=new NpgsqlCommand("DELETE FROM care_items WHERE clip=$1 AND NOT (reason=ANY($2)) AND NOT done",conn,tx);
        retire.Parameters.AddWithValue(clip);
        retire.Parameters.AddWithValue(findings.Select(f=>f.Key).ToArray());
        await retire.ExecuteNonQueryAsync(ct);
        foreach(var f in findings)
        {
            await using var add=new NpgsqlCommand("""
                INSERT INTO care_items(id,device_id,body,clip,reason,due)
                VALUES ($1,$2,$3,$4,$5,now()) ON CONFLICT(clip,reason) DO NOTHING
                """,conn,tx);
            add.Parameters.AddWithValue(Guid.NewGuid());
            add.Parameters.AddWithValue(device);
            add.Parameters.AddWithValue(f.Task);
            add.Parameters.AddWithValue(clip);
            add.Parameters.AddWithValue(f.Key);
            await add.ExecuteNonQueryAsync(ct);
        }
        await tx.CommitAsync(ct);
        return true;
    }
}
