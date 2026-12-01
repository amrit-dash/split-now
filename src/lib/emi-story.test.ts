import { describe, expect, it } from 'vitest'
import { EMI_BEATS, EMI_STORY, EMI_STORY_EACH, emiLeft, emiMonth, emiPayoff, emiPileAt, emiPlanLine, emiProgress, emiSquare, emiSquaresAt } from './emi-story'
import { STORY_BEATS } from './help'

describe('How EMIs work: the chocolate bar', () => {
  it('is a ₹60,000 bar of 12 equal ₹5,000 squares, laid out 6 by 2', () => {
    expect(EMI_STORY_EACH).toBe(5000)
    expect(EMI_STORY_EACH * EMI_STORY.months).toBe(EMI_STORY.total)
    expect(EMI_STORY.cols * EMI_STORY.rows).toBe(EMI_STORY.months)
    expect(emiPlanLine()).toBe('₹60,000 over 12 months · ₹5,000 a month')
  })
  it('names each month on the calendar, going round the year', () => {
    expect([1, 2, 3, 4].map(emiMonth)).toEqual(['Jan', 'Feb', 'Mar', 'Apr'])
    expect(emiMonth(12)).toBe('Dec')
    expect(emiMonth(13)).toBe('Jan')
  })
  it('snaps squares from the right-hand end, top then bottom, each square once', () => {
    expect(emiSquare(1)).toEqual({ col: 5, row: 0 })
    expect(emiSquare(2)).toEqual({ col: 5, row: 1 })
    expect(emiSquare(3)).toEqual({ col: 4, row: 0 })
    expect(emiSquare(12)).toEqual({ col: 0, row: 1 })
    const seen = new Set(Array.from({ length: 12 }, (_, i) => JSON.stringify(emiSquare(i + 1))))
    expect(seen.size).toBe(12)
  })
  it('has one beat per caption, each starting where the last ended', () => {
    expect(EMI_BEATS).toHaveLength(STORY_BEATS.chocolate)
    for (let b = 1; b < EMI_BEATS.length - 2; b++) expect(EMI_BEATS[b + 1].gone, `beat ${b}`).toBe(EMI_BEATS[b].gone + EMI_BEATS[b].snaps.length)
    expect(EMI_BEATS.filter((b) => b.payoff)).toHaveLength(1)
    expect(EMI_BEATS.at(-1)?.paidOff).toBe(true)
  })
  it('keeps the squares that haven’t snapped in the bar, and none once paid off', () => {
    expect(emiSquaresAt(0)).toHaveLength(12)
    expect(emiSquaresAt(2)[0]).toBe(2)
    expect(emiSquaresAt(3)).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12])
    expect(emiSquaresAt(4)).toEqual([])
    expect(emiSquaresAt(9)).toEqual([])
  })
  it('shows the progress as the plan does, and pays off exactly what is left', () => {
    expect(emiProgress(0)).toBe('0 of 12 added · ₹60,000 left')
    expect(emiProgress(3)).toBe('3 of 12 added · ₹45,000 left')
    expect(emiLeft(12)).toBe(0)
    expect(emiLeft(20)).toBe(0)
    expect(emiPayoff(3)).toBe(45000)
    expect(3 * EMI_STORY_EACH + emiPayoff(3)).toBe(EMI_STORY.total)
  })
  it('gives each friend a strip per square shared so far, and the big piece once paid off', () => {
    expect(emiPileAt(0)).toEqual({ strips: 0, chunk: false })
    expect(emiPileAt(2)).toEqual({ strips: 1, chunk: false })
    expect(emiPileAt(3)).toEqual({ strips: 3, chunk: false })
    expect(emiPileAt(4)).toEqual({ strips: 3, chunk: true })
  })
})
