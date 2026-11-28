using Microsoft.EntityFrameworkCore;
using SplitEverything.Application.Abstractions;
using SplitEverything.Application.Common;
using SplitEverything.Application.Contracts.Stats;
using SplitEverything.Application.Services;
using SplitEverything.Domain.Algorithms;
using SplitEverything.Domain.Common;
using SplitEverything.Infrastructure.Persistence;

namespace SplitEverything.Infrastructure.Services;

public sealed class StatsService(
    AppDbContext db,
    ICurrencyConverter currency) : IStatsService
{
    private static readonly HashSet<string> Granularities = new(StringComparer.OrdinalIgnoreCase)
    {
        "day", "week", "month"
    };

    public async Task<StatsDashboardDto> GetDashboardAsync(
        Guid userId, StatsQuery query, CancellationToken ct = default)
    {
        if (!Granularities.Contains(query.Granularity))
            throw new ValidationException("Granularity must be day, week or month.");

        var user = await db.Users.FirstOrDefaultAsync(u => u.Id == userId, ct)
                   ?? throw new NotFoundException($"User {userId}");

        var scope = await ResolveScopeAsync(userId, query, ct);

        if (scope.GroupIds.Count == 0)
        {
            return new StatsDashboardDto(scope.Currency, 0m, 0m, 0m, 0,
                query.From, query.To, [], [], []);
        }

        var expenses = await db.Expenses
            .Where(e => scope.GroupIds.Contains(e.GroupId) && !e.IsDeleted)
            .Where(e => query.From == null || e.SpentAt >= query.From)
            .Where(e => query.To == null || e.SpentAt <= query.To)
            .Select(e => new
            {
                e.Id,
                e.GroupId,
                e.SpentAt,
                e.AmountInBaseCurrency,
                e.PaidByMemberId,
                e.CategoryKey,
                e.CountryCode,
                Payers = e.Payers.Where(y => !y.IsDeleted)
                    .Select(y => new { y.MemberId, y.AmountInBaseCurrency }).ToList(),
                Splits = e.Splits.Where(s => !s.IsDeleted)
                    .Select(s => new { s.MemberId, s.AmountInBaseCurrency }).ToList()
            })
            .ToListAsync(ct);

        var settlements = await db.Settlements
            .Where(s => scope.GroupIds.Contains(s.GroupId) && !s.IsDeleted)
            .Where(s => query.From == null || s.SettledAt >= query.From)
            .Where(s => query.To == null || s.SettledAt <= query.To)
            .Select(s => new { s.GroupId, s.SettledAt, s.FromMemberId, s.ToMemberId, s.AmountInBaseCurrency })
            .ToListAsync(ct);

        var members = await db.GroupMembers
            .Where(m => scope.GroupIds.Contains(m.GroupId) && !m.IsDeleted)
            .Select(m => new { m.Id, m.GroupId, m.DisplayName, m.UserId })
            .ToListAsync(ct);

        var myMemberIds = members.Where(m => m.UserId == userId).Select(m => m.Id).ToHashSet();
        var names = members.ToDictionary(m => m.Id, m => m.DisplayName);

        var factors = await BuildFactorsAsync(scope, ct);
        decimal Normalise(Guid groupId, decimal amount) => amount * factors[groupId];

        var totalSpend = expenses.Sum(e => Normalise(e.GroupId, e.AmountInBaseCurrency));
        var myShare = expenses.Sum(e => Normalise(e.GroupId,
            e.Splits.Where(s => myMemberIds.Contains(s.MemberId)).Sum(s => s.AmountInBaseCurrency)));
        var myPaid = expenses
            .Sum(e => Normalise(e.GroupId,
                e.Payers.Where(y => myMemberIds.Contains(y.MemberId)).Sum(y => y.AmountInBaseCurrency)));

        var spendOverTime = expenses
            .GroupBy(e => Bucket(e.SpentAt, query.Granularity))
            .OrderBy(g => g.Key)
            .Select(g =>
            {
                var total = CurrencyPrecision.Round(
                    g.Sum(e => Normalise(e.GroupId, e.AmountInBaseCurrency)), scope.Currency);

                var byMember = g
                    .SelectMany(e => e.Payers.Select(y => new
                    {
                        y.MemberId,
                        Amount = Normalise(e.GroupId, y.AmountInBaseCurrency)
                    }))
                    .GroupBy(y => y.MemberId)
                    .Select(payer => new SpendPointMemberDto(
                        payer.Key,
                        names.GetValueOrDefault(payer.Key, "Someone"),
                        CurrencyPrecision.Round(payer.Sum(y => y.Amount), scope.Currency)))
                    .Where(member => member.Amount != 0m)
                    .OrderByDescending(member => member.Amount)
                    .ThenBy(member => member.MemberName)
                    .ToList();

                var residue = CurrencyPrecision.Round(
                    total - byMember.Sum(member => member.Amount), scope.Currency);

                if (residue != 0m && byMember.Count > 0)
                {
                    byMember[0] = byMember[0] with { Amount = byMember[0].Amount + residue };
                }

                var byCategory = g
                    .GroupBy(e => e.CategoryKey)
                    .Select(c => new SpendPointCategoryDto(
                        c.Key,
                        CurrencyPrecision.Round(
                            c.Sum(e => Normalise(e.GroupId, e.AmountInBaseCurrency)), scope.Currency)))
                    .Where(category => category.Amount != 0m)
                    .OrderByDescending(category => category.Amount)
                    .ThenBy(category => category.Key)
                    .ToList();

                var categoryResidue = CurrencyPrecision.Round(
                    total - byCategory.Sum(category => category.Amount), scope.Currency);

                if (categoryResidue != 0m && byCategory.Count > 0)
                {
                    byCategory[0] = byCategory[0] with { Amount = byCategory[0].Amount + categoryResidue };
                }

                return new SpendPointDto(g.Key, total, g.Count(), byMember, byCategory);
            })
            .ToList();

        var byMember = members
            .Select(member =>
            {
                var paid = expenses
                    .Sum(e => Normalise(e.GroupId,
                        e.Payers.Where(y => y.MemberId == member.Id).Sum(y => y.AmountInBaseCurrency)));
                var owed = expenses
                    .Sum(e => Normalise(e.GroupId,
                        e.Splits.Where(s => s.MemberId == member.Id).Sum(s => s.AmountInBaseCurrency)));
                var settledOut = settlements
                    .Where(s => s.FromMemberId == member.Id)
                    .Sum(s => Normalise(s.GroupId, s.AmountInBaseCurrency));
                var settledIn = settlements
                    .Where(s => s.ToMemberId == member.Id)
                    .Sum(s => Normalise(s.GroupId, s.AmountInBaseCurrency));

                return new MemberSpendDto(
                    member.Id, member.DisplayName,
                    CurrencyPrecision.Round(paid, scope.Currency),
                    CurrencyPrecision.Round(owed, scope.Currency),
                    CurrencyPrecision.Round(paid - owed + settledOut - settledIn, scope.Currency));
            })
            .Where(m => m.Paid != 0m || m.Owed != 0m || m.Net != 0m)
            .OrderByDescending(m => m.Paid)
            .ToList();

        var debtTrends = BuildDebtTrends(
            expenses.Select(e => (e.GroupId, e.SpentAt,
                Payers: e.Payers.Select(y => (y.MemberId, y.AmountInBaseCurrency)).ToList(),
                Splits: e.Splits.Select(s => (s.MemberId, s.AmountInBaseCurrency)).ToList())).ToList(),
            settlements.Select(s => (s.GroupId, s.SettledAt, s.FromMemberId, s.ToMemberId, s.AmountInBaseCurrency)).ToList(),
            names, query.Granularity, scope.Currency, Normalise);

        return new StatsDashboardDto(
            scope.Currency,
            CurrencyPrecision.Round(totalSpend, scope.Currency),
            CurrencyPrecision.Round(myShare, scope.Currency),
            CurrencyPrecision.Round(myPaid, scope.Currency),
            expenses.Count,
            query.From, query.To,
            spendOverTime, byMember, debtTrends,
            expenses
                .GroupBy(e => e.CategoryKey)
                .Select(g => new CategorySpendDto(
                    g.Key,
                    CurrencyPrecision.Round(g.Sum(e => e.AmountInBaseCurrency), scope.Currency),
                    g.Count()))
                .Where(row => row.Amount != 0m)
                .OrderByDescending(row => row.Amount)
                .ThenBy(row => row.Key)
                .ToList(),
            expenses.Any(e => e.CountryCode != null)
                ? expenses
                    .GroupBy(e => e.CountryCode)
                    .Select(g => new CountrySpendDto(
                        g.Key,
                        CurrencyPrecision.Round(g.Sum(e => Normalise(e.GroupId, e.AmountInBaseCurrency)), scope.Currency),
                        g.Count()))
                    .Where(row => row.Amount != 0m)
                    .OrderByDescending(row => row.Amount)
                    .ThenBy(row => row.CountryCode)
                    .ToList()
                : null);
    }

    private sealed record Scope(List<Guid> GroupIds, Dictionary<Guid, string> GroupCurrencies, string Currency);

    private async Task<Scope> ResolveScopeAsync(Guid userId, StatsQuery query, CancellationToken ct)
    {
        if (query.GroupId is { } groupId)
        {
            await GroupAccess.RequireMemberAsync(db, userId, groupId, ct);
            var group = await GroupAccess.RequireGroupAsync(db, groupId, ct);
            return new Scope([groupId],
                new Dictionary<Guid, string> { [groupId] = group.BaseCurrency },
                group.BaseCurrency);
        }

        var user = await db.Users.FirstAsync(u => u.Id == userId, ct);

        var groups = await db.GroupMembers
            .Where(m => m.UserId == userId && m.Status == MembershipStatus.Active && !m.IsDeleted)
            .Where(m => query.IncludeArchived || !m.Group!.IsArchived)
            .Select(m => new { m.GroupId, m.Group!.BaseCurrency })
            .Distinct()
            .ToListAsync(ct);

        return new Scope(
            groups.Select(g => g.GroupId).ToList(),
            groups.ToDictionary(g => g.GroupId, g => g.BaseCurrency),
            user.DefaultCurrency);
    }

    private async Task<Dictionary<Guid, decimal>> BuildFactorsAsync(Scope scope, CancellationToken ct)
    {
        var factors = new Dictionary<Guid, decimal>();

        foreach (var (groupId, groupCurrency) in scope.GroupCurrencies)
        {
            factors[groupId] = string.Equals(groupCurrency, scope.Currency, StringComparison.OrdinalIgnoreCase)
                ? 1m
                : await currency.GetRateAsync(groupCurrency, scope.Currency, null, ct);
        }

        return factors;
    }

    private static List<DebtTrendPointDto> BuildDebtTrends(
        List<(Guid GroupId, DateTimeOffset SpentAt,
            List<(Guid MemberId, decimal Amount)> Payers,
            List<(Guid MemberId, decimal Amount)> Splits)> expenses,
        List<(Guid GroupId, DateTimeOffset SettledAt, Guid FromMemberId, Guid ToMemberId, decimal Amount)> settlements,
        Dictionary<Guid, string> names,
        string granularity,
        string reportingCurrency,
        Func<Guid, decimal, decimal> normalise)
    {
        var buckets = expenses.Select(e => Bucket(e.SpentAt, granularity))
            .Concat(settlements.Select(s => Bucket(s.SettledAt, granularity)))
            .Distinct()
            .OrderBy(b => b)
            .ToList();

        var running = new Dictionary<Guid, decimal>();
        var points = new List<DebtTrendPointDto>();

        foreach (var bucket in buckets)
        {
            foreach (var expense in expenses.Where(e => Bucket(e.SpentAt, granularity) == bucket))
            {
                foreach (var (memberId, amount) in expense.Payers)
                    Bump(memberId, normalise(expense.GroupId, amount));

                foreach (var (memberId, amount) in expense.Splits)
                    Bump(memberId, -normalise(expense.GroupId, amount));
            }

            foreach (var settlement in settlements.Where(s => Bucket(s.SettledAt, granularity) == bucket))
            {
                Bump(settlement.FromMemberId, normalise(settlement.GroupId, settlement.Amount));
                Bump(settlement.ToMemberId, -normalise(settlement.GroupId, settlement.Amount));
            }

            foreach (var (memberId, net) in running.OrderBy(kv => names.GetValueOrDefault(kv.Key, string.Empty)))
            {
                points.Add(new DebtTrendPointDto(bucket, memberId,
                    names.GetValueOrDefault(memberId, "Unknown"),
                    CurrencyPrecision.Round(net, reportingCurrency)));
            }
        }

        return points;

        void Bump(Guid memberId, decimal delta)
            => running[memberId] = running.GetValueOrDefault(memberId) + delta;
    }

    private static DateOnly Bucket(DateTimeOffset value, string granularity)
    {
        var date = DateOnly.FromDateTime(value.UtcDateTime);

        return granularity.ToLowerInvariant() switch
        {
            "day" => date,
            "week" => date.AddDays(-(((int)date.DayOfWeek + 6) % 7)),
            _ => new DateOnly(date.Year, date.Month, 1)
        };
    }
}
