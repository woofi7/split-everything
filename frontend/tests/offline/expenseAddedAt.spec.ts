import { beforeEach, describe, expect, it, vi } from 'vitest'
import { db, resetDatabase, type LocalExpense } from '@/offline/db'
import { SyncEngine, type SyncApi } from '@/offline/syncEngine'
import { newestFirst } from '@/stores/expenses'

const groupId = 'group-1'

function entry(payload: Record<string, unknown>, createdAt = '2026-02-01T12:00:00Z', serverSeq = 10) {
  return {
    serverSeq,
    groupId,
    entityType: 'Expense',
    entityId: 'expense-1',
    operation: 'Update',
    deviceId: 'device-b',
    payloadJson: JSON.stringify({
      id: 'expense-1',
      groupId,
      paidByMemberId: 'member-1',
      description: 'Dinner',
      amount: 40,
      currency: 'CAD',
      spentAt: '2026-01-01T12:00:00Z',
      splits: [],
      items: [],
      isDeleted: false,
      ...payload,
    }),
    vectorClock: { 'device-b': serverSeq },
    lineageId: 'lineage-1',
    sourceGroupId: null,
    counterpartGroupId: null,
    createdAt,
  }
}

function engineWith(entries: ReturnType<typeof entry>[]) {
  const api: SyncApi = {
    push: vi.fn(),
    pull: vi.fn(async () => ({ entries, groupCursors: { [groupId]: 10 }, snapshots: [], hasMore: false })),
    acknowledge: vi.fn(async () => {}),
  } as unknown as SyncApi
  return new SyncEngine(api, () => true)
}

describe('when an expense was added', () => {
  beforeEach(async () => {
    await resetDatabase()
    await db.meta.put({ key: 'full-resync-version', value: '2' })
  })

  it('takes the time from the server payload, with the country', async () => {
    await engineWith([entry({ createdAt: '2026-01-01T17:00:00Z', countryCode: 'TH' })]).pull()

    const stored = await db.expenses.get('expense-1')
    expect(stored?.createdAt).toBe('2026-01-01T17:00:00Z')
    expect(stored?.countryCode).toBe('TH')
  })

  it('keeps the time it already knew when an older entry has none', async () => {
    await db.expenses.put({
      id: 'expense-1', groupId, paidByMemberId: 'member-1', description: 'Dinner', amount: 40, currency: 'CAD',
      amountInBaseCurrency: 40, exchangeRate: 1, spentAt: '2026-01-01T12:00:00Z', splitType: 'Equal', splits: [], items: [],
      revision: 1, isDeleted: false, vectorClock: {}, serverSeq: 3, pending: false, createdAt: '2026-01-01T09:00:00Z',
    })

    await engineWith([entry({})]).pull()

    expect((await db.expenses.get('expense-1'))?.createdAt).toBe('2026-01-01T09:00:00Z')
  })

  it('falls back to when the server logged it', async () => {
    await engineWith([entry({}, '2026-03-03T03:03:03Z')]).pull()

    expect((await db.expenses.get('expense-1'))?.createdAt).toBe('2026-03-03T03:03:03Z')
  })
})

describe('ordering expenses', () => {
  const row = (id: string, spentAt: string, createdAt?: string, serverSeq = 1) =>
    ({ id, spentAt, createdAt, serverSeq }) as LocalExpense

  it('puts the later day first, then what was added later that day', () => {
    const sorted = [
      row('noon', '2026-11-20T12:00:00Z', '2026-11-20T12:00:00Z'),
      row('yesterday', '2026-11-19T12:00:00Z', '2026-11-21T10:00:00Z'),
      row('five', '2026-11-20T12:00:00Z', '2026-11-20T17:00:00Z'),
    ].sort(newestFirst)

    expect(sorted.map((expense) => expense.id)).toEqual(['five', 'noon', 'yesterday'])
  })

  it('compares the moments, whatever offset they were written with', () => {
    const sorted = [
      row('bangkok', '2026-11-20T12:00:00Z', '2026-11-20T14:46:00+07:00'),
      row('utc', '2026-11-20T12:00:00Z', '2026-11-20T08:00:00.000Z'),
    ].sort(newestFirst)

    expect(sorted.map((expense) => expense.id)).toEqual(['utc', 'bangkok'])
  })

  it('uses the server order when neither knows when it was added', () => {
    const sorted = [row('old', '2026-11-20T12:00:00Z', undefined, 3), row('new', '2026-11-20T12:00:00Z', undefined, 9)].sort(newestFirst)

    expect(sorted.map((expense) => expense.id)).toEqual(['new', 'old'])
  })
})
