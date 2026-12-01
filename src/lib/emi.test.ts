import { describe, expect, it } from 'vitest'
import type { Expense } from '@/types'
import { emiCatchUpBlocked, emiInstalment, emiInstalments, emiLabel, emiProgress, emiUntil, scaleSplitInput } from './emi'

const tpl: Expense = {
  id: 'e1',
  groupId: 'g1',
  description: 'iPhone 17',
  amount: 500000,
  category: 'shopping',
  date: '2027-01-05',
  paidBy: { a: 500000 },
  splits: { a: 250000, b: 250000 },
  splitType: 'equal',
  splitInput: { selected: ['a', 'b'] },
  createdBy: 'u1',
  createdAt: 1,
  updatedAt: 1,
  recurrence: { freq: 'monthly', nextDate: '2027-02-05' },
  emi: { total: 6000000, months: 12, n: 1 },
}
const copy = (n: number, extra: Partial<Expense> = {}): Expense => ({
  ...tpl,
  id: `e1_${n}`,
  recurrence: undefined,
  recurringFrom: 'e1',
  emi: { total: 6000000, months: 12, n },
  ...extra,
})

describe('emiInstalment', () => {
  it('is the same every month when the total divides evenly', () => {
    for (let k = 1; k <= 12; k++) expect(emiInstalment(6000000, 12, k)).toBe(500000)
  })

  it('gives the spare minor units to the earliest instalments and sums to the total', () => {
    const parts = [1, 2, 3].map((k) => emiInstalment(1000, 3, k))
    expect(parts).toEqual([334, 333, 333])
    expect(parts.reduce((s, x) => s + x, 0)).toBe(1000)
  })
})

describe('emiUntil', () => {
  it('lands on the last instalment, clamping to month end', () => {
    expect(emiUntil('2027-01-31', 12)).toBe('2027-12-31')
    expect(emiUntil('2027-01-31', 2)).toBe('2027-02-28')
  })
})

describe('emiInstalments / emiProgress', () => {
  it('counts the template and live copies, not trashed or unrelated ones', () => {
    const all = [tpl, copy(2), copy(3, { deletedAt: 5 }), { ...copy(4), recurringFrom: 'other' }]
    expect(emiInstalments(tpl, all).map((e) => e.id)).toEqual(['e1', 'e1_2'])
  })

  it('works out added, paid and left from what exists', () => {
    const p = emiProgress(tpl, [tpl, copy(2), copy(3, { deletedAt: 5 })])
    expect(p).toMatchObject({ added: 2, paid: 1000000, left: 5000000, paidOff: false, ended: false })
  })

  it('is paid off once a pay-off copy exists', () => {
    const payoff = copy(3, { amount: 5000000, emi: { total: 6000000, months: 12, n: 3, payoff: true } })
    const p = emiProgress({ ...tpl, recurrence: undefined }, [tpl, copy(2), payoff])
    expect(p.paidOff).toBe(true)
    expect(p.ended).toBe(true)
    expect(p.left).toBe(0)
  })

  it('has ended when the template no longer repeats', () => {
    expect(emiProgress({ ...tpl, recurrence: undefined }, [tpl]).ended).toBe(true)
  })
})

describe('scaleSplitInput', () => {
  it('leaves nothing or an unchanged amount alone', () => {
    expect(scaleSplitInput(undefined, 100, 50)).toBeUndefined()
    const input = { exact: { a: 100 } }
    expect(scaleSplitInput(input, 100, 100)).toBe(input)
  })

  it('scales exact amounts so they sum to the new total', () => {
    expect(scaleSplitInput({ exact: { a: 4000000, b: 2000000 } }, 6000000, 500000)).toEqual({ exact: { a: 333333, b: 166667 } })
  })

  it('scales adjustments one by one, keeping signs', () => {
    expect(scaleSplitInput({ selected: ['a', 'b'], adjust: { a: 1000, b: -1000 } }, 10000, 5000)).toEqual({ selected: ['a', 'b'], adjust: { a: 500, b: -500 } })
  })

  it('scales item amounts to the new total', () => {
    const out = scaleSplitInput(
      {
        items: [
          { name: 'x', amount: 700, members: ['a'] },
          { name: 'y', amount: 300, members: ['b'] },
        ],
      },
      1000,
      333,
    )
    expect(out?.items?.reduce((s, i) => s + i.amount, 0)).toBe(333)
    expect(out?.items?.map((i) => i.name)).toEqual(['x', 'y'])
  })

  it('does not touch percent, shares or selected', () => {
    const input = { selected: ['a', 'b'], percent: { a: 60, b: 40 }, shares: { a: 2, b: 1 } }
    expect(scaleSplitInput(input, 1000, 400)).toEqual(input)
  })
})

describe('emiLabel', () => {
  it('names the instalment, or the pay-off', () => {
    expect(emiLabel({ emi: { total: 1, months: 12, n: 3 } })).toBe('EMI 3 of 12')
    expect(emiLabel({ emi: { total: 1, months: 12, n: 3, payoff: true } })).toBe('EMI paid off')
    expect(emiLabel({})).toBeUndefined()
  })
})

describe('emiCatchUpBlocked', () => {
  const members = { a: { name: 'A', uid: 'u1', color: '' }, b: { name: 'B', uid: 'u2', color: '' } }
  it('blocks after a pay-off', () => {
    expect(emiCatchUpBlocked(tpl, [tpl, copy(2, { id: 'e1_payoff', emi: { total: 6000000, months: 12, n: 2, payoff: true } })], members)).toBe(true)
  })
  it('blocks once nothing is left', () => {
    const full = { ...tpl, emi: { total: 1000000, months: 12, n: 1 } }
    expect(emiCatchUpBlocked(full, [full, copy(2, { emi: { total: 1000000, months: 12, n: 2 } })], members)).toBe(true)
  })
  it('blocks while the template waits for approval, and lets it run once approved', () => {
    const pending = { ...tpl, requiresApproval: true }
    expect(emiCatchUpBlocked(pending, [pending], members)).toBe(true)
    const approved = { ...pending, approvals: { u2: true as const } }
    expect(emiCatchUpBlocked(approved, [approved], members)).toBe(false)
  })
  it('blocks while the plan is flagged', () => {
    const flagged: Expense = { ...tpl, dispute: { u2: { byUid: 'u2', memberId: 'b', reason: 'Wrong total', at: 1 } } }
    expect(emiCatchUpBlocked(flagged, [flagged], members)).toBe(true)
  })
  it('blocks an approval-needing template while the members are unknown', () => {
    const approved = { ...tpl, requiresApproval: true, approvals: { u2: true as const } }
    expect(emiCatchUpBlocked(approved, [approved])).toBe(true)
    expect(emiCatchUpBlocked(tpl, [tpl])).toBe(false)
  })
})
