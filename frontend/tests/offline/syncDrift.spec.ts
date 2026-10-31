import { beforeEach, describe, expect, it, vi } from 'vitest'
import { db, getCursor, resetDatabase, setCursor } from '@/offline/db'
import { localDigest, SyncEngine, type SyncApi, type SyncDigest, type SyncLogEntry } from '@/offline/syncEngine'
import { sha256Hex } from '@/domain/sha256'

const groupId = 'group-1'
const memberId = 'member-1'

function expenseEntry(serverSeq: number, id: string, amount: number, revision = 1): SyncLogEntry {
  return {
    serverSeq,
    groupId,
    entityType: 'Expense',
    entityId: id,
    operation: revision === 1 ? 'Create' : 'Update',
    deviceId: 'other-phone',
    payloadJson: JSON.stringify({
      id, groupId, paidByMemberId: memberId, description: id, amount, currency: 'CAD',
      amountInBaseCurrency: amount, exchangeRate: 1, spentAt: '2026-10-30T12:00:00Z', splitType: 0,
      splits: [{ memberId, amount, amountInBaseCurrency: amount }], items: [], revision, isDeleted: false,
    }),
    vectorClock: { 'other-phone': serverSeq },
    lineageId: 'lineage-1',
    createdAt: '2026-10-30T12:00:00Z',
  }
}

function serverWith(log: SyncLogEntry[], digest: () => SyncDigest[]) {
  return {
    push: vi.fn(async () => ({ accepted: [], conflicts: [], rejected: [], groupCursors: {} })),
    pull: vi.fn(async (request: { groupCursors: Record<string, number> }) => {
      const after = request.groupCursors[groupId] ?? 0
      const entries = log.filter((entry) => entry.serverSeq > after)
      return {
        entries,
        groupCursors: { [groupId]: Math.max(after, ...entries.map((entry) => entry.serverSeq)) },
        snapshots: [],
        hasMore: false,
      }
    }),
    acknowledge: vi.fn(async () => {}),
    digest: vi.fn(async () => digest()),
  } satisfies SyncApi
}

describe('a phone that drifted from the server', () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  it('reads the whole log once after this update, picking up what a push used to skip', async () => {
    const log = [expenseEntry(1, 'skipped-by-old-push', 40), expenseEntry(2, 'own-expense', 10)]
    await setCursor(groupId, 2)
    await db.expenses.put(JSON.parse(log[1].payloadJson) as never)

    const engine = new SyncEngine(serverWith(log, () => []), () => true)
    await engine.pull()

    expect(await db.expenses.get('skipped-by-old-push')).toBeDefined()

    const api = serverWith(log, () => [])
    await new SyncEngine(api, () => true).pull()
    expect(api.pull).toHaveBeenCalledWith(expect.objectContaining({ groupCursors: { [groupId]: 2 } }))
  })

  it('rebuilds a group whose digest differs from the server, and says so', async () => {
    await db.meta.put({ key: 'full-resync-version', value: '1' })
    const log = [expenseEntry(1, 'dinner', 40), expenseEntry(2, 'dinner', 55, 2)]
    await setCursor(groupId, 2)
    await db.expenses.put({ ...JSON.parse(log[0].payloadJson), splitType: 'Equal', pending: false } as never)

    const serverDigest = (): SyncDigest[] => [{
      groupId,
      expenses: 1,
      settlements: 0,
      digest: sha256Hex('e:dinner:2:5500'),
    }]
    const drifts: unknown[] = []
    const engine = new SyncEngine(serverWith(log, serverDigest), () => true, (drift) => drifts.push(drift))

    await engine.pull()

    expect((await db.expenses.get('dinner'))?.amountInBaseCurrency).toBe(55)
    expect(await getCursor(groupId)).toBe(2)
    expect(drifts).toEqual([expect.objectContaining({ groupId, repaired: true })])
  })

  it('leaves a group alone while it still has changes waiting to go up', async () => {
    await db.meta.put({ key: 'full-resync-version', value: '1' })
    await db.outbox.put({
      operationId: 'op-1', entityType: 'Expense', entityId: 'mine', operation: 'Create', groupId,
      payloadJson: '{}', vectorClock: {}, clientTimestamp: '', sequence: 1, status: 'pending', attempts: 0, lastError: null,
    })
    const api = serverWith([], () => [{ groupId, expenses: 3, settlements: 0, digest: 'different' }])
    const drifts: unknown[] = []

    await new SyncEngine(api, () => false, (drift) => drifts.push(drift)).pull()
    await new SyncEngine(api, () => true, (drift) => drifts.push(drift)).pull()

    expect(drifts).toEqual([])
  })

  it('does not rebuild the same group twice in one session', async () => {
    await db.meta.put({ key: 'full-resync-version', value: '1' })
    const api = serverWith([], () => [{ groupId, expenses: 1, settlements: 0, digest: 'never-matches' }])
    const drifts: unknown[] = []
    const engine = new SyncEngine(api, () => true, (drift) => drifts.push(drift))

    await engine.pull()
    await engine.pull()

    expect(drifts).toEqual([expect.objectContaining({ repaired: false })])
  })

  it('hashes exactly as the server does', async () => {
    await db.expenses.bulkPut([
      { id: '01a0649d-c4af-76a4-99b1-87f11aa97634', groupId, amountInBaseCurrency: 13.33, revision: 2, isDeleted: false },
      { id: '01a06497-0000-7fc1-9eae-9fb8fcdec515', groupId, amountInBaseCurrency: 40, revision: 1, isDeleted: false },
      { id: 'deleted', groupId, amountInBaseCurrency: 99, revision: 1, isDeleted: true },
    ] as never)
    await db.settlements.put({ id: '01a06497-935d-7fc1-9eae-9fb8fcdec515', groupId, amountInBaseCurrency: 5, isDeleted: false } as never)

    expect((await localDigest(groupId)).digest).toBe('c0cda8158cd078682e9e132416026bb07baf28a63c5b4fe67ce7f851800df947')
  })
})
