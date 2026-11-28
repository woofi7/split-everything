export interface ReceiptLine {
  description: string
  amount: number
}

export interface ParsedReceipt {
  merchant: string | null
  date: string | null
  items: ReceiptLine[]
  extras: ReceiptLine[]
  total: number | null
}

const PRICE_AT_END = /(-?\s?\d{1,3}(?:[ .,]\d{3})*(?:[.,]\d{1,2})|-?\d+(?:[.,]\d{1,2})?)\s*(?:[A-Z]{1,3}|[€$£฿₫¥]|TTC|HT)?\s*$/
const TOTAL = /\b(grand\s*total|total|amount\s*due|balance\s*due|to\s*pay|à\s*payer|a\s*payer|montant|net\s*to\s*pay|tong\s*cong|tổng)\b/i
const SUBTOTAL = /\b(sub\s*-?\s*total|sous\s*-?\s*total|subtotal|total\s*ht|net\s*amount|items?\s*total)\b/i
const EXTRA = /\b(tax|taxes|vat|tva|gst|hst|pst|qst|tps|tvq|service|svc|tip|tips|gratuity|pourboire|surcharge|discount|remise|promo)\b/i
const IGNORED = /\b(cash|change|card|visa|master\s*card|mastercard|amex|debit|credit|paid|payment|tendered|rendu|monnaie|espèces|cb|qty|quantity|table|guests?|receipt|invoice|tel|phone|www|order|cashier|server)\b/i
const TIME = /\b\d{1,2}:\d{2}(?::\d{2})?\b/
const DISCOUNT = /\b(discount|remise|promo)\b/i

export function readAmount(raw: string): number | null {
  let text = raw.replace(/\s/g, '')
  const negative = text.startsWith('-')
  text = text.replace(/^-/, '')

  const lastSeparator = Math.max(text.lastIndexOf('.'), text.lastIndexOf(','))
  if (lastSeparator >= 0 && text.length - lastSeparator - 1 <= 2) {
    const whole = text.slice(0, lastSeparator).replace(/[.,]/g, '')
    text = `${whole}.${text.slice(lastSeparator + 1)}`
  } else {
    text = text.replace(/[.,]/g, '')
  }

  const value = Number(text)
  if (!Number.isFinite(value)) return null
  return negative ? -value : value
}

function readDate(text: string): string | null {
  const iso = text.match(/\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/)
  if (iso) return toIso(Number(iso[1]), Number(iso[2]), Number(iso[3]))

  const dayFirst = text.match(/\b(\d{1,2})[-/.](\d{1,2})[-/.](20\d{2}|\d{2})\b/)
  if (!dayFirst) return null

  const first = Number(dayFirst[1])
  const second = Number(dayFirst[2])
  const year = dayFirst[3].length === 2 ? 2000 + Number(dayFirst[3]) : Number(dayFirst[3])

  return second > 12 ? toIso(year, first, second) : toIso(year, second, first)
}

function toIso(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function cleanDescription(text: string): string {
  return text
    .replace(/^\s*\d+\s*[xX×@]\s*/, (prefix) => prefix.replace(/\s+/g, ' '))
    .replace(/[|_*~=]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[\s.:-]+$/, '')
    .trim()
}

export function parseReceipt(text: string): ParsedReceipt {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)

  let merchant: string | null = null
  let date: string | null = null
  const items: ReceiptLine[] = []
  const extras: ReceiptLine[] = []
  const totals: number[] = []

  for (const line of lines) {
    const lineDate = readDate(line)
    date ??= lineDate
    if (lineDate || TIME.test(line)) {
      continue
    }

    const match = line.match(PRICE_AT_END)
    const label = match ? cleanDescription(line.slice(0, match.index)) : ''
    const amount = match ? readAmount(match[1]) : null

    if (amount === null || !/[\p{L}]/u.test(label)) {
      if (!merchant && items.length === 0 && /[\p{L}]{3,}/u.test(line) && !readDate(line) && !IGNORED.test(line)) {
        merchant = cleanDescription(line)
      }
      continue
    }

    if (SUBTOTAL.test(label)) continue
    if (TOTAL.test(label) && !EXTRA.test(label)) {
      totals.push(Math.abs(amount))
      continue
    }
    if (EXTRA.test(label)) {
      extras.push({ description: label, amount: DISCOUNT.test(label) ? -Math.abs(amount) : amount })
      continue
    }
    if (IGNORED.test(label)) continue
    if (amount === 0) continue

    items.push({ description: label, amount })
  }

  const total = totals.length > 0 ? Math.max(...totals) : null

  return { merchant, date, items, extras, total }
}
