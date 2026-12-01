import type { Cents } from '@/types'
import { appLocale } from './locale'
import { minorDigitsOf } from '../../shared/money-core'

/*
 * Amounts are stored as integer *minor units* of the group's currency: paise for INR, cents for AUD/USD,
 * whole yen for JPY (0 decimals), fils for BHD (3 decimals). The number of decimals comes
 * from ISO 4217 (not the device's Intl data, which varies by version), and formatMoney shows
 * exactly that many, so storage and display always agree on every device.
 */

const fmtCache = new Map<string, Intl.NumberFormat>()
/** Decimal places of a currency's minor unit (2 for INR/AUD, 0 for JPY/KRW, 3 for BHD), per ISO 4217 (shared/money-core.ts). */
export const minorDigits = (currency = 'INR'): number => minorDigitsOf(currency)

const factor = (currency?: string) => 10 ** minorDigits(currency)
const digitOpts = (currency: string) => {
  const d = minorDigits(currency)
  return { minimumFractionDigits: d, maximumFractionDigits: d }
}

/**
 * Format minor units for display, in the app locale (src/lib/locale.ts) unless `opts.locale`
 * is given: en-IN groups in lakhs/crores (₹1,00,000.00), en-AU gives $1,000.00.
 * `trimWhole` drops the decimals of a whole amount (₹5,000, but still ₹1,666.67): the EMI lines
 * use it (owner's call, Dec 2026); every other amount keeps them.
 */
export function formatMoney(minor: Cents, currency = 'INR', opts: { sign?: boolean; locale?: string; trimWhole?: boolean } = {}): string {
  const locale = opts.locale ?? appLocale()
  const whole = !!opts.trimWhole && minor % factor(currency) === 0
  const key = `${locale}|${currency}|${opts.sign ? 1 : 0}|${whole ? 1 : 0}`
  let fmt = fmtCache.get(key)
  if (!fmt) {
    const digits = whole ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : digitOpts(currency)
    try {
      fmt = new Intl.NumberFormat(locale, { style: 'currency', currency, signDisplay: opts.sign ? 'exceptZero' : 'auto', ...digits })
    } catch {
      fmt = new Intl.NumberFormat('en-IN', { style: 'currency', currency, signDisplay: opts.sign ? 'exceptZero' : 'auto', ...digits })
    }
    fmtCache.set(key, fmt)
  }
  return fmt.format(minor / factor(currency))
}

/** An EMI line's amount: whole rupees without ".00", paise kept otherwise ("₹5,000", "₹1,666.67"). */
export const formatEmiMoney = (minor: Cents, currency = 'INR'): string => formatMoney(minor, currency, { trimWhole: true })

/** "₹" for INR, "$" for AUD in en-AU, "A$" for AUD in en-IN: the symbol in the app locale. */
export function currencySymbol(currency = 'INR', locale = appLocale()): string {
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency }).formatToParts(0).find((p) => p.type === 'currency')?.value ?? currency
  } catch {
    return currency
  }
}

/**
 * Parse a user-typed amount ("12", "12.5", "1,234.56", "$9.99") to minor units of `currency`.
 * Returns NaN when invalid, including more decimals than the currency has (e.g. "¥10.5").
 */
export function parseMoney(input: string, currency = 'INR'): Cents {
  const d = minorDigits(currency)
  const raw = input.replace(/[^\d.,-]/g, '')
  // Thousands separators, Western (1,234,567) or Indian lakh/crore (12,34,567): drop them all.
  const cleaned = /^-?\d{1,3}(?:,\d{2,3})*,\d{3}(?:\.\d*)?$/.test(raw) ? raw.replace(/,/g, '') : raw.replace(/,(?=\d{3}(\D|$))/g, '').replace(',', '.')
  if (!cleaned || !new RegExp(`^-?\\d*(\\.\\d{0,${d}})?$`).test(cleaned)) return NaN
  const n = Number(cleaned)
  return Number.isFinite(n) ? Math.round(n * 10 ** d) : NaN
}

/** Minor units → the string to pre-fill an amount input with ("12.50", or "1200" for JPY). */
export function centsToInput(minor: Cents, currency = 'INR'): string {
  const d = minorDigits(currency)
  return (minor / 10 ** d).toFixed(d)
}

/**
 * Minor units → an amount field's text with thousands grouping, in the app locale: "4,500.00",
 * "1,20,000.00" in en-IN. For the big amount on Settle up, where "4500.00" read like a code.
 * Falls back to the plain form when the grouped text wouldn't read back to the same amount
 * (a locale that groups with "." or a space), so the field never holds what it can't parse.
 */
export function groupedInput(minor: Cents, currency = 'INR', locale = appLocale()): string {
  const plain = centsToInput(minor, currency)
  let text: string
  try {
    text = new Intl.NumberFormat(locale, { useGrouping: true, ...digitOpts(currency) }).format(minor / factor(currency))
  } catch {
    return plain
  }
  return parseMoney(text, currency) === minor ? text : plain
}

/**
 * Rescale an amount parsed as hundredths (what the OCR / text parsers produce: "1,200" → 120000)
 * to the minor units of `currency` (1200 for JPY, 120000 for AUD).
 */
export function fromHundredths(hundredths: number, currency = 'INR'): Cents {
  const d = minorDigits(currency)
  return d === 2 ? hundredths : Math.round((hundredths * 10 ** d) / 100)
}

export const CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'THB', 'AUD', 'NZD', 'CAD', 'JPY', 'IDR', 'MYR', 'LKR', 'NPR']
