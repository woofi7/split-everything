export interface DuplicateCandidate {
  id: string
  description: string
  amount: number
  currency: string
  amountInBaseCurrency: number
  spentAt: string
}

export type DuplicateConfidence = 'high' | 'medium'

export interface DuplicateCluster<T extends DuplicateCandidate> {
  key: string
  confidence: DuplicateConfidence
  expenses: T[]
}

export interface DuplicateOptions {
  dayWindow: number
  dismissed?: readonly string[]
}

const DAY = 24 * 60 * 60 * 1000

export function pairKey(left: string, right: string): string {
  const [first, second] = [left, right].map((id) => id.replace(/-/g, '').toLowerCase()).sort()
  return `${first}|${second}`
}

export function nameTokens(description: string): Set<string> {
  return new Set(
    description
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .split(' ')
      .filter((token) => token.length > 1 && !/^\d+$/.test(token)),
  )
}

function sameStem(left: string, right: string): boolean {
  const shorter = Math.min(left.length, right.length)
  if (shorter < 4) return false

  let common = 0
  while (common < shorter && left[common] === right[common]) common++

  return common === shorter || (common >= 5 && common / shorter >= 0.7)
}

export function nameSimilarity(left: string, right: string): number {
  const a = nameTokens(left)
  const b = nameTokens(right)
  if (a.size === 0 && b.size === 0) return left.trim().toLowerCase() === right.trim().toLowerCase() ? 1 : 0
  if (a.size === 0 || b.size === 0) return 0

  let shared = 0
  for (const token of a) {
    if (b.has(token)) shared++
    else if ([...b].some((other) => sameStem(token, other))) shared += 0.75
  }

  return shared / Math.min(a.size, b.size)
}

function dayOf(iso: string): number {
  return Math.floor(Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) / DAY)
}

function sameAmount(left: DuplicateCandidate, right: DuplicateCandidate): boolean {
  if (left.currency === right.currency) return Math.abs(left.amount - right.amount) < 0.005
  return Math.abs(left.amountInBaseCurrency - right.amountInBaseCurrency) <= 0.01
}

export function findDuplicates<T extends DuplicateCandidate>(
  expenses: readonly T[],
  options: DuplicateOptions,
): DuplicateCluster<T>[] {
  const dismissed = new Set(options.dismissed ?? [])
  const byAmount = [...expenses].sort((left, right) => left.amountInBaseCurrency - right.amountInBaseCurrency)

  const parent = new Map<string, string>()
  const find = (id: string): string => {
    let root = id
    while (parent.get(root) !== root) root = parent.get(root)!
    parent.set(id, root)
    return root
  }

  const strength = new Map<string, DuplicateConfidence>()

  for (let index = 0; index < byAmount.length; index++) {
    const left = byAmount[index]

    for (let next = index + 1; next < byAmount.length; next++) {
      const right = byAmount[next]
      if (right.amountInBaseCurrency - left.amountInBaseCurrency > 0.011) break
      if (!sameAmount(left, right)) continue

      const days = Math.abs(dayOf(left.spentAt) - dayOf(right.spentAt))
      if (days > options.dayWindow) continue
      if (dismissed.has(pairKey(left.id, right.id))) continue

      const similarity = nameSimilarity(left.description, right.description)
      if (similarity < 0.5 && days > 0) continue
      if (similarity < 0.34) continue

      const confidence: DuplicateConfidence = days === 0 && similarity >= 0.8 ? 'high' : 'medium'

      for (const id of [left.id, right.id]) if (!parent.has(id)) parent.set(id, id)
      const rootLeft = find(left.id)
      const rootRight = find(right.id)
      const isHigh =
        confidence === 'high' || strength.get(rootLeft) === 'high' || strength.get(rootRight) === 'high'

      if (rootLeft !== rootRight) parent.set(rootRight, rootLeft)
      strength.set(rootLeft, isHigh ? 'high' : 'medium')
    }
  }

  const clusters = new Map<string, T[]>()
  for (const expense of expenses) {
    if (!parent.has(expense.id)) continue
    const root = find(expense.id)
    const list = clusters.get(root)
    if (list) list.push(expense)
    else clusters.set(root, [expense])
  }

  return [...clusters.entries()]
    .map(([root, list]) => ({
      key: list.map((expense) => expense.id).sort().join('+'),
      confidence: strength.get(root) ?? 'medium',
      expenses: list.sort((left, right) => left.spentAt.localeCompare(right.spentAt)),
    }))
    .sort((left, right) =>
      left.confidence === right.confidence
        ? right.expenses[0].spentAt.localeCompare(left.expenses[0].spentAt)
        : left.confidence === 'high' ? -1 : 1,
    )
}
