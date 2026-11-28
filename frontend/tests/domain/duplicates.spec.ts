import { describe, expect, it } from 'vitest'
import { findDuplicates, nameSimilarity, nameTokens, pairKey } from '@/domain/duplicates'

const row = (id: string, description: string, amount: number, day: string, extra: Partial<{ currency: string; amountInBaseCurrency: number }> = {}) => ({
  id,
  description,
  amount,
  currency: extra.currency ?? 'CAD',
  amountInBaseCurrency: extra.amountInBaseCurrency ?? amount,
  spentAt: `${day}T12:00:00Z`,
})

describe('finding duplicate expenses', () => {
  it('pairs the same price and name on the same day, very likely', () => {
    const clusters = findDuplicates(
      [row('a', 'Dinner at Joe', 60, '2026-11-01'), row('b', 'dinner at joe!', 60, '2026-11-01'), row('c', 'Taxi', 12, '2026-11-01')],
      { dayWindow: 1 },
    )
    expect(clusters).toHaveLength(1)
    expect(clusters[0].confidence).toBe('high')
    expect(clusters[0].expenses.map((expense) => expense.id).sort()).toEqual(['a', 'b'])
  })

  it('reaches across days only within the window', () => {
    const rows = [row('a', 'Grab ride', 36, '2026-11-01'), row('b', 'Grab ride', 36, '2026-11-03')]
    expect(findDuplicates(rows, { dayWindow: 1 })).toHaveLength(0)
    const wide = findDuplicates(rows, { dayWindow: 3 })
    expect(wide).toHaveLength(1)
    expect(wide[0].confidence).toBe('medium')
  })

  it('ignores different prices and unrelated names on other days', () => {
    expect(findDuplicates([row('a', 'Dinner', 60, '2026-11-01'), row('b', 'Dinner', 61, '2026-11-01')], { dayWindow: 1 })).toHaveLength(0)
    expect(findDuplicates([row('a', 'Dinner', 60, '2026-11-01'), row('b', 'Hostel', 60, '2026-11-02')], { dayWindow: 1 })).toHaveLength(0)
  })

  it('compares foreign expenses in the group currency', () => {
    const clusters = findDuplicates(
      [row('a', 'Massage', 300, '2026-11-01', { currency: 'THB', amountInBaseCurrency: 11.8 }), row('b', 'Massage', 11.8, '2026-11-01')],
      { dayWindow: 0 },
    )
    expect(clusters).toHaveLength(1)
  })

  it('leaves out pairs marked as not duplicates', () => {
    const rows = [row('0190-a', 'Dinner', 60, '2026-11-01'), row('0190-b', 'Dinner', 60, '2026-11-01')]
    expect(findDuplicates(rows, { dayWindow: 1, dismissed: [pairKey('0190-b', '0190-a')] })).toHaveLength(0)
  })

  it('joins chains of matches into one cluster, likely if any link is', () => {
    const clusters = findDuplicates(
      [row('a', 'Coffee', 4, '2026-11-01'), row('b', 'Coffee', 4, '2026-11-02'), row('c', 'Coffee', 4, '2026-11-02')],
      { dayWindow: 1 },
    )
    expect(clusters).toHaveLength(1)
    expect(clusters[0].expenses).toHaveLength(3)
    expect(clusters[0].confidence).toBe('high')
  })

  it('orders very likely clusters first, then the newest', () => {
    const clusters = findDuplicates(
      [
        row('a', 'Lunch place', 20, '2026-10-01'), row('b', 'Lunch', 20, '2026-10-02'),
        row('c', 'Bus', 3, '2026-09-01'), row('d', 'Bus', 3, '2026-09-01'),
        row('e', 'Snack shop', 5, '2026-11-01'), row('f', 'Snack', 5, '2026-11-02'),
      ],
      { dayWindow: 1 },
    )
    expect(clusters.map((cluster) => cluster.expenses[0].id)).toEqual(['c', 'e', 'a'])
  })

  it('scores names by shared words, prefixes included', () => {
    expect(nameTokens('Café 2x at 7-Eleven 1234')).toEqual(new Set(['cafe', '2x', 'at', 'eleven']))
    expect(nameSimilarity('Supermarket', 'Supermarket Lotus')).toBe(1)
    expect(nameSimilarity('Groceries', 'Grocery store')).toBeGreaterThan(0.5)
    expect(nameSimilarity('', '')).toBe(1)
    expect(nameSimilarity('12', '34')).toBe(0)
    expect(nameSimilarity('Taxi', '')).toBe(0)
  })
})
