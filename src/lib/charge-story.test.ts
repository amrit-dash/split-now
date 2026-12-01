import { describe, expect, it } from 'vitest'
import {
  CHARGE_BEATS,
  CHARGE_EACH,
  CHARGE_STORY,
  chargeLeft,
  chargeLine,
  chargeMonth,
  chargePayoff,
  chargePercent,
  chargePlanLine,
  chargeSegment,
} from './charge-story'
import { STORY_BEATS } from './help'

describe('How EMIs work: a phone charging one bar a month', () => {
  it('is a ₹60,000 battery of 12 equal ₹5,000 bars', () => {
    expect(CHARGE_EACH).toBe(5000)
    expect(CHARGE_EACH * CHARGE_STORY.months).toBe(CHARGE_STORY.total)
    expect(chargePlanLine()).toBe('₹60,000 over 12 months · ₹5,000 a month')
  })
  it('names each month on the calendar, going round the year', () => {
    expect([1, 2, 3, 4].map(chargeMonth)).toEqual(['Jan', 'Feb', 'Mar', 'Apr'])
    expect(chargeMonth(12)).toBe('Dec')
    expect(chargeMonth(13)).toBe('Jan')
  })
  it('has one beat per caption, each starting where the last ended, and ends full', () => {
    expect(CHARGE_BEATS).toHaveLength(STORY_BEATS.charge)
    for (let b = 0; b < CHARGE_BEATS.length - 2; b++) expect(CHARGE_BEATS[b + 1].lit, `beat ${b}`).toBe(CHARGE_BEATS[b].lit + CHARGE_BEATS[b].adds.length)
    expect(CHARGE_BEATS.filter((b) => b.payoff)).toHaveLength(1)
    expect(CHARGE_BEATS.at(-1)).toMatchObject({ lit: CHARGE_STORY.months, paidOff: true })
  })
  it('shows the progress as the plan does, and pays off exactly what is left', () => {
    expect(chargeLine(0)).toBe('0 of 12 · ₹60,000 left')
    expect(chargeLine(1)).toBe('1 of 12 · ₹55,000 left')
    expect(chargeLine(3)).toBe('3 of 12 · ₹45,000 left')
    expect(chargeLeft(20)).toBe(0)
    expect(chargePayoff(3)).toBe(45000)
    expect(3 * CHARGE_EACH + chargePayoff(3)).toBe(CHARGE_STORY.total)
  })
  it('shows the battery’s charge in whole percent', () => {
    expect([0, 1, 3, 12, 15].map(chargePercent)).toEqual([0, 8, 25, 100, 100])
  })
  it('stacks the bars from the bottom, evenly, filling the battery exactly', () => {
    const first = chargeSegment(1, 10, 100, 2, 5)
    const last = chargeSegment(5, 10, 100, 2, 5)
    expect(first.h).toBeCloseTo(18.4)
    expect(first.y + first.h).toBeCloseTo(110)
    expect(last.y).toBeCloseTo(10)
    expect(chargeSegment(2, 10, 100, 2, 5).y + first.h + 2).toBeCloseTo(first.y)
  })
})
