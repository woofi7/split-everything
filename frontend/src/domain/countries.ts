const CODES = [
  'AD', 'AE', 'AF', 'AG', 'AI', 'AL', 'AM', 'AO', 'AQ', 'AR', 'AS', 'AT', 'AU', 'AW', 'AX', 'AZ',
  'BA', 'BB', 'BD', 'BE', 'BF', 'BG', 'BH', 'BI', 'BJ', 'BL', 'BM', 'BN', 'BO', 'BQ', 'BR', 'BS',
  'BT', 'BV', 'BW', 'BY', 'BZ', 'CA', 'CC', 'CD', 'CF', 'CG', 'CH', 'CI', 'CK', 'CL', 'CM', 'CN',
  'CO', 'CR', 'CU', 'CV', 'CW', 'CX', 'CY', 'CZ', 'DE', 'DJ', 'DK', 'DM', 'DO', 'DZ', 'EC', 'EE',
  'EG', 'EH', 'ER', 'ES', 'ET', 'FI', 'FJ', 'FK', 'FM', 'FO', 'FR', 'GA', 'GB', 'GD', 'GE', 'GF',
  'GG', 'GH', 'GI', 'GL', 'GM', 'GN', 'GP', 'GQ', 'GR', 'GS', 'GT', 'GU', 'GW', 'GY', 'HK', 'HM',
  'HN', 'HR', 'HT', 'HU', 'ID', 'IE', 'IL', 'IM', 'IN', 'IO', 'IQ', 'IR', 'IS', 'IT', 'JE', 'JM',
  'JO', 'JP', 'KE', 'KG', 'KH', 'KI', 'KM', 'KN', 'KP', 'KR', 'KW', 'KY', 'KZ', 'LA', 'LB', 'LC',
  'LI', 'LK', 'LR', 'LS', 'LT', 'LU', 'LV', 'LY', 'MA', 'MC', 'MD', 'ME', 'MF', 'MG', 'MH', 'MK',
  'ML', 'MM', 'MN', 'MO', 'MP', 'MQ', 'MR', 'MS', 'MT', 'MU', 'MV', 'MW', 'MX', 'MY', 'MZ', 'NA',
  'NC', 'NE', 'NF', 'NG', 'NI', 'NL', 'NO', 'NP', 'NR', 'NU', 'NZ', 'OM', 'PA', 'PE', 'PF', 'PG',
  'PH', 'PK', 'PL', 'PM', 'PN', 'PR', 'PS', 'PT', 'PW', 'PY', 'QA', 'RE', 'RO', 'RS', 'RU', 'RW',
  'SA', 'SB', 'SC', 'SD', 'SE', 'SG', 'SH', 'SI', 'SJ', 'SK', 'SL', 'SM', 'SN', 'SO', 'SR', 'SS',
  'ST', 'SV', 'SX', 'SY', 'SZ', 'TC', 'TD', 'TF', 'TG', 'TH', 'TJ', 'TK', 'TL', 'TM', 'TN', 'TO',
  'TR', 'TT', 'TV', 'TW', 'TZ', 'UA', 'UG', 'UM', 'US', 'UY', 'UZ', 'VA', 'VC', 'VE', 'VG', 'VI',
  'VN', 'VU', 'WF', 'WS', 'XK', 'YE', 'YT', 'ZA', 'ZM', 'ZW',
] as const

export const COUNTRY_CODES: readonly string[] = CODES

const CURRENCY_COUNTRY: Record<string, string> = {
  THB: 'TH', VND: 'VN', KHR: 'KH', LAK: 'LA', MMK: 'MM', IDR: 'ID', MYR: 'MY', SGD: 'SG',
  PHP: 'PH', JPY: 'JP', KRW: 'KR', CNY: 'CN', HKD: 'HK', TWD: 'TW', INR: 'IN', NPR: 'NP',
  LKR: 'LK', AUD: 'AU', NZD: 'NZ', CAD: 'CA', USD: 'US', MXN: 'MX', GBP: 'GB', CHF: 'CH',
  SEK: 'SE', NOK: 'NO', DKK: 'DK', PLN: 'PL', CZK: 'CZ', HUF: 'HU', TRY: 'TR', MAD: 'MA',
  BRL: 'BR', ARS: 'AR', CLP: 'CL', COP: 'CO', PEN: 'PE', ZAR: 'ZA', AED: 'AE', ILS: 'IL',
}

const flagFiles = import.meta.glob<string>('/node_modules/flag-icons/flags/4x3/*.svg', {
  query: '?url',
  import: 'default',
})

const flagUrls = new Map<string, string>()
const pending = new Map<string, Promise<string | null>>()

export function normalizeCountry(code: string | null | undefined): string | null {
  if (!code) return null
  const upper = code.trim().toUpperCase()
  return COUNTRY_CODES.includes(upper) ? upper : null
}

export function countryForCurrency(currency: string | null | undefined): string | null {
  if (!currency) return null
  return CURRENCY_COUNTRY[currency.toUpperCase()] ?? null
}

export function countryName(code: string, locale: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: 'region' }).of(code) ?? code
  } catch {
    return code
  }
}

export function flagEmoji(code: string): string {
  return [...code.toUpperCase()]
    .map((letter) => String.fromCodePoint(0x1f1e6 + letter.charCodeAt(0) - 65))
    .join('')
}

export function cachedFlagUrl(code: string): string | null {
  return flagUrls.get(code.toUpperCase()) ?? null
}

export function loadFlagUrl(code: string): Promise<string | null> {
  const upper = code.toUpperCase()
  const known = flagUrls.get(upper)
  if (known) return Promise.resolve(known)

  const inFlight = pending.get(upper)
  if (inFlight) return inFlight

  const loader = flagFiles[`/node_modules/flag-icons/flags/4x3/${upper.toLowerCase()}.svg`]
  if (!loader) return Promise.resolve(null)

  const request = loader()
    .then((url) => {
      flagUrls.set(upper, url)
      return url
    })
    .catch(() => null)
    .finally(() => pending.delete(upper))

  pending.set(upper, request)
  return request
}
