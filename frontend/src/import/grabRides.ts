export interface GrabRide {
  bookingCode: string
  localDate: string
  occurredAt: string
  pickup: string
  dropoff: string
  fleetType: string
  currency: string
  amount: number
  countryCode: string | null
}

export interface GrabMatchCandidate {
  id: string
  description: string
  notes?: string | null
  amount: number
  currency: string
  spentAt: string
  categoryKey?: string | null
  paidByMemberId: string
}

export interface GrabMatch<T extends GrabMatchCandidate = GrabMatchCandidate> {
  kind: 'imported' | 'probable'
  expense?: T
}

const RIDE_WORDS = /\b(grab|taxi|cab|bike|moto|ride|uber|bolt|gojek|car|tuk|transport)/i

function shorten(place: string, max = 40): string {
  const trimmed = place.replace(/\s+/g, ' ').trim()
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1).trimEnd()}…`
}

export function grabDescription(ride: GrabRide): string {
  return `Grab: ${shorten(ride.pickup, 32)} → ${shorten(ride.dropoff, 40)}`
}

function dayNumber(isoDate: string): number {
  return Math.floor(Date.parse(`${isoDate.slice(0, 10)}T00:00:00Z`) / 86_400_000)
}

export function matchGrabRides<T extends GrabMatchCandidate>(
  rides: readonly GrabRide[],
  expenses: readonly T[],
  importedCodes: ReadonlySet<string>,
): Map<string, GrabMatch<T>> {
  const result = new Map<string, GrabMatch<T>>()
  const used = new Set<string>()

  for (const ride of rides) {
    if (importedCodes.has(ride.bookingCode)) {
      result.set(ride.bookingCode, { kind: 'imported' })
      continue
    }

    const rideDay = dayNumber(ride.localDate)
    const tolerance = Math.max(ride.amount * 0.01, 0.01)

    let best: { expense: T; score: number } | null = null

    for (const expense of expenses) {
      if (used.has(expense.id)) continue
      if (expense.currency !== ride.currency) continue
      if (expense.notes?.includes(ride.bookingCode)) {
        best = { expense, score: Number.POSITIVE_INFINITY }
        break
      }

      const days = Math.abs(dayNumber(expense.spentAt) - rideDay)
      if (days > 1) continue

      const difference = Math.abs(expense.amount - ride.amount)
      if (difference > tolerance) continue

      const looksLikeRide =
        RIDE_WORDS.test(expense.description) ||
        RIDE_WORDS.test(expense.notes ?? '') ||
        expense.categoryKey === 'transport'
      const exactSameDay = difference < 0.005 && days === 0
      if (!looksLikeRide && !exactSameDay) continue

      const score = (looksLikeRide ? 2 : 0) + (days === 0 ? 2 : 0) + (difference < 0.005 ? 1 : 0)
      if (!best || score > best.score) best = { expense, score }
    }

    if (best) {
      used.add(best.expense.id)
      result.set(ride.bookingCode, { kind: 'probable', expense: best.expense })
    }
  }

  return result
}
