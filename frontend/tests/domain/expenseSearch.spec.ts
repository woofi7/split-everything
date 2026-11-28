import { describe, expect, it } from 'vitest'
import { foldText, searchExpenses } from '@/domain/expenseSearch'

const expense = (id: string, description: string, extra: Partial<{ notes: string; amount: number; currency: string; amountInBaseCurrency: number }> = {}) => ({
  id,
  description,
  notes: extra.notes ?? null,
  amount: extra.amount ?? 10,
  currency: extra.currency ?? 'CAD',
  amountInBaseCurrency: extra.amountInBaseCurrency ?? extra.amount ?? 10,
})

const list = [
  expense('a', 'Café Olimpico', { amount: 4.5 }),
  expense('b', 'Grab: Leaf Hostel → Museum', { amount: 36, currency: 'THB', amountInBaseCurrency: 1.42 }),
  expense('c', 'Groceries', { notes: 'Bought for the party', amount: 82.13 }),
]

const ids = (results: ReturnType<typeof searchExpenses>) => results.map((result) => result.expense.id)

describe('searching expenses', () => {
  it('folds accents and case without moving the letters', () => {
    expect(foldText('Café ÉTÉ')).toBe('cafe ete')
    const [first] = searchExpenses('cafe', list)
    expect(first.expense.id).toBe('a')
    expect(first.field).toBe('description')
    expect(first.indices).toEqual([0, 1, 2, 3])
  })

  it('matches fuzzily, the best match first', () => {
    const results = searchExpenses('grbmus', list)
    expect(ids(results)[0]).toBe('b')
  })

  it('finds by the price, in either currency', () => {
    expect(searchExpenses('82.13', list)[0]).toEqual(expect.objectContaining({ field: 'amount', text: '82.13 CAD' }))
    expect(ids(searchExpenses('82,13', list))[0]).toBe('c')
    expect(searchExpenses('1.42', list)[0]).toEqual(expect.objectContaining({ field: 'amount', text: '36.00 THB · 1.42' }))
  })

  it('finds by the date, written out or as numbers', () => {
    const dated = [expense('d', 'Dinner'), { ...expense('e', 'Lunch'), spentAt: '2026-11-20T12:00:00Z' }]
    const context = { dateLabel: (row: (typeof dated)[number]) => ('spentAt' in row ? 'November 20, 2026' : null) }
    expect(searchExpenses('november 20', dated, context)[0]).toEqual(expect.objectContaining({ field: 'date', text: 'November 20, 2026' }))
    expect(searchExpenses('2026-11-20', dated)[0]).toEqual(expect.objectContaining({ field: 'date', text: '2026-11-20' }))
  })

  it('finds by the notes', () => {
    expect(searchExpenses('party', list)[0]).toEqual(expect.objectContaining({ field: 'notes', text: 'Bought for the party' }))
  })

  it('finds by category, country and the people, and says which matched', () => {
    const context = {
      categoryName: (row: (typeof list)[number]) => (row.id === 'b' ? 'Transport' : null),
      peopleNames: (row: (typeof list)[number]) => (row.id === 'b' ? ['Bob', 'Bob'] : []),
      countryName: (row: (typeof list)[number]) => (row.id === 'b' ? 'Thailand' : undefined),
    }
    expect(searchExpenses('thailand', list, context)[0]).toEqual(expect.objectContaining({ field: 'country', text: 'Thailand' }))
    expect(searchExpenses('transport', list, context)[0]).toEqual(expect.objectContaining({ field: 'category' }))
    expect(searchExpenses('bob', list, context)[0]).toEqual(expect.objectContaining({ field: 'people', text: 'Bob' }))
  })

  it('returns everything, unmarked, for an empty query', () => {
    const all = searchExpenses('   ', list)
    expect(all).toHaveLength(3)
    expect(all.every((result) => result.indices.length === 0)).toBe(true)
  })
})
