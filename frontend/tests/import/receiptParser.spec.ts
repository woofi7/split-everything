import { describe, expect, it } from 'vitest'
import { parseReceipt, readAmount } from '@/import/receiptParser'

describe('reading amounts', () => {
  it('reads dots, commas and thousands', () => {
    expect(readAmount('12.50')).toBe(12.5)
    expect(readAmount('12,50')).toBe(12.5)
    expect(readAmount('1,234.56')).toBe(1234.56)
    expect(readAmount('1.234,56')).toBe(1234.56)
    expect(readAmount('1 234,5')).toBe(1234.5)
    expect(readAmount('177,520')).toBe(177520)
    expect(readAmount('-3.00')).toBe(-3)
    expect(readAmount('abc')).toBeNull()
  })
})

describe('parsing a receipt', () => {
  it('splits items, tax and tip, and finds the total', () => {
    const parsed = parseReceipt(`
      LE PETIT BISTRO
      123 Rue Saint-Denis
      Date: 2026-11-21 19:42
      2 x Burger         24.00
      Caesar salad       12.50
      Beer               7,50
      Subtotal           44.00
      GST 5%              2.20
      QST                 4.39
      Tip                 7.00
      TOTAL              57.59
      VISA               57.59
      Change              0.00
    `)

    expect(parsed.merchant).toBe('LE PETIT BISTRO')
    expect(parsed.date).toBe('2026-11-21')
    expect(parsed.items).toEqual([
      { description: '2 x Burger', amount: 24 },
      { description: 'Caesar salad', amount: 12.5 },
      { description: 'Beer', amount: 7.5 },
    ])
    expect(parsed.extras.map((extra) => extra.amount)).toEqual([2.2, 4.39, 7])
    expect(parsed.total).toBe(57.59)
  })

  it('reads a day-first date, and a month-first one when the day gives it away', () => {
    expect(parseReceipt('21/11/2026\nTea 2.00').date).toBe('2026-11-21')
    expect(parseReceipt('11/21/26\nTea 2.00').date).toBe('2026-11-21')
    expect(parseReceipt('99/99/2026\nTea 2.00').date).toBeNull()
  })

  it('turns a discount into a negative extra and ignores zero lines', () => {
    const parsed = parseReceipt('Shop\nSoap 5.00\nFree bag 0.00\nDiscount 1.00\nTotal 4.00')
    expect(parsed.items).toEqual([{ description: 'Soap', amount: 5 }])
    expect(parsed.extras).toEqual([{ description: 'Discount', amount: -1 }])
  })

  it('has no total when the receipt does not say one', () => {
    const parsed = parseReceipt('Coffee 3.00\n12.00\nTable 4')
    expect(parsed.total).toBeNull()
    expect(parsed.items).toEqual([{ description: 'Coffee', amount: 3 }])
    expect(parsed.merchant).toBeNull()
  })
})
