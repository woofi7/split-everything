import { afterEach, describe, expect, it } from 'vitest'
import { bucketOf, calendarDay } from '@/domain/buckets'

const zone = process.env.TZ

afterEach(() => {
  process.env.TZ = zone
})

describe('the day an expense was entered for', () => {
  it('stays the same day wherever the phone is', () => {
    for (const where of ['Pacific/Auckland', 'Asia/Bangkok', 'Europe/Madrid', 'America/Toronto', 'Pacific/Honolulu']) {
      process.env.TZ = where
      const day = calendarDay('2026-11-02T12:00:00Z')

      expect([day.getFullYear(), day.getMonth() + 1, day.getDate()]).toEqual([2026, 11, 2])
      expect(bucketOf(day, 'month')).toBe('2026-11-01')
    }
  })

  it('is what the plain conversion got wrong in New Zealand', () => {
    process.env.TZ = 'Pacific/Auckland'

    expect(new Date('2026-11-02T12:00:00Z').getDate()).toBe(3)
    expect(calendarDay('2026-11-02T12:00:00Z').getDate()).toBe(2)
  })

  it('takes a bare date, or a moment, by its UTC day', () => {
    expect(calendarDay('2026-03-14').getDate()).toBe(14)
    expect(calendarDay(new Date('2026-03-14T23:30:00Z')).getDate()).toBe(14)
  })
})
