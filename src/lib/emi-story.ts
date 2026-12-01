/*
 * How EMIs work, Help's chocolate bar (src/features/help/Story.tsx `Chocolate`): the decisions the
 * picture makes, kept here so a test can check them. A ₹60,000 phone is a bar of 12 squares, one
 * instalment each; a square snaps off each month and is shared three ways; Pay off the rest now
 * snaps what is left at once. Pure: no React, no DOM.
 */

/** The plan the picture tells: a ₹60,000 phone over 12 months, shared by three friends. */
export const EMI_STORY = { total: 60000, months: 12, people: 3, cols: 6, rows: 2 } as const

/** ₹5,000: the total in equal instalments (the picture's total divides evenly; the app gives odd paise to the first few). */
export const EMI_STORY_EACH = EMI_STORY.total / EMI_STORY.months

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** The calendar's page for instalment `n` (1-based), starting in January and going round the year. */
export const emiMonth = (n: number): string => MONTHS[(((n - 1) % 12) + 12) % 12]

/**
 * Where the square for instalment `n` (1-based) sits in the bar: squares snap from the right-hand
 * end, top then bottom of each column, the way you'd break a real bar from its end.
 */
export function emiSquare(n: number): { col: number; row: number } {
  const i = n - 1
  return { col: EMI_STORY.cols - 1 - Math.floor(i / EMI_STORY.rows), row: i % EMI_STORY.rows }
}

/**
 * Each beat: the monthly squares already gone from the bar when it starts, and the ones that snap
 * during it. 0 the plan, 1 January's square, 2 February's and March's, 3 Pay off the rest now (the
 * whole rest at once, as one last instalment), 4 paid off: an empty wrapper.
 */
export const EMI_BEATS: ReadonlyArray<{ gone: number; snaps: number[]; payoff?: true; paidOff?: true }> = [
  { gone: 0, snaps: [] },
  { gone: 0, snaps: [1] },
  { gone: 1, snaps: [2, 3] },
  { gone: 3, snaps: [], payoff: true },
  { gone: EMI_STORY.months, snaps: [], paidOff: true },
]

/** The squares still in the bar when `beat` starts (instalment numbers, 1-based). */
export function emiSquaresAt(beat: number): number[] {
  const gone = EMI_BEATS[beat]?.gone ?? EMI_STORY.months
  return Array.from({ length: EMI_STORY.months - gone }, (_, i) => gone + i + 1)
}

const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`

/** What is left of the plan after `squares` monthly squares have snapped. */
export const emiLeft = (squares: number): number => Math.max(0, EMI_STORY.total - squares * EMI_STORY_EACH)

/** The progress line the plan shows, as in the app: "3 of 12 added · ₹45,000 left". */
export const emiProgress = (squares: number): string => `${squares} of ${EMI_STORY.months} added · ${rupees(emiLeft(squares))} left`

/** The line over the bar at the start: the total and the monthly instalment. */
export const emiPlanLine = (): string => `${rupees(EMI_STORY.total)} over ${EMI_STORY.months} months · ${rupees(EMI_STORY_EACH)} a month`

/** What Pay off the rest now adds after `squares` monthly squares: the rest, as one last instalment. */
export const emiPayoff = (squares: number): number => emiLeft(squares)

/**
 * What each friend already holds when `beat` starts: a strip of every monthly square shared out so
 * far, and the big piece from Pay off the rest now once it has been shared.
 */
export function emiPileAt(beat: number): { strips: number; chunk: boolean } {
  const b = EMI_BEATS[beat]
  return { strips: Math.min(b?.gone ?? 0, 3), chunk: !!b?.paidOff }
}
