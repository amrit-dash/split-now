/*
 * How EMIs work, Help's phone charging (src/features/help/Story.tsx `Charge`): the decisions the
 * picture makes, kept here so a test can check them. A ₹60,000 phone bought on EMI is a battery of
 * 12 bars; each month the three friends chip in and one bar charges; Pay off the rest now charges
 * every bar left in one go. Pure: no React, no DOM.
 */

/** The plan the picture tells: a ₹60,000 phone over 12 months, shared by three friends. */
export const CHARGE_STORY = { total: 60000, months: 12, people: 3 } as const

/** ₹5,000: the total in equal instalments (the picture's total divides evenly; the app gives odd paise to the first few). */
export const CHARGE_EACH = CHARGE_STORY.total / CHARGE_STORY.months

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** The calendar's month for instalment `n` (1-based), starting in January and going round the year. */
export const chargeMonth = (n: number): string => MONTHS[(((n - 1) % 12) + 12) % 12]

/**
 * Each beat: the bars already charged when it starts, and the instalments that come in during it.
 * 0 the plan (an empty battery), 1 January's, 2 February's and March's, 3 Pay off the rest now (every
 * bar left in one go, as one last instalment), 4 paid off: full.
 */
export const CHARGE_BEATS: ReadonlyArray<{ lit: number; adds: number[]; payoff?: true; paidOff?: true }> = [
  { lit: 0, adds: [] },
  { lit: 0, adds: [1] },
  { lit: 1, adds: [2, 3] },
  { lit: 3, adds: [], payoff: true },
  { lit: CHARGE_STORY.months, adds: [], paidOff: true },
]

const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`

/** What is left of the plan once `bars` monthly instalments are in. */
export const chargeLeft = (bars: number): number => Math.max(0, CHARGE_STORY.total - bars * CHARGE_EACH)

/** The progress line, as the plan shows it: "3 of 12 · ₹45,000 left". */
export const chargeLine = (bars: number): string => `${bars} of ${CHARGE_STORY.months} · ${rupees(chargeLeft(bars))} left`

/** The line over the phone at the start: the total and the monthly instalment. */
export const chargePlanLine = (): string => `${rupees(CHARGE_STORY.total)} over ${CHARGE_STORY.months} months · ${rupees(CHARGE_EACH)} a month`

/** What Pay off the rest now adds after `bars` monthly instalments: the rest, as one last instalment. */
export const chargePayoff = (bars: number): number => chargeLeft(bars)

/** The battery's charge, as the phone shows it. */
export const chargePercent = (bars: number): number => Math.round((Math.min(bars, CHARGE_STORY.months) / CHARGE_STORY.months) * 100)

/**
 * Where bar `n` (1-based, the first at the bottom) sits in a battery whose inside runs from `top`
 * for `height` px: its top edge and height, with `gap` px between bars.
 */
export function chargeSegment(n: number, top: number, height: number, gap: number, count: number = CHARGE_STORY.months): { y: number; h: number } {
  const h = (height - gap * (count - 1)) / count
  return { y: top + height - n * h - (n - 1) * gap, h }
}
