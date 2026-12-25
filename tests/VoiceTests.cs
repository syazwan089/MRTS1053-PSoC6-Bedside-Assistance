using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Npgsql;
using Xunit;

namespace BedsideAssistance.Tests;

public sealed class VoiceTests
{
    [Theory]
    [InlineData(-1)]
    [InlineData(0)]
    [InlineData(180)]
    [InlineData(60)]
    public async Task Reviewed_voice_notes_remain_local_and_outside_incident_explanations(int seconds)
    {
        using var db=new TestApiDatabase();
        using var app=db.StartApi();
        using var client=app.CreateClient();
        const string id="P6-01/demo/1", voice="/api/v1/voice", poll="/api/v1/commands?deviceId=P6-01";
        async Task Send(string type,string suffix,int at) =>
            (await client.PostAsJsonAsync("/api/v1/events",new {deviceId="P6-01",bootId="demo",callId=id,
                eventId=id+"/"+suffix,type,eventUptimeMs=at,sendAttemptUptimeMs=at,
                wifiAtTrigger="CONNECTED"})).EnsureSuccessStatusCode();
        async Task<string> Summary() => await (await client.PostAsync("/api/v1/incidents/"+id+"/explanation",null)).Content.ReadAsStringAsync();
        await Send("CALL_CREATED","created",2000);
        var start=new {callId=id};
        Assert.Equal(HttpStatusCode.Conflict,(await client.PostAsJsonAsync(voice+"/start",start)).StatusCode);
        Assert.Equal(HttpStatusCode.MethodNotAllowed,(await client.PostAsJsonAsync(voice+"/arm",start)).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent,(await client.GetAsync(poll)).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest,(await client.PutAsJsonAsync(voice+"/duration",new {seconds=301})).StatusCode);
        if (seconds==60) (await client.PutAsJsonAsync(voice+"/duration",new {seconds})).EnsureSuccessStatusCode();
        var setting=await client.GetFromJsonAsync<JsonElement>(voice+"/duration");
        Assert.Equal(seconds==60 ? 60 : 180,setting.GetProperty("seconds").GetInt32());
        await Send("ATTENDANCE_RECORDED","attendance",4000);
        var response=await client.PostAsJsonAsync(voice+"/start",start);
        response.EnsureSuccessStatusCode();
        var bodyText=await response.Content.ReadAsStringAsync();
        var clip=JsonDocument.Parse(bodyText).RootElement.GetProperty("commandId").GetGuid();
        Assert.Equal("{\"commandId\":\""+clip+"\",\"seconds\":"+(seconds==60 ? 60 : 180)+"}",bodyText);
        Assert.Equal(bodyText,await (await client.PostAsJsonAsync(voice+"/start",start)).Content.ReadAsStringAsync());
        var path=voice+"/"+clip;
        async Task<HttpStatusCode> Part(int index,int size=6400,byte marker=0)
        {
            using var body=new ByteArrayContent(Enumerable.Repeat(marker,size).ToArray());
            body.Headers.ContentType=new("application/octet-stream");
            return (await client.PostAsync(path+"/chunks/"+index,body)).StatusCode;
        }

        if (seconds>0)
        {
            int countLimit=seconds*5;
            for (int i=0;i<countLimit;i++) Assert.Equal(HttpStatusCode.NoContent,await Part(i));
            Assert.Equal(HttpStatusCode.Conflict,await Part(countLimit));
            (await client.PostAsync(path+"/finish/"+countLimit,null)).EnsureSuccessStatusCode();
            return;
        }
        Assert.Equal(HttpStatusCode.BadRequest,await Part(0,639));
        Assert.Equal(HttpStatusCode.BadRequest,await Part(1500));
        Assert.Equal(HttpStatusCode.Conflict,await Part(1));
        Assert.Equal(HttpStatusCode.NoContent,await Part(0));
        Assert.Equal(HttpStatusCode.NoContent,await Part(0));
        Assert.Equal(HttpStatusCode.Conflict,await Part(0,6400,1));
        Assert.Equal(HttpStatusCode.NoContent,await Part(1,640));
        Assert.Equal(HttpStatusCode.Conflict,await Part(2));
        Assert.Equal(HttpStatusCode.NotFound,(await client.GetAsync(path+"/audio.wav")).StatusCode);
        if (seconds<0)
        {
            (await client.PostAsync(path+"/partial/2",null)).EnsureSuccessStatusCode();
            var saved=await client.GetAsync(path+"/audio.wav");
            saved.EnsureSuccessStatusCode();
            Assert.Contains("partial",saved.Content.Headers.ContentDisposition!.FileName);
            Assert.Equal(HttpStatusCode.Conflict,(await client.PostAsync(path+"/finish/2",null)).StatusCode);
            return;
        }
        Assert.Equal(HttpStatusCode.Conflict,(await client.PostAsync(path+"/finish/3",null)).StatusCode);
        (await client.PostAsync(path+"/finish/2",null)).EnsureSuccessStatusCode();
        (await client.PostAsync(path+"/finish/2",null)).EnsureSuccessStatusCode();
        var approved=new {text="Patient requested water."};
        Assert.Equal(HttpStatusCode.Conflict,(await client.PostAsJsonAsync(path+"/approve",approved)).StatusCode);
        await using var conn=new NpgsqlConnection(db.ConnectionString);
        await conn.OpenAsync();
        await using var draft=new NpgsqlCommand("UPDATE voice_notes SET state='review',transcript='raw draft'",conn);
        await draft.ExecuteNonQueryAsync();
        Assert.DoesNotContain("raw draft",await Summary());
        await using var again=new NpgsqlCommand("UPDATE voice_notes SET state='transcribing'",conn);
        await using var pool=Npgsql.NpgsqlDataSource.Create(db.ConnectionString);
        for (int attempt=0;attempt<2;attempt++)
        {
            await again.ExecuteNonQueryAsync();
            Assert.True(await BedsideAssistance.CareApi.Save(pool,clip,"Patient wants water.",false,default));
        }
        Assert.Single((await client.GetFromJsonAsync<JsonElement[]>("/api/v1/care"))!);
        (await client.PostAsJsonAsync(path+"/approve",approved)).EnsureSuccessStatusCode();
        Assert.DoesNotContain(approved.text,await Summary());
        var stored=await client.GetFromJsonAsync<JsonElement>(voice+"?callId="+id);
        Assert.Equal("raw draft",stored.GetProperty("original").GetString());
        var follow=Assert.Single((await client.GetFromJsonAsync<JsonElement[]>("/api/v1/care"))!);
        Assert.Equal(id,follow.GetProperty("callId").GetString());
        Assert.False(follow.GetProperty("draft").GetBoolean());
        await using var count=new NpgsqlCommand("SELECT count(*) FROM voice_chunks",conn);
        Assert.Equal(2L,await count.ExecuteScalarAsync());
        var wav=await client.GetByteArrayAsync(path+"/audio.wav");
        Assert.Equal("RIFF",System.Text.Encoding.ASCII.GetString(wav,0,4));
        Assert.Equal(16000,BitConverter.ToInt32(wav,24));
        Assert.Equal(7040,BitConverter.ToInt32(wav,40));
        Assert.Equal(7084,wav.Length);
        (await client.DeleteAsync(path)).EnsureSuccessStatusCode();
        Assert.Equal(0L,await count.ExecuteScalarAsync());
        Assert.DoesNotContain(approved.text,await Summary());

    }
}
