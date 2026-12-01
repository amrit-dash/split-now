/*
 * How EMIs work, Help's phone charging (src/features/help/Story.tsx `Charge`): the decisions the
 * picture makes, kept here so a test can check them. A ₹60,000 phone bought on EMI is a battery of
 * 12 bars. Each month you (Asha, the payer) pay the instalment: your coin goes into the phone, one
 * bar charges, and a small tag drops to each of the others with the share they owe you. Pay off the
 * rest now charges every bar left in one go, as one last, bigger instalment. Pure: no React, no DOM.
 */

import { formatMoney } from './money'

/** The plan the picture tells: a ₹60,000 phone over 12 months, shared by three friends. */
export const CHARGE_STORY = { total: 60000, months: 12, people: 3 } as const

/** ₹5,000: the total in equal instalments (the picture's total divides evenly; the app gives odd paise to the first few). */
export const CHARGE_EACH = CHARGE_STORY.total / CHARGE_STORY.months

/** Whole rupees, as the app's EMI lines show them: "₹60,000". */
export const chargeRupees = (n: number): string => formatMoney(Math.round(n) * 100, 'INR', { locale: 'en-IN', trimWhole: true })

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** The calendar's month for instalment `n` (1-based), starting in January and going round the year. */
export const chargeMonth = (n: number): string => MONTHS[(((n - 1) % 12) + 12) % 12]

/**
 * Each beat: the bars already charged when it starts, and the instalments that come in during it.
 * 0 the plan (an empty battery), 1 January's, 2 February's and March's, 3 Pay off the rest now (every
 * bar left in one go, as one last instalment), 4 paid off: full, the phone is yours.
 */
export const CHARGE_BEATS: ReadonlyArray<{ lit: number; adds: number[]; payoff?: true; paidOff?: true }> = [
  { lit: 0, adds: [] },
  { lit: 0, adds: [1] },
  { lit: 1, adds: [2, 3] },
  { lit: 3, adds: [], payoff: true },
  { lit: CHARGE_STORY.months, adds: [], paidOff: true },
]

/** The monthly instalments paid before Pay off the rest now (3): the last one is the 4th. */
export const CHARGE_PAID_BEFORE = CHARGE_BEATS.find((b) => b.payoff)?.lit ?? 0

/**
 * The picture's timing, in ms after a beat starts. A month's coin leaves the payer at `addAt[n]`,
 * flies `coin.ms`, and its bar charges `coin.light` after it left; the share tags drop `tag.after`
 * later, a `tag.gap` apart. Pay off: the button is pressed at `fast.press`, the calendar turns at
 * `fast.month`, the bigger coin leaves at `fast.coin` and the bars left charge from `fast.fill`,
 * `fast.step` apart. The last few are how long each motion runs.
 */
export const CHARGE_MS = {
  addAt: { 1: 250, 2: 250, 3: 1500 } as Readonly<Record<number, number>>,
  coin: { ms: 760, light: 880 },
  fast: { press: 200, pressMs: 360, month: 500, coin: 550, coinMs: 800, fill: 1500, step: 50 },
  tag: { after: 80, gap: 60, ms: 380 },
  bar: 460,
  page: 460,
  glow: 900,
  bolt: 1100,
  pop: 480,
} as const

/** When bar `n` charges during `beat` (ms), or undefined when it doesn't charge in this beat. */
export function chargesAt(beat: number, n: number): number | undefined {
  const b = CHARGE_BEATS[beat]
  if (!b) return undefined
  if (b.adds.includes(n)) return CHARGE_MS.addAt[n] + CHARGE_MS.coin.light
  if (b.payoff && n > b.lit && n <= CHARGE_STORY.months) return CHARGE_MS.fast.fill + (n - b.lit - 1) * CHARGE_MS.fast.step
  return undefined
}

/** Every time a bar charges in `beat`, in order: the phone's percent and the line tick with these. */
export function chargeLights(beat: number): number[] {
  const out: number[] = []
  for (let n = 1; n <= CHARGE_STORY.months; n++) {
    const at = chargesAt(beat, n)
    if (at !== undefined) out.push(at)
  }
  return out.sort((a, b) => a - b)
}

/** The bar Pay off's coin heads for: the middle of what is left after `bars` instalments. */
export const chargePayoffBar = (bars: number): number => Math.round((bars + 1 + CHARGE_STORY.months) / 2)

/** What is left of the plan once `bars` monthly instalments are in. */
export const chargeLeft = (bars: number): number => Math.max(0, CHARGE_STORY.total - bars * CHARGE_EACH)

/** The progress line, as the plan shows it: "3 of 12 · ₹45,000 left". */
export const chargeLine = (bars: number): string => `${bars} of ${CHARGE_STORY.months} · ${chargeRupees(chargeLeft(bars))} left`

/** The line over the phone at the start: the total and the monthly instalment. */
export const chargePlanLine = (): string => `${chargeRupees(CHARGE_STORY.total)} over ${CHARGE_STORY.months} months · ${chargeRupees(CHARGE_EACH)} a month`

/** What Pay off the rest now adds after `bars` monthly instalments: the rest, as one last instalment. */
export const chargePayoff = (bars: number): number => chargeLeft(bars)

/** Paid off, with the instalments it took, as the app counts them: "✓ Paid off · ₹60,000 in 4 instalments". */
export const chargePaidOffLine = (): string => `✓ Paid off · ${chargeRupees(CHARGE_STORY.total)} in ${CHARGE_PAID_BEFORE + 1} instalments`

/** The battery's charge, as the phone shows it. */
export const chargePercent = (bars: number): number => Math.round((Math.min(bars, CHARGE_STORY.months) / CHARGE_STORY.months) * 100)

/** The phone's percent: hidden while nothing has charged (the plan hasn't started), then whole percent. */
export const chargePercentLabel = (bars: number): string | null => (bars > 0 ? `${chargePercent(bars)}%` : null)

/** One person's share of an instalment, to the rupee as the tags show it: ₹5,000 over three is ₹1,667. */
export const chargeShare = (amount: number): number => Math.round(amount / CHARGE_STORY.people)

/** The price card: the phone's total and how many months. */
export const chargePrice = (): { total: string; months: string } => ({
  total: chargeRupees(CHARGE_STORY.total),
  months: `${CHARGE_STORY.months} months`,
})

/** The calendar's pages in `beat`: January to start, a page per month, April for Pay off. `at`: when it turns in. */
export function chargePages(beat: number): Array<{ n: number; sub: string; at?: number }> {
  const b = CHARGE_BEATS[beat] ?? CHARGE_BEATS[0]
  if (b.paidOff) return [{ n: CHARGE_PAID_BEFORE + 1, sub: 'Paid off' }]
  if (b.payoff)
    return [
      { n: b.lit, sub: `Month ${b.lit}` },
      { n: b.lit + 1, sub: `Month ${b.lit + 1}`, at: CHARGE_MS.fast.month },
    ]
  if (!b.adds.length) return [{ n: 1, sub: 'Starts' }]
  return [
    ...(b.lit ? [{ n: b.lit, sub: `Month ${b.lit}` }] : []),
    ...b.adds.map((n) => ({ n, sub: `Month ${n}`, at: b.lit || n > b.adds[0] ? CHARGE_MS.addAt[n] : 0 })),
  ]
}

/**
 * The pill over the phone, once `landed` of this beat's bars have charged: the plan until the first
 * bar lights, then the progress line; Pay off shows its button until the bars charge, then the last
 * instalment; paid off counts its instalments.
 */
export type ChargePill = { kind: 'plan' | 'line' | 'press' | 'last' | 'paidOff'; text: string }
export function chargePill(beat: number, landed: number): ChargePill {
  const b = CHARGE_BEATS[beat] ?? CHARGE_BEATS[0]
  if (b.paidOff) return { kind: 'paidOff', text: chargePaidOffLine() }
  if (b.payoff)
    return landed > 0 ? { kind: 'last', text: `Last instalment · ${chargeRupees(chargePayoff(b.lit))}` } : { kind: 'press', text: 'Pay off the rest now' }
  const bars = b.lit + landed
  return bars > 0 ? { kind: 'line', text: chargeLine(bars) } : { kind: 'plan', text: chargePlanLine() }
}

/**
 * The tags under the others (everyone but the payer), once `landed` of this beat's bars have charged:
 * the share they owe of the latest instalment, `fresh` when it came in during this beat (so it
 * drops), `big` for Pay off's last one. None before the first instalment.
 */
export function chargeTag(beat: number, landed: number): { month: number; owes: number; big: boolean; fresh: boolean } | null {
  const b = CHARGE_BEATS[beat] ?? CHARGE_BEATS[0]
  const last = { month: CHARGE_PAID_BEFORE + 1, owes: chargeShare(chargePayoff(CHARGE_PAID_BEFORE)), big: true }
  if (b.paidOff) return { ...last, fresh: false }
  if (b.payoff) return landed > 0 ? { ...last, fresh: true } : b.lit ? { month: b.lit, owes: chargeShare(CHARGE_EACH), big: false, fresh: false } : null
  const bars = b.lit + landed
  return bars ? { month: bars, owes: chargeShare(CHARGE_EACH), big: false, fresh: landed > 0 } : null
}

/** When the tag for the latest instalment drops: just after its bar charges. */
export function chargeTagAt(beat: number): number | undefined {
  const lights = chargeLights(beat)
  return lights.length ? lights[CHARGE_BEATS[beat]?.payoff ? 0 : lights.length - 1] + CHARGE_MS.tag.after : undefined
}

/** When `beat`'s own motion has finished (ms): STORY_ANIM_MS.charge must cover it. */
export function chargeEndMs(beat: number): number {
  const b = CHARGE_BEATS[beat] ?? CHARGE_BEATS[0]
  const M = CHARGE_MS
  const ends = [M.pop + 500] // the pill's pop
  const lights = chargeLights(beat)
  for (const at of lights) ends.push(at + M.bar)
  const tagAt = chargeTagAt(beat)
  if (tagAt !== undefined) ends.push(tagAt + M.tag.gap + M.tag.ms)
  for (const p of chargePages(beat)) if (p.at !== undefined) ends.push(p.at + M.page)
  if (b.adds.length) ends.push(M.addAt[b.adds[0]] + M.coin.light + M.glow)
  if (b.payoff) ends.push(M.fast.press + M.fast.pressMs, M.fast.coin + M.fast.coinMs, M.fast.fill + M.glow, M.fast.fill - 80 + M.bolt)
  if (b.paidOff) ends.push(150 + 600, 250 + M.pop, 450 + M.pop)
  return Math.max(...ends)
}

/**
 * Where bar `n` (1-based, the first at the bottom) sits in a battery whose inside runs from `top`
 * for `height` px: its top edge and height, with `gap` px between bars.
 */
export function chargeSegment(n: number, top: number, height: number, gap: number, count: number = CHARGE_STORY.months): { y: number; h: number } {
  const h = (height - gap * (count - 1)) / count
  return { y: top + height - n * h - (n - 1) * gap, h }
}
