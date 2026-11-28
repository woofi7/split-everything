using System.Net;
using Shouldly;
using SplitEverything.Tests.Support;

namespace SplitEverything.Tests.Api;

public class AppVersionHeaderTests(PostgresFixture fixture) : ApiTestBase(fixture)
{
    [Fact]
    public async Task Every_response_says_which_version_the_server_runs()
    {
        var anonymous = Factory.CreateClient();

        var health = await anonymous.GetAsync("/api/health");
        var refused = await anonymous.GetAsync("/api/groups");
        var missing = await anonymous.GetAsync("/api/no-such-route");

        foreach (var response in new[] { health, refused, missing })
            response.Headers.GetValues("X-App-Version").ShouldHaveSingleItem().ShouldBe("dev");
        refused.StatusCode.ShouldBe(HttpStatusCode.Unauthorized);
    }

    [Fact]
    public async Task The_phone_app_on_another_origin_may_read_it()
    {
        var anonymous = Factory.CreateClient();
        using var request = new HttpRequestMessage(HttpMethod.Get, "/api/health");
        request.Headers.Add("Origin", "capacitor://localhost");

        var response = await anonymous.SendAsync(request);

        response.Headers.GetValues("Access-Control-Expose-Headers").ShouldContain(value => value.Contains("X-App-Version"));
    }
}
