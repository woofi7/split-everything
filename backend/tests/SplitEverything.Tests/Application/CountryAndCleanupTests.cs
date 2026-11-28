using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Shouldly;
using SplitEverything.Application.Common;
using SplitEverything.Application.Contracts.Expenses;
using SplitEverything.Application.Contracts.Groups;
using SplitEverything.Application.Contracts.Import;
using SplitEverything.Application.Contracts.Stats;
using SplitEverything.Application.Contracts.Sync;
using SplitEverything.Domain.Common;
using SplitEverything.Infrastructure.Services;
using SplitEverything.Tests.Support;

namespace SplitEverything.Tests.Application;

public class CountryAndCleanupTests(PostgresFixture fixture) : ServiceTestBase(fixture)
{
    private SyncService Sync => new(Db, Writer, Broadcaster, Clock, Activity, Currency, Logger<SyncService>());
    private ImportService Imports => new(Db, Writer, Activity, Currency, Clock, Groups);
    private StatsService Stats => new(Db, Currency);

    private async Task<SplitEverything.Domain.Entities.Expense> SeedAsync(Guid groupId, Guid payer)
    {
        var expense = TestData.Expense(groupId, payer, 20m);
        Db.Expenses.Add(expense);
        await Db.SaveChangesAsync();
        return expense;
    }

    private async Task<(Guid UserId, GroupDto Group, Guid Alice, Guid Bob)> SetupAsync()
    {
        var user = await TestData.SeedUserAsync(Db);
        var group = await Groups.CreateAsync(user.Id,
            new CreateGroupRequest("Trip", "CAD", null, null, null, ["Bob"]));
        return (user.Id, group,
            group.Members.First(m => m.UserId == user.Id).Id,
            group.Members.First(m => m.DisplayName == "Bob").Id);
    }

    private static string Payload(Guid id, Guid groupId, Guid alice, Guid bob, object? extra = null)
    {
        var body = new Dictionary<string, object?>
        {
            ["id"] = id,
            ["groupId"] = groupId,
            ["paidByMemberId"] = alice,
            ["description"] = "Bistro",
            ["amount"] = 42m,
            ["currency"] = "CAD",
            ["amountInBaseCurrency"] = 42m,
            ["exchangeRate"] = 1m,
            ["spentAt"] = TestData.Jan1,
            ["splitType"] = (int)SplitType.Itemized,
            ["splits"] = new[]
            {
                new { memberId = alice, amount = 28m, amountInBaseCurrency = 28m },
                new { memberId = bob, amount = 14m, amountInBaseCurrency = 14m }
            },
        };
        if (extra is not null)
            foreach (var property in JsonSerializer.SerializeToElement(extra).EnumerateObject())
                body[property.Name] = property.Value;
        return JsonSerializer.Serialize(body);
    }

    private async Task PushAsync(Guid userId, Guid groupId, Guid id, SyncOperation operation, string payload, long tick)
    {
        var result = await Sync.PushAsync(userId, new SyncPushRequest(TestData.DeviceB, [
            Operation(groupId, SyncEntityType.Expense, id, operation, payload,
                new Dictionary<string, long> { [TestData.DeviceB] = tick })
        ]));
        result.Rejected.ShouldBeEmpty();
    }

    [Fact]
    public async Task An_offline_itemized_expense_keeps_its_items_who_had_them_and_its_country()
    {
        var (userId, group, alice, bob) = await SetupAsync();
        var id = Guid.CreateVersion7();

        await PushAsync(userId, group.Id, id, SyncOperation.Create, Payload(id, group.Id, alice, bob, new
        {
            countryCode = "th",
            items = new object[]
            {
                new { description = "Burger", amount = 24m, quantity = 1, sortOrder = 0, members = new[] { alice } },
                new { description = "Salad", amount = 12m, quantity = 1, sortOrder = 1, members = new[] { alice, bob, Guid.NewGuid() } },
                new { description = "  ", amount = 1m, quantity = 1, sortOrder = 2, members = new[] { alice } }
            }
        }), 1);

        var stored = await NewContext().Expenses.Include(e => e.Items).ThenInclude(i => i.Shares).SingleAsync(e => e.Id == id);
        stored.CountryCode.ShouldBe("TH");
        stored.Items.OrderBy(i => i.SortOrder).Select(i => i.Description).ShouldBe(["Burger", "Salad"]);
        stored.Items.Single(i => i.Description == "Salad").Shares.Select(s => s.MemberId).ShouldBe([alice, bob], ignoreOrder: true);

        var logged = await NewContext().SyncLog.Where(e => e.EntityId == id).OrderBy(e => e.ServerSeq).LastAsync();
        using var json = JsonDocument.Parse(logged.PayloadJson);
        json.RootElement.GetProperty("items").GetArrayLength().ShouldBe(2);
        json.RootElement.GetProperty("countryCode").GetString().ShouldBe("TH");
        json.RootElement.TryGetProperty("createdAt", out _).ShouldBeTrue();
    }

    [Fact]
    public async Task An_edit_replaces_the_items_and_can_clear_the_country()
    {
        var (userId, group, alice, bob) = await SetupAsync();
        var id = Guid.CreateVersion7();

        await PushAsync(userId, group.Id, id, SyncOperation.Create, Payload(id, group.Id, alice, bob, new
        {
            countryCode = "VN",
            items = new object[] { new { description = "Pho", amount = 42m, quantity = 1, sortOrder = 0, members = new[] { alice, bob } } }
        }), 1);
        await PushAsync(userId, group.Id, id, SyncOperation.Update, Payload(id, group.Id, alice, bob, new
        {
            countryCode = "not a country",
            items = new object[]
            {
                new { description = "Spring rolls", amount = 20m, quantity = 2, sortOrder = 0, members = new[] { bob } },
                new { description = "Tea", amount = 2m, quantity = 1, sortOrder = 0, members = new[] { alice } }
            }
        }), 2);

        var stored = await NewContext().Expenses.Include(e => e.Items).SingleAsync(e => e.Id == id);
        stored.CountryCode.ShouldBeNull();
        stored.Items.Select(i => (i.Description, i.Quantity, i.SortOrder)).OrderBy(i => i.SortOrder)
            .ShouldBe([("Spring rolls", 2, 0), ("Tea", 1, 1)]);
    }

    [Fact]
    public async Task Every_way_in_stores_an_expense_on_its_calendar_day_at_noon_utc()
    {
        var (userId, group, alice, bob) = await SetupAsync();
        var synced = Guid.CreateVersion7();

        var payload = JsonSerializer.Deserialize<Dictionary<string, object?>>(Payload(synced, group.Id, alice, bob))!;
        payload["spentAt"] = "2026-11-02T03:30:00Z";
        payload["splitType"] = (int)SplitType.ExactAmount;
        await PushAsync(userId, group.Id, synced, SyncOperation.Create, JsonSerializer.Serialize(payload), 1);

        var direct = await Expenses.CreateAsync(userId, new CreateExpenseRequest(group.Id, alice, "Late", 10m, "CAD",
            new DateTimeOffset(2026, 3, 14, 23, 59, 0, TimeSpan.Zero), SplitType.Equal,
            [new SplitInputDto(alice, null)], null, null, null, null, null, null));
        var moved = await Expenses.UpdateAsync(userId, direct.Id, new UpdateExpenseRequest(null, null, null, null,
            new DateTimeOffset(2026, 3, 15, 1, 0, 0, TimeSpan.Zero), null, null, null, null, null, null));

        (await NewContext().Expenses.SingleAsync(e => e.Id == synced)).SpentAt
            .ShouldBe(new DateTimeOffset(2026, 11, 2, 12, 0, 0, TimeSpan.Zero));
        direct.SpentAt.ShouldBe(new DateTimeOffset(2026, 3, 14, 12, 0, 0, TimeSpan.Zero));
        moved.SpentAt.ShouldBe(new DateTimeOffset(2026, 3, 15, 12, 0, 0, TimeSpan.Zero));
    }

    [Fact]
    public async Task An_admin_turns_optional_fields_on_and_off()
    {
        var (userId, group, _, _) = await SetupAsync();

        var on = await Groups.UpdateAsync(userId, group.Id, new UpdateGroupRequest(null, null, null, null, null, OptionalFields: ["Country", "country", "Category"]));
        on.OptionalFields.ShouldBe(["country", "category"]);

        var off = await Groups.UpdateAsync(userId, group.Id, new UpdateGroupRequest(null, null, null, null, null, OptionalFields: []));
        off.OptionalFields.ShouldBeNull();

        await Should.ThrowAsync<ValidationException>(() =>
            Groups.UpdateAsync(userId, group.Id, new UpdateGroupRequest(null, null, null, null, null, OptionalFields: ["shoe size"])));
    }

    [Fact]
    public async Task Pairs_marked_as_not_duplicates_are_kept_for_the_whole_group()
    {
        var (userId, group, alice, bob) = await SetupAsync();
        var first = await SeedAsync(group.Id, alice);
        var second = await SeedAsync(group.Id, alice);
        var third = await SeedAsync(group.Id, alice);

        var once = await Groups.DismissDuplicatesAsync(userId, group.Id, new DismissDuplicatesRequest([second.Id, first.Id, first.Id]));
        once.DismissedDuplicates.ShouldNotBeNull().ShouldHaveSingleItem();

        var again = await Groups.DismissDuplicatesAsync(userId, group.Id, new DismissDuplicatesRequest([first.Id, second.Id, third.Id]));
        again.DismissedDuplicates!.Count.ShouldBe(3);
        again.DismissedDuplicates.ShouldAllBe(key => key.Contains('|') && !key.Contains('-'));

        await Should.ThrowAsync<ValidationException>(() =>
            Groups.DismissDuplicatesAsync(userId, group.Id, new DismissDuplicatesRequest([first.Id])));
        await Should.ThrowAsync<ValidationException>(() =>
            Groups.DismissDuplicatesAsync(userId, group.Id, new DismissDuplicatesRequest([first.Id, Guid.NewGuid()])));
    }

    [Fact]
    public async Task The_list_of_dismissed_pairs_stays_bounded()
    {
        var (userId, group, alice, bob) = await SetupAsync();
        var expenses = new List<Guid>();
        for (var index = 0; index < 64; index++) expenses.Add((await SeedAsync(group.Id, alice)).Id);

        var result = await Groups.DismissDuplicatesAsync(userId, group.Id, new DismissDuplicatesRequest(expenses));

        result.DismissedDuplicates!.Count.ShouldBe(2000);
    }

    [Fact]
    public async Task A_statement_row_keeps_its_country()
    {
        var (userId, group, alice, _) = await SetupAsync();

        await Imports.CommitStatementAsync(userId, new StatementCommitRequest([
            new ConfirmedStatementRow(group.Id, alice, "Night market", 41m, "CAD", TestData.Jan1, SplitType.Equal,
                [new SplitInputDto(alice, null)], "stmt-1", null, null, "th")
        ], true, "visa.pdf"));

        (await NewContext().Expenses.SingleAsync(e => e.GroupId == group.Id && e.ImportFingerprint == "stmt-1"))
            .CountryCode.ShouldBe("TH");
    }

    [Fact]
    public async Task The_stats_break_spending_down_by_country_only_when_there_is_one()
    {
        var (userId, group, alice, bob) = await SetupAsync();
        await Expenses.CreateAsync(userId, new CreateExpenseRequest(group.Id, alice, "Ride", 30m, "CAD", TestData.Jan1,
            SplitType.Equal, [new SplitInputDto(alice, null), new SplitInputDto(bob, null)], null, null, null, null, null, null,
            CountryCode: "TH"));

        var before = await Stats.GetDashboardAsync(userId, new StatsQuery(GroupId: group.Id));
        before.ByCountry.ShouldNotBeNull().ShouldHaveSingleItem().CountryCode.ShouldBe("TH");

        await Expenses.CreateAsync(userId, new CreateExpenseRequest(group.Id, alice, "Home", 10m, "CAD", TestData.Jan1,
            SplitType.Equal, [new SplitInputDto(alice, null)], null, null, null, null, null, null));

        var after = await Stats.GetDashboardAsync(userId, new StatsQuery(GroupId: group.Id));
        after.ByCountry!.Select(row => (row.CountryCode, row.Amount)).ShouldBe([("TH", 30m), (null, 10m)]);
    }

    [Fact]
    public async Task An_expense_written_directly_can_carry_change_and_drop_a_country()
    {
        var (userId, group, alice, bob) = await SetupAsync();

        var created = await Expenses.CreateAsync(userId, new CreateExpenseRequest(group.Id, alice, "Ride", 30m, "CAD", TestData.Jan1,
            SplitType.Equal, [new SplitInputDto(alice, null), new SplitInputDto(bob, null)], null, null, null, null, null, null,
            CountryCode: " vn "));
        created.CountryCode.ShouldBe("VN");

        var changed = await Expenses.UpdateAsync(userId, created.Id,
            new UpdateExpenseRequest(null, null, null, null, null, null, null, null, null, null, null, null, null, "TH"));
        changed.CountryCode.ShouldBe("TH");

        var dropped = await Expenses.UpdateAsync(userId, created.Id,
            new UpdateExpenseRequest(null, null, null, null, null, null, null, null, null, null, null, null, null, ""));
        dropped.CountryCode.ShouldBeNull();

        await Should.ThrowAsync<ValidationException>(() => Expenses.UpdateAsync(userId, created.Id,
            new UpdateExpenseRequest(null, null, null, null, null, null, null, null, null, null, null, null, null, "Thailand")));
    }
}
