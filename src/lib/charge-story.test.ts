import { describe, expect, it } from 'vitest'
import {
  CHARGE_BEATS,
  CHARGE_EACH,
  CHARGE_MS,
  CHARGE_PAID_BEFORE,
  CHARGE_STORY,
  chargeEndMs,
  chargeLeft,
  chargeLights,
  chargeLine,
  chargeMonth,
  chargePages,
  chargePaidOffLine,
  chargePayoff,
  chargePayoffBar,
  chargePercent,
  chargePercentLabel,
  chargePill,
  chargePlanLine,
  chargePrice,
  chargeRupees,
  chargeSegment,
  chargeShare,
  chargeTag,
  chargesAt,
} from './charge-story'
import { STORY_ANIM_MS, STORY_BEATS } from './help'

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
  it('writes whole rupees in the Indian grouping', () => {
    expect(chargeRupees(60000)).toBe('₹60,000')
    expect(chargeRupees(150000)).toBe('₹1,50,000')
    expect(chargePrice()).toEqual({ total: '₹60,000', months: '12 months' })
  })
  it('charges each month’s bar as its coin lands, and Pay off’s bars one after another from the fill', () => {
    expect(chargeLights(0)).toEqual([])
    expect(chargeLights(1)).toEqual([CHARGE_MS.addAt[1] + CHARGE_MS.coin.light])
    expect(chargesAt(2, 1)).toBeUndefined()
    expect(chargesAt(2, 3)).toBe(CHARGE_MS.addAt[3] + CHARGE_MS.coin.light)
    const fast = chargeLights(3)
    expect(fast).toHaveLength(CHARGE_STORY.months - CHARGE_PAID_BEFORE)
    expect(fast[0]).toBe(CHARGE_MS.fast.fill)
    expect(fast.at(-1)).toBe(CHARGE_MS.fast.fill + (fast.length - 1) * CHARGE_MS.fast.step)
    expect(chargeLights(4)).toEqual([])
    expect(chargePayoffBar(3)).toBe(8)
  })
  it('keeps the plan line until the first bar lights, and hides the percent until then', () => {
    expect(chargePill(0, 0)).toEqual({ kind: 'plan', text: chargePlanLine() })
    expect(chargePill(1, 0)).toEqual({ kind: 'plan', text: chargePlanLine() })
    expect(chargePill(1, 1)).toEqual({ kind: 'line', text: '1 of 12 · ₹55,000 left' })
    expect(chargePill(2, 0).text).toBe('1 of 12 · ₹55,000 left')
    expect(chargePill(2, 2).text).toBe('3 of 12 · ₹45,000 left')
    expect(chargePercentLabel(0)).toBeNull()
    expect(chargePercentLabel(1)).toBe('8%')
  })
  it('shows Pay off as a button, then the last instalment as the bars charge, and counts the instalments when paid off', () => {
    expect(chargePill(3, 0)).toEqual({ kind: 'press', text: 'Pay off the rest now' })
    expect(chargePill(3, 1)).toEqual({ kind: 'last', text: 'Last instalment · ₹45,000' })
    expect(chargePaidOffLine()).toBe('✓ Paid off · ₹60,000 in 4 instalments')
    expect(chargePill(4, 0)).toEqual({ kind: 'paidOff', text: chargePaidOffLine() })
  })
  it('turns the calendar a page per instalment, and stops on the month it was paid off', () => {
    expect(chargePages(0)).toEqual([{ n: 1, sub: 'Starts' }])
    expect(chargePages(1)).toEqual([{ n: 1, sub: 'Month 1', at: 0 }])
    expect(chargePages(2)).toEqual([
      { n: 1, sub: 'Month 1' },
      { n: 2, sub: 'Month 2', at: CHARGE_MS.addAt[2] },
      { n: 3, sub: 'Month 3', at: CHARGE_MS.addAt[3] },
    ])
    expect(chargePages(3)).toEqual([
      { n: 3, sub: 'Month 3' },
      { n: 4, sub: 'Month 4', at: CHARGE_MS.fast.month },
    ])
    expect(chargePages(4)).toEqual([{ n: 4, sub: 'Paid off' }])
  })
  it('drops a share tag to the others for each instalment, bigger for the last one', () => {
    expect(chargeShare(CHARGE_EACH)).toBe(1667)
    expect(chargeShare(45000)).toBe(15000)
    expect(chargeTag(0, 0)).toBeNull()
    expect(chargeTag(1, 0)).toBeNull()
    expect(chargeTag(1, 1)).toEqual({ month: 1, owes: 1667, big: false, fresh: true })
    expect(chargeTag(2, 0)).toEqual({ month: 1, owes: 1667, big: false, fresh: false })
    expect(chargeTag(2, 2)).toMatchObject({ month: 3, fresh: true })
    expect(chargeTag(3, 0)).toEqual({ month: 3, owes: 1667, big: false, fresh: false })
    expect(chargeTag(3, 1)).toEqual({ month: 4, owes: 15000, big: true, fresh: true })
    expect(chargeTag(4, 0)).toEqual({ month: 4, owes: 15000, big: true, fresh: false })
  })
  it('gives each beat long enough for its last motion', () => {
    for (let b = 0; b < CHARGE_BEATS.length; b++) expect(chargeEndMs(b), `beat ${b}`).toBeLessThanOrEqual(STORY_ANIM_MS.charge[b])
    expect(chargeEndMs(1)).toBe(CHARGE_MS.addAt[1] + CHARGE_MS.coin.light + CHARGE_MS.glow)
  })
})
