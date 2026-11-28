import { describe, expect, it } from 'vitest'
import { COUNTRY_CODES, cachedFlagUrl, countryForCurrency, countryName, flagEmoji, loadFlagUrl, normalizeCountry } from '@/domain/countries'

describe('countries', () => {
  it('knows the ISO codes', () => {
    expect(COUNTRY_CODES).toContain('TH')
    expect(COUNTRY_CODES).toContain('VN')
    expect(COUNTRY_CODES.length).toBeGreaterThan(240)
  })

  it('normalises a code, and refuses what is not one', () => {
    expect(normalizeCountry(' th ')).toBe('TH')
    expect(normalizeCountry('ZZ')).toBeNull()
    expect(normalizeCountry(null)).toBeNull()
  })

  it('guesses the country of a local currency', () => {
    expect(countryForCurrency('thb')).toBe('TH')
    expect(countryForCurrency('EUR')).toBeNull()
    expect(countryForCurrency(undefined)).toBeNull()
  })

  it('names a country in the app language', () => {
    expect(countryName('TH', 'en-CA')).toBe('Thailand')
    expect(countryName('TH', 'fr-CA')).toBe('Thaïlande')
    expect(countryName('TH', 'not a locale!!')).toBe('TH')
  })

  it('spells a flag emoji from the code', () => {
    expect(flagEmoji('th')).toBe('🇹🇭')
  })

  it('loads a flag picture once and keeps it', async () => {
    expect(cachedFlagUrl('VN')).toBeNull()
    const [first, second] = await Promise.all([loadFlagUrl('VN'), loadFlagUrl('vn')])
    expect(first).toContain('vn')
    expect(second).toBe(first)
    expect(cachedFlagUrl('vn')).toBe(first)
    expect(await loadFlagUrl('VN')).toBe(first)
  })

  it('has no picture for an unknown code', async () => {
    expect(await loadFlagUrl('ZZ')).toBeNull()
  })
})
