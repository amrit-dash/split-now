import { describe, expect, it } from 'vitest'
import { STORY_ANIM_MS, STORY_BEATS } from './help'
import {
  JIGSAW_BEATS,
  JIGSAW_EACH,
  JIGSAW_MS,
  JIGSAW_PAID_BEFORE,
  JIGSAW_SHARE,
  JIGSAW_STORY,
  jigsawClicks,
  jigsawEndMs,
  jigsawEvents,
  jigsawFrame,
  jigsawLeft,
  jigsawLine,
  jigsawMonth,
  jigsawOwesLabel,
  jigsawPaidLabel,
  jigsawPaidOffLine,
  jigsawPiece,
  jigsawPieceAt,
  jigsawPiecePath,
  jigsawPlanLine,
  jigsawRupees,
  jigsawSlot,
  jigsawTabReach,
} from './jigsaw-story'

/** The frame at the end of a beat. */
const end = (beat: number) => jigsawFrame(beat, jigsawEvents(beat).length)

describe('How EMIs work: a fridge built one jigsaw piece a month', () => {
  it('is a ₹36,000 fridge of 12 equal ₹3,000 pieces, ₹1,000 each for three people, with no rounding', () => {
    expect(JIGSAW_EACH).toBe(3000)
    expect(JIGSAW_SHARE).toBe(1000)
    expect(JIGSAW_EACH * JIGSAW_STORY.months).toBe(JIGSAW_STORY.total)
    expect(JIGSAW_SHARE * JIGSAW_STORY.people).toBe(JIGSAW_EACH)
    expect(JIGSAW_STORY.cols * JIGSAW_STORY.rows).toBe(JIGSAW_STORY.months)
    expect(jigsawPlanLine()).toBe('₹36,000 over 12 months · ₹3,000 a month')
  })

  it('writes whole rupees in the Indian grouping and names the months', () => {
    expect(jigsawRupees(36000)).toBe('₹36,000')
    expect(jigsawRupees(150000)).toBe('₹1,50,000')
    expect([1, 2, 3, 4].map(jigsawMonth)).toEqual(['Jan', 'Feb', 'Mar', 'Apr'])
    expect(jigsawMonth(13)).toBe('Jan')
  })

  it('has one beat per caption, each starting where the last ended', () => {
    expect(JIGSAW_BEATS).toHaveLength(STORY_BEATS.jigsaw)
    for (let b = 0; b < JIGSAW_BEATS.length - 1; b++) expect(JIGSAW_BEATS[b + 1].placed, `beat ${b + 1}`).toBe(end(b).placed)
    expect(end(4).placed).toBe(12)
    expect(JIGSAW_PAID_BEFORE).toBe(3)
  })

  it('carries every word and amount over from one beat to the next, so nothing blinks', () => {
    for (let b = 0; b < JIGSAW_BEATS.length - 1; b++) expect(jigsawFrame(b + 1, 0), `beat ${b + 1}`).toEqual(end(b))
  })

  it('counts exactly the pieces in place, at every piece', () => {
    for (let p = 0; p <= 12; p++) {
      const f = { placed: p, paid: p * 3000, owes: p * 1000 }
      expect(f.paid).toBe(p * JIGSAW_EACH)
      expect(jigsawLeft(p) + f.paid).toBe(JIGSAW_STORY.total)
    }
    // every frame of every beat: the amounts are the pieces in place, never ahead of them
    for (let b = 0; b < JIGSAW_BEATS.length; b++)
      for (let k = 0; k <= jigsawEvents(b).length; k++) {
        const f = jigsawFrame(b, k)
        expect(f.paid, `beat ${b} step ${k}`).toBe(f.placed * 3000)
        expect(f.owes, `beat ${b} step ${k}`).toBe(f.placed * 1000)
      }
    expect(jigsawPaidLabel(jigsawFrame(0, 0))).toBe('paid ₹0')
    expect(jigsawOwesLabel(jigsawFrame(0, 0))).toBe('owes ₹0')
    expect([jigsawPaidLabel(end(1)), jigsawOwesLabel(end(1))]).toEqual(['paid ₹3,000', 'owes ₹1,000'])
    expect(jigsawFrame(2, 1)).toMatchObject({ placed: 2, paid: 6000, owes: 2000 })
    expect([jigsawPaidLabel(end(2)), jigsawOwesLabel(end(2))]).toEqual(['paid ₹9,000', 'owes ₹3,000'])
    expect([jigsawPaidLabel(end(3)), jigsawOwesLabel(end(3))]).toEqual(['paid ₹36,000', 'owes ₹12,000'])
  })

  it('ends with everyone’s shares adding up to the ₹36,000 total', () => {
    const f = end(4)
    const yours = f.paid - 2 * f.owes
    expect(yours).toBe(12000)
    expect(yours + 2 * f.owes).toBe(36000)
    expect(f.owes * JIGSAW_STORY.people).toBe(JIGSAW_STORY.total)
  })

  it('shows the right pill at every moment', () => {
    expect(jigsawFrame(0, 0).pill).toEqual({ kind: 'plan', text: '₹36,000 over 12 months · ₹3,000 a month' })
    expect(jigsawFrame(1, 0).pill.kind).toBe('plan')
    expect(end(1).pill).toEqual({ kind: 'line', text: '1 of 12 · ₹33,000 left' })
    expect(jigsawFrame(2, 1).pill.text).toBe('2 of 12 · ₹30,000 left')
    expect(end(2).pill).toEqual({ kind: 'line', text: '3 of 12 · ₹27,000 left' })
    expect(jigsawFrame(3, 0).pill.text).toBe('3 of 12 · ₹27,000 left')
    expect(jigsawFrame(3, 1).pill).toEqual({ kind: 'press', text: 'Pay off the rest now' })
    expect(jigsawFrame(3, 2).pill).toEqual({ kind: 'last', text: 'Last instalment · ₹27,000' })
    expect(end(3).pill).toEqual({ kind: 'last', text: 'Last instalment · ₹27,000' })
    expect(end(4).pill).toEqual({ kind: 'paidOff', text: 'Paid off · ₹36,000 in 4 instalments' })
    expect(jigsawPaidOffLine()).toBe('Paid off · ₹36,000 in 4 instalments')
    expect(jigsawLine(0)).toBe('0 of 12 · ₹36,000 left')
  })

  it('ticks the month chip with each piece', () => {
    expect(jigsawFrame(0, 0).chip).toEqual({ month: 'Jan', sub: 'Starts' })
    expect(end(1).chip).toEqual({ month: 'Jan', sub: 'Month 1' })
    expect(end(2).chip).toEqual({ month: 'Mar', sub: 'Month 3' })
    expect(jigsawFrame(3, 1).chip).toEqual({ month: 'Mar', sub: 'Month 3' })
    expect(end(3).chip).toEqual({ month: 'Apr', sub: 'Month 4' })
    expect(end(4).chip).toEqual({ month: 'Apr', sub: 'Paid off' })
  })

  it('places the pieces from the bottom row up, and says which move in each beat and when', () => {
    expect(jigsawSlot(1)).toEqual({ col: 0, row: 3 })
    expect(jigsawSlot(3)).toEqual({ col: 2, row: 3 })
    expect(jigsawSlot(4)).toEqual({ col: 0, row: 2 })
    expect(jigsawSlot(12)).toEqual({ col: 2, row: 0 })
    expect(new Set(Array.from({ length: 12 }, (_, i) => JSON.stringify(jigsawSlot(i + 1)))).size).toBe(12)
    expect(Array.from({ length: 12 }, (_, i) => jigsawPiece(0, i + 1).kind).every((k) => k === 'empty')).toBe(true)
    expect(jigsawPiece(1, 1)).toEqual({ kind: 'glide', start: 300, click: 300 + JIGSAW_MS.glide.click })
    expect(jigsawPiece(1, 2).kind).toBe('empty')
    expect(jigsawPiece(2, 1).kind).toBe('placed')
    expect(jigsawPiece(2, 3)).toEqual({ kind: 'glide', start: 1300, click: 1900 })
    expect(jigsawClicks(2)).toEqual([900, 1900])
    const fast = jigsawClicks(3)
    expect(fast).toHaveLength(9)
    for (let i = 1; i < fast.length; i++) expect(fast[i] - fast[i - 1]).toBe(JIGSAW_MS.payoff.step)
    expect(JIGSAW_MS.payoff.step).toBeGreaterThanOrEqual(30)
    expect(JIGSAW_MS.payoff.step).toBeLessThanOrEqual(60)
    expect(jigsawPiece(3, 3).kind).toBe('placed')
    expect(jigsawPiece(3, 4)).toEqual({ kind: 'snap', start: JIGSAW_MS.payoff.first, click: JIGSAW_MS.payoff.first + JIGSAW_MS.payoff.click })
    expect(Array.from({ length: 12 }, (_, i) => jigsawPiece(4, i + 1).kind).every((k) => k === 'placed')).toBe(true)
    expect(jigsawEvents(3)[0]).toBe(JIGSAW_MS.payoff.text)
    expect(jigsawEvents(4)).toEqual([JIGSAW_MS.paidOff.text])
  })

  it('gives each detail of the picture to the piece whose cell holds it', () => {
    for (let n = 1; n <= 12; n++) {
      const { col, row } = jigsawSlot(n)
      expect(jigsawPieceAt((col + 0.5) * 40, (row + 0.5) * 46, 40, 46), `piece ${n}`).toBe(n)
    }
    expect(jigsawPieceAt(0, 0, 40, 46)).toBe(10)
    expect(jigsawPieceAt(119.9, 183.9, 40, 46)).toBe(3)
    expect(jigsawPieceAt(500, 500, 40, 46)).toBe(3)
  })

  it('clicks each piece at 75% of its motion, where the keyframes put it', () => {
    expect(JIGSAW_MS.glide.click / JIGSAW_MS.glide.ms).toBe(0.75)
    expect(JIGSAW_MS.payoff.click / JIGSAW_MS.payoff.ms).toBe(0.75)
  })

  it('cuts interlocking pieces: a tab on one side of every inside edge, a blank on the other', () => {
    const tabs = (d: string) => (d.match(/A/g) ?? []).length
    // corners have two inside edges, the middle pieces four
    expect(tabs(jigsawPiecePath(0, 0, 28, 26))).toBe(2)
    expect(tabs(jigsawPiecePath(1, 1, 28, 26))).toBe(4)
    // neighbours share their edge exactly: the same points, so one's tab is the other's blank
    const pts = (d: string, near: (x: number, y: number) => boolean) =>
      [...d.matchAll(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g)]
        .map((m) => [Number(m[1]), Number(m[2])])
        .filter(([x, y]) => near(x, y))
        .map((p) => p.join(','))
        .sort()
    for (let r = 0; r < 4; r++)
      for (let c = 0; c < 2; c++) {
        const near = (x: number, y: number) => Math.abs(x - (c + 1) * 28) < 9 && y > r * 26 && y < (r + 1) * 26
        expect(pts(jigsawPiecePath(c, r, 28, 26), near), `cols ${c}-${c + 1} row ${r}`).toEqual(pts(jigsawPiecePath(c + 1, r, 28, 26), near))
      }
    for (let r = 0; r < 3; r++)
      for (let c = 0; c < 3; c++) {
        const near = (x: number, y: number) => Math.abs(y - (r + 1) * 26) < 9 && x > c * 28 && x < (c + 1) * 28
        expect(pts(jigsawPiecePath(c, r, 28, 26), near), `rows ${r}-${r + 1} col ${c}`).toEqual(pts(jigsawPiecePath(c, r + 1, 28, 26), near))
      }
    const reach = jigsawTabReach(28, 26)
    expect(reach).toBeGreaterThan(5)
    expect(reach).toBeLessThan(10)
  })

  it('gives each beat long enough for its last motion', () => {
    for (let b = 0; b < JIGSAW_BEATS.length; b++) expect(jigsawEndMs(b), `beat ${b}`).toBeLessThanOrEqual(STORY_ANIM_MS.jigsaw[b])
    expect(jigsawEndMs(4)).toBe(JIGSAW_MS.paidOff.shimmer + JIGSAW_MS.paidOff.shimmerMs)
  })
})
