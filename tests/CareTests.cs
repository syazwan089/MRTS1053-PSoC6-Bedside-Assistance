using System.Net.Http.Json;
using System.Text.Json;
using BedsideAssistance;
using Xunit;

namespace BedsideAssistance.Tests;
public sealed class CareTests
{
    [Fact]
    public void Bilingual_requests_are_deduplicated_and_negations_are_excluded()
    {
        var findings=CareApi.Findings("Patient requires medication because of pain. Pesakit juga inginkan air. Wants water.");
        Assert.Equal(new[]{"pain","medication","water"},findings.Select(x=>x.Key));
        Assert.Empty(CareApi.Findings("No pain. Patient does not want water. Pesakit tidak mahu air. Water already given. Need fresh air."));
    }

    [Fact]
    public async Task Manual_entries_support_notes_completion_and_snooze()
    {
        using var db=new TestApiDatabase();
        using var app=db.StartApi();
        using var client=app.CreateClient();
        const string api="/api/v1/care";
        foreach(int? minutes in new int?[]{null,0})
            (await client.PostAsJsonAsync(api,new {deviceId="P6-01",body="Check back",minutes})).EnsureSuccessStatusCode();
        var items=(await client.GetFromJsonAsync<JsonElement[]>(api))!;
        Assert.Equal(2,items.Length);
        Assert.True(items[0].GetProperty("dueNow").GetBoolean());
        var path=api+"/"+items[0].GetProperty("id").GetGuid();
        foreach(string action in new[]{"snooze","done","delete"})
        {
            (await client.PostAsJsonAsync(path,new {action})).EnsureSuccessStatusCode();
            items=(await client.GetFromJsonAsync<JsonElement[]>(api))!;
            Assert.DoesNotContain(items,i=>i.GetProperty("dueNow").GetBoolean()&&!i.GetProperty("done").GetBoolean());
        }
        Assert.Single(items);
    }
}
