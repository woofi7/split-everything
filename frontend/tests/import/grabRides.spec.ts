import { describe, expect, it } from 'vitest'
import { grabDescription, matchGrabRides, type GrabRide } from '@/import/grabRides'

const ride = (code: string, amount: number, day: string, extra: Partial<GrabRide> = {}): GrabRide => ({
  bookingCode: code,
  localDate: day,
  occurredAt: `${day}T14:46:00+07:00`,
  pickup: 'Museum Of Broken Relationships',
  dropoff: 'Sucking Stones',
  fleetType: 'Standard Bike',
  currency: 'THB',
  amount,
  countryCode: 'TH',
  ...extra,
})

const expense = (id: string, description: string, amount: number, day: string, extra: Record<string, unknown> = {}) => ({
  id,
  description,
  notes: null as string | null,
  amount,
  currency: 'THB',
  spentAt: `${day}T12:00:00Z`,
  categoryKey: null as string | null,
  paidByMemberId: 'm',
  ...extra,
})

describe('Grab rides', () => {
  it('describes a ride from where to where, shortened', () => {
    expect(grabDescription(ride('A-1', 41, '2026-11-20'))).toBe('Grab: Museum Of Broken Relationships → Sucking Stones')
    const long = grabDescription(ride('A-1', 41, '2026-11-20', { pickup: 'x'.repeat(60), dropoff: 'y'.repeat(60) }))
    expect(long.length).toBeLessThan(85)
    expect(long).toContain('…')
  })

  it('marks rides already imported', () => {
    const matches = matchGrabRides([ride('A-1', 41, '2026-11-20')], [], new Set(['A-1']))
    expect(matches.get('A-1')?.kind).toBe('imported')
  })

  it('finds a ride typed in by hand: same currency, close price, a day away at most', () => {
    const typed = expense('e1', 'Grab to the bar', 41, '2026-11-21')
    const matches = matchGrabRides([ride('A-1', 41, '2026-11-20')], [typed], new Set())
    expect(matches.get('A-1')).toEqual({ kind: 'probable', expense: typed })
  })

  it('takes an exact price on the same day even without a ride word', () => {
    const matches = matchGrabRides([ride('A-1', 116, '2026-11-19')], [expense('e1', 'Something', 116, '2026-11-19')], new Set())
    expect(matches.get('A-1')?.kind).toBe('probable')
  })

  it('trusts the booking code in the notes above everything', () => {
    const noted = expense('e2', 'Lunch', 999, '2026-01-01', { notes: 'Grab A-1 · Bike' })
    const matches = matchGrabRides([ride('A-1', 41, '2026-11-20')], [expense('e1', 'Grab', 41, '2026-11-20'), noted], new Set())
    expect(matches.get('A-1')?.expense?.id).toBe('e2')
  })

  it('leaves new rides alone, and uses each typed expense once', () => {
    const typed = expense('e1', 'Taxi', 36, '2026-11-20', { categoryKey: 'transport' })
    const matches = matchGrabRides(
      [ride('A-1', 36, '2026-11-20'), ride('A-2', 36, '2026-11-20'), ride('A-3', 36, '2026-11-20', { currency: 'VND' }), ride('A-4', 50, '2026-11-25')],
      [typed, expense('e3', 'Dinner', 36, '2026-11-20', { spentAt: '2026-11-10T12:00:00Z' }), expense('e4', 'Dinner', 30, '2026-11-20')],
      new Set(),
    )
    expect(matches.get('A-1')?.expense?.id).toBe('e1')
    expect(matches.has('A-2')).toBe(false)
    expect(matches.has('A-3')).toBe(false)
    expect(matches.has('A-4')).toBe(false)
  })

  it('prefers a ride-looking expense on the same day', () => {
    const matches = matchGrabRides(
      [ride('A-1', 100, '2026-11-20')],
      [expense('e1', 'Bolt', 100.5, '2026-11-21'), expense('e2', 'Grab bike', 100, '2026-11-20')],
      new Set(),
    )
    expect(matches.get('A-1')?.expense?.id).toBe('e2')
  })
})
