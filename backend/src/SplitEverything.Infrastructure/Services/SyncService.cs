using System.Globalization;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using SplitEverything.Application.Abstractions;
using SplitEverything.Application.Common;
using SplitEverything.Application.Contracts.Sync;
using SplitEverything.Application.Services;
using SplitEverything.Domain.Common;
using SplitEverything.Domain.Entities;
using SplitEverything.Domain.Sync;
using SplitEverything.Infrastructure.Currency;
using SplitEverything.Infrastructure.Persistence;
using SplitEverything.Infrastructure.Sync;

namespace SplitEverything.Infrastructure.Services;

public sealed class SyncService(
    AppDbContext db,
    ISyncWriter writer,
    ISyncBroadcaster broadcaster,
    IClock clock,
    IActivityService activity,
    ICurrencyConverter currencyConverter,
    ILogger<SyncService> logger) : ISyncService
{
    public async Task<SyncPushResult> PushAsync(
        Guid userId, SyncPushRequest request, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(request.DeviceId))
            throw new ValidationException("A device id is required to sync.");

        var accepted = new List<SyncAcceptedDto>();
        var conflicts = new List<SyncConflictDto>();
        var rejected = new List<SyncRejectedDto>();
        var touchedGroups = new HashSet<Guid>();

        var membership = await MembershipAsync(userId, ct);

        foreach (var operation in request.Operations)
        {
            try
            {
                if (!membership.Contains(operation.GroupId))
                {
                    rejected.Add(new SyncRejectedDto(operation.OperationId, operation.EntityId,
                        "You are not a member of this group.", "Forbidden"));
                    continue;
                }

                var outcome = await ApplyAsync(userId, request.DeviceId, operation, ct);

                switch (outcome.Kind)
                {
                    case OutcomeKind.Accepted:
                        accepted.Add(new SyncAcceptedDto(
                            operation.OperationId, operation.EntityId, outcome.ServerSeq, outcome.Clock!.Counters));
                        touchedGroups.Add(operation.GroupId);
                        break;
                    case OutcomeKind.AlreadyApplied:
                        break;
                    case OutcomeKind.Conflict:
                        conflicts.Add(outcome.Conflict!);
                        break;
                    case OutcomeKind.Rejected:
                        rejected.Add(new SyncRejectedDto(operation.OperationId, operation.EntityId,
                            outcome.Reason!, outcome.Code!));
                        break;
                }

                await db.SaveChangesAsync(ct);

                if (outcome.Kind == OutcomeKind.Accepted)
                {
                    await LogActivityAsync(userId, operation, ct);
                    await db.SaveChangesAsync(ct);
                }
            }
            catch (AppException ex)
            {
                db.ChangeTracker.Clear();
                rejected.Add(new SyncRejectedDto(operation.OperationId, operation.EntityId, ex.Message, ex.Code));
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                db.ChangeTracker.Clear();
                logger.LogError(ex,
                    "Sync push failed on {Operation} {EntityType} {EntityId} in group {GroupId} (operation {OperationId}, user {UserId}, device {DeviceId})",
                    operation.Operation, operation.EntityType, operation.EntityId, operation.GroupId,
                    operation.OperationId, userId, request.DeviceId);
                rejected.Add(new SyncRejectedDto(operation.OperationId, operation.EntityId,
                    "The server could not apply this change.", "ServerError"));
            }
            finally
            {
                db.ChangeTracker.Clear();
            }
        }

        foreach (var rejection in rejected.Where(r => r.Code != "ServerError"))
            logger.LogWarning(
                "Sync push rejected {EntityId} (operation {OperationId}, user {UserId}, device {DeviceId}): {Code} {Reason}",
                rejection.EntityId, rejection.OperationId, userId, request.DeviceId, rejection.Code, rejection.Reason);

        foreach (var conflict in conflicts)
            logger.LogInformation(
                "Sync push conflict on {EntityType} {EntityId} in group {GroupId} (user {UserId}, device {DeviceId}): {Fields}",
                conflict.EntityType, conflict.EntityId, conflict.GroupId, userId, request.DeviceId,
                string.Join(", ", conflict.ConflictingFields));

        var result = new SyncPushResult(accepted, conflicts, rejected, new Dictionary<Guid, long>());

        foreach (var groupId in touchedGroups)
            await broadcaster.BroadcastAsync(groupId, result, request.DeviceId, ct);

        foreach (var conflict in conflicts)
            await broadcaster.NotifyConflictAsync(conflict.GroupId, userId, conflict, ct);

        return result;
    }

    public async Task<SyncPullResult> PullAsync(
        Guid userId, SyncPullRequest request, CancellationToken ct = default)
    {
        var membership = await MembershipAsync(userId, ct);

        var requested = membership.ToDictionary(
            id => id,
            id => request.GroupCursors.TryGetValue(id, out var cursor) ? cursor : 0L);

        var maxEntries = Math.Clamp(request.MaxEntries, 1, 2000);
        var entries = new List<SyncLogEntryDto>();
        var cursors = new Dictionary<Guid, long>();
        var snapshots = new List<SyncSnapshotDto>();
        var hasMore = false;

        foreach (var (groupId, cursor) in requested.OrderBy(kv => kv.Key))
        {
            var remaining = maxEntries - entries.Count;
            if (remaining <= 0)
            {
                hasMore = true;
                cursors[groupId] = cursor;
                continue;
            }

            var snapshot = await db.SyncSnapshots
                .Where(s => s.GroupId == groupId && s.UpToServerSeq > cursor && s.TrimmedAt != null)
                .OrderByDescending(s => s.UpToServerSeq)
                .FirstOrDefaultAsync(ct);

            var effectiveCursor = cursor;
            if (snapshot is not null)
            {
                snapshots.Add(new SyncSnapshotDto(
                    snapshot.Id, snapshot.GroupId, snapshot.UpToServerSeq, snapshot.CutoffAt,
                    VectorClock.FromJson(snapshot.VectorClockJson).Counters, snapshot.StateJson));
                effectiveCursor = snapshot.UpToServerSeq;
            }

            var batch = await db.SyncLog
                .Where(e => e.GroupId == groupId && e.ServerSeq > effectiveCursor)
                .OrderBy(e => e.ServerSeq)
                .Take(remaining + 1)
                .ToListAsync(ct);

            if (batch.Count > remaining)
            {
                hasMore = true;
                batch.RemoveAt(batch.Count - 1);
            }

            entries.AddRange(batch.Select(e => new SyncLogEntryDto(
                e.ServerSeq, e.GroupId, e.EntityType, e.EntityId, e.Operation, e.DeviceId,
                e.PayloadJson, VectorClock.FromJson(e.VectorClockJson).Counters,
                e.LineageId, e.SourceGroupId, e.CounterpartGroupId, e.CreatedAt)));

            cursors[groupId] = batch.Count > 0
                ? batch[^1].ServerSeq
                : Math.Max(effectiveCursor, cursor);
        }

        return new SyncPullResult(entries, cursors, snapshots, hasMore);
    }

    public async Task<IReadOnlyList<SyncConflictDto>> GetOpenConflictsAsync(
        Guid userId, Guid? groupId = null, CancellationToken ct = default)
    {
        var membership = await MembershipAsync(userId, ct);
        if (groupId is not null && !membership.Contains(groupId.Value))
            throw new ForbiddenException("You are not a member of this group.");

        var scope = groupId is null ? membership : [groupId.Value];

        return await db.SyncConflicts
            .Where(c => scope.Contains(c.GroupId) && c.Resolution == ConflictResolution.Unresolved)
            .OrderBy(c => c.DetectedAt)
            .Select(c => new SyncConflictDto(
                c.Id, c.GroupId, c.EntityType, c.EntityId,
                c.StoredPayloadJson, new Dictionary<string, long>(),
                c.IncomingPayloadJson, new Dictionary<string, long>(),
                new List<string>(), c.DetectedAt))
            .ToListAsync(ct)
            .ContinueWith(task => (IReadOnlyList<SyncConflictDto>)task.Result
                .Select(Rehydrate)
                .ToList(), ct);
    }

    public async Task<SyncConflictDto> ResolveConflictAsync(
        Guid userId, ResolveConflictRequest request, CancellationToken ct = default)
    {
        var conflict = await db.SyncConflicts.FirstOrDefaultAsync(c => c.Id == request.ConflictId, ct)
                       ?? throw new NotFoundException($"Conflict {request.ConflictId}");

        await GroupAccess.RequireMemberAsync(db, userId, conflict.GroupId, ct);

        if (request.Resolution == ConflictResolution.Unresolved)
            throw new ValidationException("Pick a resolution.");
        if (request.Resolution == ConflictResolution.Merged && string.IsNullOrWhiteSpace(request.MergedPayloadJson))
            throw new ValidationException("A merged resolution needs the merged payload.");

        var deviceId = GroupService.DeviceFor(userId);

        if (request.Resolution is ConflictResolution.KeepRemote or ConflictResolution.Merged)
        {
            var payload = request.Resolution == ConflictResolution.Merged
                ? request.MergedPayloadJson!
                : conflict.IncomingPayloadJson;

            var operation = new SyncOperationDto(
                Guid.NewGuid(), conflict.EntityType, conflict.EntityId, SyncOperation.Update,
                conflict.GroupId, payload,
                VectorClock.FromJson(conflict.IncomingVectorClockJson).Counters,
                clock.UtcNow);

            var outcome = await ApplyAsync(userId, deviceId, operation, ct, force: true);
            if (outcome.Kind == OutcomeKind.Rejected)
                throw new ValidationException(outcome.Reason ?? "The resolved payload could not be applied.");
        }

        conflict.Resolution = request.Resolution;
        conflict.ResolvedByUserId = userId;
        conflict.ResolvedAt = clock.UtcNow;

        await db.SaveChangesAsync(ct);
        db.ChangeTracker.Clear();

        return Rehydrate(new SyncConflictDto(
            conflict.Id, conflict.GroupId, conflict.EntityType, conflict.EntityId,
            conflict.StoredPayloadJson, VectorClock.FromJson(conflict.StoredVectorClockJson).Counters,
            conflict.IncomingPayloadJson, VectorClock.FromJson(conflict.IncomingVectorClockJson).Counters,
            JsonSerializer.Deserialize<List<string>>(conflict.ConflictingFieldsJson) ?? [],
            conflict.DetectedAt));
    }

    public async Task AcknowledgeAsync(
        Guid userId, string deviceId, IReadOnlyDictionary<Guid, long> groupCursors, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(deviceId))
            throw new ValidationException("A device id is required.");

        var now = clock.UtcNow;
        await db.Database.ExecuteSqlInterpolatedAsync($@"
            INSERT INTO devices (id, user_id, platform, last_acked_server_seq, created_at, last_synced_at)
            VALUES ({deviceId}, {userId}, 'web', 0, {now}, {now})
            ON CONFLICT (id) DO NOTHING", ct);

        var owner = await db.Devices.Where(d => d.Id == deviceId).Select(d => d.UserId).FirstAsync(ct);
        if (owner != userId) throw new ForbiddenException("This device belongs to another account.");

        var highest = groupCursors.Count == 0 ? 0L : groupCursors.Values.Max();
        await db.Devices
            .Where(d => d.Id == deviceId)
            .ExecuteUpdateAsync(set => set
                .SetProperty(d => d.LastAckedServerSeq, d => d.LastAckedServerSeq < highest ? highest : d.LastAckedServerSeq)
                .SetProperty(d => d.LastSyncedAt, now), ct);
    }

    private enum OutcomeKind { Accepted, AlreadyApplied, Conflict, Rejected }

    private sealed record Outcome(
        OutcomeKind Kind,
        long ServerSeq = 0,
        VectorClock? Clock = null,
        SyncConflictDto? Conflict = null,
        string? Reason = null,
        string? Code = null)
    {
        public static Outcome Reject(string reason, string code = "Invalid") => new(OutcomeKind.Rejected, Reason: reason, Code: code);
    }

    private async Task<Outcome> ApplyAsync(
        Guid userId, string deviceId, SyncOperationDto operation, CancellationToken ct, bool force = false)
    {
        var group = await db.Groups.FirstOrDefaultAsync(g => g.Id == operation.GroupId, ct);
        if (group is null) return Outcome.Reject("That group does not exist.", "NotFound");
        if (group.IsArchived) return Outcome.Reject("This group is archived.", "GroupArchived");

        return operation.EntityType switch
        {
            SyncEntityType.Expense => await ApplyExpenseAsync(userId, deviceId, operation, force, ct),
            SyncEntityType.Settlement => await ApplySettlementAsync(userId, deviceId, operation, force, ct),
            SyncEntityType.ExpenseComment => await ApplyCommentAsync(userId, deviceId, operation, force, ct),
            _ => Outcome.Reject($"{operation.EntityType} cannot be synced from a client.", "UnsupportedEntity")
        };
    }

    private async Task<Outcome> ApplyExpenseAsync(
        Guid userId, string deviceId, SyncOperationDto operation, bool force, CancellationToken ct)
    {
        var conversion = operation.Operation == SyncOperation.Delete
            ? null
            : await ResolveConversionAsync(operation, ct);

        var stored = await db.Expenses
            .Include(e => e.Payers)
            .Include(e => e.Splits)
            .Include(e => e.Items).ThenInclude(i => i.Shares)
            .FirstOrDefaultAsync(e => e.Id == operation.EntityId, ct);

        var incomingClock = VectorClock.From(operation.VectorClock);

        if (stored is not null && !force)
        {
            var decision = SyncArbiter.Decide(stored.Clock, incomingClock);
            if (decision == SyncDecision.AlreadyApplied) return new Outcome(OutcomeKind.AlreadyApplied);
            if (decision == SyncDecision.Conflict)
                return await RecordConflictAsync(userId, deviceId, operation, stored, ct);
        }

        if (operation.Operation == SyncOperation.Delete)
        {
            if (stored is null) return new Outcome(OutcomeKind.AlreadyApplied);

            var deleteSeq = await writer.RecordAsync(stored, SyncEntityType.Expense, operation.GroupId,
                SyncOperation.Delete, deviceId, userId, ExpenseService.ExpensePayload(stored), ct: ct);

            foreach (var split in stored.Splits.Where(s => !s.IsDeleted))
            {
                split.IsDeleted = true;
                split.DeletedAt = clock.UtcNow;
            }

            return new Outcome(OutcomeKind.Accepted, deleteSeq, stored.Clock);
        }

        var payload = SyncPayloads.Parse<SyncPayloads.ExpensePayload>(operation.PayloadJson);
        if (payload is null) return Outcome.Reject("The payload could not be read as JSON.", "InvalidPayload");
        if (string.IsNullOrWhiteSpace(payload.Description))
            return Outcome.Reject("An expense needs a description.", "InvalidPayload");
        if (payload.Amount is null or <= 0m)
            return Outcome.Reject("An expense needs a positive amount.", "InvalidPayload");
        if (payload.Splits.Count == 0)
            return Outcome.Reject("An expense needs at least one participant.", "InvalidPayload");

        var members = (await db.GroupMembers
            .Where(m => m.GroupId == operation.GroupId && !m.IsDeleted)
            .Select(m => m.Id).ToListAsync(ct)).ToHashSet();

        if (!members.Contains(payload.PaidByMemberId))
            return Outcome.Reject("The payer is not a member of this group.", "InvalidPayload");
        if (payload.Splits.Any(s => !members.Contains(s.MemberId)))
            return Outcome.Reject("A participant is not a member of this group.", "InvalidPayload");

        var currency = payload.Currency?.Trim().ToUpperInvariant() ?? "CAD";
        var splitsTotal = payload.Splits.Sum(s => s.Amount);
        if (Math.Abs(splitsTotal - payload.Amount.Value) > CurrencyPrecision.MinorUnit(currency))
            return Outcome.Reject("The splits do not add up to the expense total.", "InvalidPayload");

        if (payload.Payers.Count > 0)
        {
            if (payload.Payers.Any(y => !members.Contains(y.MemberId)))
                return Outcome.Reject("Somebody who paid is not a member of this group.", "InvalidPayload");
            if (payload.Payers.Any(y => y.Amount <= 0m))
                return Outcome.Reject("What each person paid must be greater than zero.", "InvalidPayload");
            if (payload.Payers.Select(y => y.MemberId).Distinct().Count() != payload.Payers.Count)
                return Outcome.Reject("Somebody cannot appear twice among who paid.", "InvalidPayload");

            var paidTotal = payload.Payers.Sum(y => y.Amount);
            if (Math.Abs(paidTotal - payload.Amount.Value) > CurrencyPrecision.MinorUnit(currency))
                return Outcome.Reject("What everyone paid does not add up to the expense total.", "InvalidPayload");
        }

        if (conversion is not null) ConvertToBase(payload, currency, conversion);

        var isNew = stored is null;
        stored ??= new Expense
        {
            Id = operation.EntityId,
            GroupId = operation.GroupId,
            CreatedAt = operation.ClientTimestamp,
            OriginLineageId = (await db.Groups.FirstAsync(g => g.Id == operation.GroupId, ct)).LineageId
        };

        stored.PaidByMemberId = payload.PaidByMemberId;
        stored.Description = payload.Description.Trim();
        stored.Amount = payload.Amount.Value;
        stored.Currency = currency;
        stored.AmountInBaseCurrency = payload.AmountInBaseCurrency ?? payload.Amount.Value;
        stored.ExchangeRate = payload.ExchangeRate ?? 1m;
        stored.ExchangeRateAsOf = conversion?.AsOf;
        stored.SpentAt = CalendarDay.Of(payload.SpentAt ?? operation.ClientTimestamp);
        stored.SplitType = payload.SplitType ?? SplitType.Equal;
        stored.ReceiptId = payload.ReceiptId;
        stored.Notes = payload.Notes?.Trim();
        stored.CategoryKey = ExpenseService.CleanCategoryKey(payload.CategoryKey);
        stored.CountryCode = ReadCountry(payload.CountryCode);
        stored.IsDeleted = false;
        stored.DeletedAt = null;
        stored.Revision = isNew ? 1 : stored.Revision + 1;

        if (isNew) db.Expenses.Add(stored);

        ApplyPayers(stored, payload);
        ApplySplits(stored, payload);
        ApplyItems(stored, payload, members);

        var seq = await writer.RecordAsync(stored, SyncEntityType.Expense, operation.GroupId,
            isNew ? SyncOperation.Create : SyncOperation.Update, deviceId, userId,
            ExpenseService.ExpensePayload(stored), ct: ct);

        db.ExpenseRevisions.Add(new ExpenseRevision
        {
            ExpenseId = stored.Id,
            GroupId = stored.GroupId,
            Revision = stored.Revision,
            EditedByUserId = userId,
            EditedByDeviceId = deviceId,
            EditedAt = clock.UtcNow,
            VectorClockJson = stored.VectorClockJson,
            SnapshotJson = JsonSerializer.Serialize(ExpenseService.ExpensePayload(stored)),
            ChangeSummary = isNew ? "Created offline" : "Edited offline"
        });

        return new Outcome(OutcomeKind.Accepted, seq, stored.Clock);
    }

    private sealed record BaseConversion(string BaseCurrency, decimal Rate, DateTimeOffset? AsOf);

    private async Task<BaseConversion?> ResolveConversionAsync(SyncOperationDto operation, CancellationToken ct)
    {
        var payload = SyncPayloads.Parse<SyncPayloads.ExpensePayload>(operation.PayloadJson);
        if (payload?.Amount is null) return null;

        var baseCurrency = await db.Groups
            .Where(g => g.Id == operation.GroupId)
            .Select(g => g.BaseCurrency)
            .FirstOrDefaultAsync(ct);
        if (baseCurrency is null) return null;

        var currency = payload.Currency?.Trim().ToUpperInvariant() ?? "CAD";
        if (currency == baseCurrency) return new BaseConversion(baseCurrency, 1m, null);

        var spentAt = payload.SpentAt ?? operation.ClientTimestamp;
        try
        {
            var rate = await currencyConverter.GetRateAsync(currency, baseCurrency, spentAt, ct);
            return new BaseConversion(baseCurrency, rate, spentAt);
        }
        catch (CurrencyUnavailableException) when (payload.ExchangeRate is > 0m)
        {
            logger.LogWarning(
                "No {From}->{To} rate for expense {EntityId}; keeping the device's rate {Rate}",
                currency, baseCurrency, operation.EntityId, payload.ExchangeRate);
            return new BaseConversion(baseCurrency, payload.ExchangeRate.Value, null);
        }
    }

    private static void ConvertToBase(
        SyncPayloads.ExpensePayload payload, string currency, BaseConversion conversion)
    {
        var rate = conversion.Rate;
        var baseCurrency = conversion.BaseCurrency;
        var total = currency == baseCurrency
            ? payload.Amount!.Value
            : CurrencyPrecision.Round(payload.Amount!.Value * rate, baseCurrency);

        payload.ExchangeRate = rate;
        payload.AmountInBaseCurrency = total;

        foreach (var payer in payload.Payers)
            payer.AmountInBaseCurrency = CurrencyPrecision.RoundStored(payer.Amount * rate, baseCurrency);
        foreach (var split in payload.Splits)
            split.AmountInBaseCurrency = CurrencyPrecision.RoundStored(split.Amount * rate, baseCurrency);

        AbsorbResidue(payload.Payers, total, baseCurrency,
            y => y.AmountInBaseCurrency!.Value, (y, value) => y.AmountInBaseCurrency = value);
        AbsorbResidue(payload.Splits, total, baseCurrency,
            s => s.AmountInBaseCurrency!.Value, (s, value) => s.AmountInBaseCurrency = value);
    }

    private static void AbsorbResidue<T>(
        List<T> rows, decimal total, string baseCurrency, Func<T, decimal> read, Action<T, decimal> write)
    {
        if (rows.Count == 0) return;

        var residue = CurrencyPrecision.RoundStored(total - rows.Sum(read), baseCurrency);
        if (residue == 0m) return;

        var largest = rows.OrderByDescending(row => Math.Abs(read(row))).First();
        write(largest, CurrencyPrecision.RoundStored(read(largest) + residue, baseCurrency));
    }

    private void ApplyPayers(Expense expense, SyncPayloads.ExpensePayload payload)
    {
        var incoming = payload.Payers.Count > 0
            ? payload.Payers
            : [new SyncPayloads.PayerPayload
            {
                MemberId = payload.PaidByMemberId,
                Amount = payload.Amount ?? 0m,
                AmountInBaseCurrency = payload.AmountInBaseCurrency ?? payload.Amount
            }];

        var wanted = incoming.ToDictionary(y => y.MemberId);

        foreach (var payer in expense.Payers.ToList())
        {
            if (wanted.TryGetValue(payer.MemberId, out var given))
            {
                payer.Amount = given.Amount;
                payer.AmountInBaseCurrency = given.AmountInBaseCurrency ?? given.Amount;
                payer.IsDeleted = false;
                payer.DeletedAt = null;
                payer.UpdatedAt = clock.UtcNow;
                wanted.Remove(payer.MemberId);
            }
            else
            {
                payer.IsDeleted = true;
                payer.DeletedAt = clock.UtcNow;
                payer.Amount = 0m;
                payer.AmountInBaseCurrency = 0m;
                payer.UpdatedAt = clock.UtcNow;
            }
        }

        foreach (var given in wanted.Values)
        {
            db.ExpensePayers.Add(new ExpensePayer
            {
                ExpenseId = expense.Id,
                GroupId = expense.GroupId,
                MemberId = given.MemberId,
                Amount = given.Amount,
                AmountInBaseCurrency = given.AmountInBaseCurrency ?? given.Amount,
                Clock = expense.Clock,
                CreatedAt = clock.UtcNow,
                UpdatedAt = clock.UtcNow
            });
        }

        var live = expense.Payers.Where(y => !y.IsDeleted).ToList();
        if (live.Count > 0)
        {
            expense.PaidByMemberId = live
                .OrderByDescending(y => y.Amount)
                .ThenBy(y => y.MemberId)
                .First().MemberId;
        }
    }

    private static string? ReadCountry(string? code)
    {
        try
        {
            return ExpenseService.CleanCountryCode(code);
        }
        catch (ValidationException)
        {
            return null;
        }
    }

    private void ApplyItems(Expense expense, SyncPayloads.ExpensePayload payload, HashSet<Guid> members)
    {
        foreach (var item in expense.Items.ToList())
        {
            db.ExpenseItemShares.RemoveRange(item.Shares);
            db.ExpenseItems.Remove(item);
            expense.Items.Remove(item);
        }

        var order = 0;
        foreach (var incoming in payload.Items)
        {
            var description = incoming.Description.Trim();
            if (description.Length == 0) continue;

            var item = new ExpenseItem
            {
                ExpenseId = expense.Id,
                GroupId = expense.GroupId,
                Description = description.Length > 300 ? description[..300] : description,
                Amount = incoming.Amount,
                Quantity = Math.Max(1, incoming.Quantity),
                SortOrder = incoming.SortOrder == 0 ? order : incoming.SortOrder,
                Clock = expense.Clock,
                CreatedAt = clock.UtcNow,
                UpdatedAt = clock.UtcNow
            };
            order++;

            db.ExpenseItems.Add(item);
            if (!expense.Items.Contains(item)) expense.Items.Add(item);

            foreach (var memberId in incoming.Members.Distinct().Where(members.Contains))
            {
                var share = new ExpenseItemShare { ExpenseItemId = item.Id, MemberId = memberId };
                db.ExpenseItemShares.Add(share);
                if (!item.Shares.Contains(share)) item.Shares.Add(share);
            }
        }
    }

    private void ApplySplits(Expense expense, SyncPayloads.ExpensePayload payload)
    {
        var wanted = payload.Splits.ToDictionary(s => s.MemberId);

        foreach (var split in expense.Splits.ToList())
        {
            if (wanted.TryGetValue(split.MemberId, out var incoming))
            {
                split.Amount = incoming.Amount;
                split.AmountInBaseCurrency = incoming.AmountInBaseCurrency ?? incoming.Amount;
                split.InputValue = incoming.InputValue;
                split.IsDeleted = false;
                split.DeletedAt = null;
                split.UpdatedAt = clock.UtcNow;
                wanted.Remove(split.MemberId);
            }
            else
            {
                split.IsDeleted = true;
                split.DeletedAt = clock.UtcNow;
            }
        }

        foreach (var incoming in wanted.Values)
        {
            db.ExpenseSplits.Add(new ExpenseSplit
            {
                ExpenseId = expense.Id,
                GroupId = expense.GroupId,
                MemberId = incoming.MemberId,
                Amount = incoming.Amount,
                AmountInBaseCurrency = incoming.AmountInBaseCurrency ?? incoming.Amount,
                InputValue = incoming.InputValue,
                Clock = expense.Clock,
                CreatedAt = clock.UtcNow,
                UpdatedAt = clock.UtcNow
            });
        }
    }

    private async Task<Outcome> ApplySettlementAsync(
        Guid userId, string deviceId, SyncOperationDto operation, bool force, CancellationToken ct)
    {
        var stored = await db.Settlements.FirstOrDefaultAsync(s => s.Id == operation.EntityId, ct);
        var incomingClock = VectorClock.From(operation.VectorClock);

        if (stored is not null && !force)
        {
            var decision = SyncArbiter.Decide(stored.Clock, incomingClock);
            if (decision == SyncDecision.AlreadyApplied) return new Outcome(OutcomeKind.AlreadyApplied);
            if (decision == SyncDecision.Conflict)
                return await RecordConflictAsync(userId, deviceId, operation, stored, ct,
                    SettlementService.SettlementPayload(stored));
        }

        if (operation.Operation == SyncOperation.Delete)
        {
            if (stored is null) return new Outcome(OutcomeKind.AlreadyApplied);
            var deleteSeq = await writer.RecordAsync(stored, SyncEntityType.Settlement, operation.GroupId,
                SyncOperation.Delete, deviceId, userId, SettlementService.SettlementPayload(stored), ct: ct);
            return new Outcome(OutcomeKind.Accepted, deleteSeq, stored.Clock);
        }

        var payload = SyncPayloads.Parse<SyncPayloads.SettlementPayload>(operation.PayloadJson);
        if (payload is null) return Outcome.Reject("The payload could not be read as JSON.", "InvalidPayload");
        if (payload.Amount is null or <= 0m)
            return Outcome.Reject("A settlement needs a positive amount.", "InvalidPayload");
        if (payload.FromMemberId == payload.ToMemberId)
            return Outcome.Reject("A settlement needs two different members.", "InvalidPayload");

        var members = (await db.GroupMembers
            .Where(m => m.GroupId == operation.GroupId && !m.IsDeleted)
            .Select(m => m.Id).ToListAsync(ct)).ToHashSet();

        if (!members.Contains(payload.FromMemberId) || !members.Contains(payload.ToMemberId))
            return Outcome.Reject("Both sides must be members of this group.", "InvalidPayload");

        var isNew = stored is null;
        stored ??= new Settlement
        {
            Id = operation.EntityId,
            GroupId = operation.GroupId,
            CreatedAt = operation.ClientTimestamp,
            OriginLineageId = (await db.Groups.FirstAsync(g => g.Id == operation.GroupId, ct)).LineageId
        };

        stored.FromMemberId = payload.FromMemberId;
        stored.ToMemberId = payload.ToMemberId;
        stored.Amount = payload.Amount.Value;
        stored.Currency = payload.Currency?.Trim().ToUpperInvariant() ?? "CAD";
        stored.AmountInBaseCurrency = payload.AmountInBaseCurrency ?? payload.Amount.Value;
        stored.SettledAt = payload.SettledAt ?? operation.ClientTimestamp;
        stored.Note = payload.Note?.Trim();
        stored.IsDeleted = false;
        stored.DeletedAt = null;

        if (isNew) db.Settlements.Add(stored);

        var seq = await writer.RecordAsync(stored, SyncEntityType.Settlement, operation.GroupId,
            isNew ? SyncOperation.Create : SyncOperation.Update, deviceId, userId,
            SettlementService.SettlementPayload(stored), ct: ct);

        return new Outcome(OutcomeKind.Accepted, seq, stored.Clock);
    }

    private async Task<Outcome> ApplyCommentAsync(
        Guid userId, string deviceId, SyncOperationDto operation, bool force, CancellationToken ct)
    {
        var stored = await db.ExpenseComments.FirstOrDefaultAsync(c => c.Id == operation.EntityId, ct);
        var incomingClock = VectorClock.From(operation.VectorClock);

        if (stored is not null && !force)
        {
            var decision = SyncArbiter.Decide(stored.Clock, incomingClock);
            if (decision == SyncDecision.AlreadyApplied) return new Outcome(OutcomeKind.AlreadyApplied);
            if (decision == SyncDecision.Conflict)
                return await RecordConflictAsync(userId, deviceId, operation, stored, ct,
                    new { stored.Id, stored.Body, stored.AuthorMemberId });
        }

        if (operation.Operation == SyncOperation.Delete)
        {
            if (stored is null) return new Outcome(OutcomeKind.AlreadyApplied);
            var deleteSeq = await writer.RecordAsync(stored, SyncEntityType.ExpenseComment, operation.GroupId,
                SyncOperation.Delete, deviceId, userId, new { stored.Id }, ct: ct);
            return new Outcome(OutcomeKind.Accepted, deleteSeq, stored.Clock);
        }

        var payload = SyncPayloads.Parse<SyncPayloads.CommentPayload>(operation.PayloadJson);
        if (payload is null) return Outcome.Reject("The payload could not be read as JSON.", "InvalidPayload");
        if (string.IsNullOrWhiteSpace(payload.Body))
            return Outcome.Reject("A comment needs a body.", "InvalidPayload");

        var expenseExists = await db.Expenses.AnyAsync(e =>
            e.Id == payload.ExpenseId && e.GroupId == operation.GroupId, ct);
        if (!expenseExists) return Outcome.Reject("That expense does not exist.", "NotFound");

        var memberExists = await db.GroupMembers.AnyAsync(m =>
            m.Id == payload.AuthorMemberId && m.GroupId == operation.GroupId, ct);
        if (!memberExists) return Outcome.Reject("The author is not a member of this group.", "InvalidPayload");

        var isNew = stored is null;
        stored ??= new ExpenseComment
        {
            Id = operation.EntityId,
            ExpenseId = payload.ExpenseId,
            GroupId = operation.GroupId,
            CreatedAt = operation.ClientTimestamp
        };

        stored.AuthorMemberId = payload.AuthorMemberId;
        stored.ParentCommentId = payload.ParentCommentId;
        stored.Body = payload.Body.Trim();
        if (!isNew) stored.EditedAt = clock.UtcNow;
        stored.IsDeleted = false;
        stored.DeletedAt = null;

        if (isNew) db.ExpenseComments.Add(stored);

        var seq = await writer.RecordAsync(stored, SyncEntityType.ExpenseComment, operation.GroupId,
            isNew ? SyncOperation.Create : SyncOperation.Update, deviceId, userId,
            new { stored.Id, stored.ExpenseId, stored.AuthorMemberId, stored.ParentCommentId, stored.Body }, ct: ct);

        return new Outcome(OutcomeKind.Accepted, seq, stored.Clock);
    }

    private async Task<Outcome> RecordConflictAsync(
        Guid userId, string deviceId, SyncOperationDto operation,
        SyncableEntity stored, CancellationToken ct, object? storedPayload = null)
    {
        var storedJson = storedPayload is not null
            ? JsonSerializer.Serialize(storedPayload, SyncPayloads.Options)
            : stored switch
            {
                Expense expense => JsonSerializer.Serialize(
                    ExpenseService.ExpensePayload(expense), SyncPayloads.Options),
                _ => "{}"
            };

        var fields = SyncArbiter.ConflictingFields(storedJson, operation.PayloadJson);

        var conflict = new SyncConflict
        {
            GroupId = operation.GroupId,
            EntityType = operation.EntityType,
            EntityId = operation.EntityId,
            StoredPayloadJson = storedJson,
            StoredVectorClockJson = stored.VectorClockJson,
            StoredDeviceId = stored.LastWriterDeviceId,
            IncomingPayloadJson = operation.PayloadJson,
            IncomingVectorClockJson = VectorClock.From(operation.VectorClock).ToJson(),
            IncomingDeviceId = deviceId,
            IncomingUserId = userId,
            ConflictingFieldsJson = JsonSerializer.Serialize(fields),
            DetectedAt = clock.UtcNow
        };
        db.SyncConflicts.Add(conflict);
        await db.SaveChangesAsync(ct);

        return new Outcome(OutcomeKind.Conflict, Conflict: new SyncConflictDto(
            conflict.Id, conflict.GroupId, conflict.EntityType, conflict.EntityId,
            storedJson, VectorClock.FromJson(conflict.StoredVectorClockJson).Counters,
            operation.PayloadJson, operation.VectorClock, fields, conflict.DetectedAt));
    }

    private async Task LogActivityAsync(Guid userId, SyncOperationDto operation, CancellationToken ct)
    {
        var actor = await db.GroupMembers
            .Where(m => m.GroupId == operation.GroupId && m.UserId == userId && !m.IsDeleted)
            .Select(m => new { m.Id, m.DisplayName })
            .FirstOrDefaultAsync(ct);

        if (actor is null) return;

        var (kind, summary) = operation.EntityType switch
        {
            SyncEntityType.Expense => await DescribeExpenseAsync(actor.DisplayName, operation, ct),
            SyncEntityType.Settlement => await DescribeSettlementAsync(actor.DisplayName, operation, ct),
            SyncEntityType.ExpenseComment => await DescribeCommentAsync(actor.DisplayName, operation, ct),
            _ => (null, null)
        };

        if (kind is null || summary is null) return;

        await activity.RecordAsync(operation.GroupId, kind.Value, userId, actor.Id,
            operation.EntityType, operation.EntityId, summary, ct: ct);
    }

    private async Task<(ActivityKind?, string?)> DescribeExpenseAsync(
        string actorName, SyncOperationDto operation, CancellationToken ct)
    {
        var expense = await db.Expenses
            .Where(e => e.Id == operation.EntityId)
            .Select(e => new { e.Description, e.Amount, e.Currency })
            .FirstOrDefaultAsync(ct);

        if (expense is null) return (null, null);

        var amount = CurrencyPrecision.Round(expense.Amount, expense.Currency);
        var money = $"{amount.ToString($"F{CurrencyPrecision.DecimalsFor(expense.Currency)}", CultureInfo.InvariantCulture)} {expense.Currency}";

        return operation.Operation switch
        {
            SyncOperation.Create =>
                (ActivityKind.ExpenseCreated, $"{actorName} added {expense.Description} ({money})"),
            SyncOperation.Update =>
                (ActivityKind.ExpenseUpdated, $"{actorName} edited {expense.Description}"),
            SyncOperation.Delete =>
                (ActivityKind.ExpenseDeleted, $"{actorName} deleted {expense.Description}"),
            _ => (null, null)
        };
    }

    private async Task<(ActivityKind?, string?)> DescribeSettlementAsync(
        string actorName, SyncOperationDto operation, CancellationToken ct)
    {
        var settlement = await db.Settlements
            .Where(s => s.Id == operation.EntityId)
            .Select(s => new { s.Amount, s.Currency, s.FromMemberId, s.ToMemberId })
            .FirstOrDefaultAsync(ct);

        if (settlement is null) return (null, null);

        var names = await db.GroupMembers
            .Where(m => m.Id == settlement.FromMemberId || m.Id == settlement.ToMemberId)
            .ToDictionaryAsync(m => m.Id, m => m.DisplayName, ct);

        var amount = CurrencyPrecision.Round(settlement.Amount, settlement.Currency);
        var money = $"{amount.ToString($"F{CurrencyPrecision.DecimalsFor(settlement.Currency)}", CultureInfo.InvariantCulture)} {settlement.Currency}";
        var from = names.GetValueOrDefault(settlement.FromMemberId, "Someone");
        var to = names.GetValueOrDefault(settlement.ToMemberId, "someone");

        return operation.Operation switch
        {
            SyncOperation.Delete =>
                (ActivityKind.SettlementDeleted, $"{actorName} removed a payment of {money}"),
            _ => (ActivityKind.SettlementCreated, $"{from} paid {to} {money}")
        };
    }

    private async Task<(ActivityKind?, string?)> DescribeCommentAsync(
        string actorName, SyncOperationDto operation, CancellationToken ct)
    {
        if (operation.Operation == SyncOperation.Delete) return (null, null);

        var comment = await db.ExpenseComments
            .Where(c => c.Id == operation.EntityId)
            .Select(c => c.ExpenseId)
            .FirstOrDefaultAsync(ct);

        if (comment == Guid.Empty) return (null, null);

        var description = await db.Expenses
            .Where(e => e.Id == comment)
            .Select(e => e.Description)
            .FirstOrDefaultAsync(ct);

        return (ActivityKind.CommentPosted, $"{actorName} commented on {description ?? "an expense"}");
    }

    private async Task<HashSet<Guid>> MembershipAsync(Guid userId, CancellationToken ct)
        => (await db.GroupMembers
            .Where(m => m.UserId == userId && m.Status == MembershipStatus.Active && !m.IsDeleted)
            .Select(m => m.GroupId)
            .ToListAsync(ct)).ToHashSet();

    public async Task<IReadOnlyList<SyncDigestDto>> DigestAsync(Guid userId, CancellationToken ct = default)
    {
        var membership = await MembershipAsync(userId, ct);

        var expenses = await db.Expenses.AsNoTracking()
            .Where(e => membership.Contains(e.GroupId) && !e.IsDeleted)
            .Select(e => new { e.GroupId, e.Id, e.Revision, e.AmountInBaseCurrency })
            .ToListAsync(ct);
        var settlements = await db.Settlements.AsNoTracking()
            .Where(s => membership.Contains(s.GroupId) && !s.IsDeleted)
            .Select(s => new { s.GroupId, s.Id, s.AmountInBaseCurrency })
            .ToListAsync(ct);

        return membership
            .Select(groupId =>
            {
                var expenseLines = expenses.Where(e => e.GroupId == groupId)
                    .Select(e => SyncDigest.ExpenseLine(e.Id, e.Revision, e.AmountInBaseCurrency))
                    .ToList();
                var settlementLines = settlements.Where(s => s.GroupId == groupId)
                    .Select(s => SyncDigest.SettlementLine(s.Id, s.AmountInBaseCurrency))
                    .ToList();

                return new SyncDigestDto(groupId, expenseLines.Count, settlementLines.Count,
                    SyncDigest.Of(expenseLines.Concat(settlementLines)));
            })
            .ToList();
    }

    private SyncConflictDto Rehydrate(SyncConflictDto dto)
    {
        var row = db.SyncConflicts.AsNoTracking().First(c => c.Id == dto.ConflictId);
        return dto with
        {
            StoredVectorClock = VectorClock.FromJson(row.StoredVectorClockJson).Counters,
            IncomingVectorClock = VectorClock.FromJson(row.IncomingVectorClockJson).Counters,
            ConflictingFields = JsonSerializer.Deserialize<List<string>>(row.ConflictingFieldsJson) ?? []
        };
    }
}
