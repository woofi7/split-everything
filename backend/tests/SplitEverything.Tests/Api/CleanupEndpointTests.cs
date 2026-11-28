using System.Net;
using System.Net.Http.Json;
using Shouldly;
using SplitEverything.Application.Contracts.Groups;
using SplitEverything.Domain.Common;
using SplitEverything.Tests.Support;

namespace SplitEverything.Tests.Api;

public class CleanupEndpointTests(PostgresFixture fixture) : ApiTestBase(fixture)
{
    private async Task<GroupDto> CreateGroupAsync()
    {
        var response = await Client.PostAsJsonAsync("/api/groups",
            new CreateGroupRequest("Trip", "CAD", null, null, null, []), Json);
        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<GroupDto>(Json))!;
    }

    [Fact]
    public async Task Pairs_that_are_not_duplicates_are_saved_over_http()
    {
        await SignInAsync();
        var group = await CreateGroupAsync();
        var alice = group.Members.Single().Id;

        var ids = new List<Guid>();
        foreach (var description in new[] { "Dinner", "Dinner" })
        {
            var created = await Client.PostAsJsonAsync("/api/expenses", new SplitEverything.Application.Contracts.Expenses.CreateExpenseRequest(
                group.Id, alice, description, 40m, "CAD", TestData.Jan1, SplitType.Equal,
                [new SplitEverything.Application.Contracts.Expenses.SplitInputDto(alice, null)], null, null, null, null, null, null), Json);
            ids.Add((await created.Content.ReadFromJsonAsync<SplitEverything.Application.Contracts.Expenses.ExpenseDto>(Json))!.Id);
        }

        var response = await Client.PostAsJsonAsync($"/api/groups/{group.Id}/dismissed-duplicates", new DismissDuplicatesRequest(ids), Json);

        response.EnsureSuccessStatusCode();
        (await response.Content.ReadFromJsonAsync<GroupDto>(Json))!.DismissedDuplicates.ShouldNotBeNull().ShouldHaveSingleItem();
    }
}
