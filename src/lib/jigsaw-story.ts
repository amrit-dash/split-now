/*
 * How EMIs work, Help's fridge jigsaw (src/features/help/Story.tsx `Jigsaw`): every number and moment
 * the picture shows, kept here so a test can check them and the picture can't drift from them. A
 * ₹36,000 fridge bought on EMI is a jigsaw of 12 pieces, one a month. Each month you (the payer) pay
 * the ₹3,000 instalment: one piece glides in from above you and clicks into place, and Ravi and Meera
 * each owe you ₹1,000 more. Pay off the rest now puts every piece left in quickly, as one last,
 * bigger instalment, and the whole fridge shimmers once. The amounts are always what the pieces in
 * place add up to, never ahead of them. Pure: no React, no DOM.
 */

import { formatMoney } from './money'

/** The plan the picture tells: a ₹36,000 fridge over 12 months, shared equally by three friends, cut 3 × 4. */
export const JIGSAW_STORY = { total: 36000, months: 12, people: 3, cols: 3, rows: 4 } as const

/** ₹3,000: one month's instalment (the total divides evenly, so no rounding anywhere in the picture). */
export const JIGSAW_EACH = JIGSAW_STORY.total / JIGSAW_STORY.months

/** ₹1,000: each person's share of an instalment. */
export const JIGSAW_SHARE = JIGSAW_EACH / JIGSAW_STORY.people

/** Whole rupees, as the app's EMI lines show them: "₹36,000". */
export const jigsawRupees = (n: number): string => formatMoney(Math.round(n) * 100, 'INR', { locale: 'en-IN', trimWhole: true })

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** The calendar's month for instalment `n` (1-based), starting in January and going round the year. */
export const jigsawMonth = (n: number): string => MONTHS[(((n - 1) % 12) + 12) % 12]

/**
 * Each beat: the pieces already in place when it starts, and the monthly pieces that come in during
 * it. 0 the plan (every slot empty), 1 January's, 2 February's and March's, 3 Pay off the rest now
 * (every piece left, as one last instalment), 4 paid off: the whole fridge.
 */
export const JIGSAW_BEATS: ReadonlyArray<{ placed: number; adds: number[]; payoff?: true; paidOff?: true }> = [
  { placed: 0, adds: [] },
  { placed: 0, adds: [1] },
  { placed: 1, adds: [2, 3] },
  { placed: 3, adds: [], payoff: true },
  { placed: JIGSAW_STORY.months, adds: [], paidOff: true },
]

/** The monthly instalments paid before Pay off the rest now (3): the last one is the 4th. */
export const JIGSAW_PAID_BEFORE = JIGSAW_BEATS.find((b) => b.payoff)?.placed ?? 0

/**
 * The picture's timing, in ms after a beat starts. A month's piece leaves at `glide.at[n]`, glides for
 * `glide.click` and clicks into its slot there (the counters tick on that frame), then settles for the
 * rest of `glide.ms`. Pay off: the pill turns into the button at `payoff.text`, is pressed at
 * `payoff.press`, and the pieces left start dropping in at `payoff.first`, `payoff.step` apart, each
 * clicking `payoff.click` after it starts. Paid off: the pill turns at `paidOff.text` and the shimmer
 * sweeps once from `paidOff.shimmer`. `pill` is the pill's colour crossfade; its words, the chip's
 * and the amounts change in `words.out` + `words.in` (`tick` in all).
 */
export const JIGSAW_MS = {
  glide: { at: { 1: 300, 2: 300, 3: 1300 } as Readonly<Record<number, number>>, click: 600, ms: 800 },
  payoff: { text: 150, press: 600, pressMs: 240, first: 950, step: 45, click: 240, ms: 320 },
  paidOff: { text: 100, shimmer: 350, shimmerMs: 850 },
  pill: 240,
  /** words change in two steps: the old ones leave (`out`), then the new ones arrive (`in`) */
  words: { out: 90, in: 140 },
  tick: 230,
} as const

/** Where piece `n` (1-based) sits: filled from the bottom row up, left to right, so the fridge is built like a stack. */
export function jigsawSlot(n: number): { col: number; row: number } {
  const i = n - 1
  return { col: i % JIGSAW_STORY.cols, row: JIGSAW_STORY.rows - 1 - Math.floor(i / JIGSAW_STORY.cols) }
}

/**
 * What piece `n` does in `beat`: already in place, glides in (a month's), snaps in (Pay off's), or
 * stays an empty slot. `start` is when its motion starts and `click` when it lands in its slot (ms).
 */
export function jigsawPiece(beat: number, n: number): { kind: 'placed' | 'glide' | 'snap' | 'empty'; start?: number; click?: number } {
  const b = JIGSAW_BEATS[beat] ?? JIGSAW_BEATS[0]
  if (n <= b.placed) return { kind: 'placed' }
  if (b.adds.includes(n)) {
    const start = JIGSAW_MS.glide.at[n]
    return { kind: 'glide', start, click: start + JIGSAW_MS.glide.click }
  }
  if (b.payoff && n <= JIGSAW_STORY.months) {
    const start = JIGSAW_MS.payoff.first + (n - b.placed - 1) * JIGSAW_MS.payoff.step
    return { kind: 'snap', start, click: start + JIGSAW_MS.payoff.click }
  }
  return { kind: 'empty' }
}

/** Every piece's click in `beat`, in order. */
export function jigsawClicks(beat: number): number[] {
  const out: number[] = []
  for (let n = 1; n <= JIGSAW_STORY.months; n++) {
    const c = jigsawPiece(beat, n).click
    if (c !== undefined) out.push(c)
  }
  return out.sort((a, b) => a - b)
}

/**
 * The moments `beat`'s frame changes (ms), in order: each click, plus Pay off's button and Paid off's
 * line. The picture steps through them; `jigsawFrame(beat, k)` is the frame after `k` of them.
 */
export function jigsawEvents(beat: number): number[] {
  const b = JIGSAW_BEATS[beat] ?? JIGSAW_BEATS[0]
  if (b.payoff) return [JIGSAW_MS.payoff.text, ...jigsawClicks(beat)]
  if (b.paidOff) return [JIGSAW_MS.paidOff.text]
  return jigsawClicks(beat)
}

/** What is left of the plan once `placed` pieces are in. */
export const jigsawLeft = (placed: number): number => Math.max(0, JIGSAW_STORY.total - Math.min(placed, JIGSAW_STORY.months) * JIGSAW_EACH)

/** The line above the fridge at the start: the total and the monthly instalment. */
export const jigsawPlanLine = (): string => `${jigsawRupees(JIGSAW_STORY.total)} over ${JIGSAW_STORY.months} months · ${jigsawRupees(JIGSAW_EACH)} a month`

/** The progress line, as the plan shows it: "3 of 12 · ₹27,000 left". */
export const jigsawLine = (placed: number): string => `${placed} of ${JIGSAW_STORY.months} · ${jigsawRupees(jigsawLeft(placed))} left`

/** Pay off's last instalment: everything left after the monthly ones. */
export const jigsawPayoff = (): number => jigsawLeft(JIGSAW_PAID_BEFORE)

/** Paid off, with the instalments it took: "Paid off · ₹36,000 in 4 instalments". */
export const jigsawPaidOffLine = (): string => `Paid off · ${jigsawRupees(JIGSAW_STORY.total)} in ${JIGSAW_PAID_BEFORE + 1} instalments`

export type JigsawPill = { kind: 'plan' | 'line' | 'press' | 'last' | 'paidOff'; text: string }

export interface JigsawFrame {
  /** pieces in place */
  placed: number
  pill: JigsawPill
  /** the month chip beside the fridge */
  chip: { month: string; sub: string }
  /** what you have paid so far, and what each of the others owes you (rupees) */
  paid: number
  owes: number
}

/** The frame after `k` of `beat`'s events: the pieces in place, and every word and amount the picture shows with them. */
export function jigsawFrame(beat: number, k: number): JigsawFrame {
  const b = JIGSAW_BEATS[beat] ?? JIGSAW_BEATS[0]
  const steps = Math.max(0, Math.min(k, jigsawEvents(beat).length))
  // Pay off's first event is the button, not a piece; Paid off's is the line
  const pieces = b.payoff ? Math.max(0, steps - 1) : b.paidOff ? 0 : steps
  const placed = Math.min(JIGSAW_STORY.months, b.placed + pieces)
  const amounts = { paid: placed * JIGSAW_EACH, owes: placed * JIGSAW_SHARE }
  const last = JIGSAW_PAID_BEFORE + 1
  if (b.paidOff) {
    const done = steps > 0
    return {
      placed,
      pill: done ? { kind: 'paidOff', text: jigsawPaidOffLine() } : { kind: 'last', text: `Last instalment · ${jigsawRupees(jigsawPayoff())}` },
      chip: { month: jigsawMonth(last), sub: done ? 'Paid off' : `Month ${last}` },
      ...amounts,
    }
  }
  if (b.payoff && steps > 0)
    return {
      placed,
      pill: pieces > 0 ? { kind: 'last', text: `Last instalment · ${jigsawRupees(jigsawPayoff())}` } : { kind: 'press', text: 'Pay off the rest now' },
      chip: pieces > 0 ? { month: jigsawMonth(last), sub: `Month ${last}` } : { month: jigsawMonth(placed), sub: `Month ${placed}` },
      ...amounts,
    }
  return {
    placed,
    pill: placed > 0 ? { kind: 'line', text: jigsawLine(placed) } : { kind: 'plan', text: jigsawPlanLine() },
    chip: placed > 0 ? { month: jigsawMonth(placed), sub: `Month ${placed}` } : { month: jigsawMonth(1), sub: 'Starts' },
    ...amounts,
  }
}

/** The lines under the people: "paid ₹3,000" under you, "owes ₹1,000" under the others. */
export const jigsawPaidLabel = (f: JigsawFrame): string => `paid ${jigsawRupees(f.paid)}`
export const jigsawOwesLabel = (f: JigsawFrame): string => `owes ${jigsawRupees(f.owes)}`

/** When `beat`'s own motion has finished (ms): STORY_ANIM_MS.jigsaw must cover it. */
export function jigsawEndMs(beat: number): number {
  const b = JIGSAW_BEATS[beat] ?? JIGSAW_BEATS[0]
  const M = JIGSAW_MS
  const ends = [0]
  for (const at of jigsawEvents(beat)) ends.push(at + Math.max(M.pill, M.tick))
  for (let n = 1; n <= JIGSAW_STORY.months; n++) {
    const p = jigsawPiece(beat, n)
    if (p.kind === 'glide' && p.start !== undefined) ends.push(p.start + M.glide.ms)
    if (p.kind === 'snap' && p.start !== undefined) ends.push(p.start + M.payoff.ms)
  }
  if (b.payoff) ends.push(M.payoff.press + M.payoff.pressMs)
  if (b.paidOff) ends.push(M.paidOff.shimmer + M.paidOff.shimmerMs)
  return Math.max(...ends)
}

/*
 * The jigsaw's cuts. Every inside edge has a round tab on one side and the matching blank on the
 * other, so neighbours lock together. `jigsawPiecePath` draws piece (col, row) of a `w` × `h` grid of
 * cells as one closed path, in the grid's own px.
 */

/** Which way the tab on an inside edge points: +1 into the right or lower piece, -1 back. Fixed, so the cut never changes. */
const tabDir = (a: number, b: number, vertical: boolean): 1 | -1 => ((a * 3 + b * 5 + (vertical ? 1 : 0)) % 2 === 0 ? 1 : -1)

/** One edge from (x0, y0) to (x1, y1), with a tab bulging towards (nx, ny) (unit) when `bulge` is ±1, or straight. */
function edge(x0: number, y0: number, x1: number, y1: number, nx: number, ny: number, bulge: number): string {
  if (!bulge) return `L${r(x1)},${r(y1)}`
  const len = Math.hypot(x1 - x0, y1 - y0)
  const ux = (x1 - x0) / len
  const uy = (y1 - y0) / len
  const vx = nx * bulge
  const vy = ny * bulge
  // a short neck, then a round head: a classic jigsaw knob, sized to the edge
  const neck = len * 0.085
  const head = len * 0.14
  const lift = len * 0.04
  const mid = { x: x0 + ux * (len / 2), y: y0 + uy * (len / 2) }
  const a = { x: mid.x - ux * neck, y: mid.y - uy * neck }
  const b = { x: a.x + vx * lift, y: a.y + vy * lift }
  const d = { x: mid.x + ux * neck, y: mid.y + uy * neck }
  const c = { x: d.x + vx * lift, y: d.y + vy * lift }
  // in screen axes (y down) a bulge to the left of travel turns clockwise
  const sweep = ux * vy - uy * vx < 0 ? 1 : 0
  return `L${r(a.x)},${r(a.y)} L${r(b.x)},${r(b.y)} A${r(head)},${r(head)} 0 1 ${sweep} ${r(c.x)},${r(c.y)} L${r(d.x)},${r(d.y)} L${r(x1)},${r(y1)}`
}

const r = (n: number) => Math.round(n * 100) / 100

export function jigsawPiecePath(col: number, row: number, w: number, h: number): string {
  const { cols, rows } = JIGSAW_STORY
  const x0 = col * w
  const y0 = row * h
  const x1 = x0 + w
  const y1 = y0 + h
  // each edge's bulge outward from this piece: +1 a tab, -1 a blank, 0 the fridge's straight outside.
  // The top edge is the upper piece's bottom: its tab pointing down (+1) is a blank here.
  const top = row > 0 ? -tabDir(col, row - 1, false) : 0
  const right = col < cols - 1 ? tabDir(col, row, true) : 0
  const bottom = row < rows - 1 ? tabDir(col, row, false) : 0
  const left = col > 0 ? -tabDir(col - 1, row, true) : 0
  // clockwise, each edge with its outward normal
  return [
    `M${x0},${y0}`,
    edge(x0, y0, x1, y0, 0, -1, top),
    edge(x1, y0, x1, y1, 1, 0, right),
    edge(x1, y1, x0, y1, 0, 1, bottom),
    edge(x0, y1, x0, y0, -1, 0, left),
    'Z',
  ].join(' ')
}

/** How far a tab can reach past its cell (px), so a piece's box leaves room for it. */
export const jigsawTabReach = (w: number, h: number): number => Math.max(w, h) * (0.04 + 0.14 + Math.sqrt(0.14 ** 2 - 0.085 ** 2))

/**
 * The piece whose cell holds the point (x, y) of a `w` × `h` grid of cells (in the grid's own px):
 * a detail of the picture (a handle, a magnet, the note) belongs to that piece and only shows once
 * it is in, so a half-built fridge never shows a cut-off detail.
 */
export function jigsawPieceAt(x: number, y: number, w: number, h: number): number {
  const { cols, rows } = JIGSAW_STORY
  const col = Math.min(cols - 1, Math.max(0, Math.floor(x / w)))
  const row = Math.min(rows - 1, Math.max(0, Math.floor(y / h)))
  return (rows - 1 - row) * cols + col + 1
}
