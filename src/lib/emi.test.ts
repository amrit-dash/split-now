import { describe, expect, it } from 'vitest'
import type { Expense } from '@/types'
import {
  approvalRowTitle,
  approveLabel,
  EMI_ENDED,
  EMI_PAYOFF_MISMATCH,
  EMI_RESTORE_CHANGED,
  EMI_RESTORE_OVER,
  EMI_RESTORE_PAID_OFF,
  emiApprovalLine,
  emiCanRestart,
  emiCard,
  emiCatchUpBlocked,
  emiChip,
  emiInstalment,
  emiInstalments,
  emiLabel,
  emiProgress,
  emiRestoreRefusal,
  emiUntil,
  shareText,
  payOffDraft,
  payOffFits,
  payOffRefusal,
  planPayOff,
  scaleSplitInput,
} from './emi'
import { nthOccurrence } from './recurrence'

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

describe('planPayOff', () => {
  // Instalments 2 and 3 added (dated 5 Feb and 5 Mar); the schedule points at 5 Apr.
  const running: Expense = { ...tpl, receiptUrl: 'https://x/r.jpg', receiptPath: 'receipts/g1/r.jpg', recurrence: { freq: 'monthly', nextDate: '2027-04-05' } }
  const added = [running, copy(2, { id: 'e1_2027-02-05', date: '2027-02-05' }), copy(3, { id: 'e1_2027-03-05', date: '2027-03-05' })]

  it('adds what is left today as the last instalment and ends the plan', () => {
    const plan = planPayOff(running, added, '2027-03-20', 99)
    if (!plan) throw new Error('no plan')
    expect(plan.occurrences).toEqual([])
    const p = plan.payoff
    expect(p).toMatchObject({ id: 'e1_payoff', date: '2027-03-20', amount: 4500000, recurringFrom: 'e1', createdAt: 99, updatedAt: 99 })
    expect(p.emi).toEqual({ total: 6000000, months: 12, n: 4, payoff: true })
    expect(Object.values(p.splits).reduce((s, x) => s + x, 0)).toBe(4500000)
    expect(Object.values(p.paidBy).reduce((s, x) => s + x, 0)).toBe(4500000)
    expect(p.recurrence).toBeUndefined()
    expect(p.receiptUrl).toBeUndefined()
    expect(p.receiptPath).toBeUndefined()
    expect(plan.template.recurrence).toBeUndefined()
    expect(plan.template.id).toBe('e1')
  })

  it('adds an instalment that is due first, and counts it before working out what is left', () => {
    const plan = planPayOff(running, added, '2027-04-05', 99)
    if (!plan) throw new Error('no plan')
    expect(plan.occurrences.map((o) => [o.id, o.amount, o.emi?.n])).toEqual([['e1_2027-04-05', 500000, 4]])
    expect(plan.payoff.amount).toBe(4000000)
    expect(plan.payoff.emi).toEqual({ total: 6000000, months: 12, n: 5, payoff: true })
  })

  it('does not write again an instalment that is already there, and counts it once', () => {
    const stale = { ...running, recurrence: { freq: 'monthly' as const, nextDate: '2027-03-05' } }
    const plan = planPayOff(stale, [stale, ...added.slice(1)], '2027-03-20', 99)
    expect(plan?.occurrences).toEqual([])
    expect(plan?.payoff.amount).toBe(4500000)
  })

  it('keeps an itemised split in step with the smaller amount', () => {
    const items: Expense = {
      ...running,
      splitType: 'itemized',
      splitInput: {
        items: [
          { name: 'Phone', amount: 4000000, members: ['a'] },
          { name: 'Case', amount: 2000000, members: ['b'] },
        ],
      },
      splits: { a: 333334, b: 166666 },
    }
    const p = planPayOff(items, [items, ...added.slice(1)], '2027-03-20', 99)?.payoff
    expect(p?.splitInput.items?.reduce((s, i) => s + i.amount, 0)).toBe(4500000)
    expect(p?.splits).toEqual({ a: 3000000, b: 1500000 })
  })

  it('is null when the rules would refuse the pay-off (an instalment was edited down)', () => {
    const down = [running, copy(2, { id: 'e1_2027-02-05', date: '2027-02-05', amount: 100000 }), copy(3, { id: 'e1_2027-03-05', date: '2027-03-05' })]
    // the unchecked draft is what the rules would see, and it doesn't fit
    const draft = payOffDraft(running, down, '2027-03-20', 99)
    expect(draft?.payoff.amount).toBe(4900000)
    expect(draft && payOffFits(draft.payoff, running)).toBe(false)
    expect(planPayOff(running, down, '2027-03-20', 99)).toBeNull()
  })

  it('is null when the last instalment is due today (catch-up adds it, nothing is left)', () => {
    const two: Expense = { ...tpl, emi: { total: 1000000, months: 2, n: 1 }, recurrence: { freq: 'monthly', nextDate: '2027-02-05', until: '2027-02-05' } }
    expect(planPayOff(two, [two], '2027-02-05', 99)).toBeNull()
    expect(planPayOff(two, [two], '2027-02-04', 99)?.payoff.amount).toBe(500000)
  })

  it('is null once paid off, with nothing left, or when the plan no longer repeats', () => {
    const payoff = copy(4, { id: 'e1_payoff', amount: 4500000, emi: { total: 6000000, months: 12, n: 4, payoff: true } })
    expect(planPayOff(running, [...added, payoff], '2027-03-20')).toBeNull()
    const small = { ...running, emi: { total: 1500000, months: 12, n: 1 } }
    expect(planPayOff(small, [small, ...added.slice(1)], '2027-03-20')).toBeNull()
    expect(planPayOff({ ...running, recurrence: undefined }, added, '2027-03-20')).toBeNull()
    expect(planPayOff({ ...running, emi: undefined }, added, '2027-03-20')).toBeNull()
  })
})

describe('payOffRefusal', () => {
  const running: Expense = { ...tpl, recurrence: { freq: 'monthly', nextDate: '2027-04-05' } }
  const payoff = (amount: number) => copy(4, { id: 'e1_payoff', amount, emi: { total: 6000000, months: 12, n: 4, payoff: true } })
  it('says why the repos refuse a pay-off before writing anything', () => {
    expect(payOffRefusal(running, payoff(4500000))).toBeNull()
    expect(payOffRefusal(running, payoff(4500001))).toBe(EMI_PAYOFF_MISMATCH)
    expect(payOffRefusal(undefined, payoff(4500000))).toBe(EMI_ENDED)
    expect(payOffRefusal({ ...running, recurrence: undefined }, payoff(4500000))).toBe(EMI_ENDED)
    expect(payOffRefusal({ ...running, deletedAt: 5 }, payoff(4500000))).toBe(EMI_ENDED)
  })
})

describe('emiApprovalLine', () => {
  it('spells out the whole plan for a template, which is what the OK is for', () => {
    expect(emiApprovalLine({ emi: { total: 6000000, months: 12, n: 1 } }, 'INR')).toBe('EMI · ₹60,000 over 12 months')
  })
  it('is nothing for an instalment or a plain expense', () => {
    expect(emiApprovalLine({ emi: { total: 6000000, months: 12, n: 2 }, recurringFrom: 'e1' }, 'INR')).toBeUndefined()
    expect(emiApprovalLine({}, 'INR')).toBeUndefined()
  })
})

describe('emiCanRestart', () => {
  it('refuses to put a paid-off plan back on its schedule (the Undo after Stop)', () => {
    const tpl = { id: 'e1', emi: { total: 6000000, months: 12, n: 1 } }
    expect(emiCanRestart(tpl, [tpl])).toBe(true)
    expect(emiCanRestart(tpl, [tpl, { id: 'e1_payoff' }])).toBe(false)
    expect(emiCanRestart(tpl, [tpl, { id: 'e2_payoff' }])).toBe(true)
    // an ordinary repeat or an instalment: nothing to check
    expect(emiCanRestart({ id: 'r1' }, [{ id: 'r1_payoff' }])).toBe(true)
  })
})

describe('emiChip', () => {
  it('is the short instalment label for a list row', () => {
    expect(emiChip({ emi: { total: 1, months: 12, n: 3 } })).toBe('EMI 3/12')
    expect(emiChip({ emi: { total: 1, months: 12, n: 4, payoff: true } })).toBe('EMI paid off')
    expect(emiChip({})).toBeUndefined()
  })
})

describe('emiCard', () => {
  const money = (c: number) => `₹${(c / 100).toLocaleString('en-IN')}`
  const date = (iso: string) => iso.slice(5)
  const members = { a: { name: 'A', uid: 'u1', color: '' }, b: { name: 'B', uid: 'u2', color: '' } }
  const running: Expense = { ...tpl, recurrence: { freq: 'monthly', nextDate: '2027-04-05' } }
  const added = [running, copy(2), copy(3)]

  it('shows progress and offers the pay-off on a running plan', () => {
    expect(emiCard(running, added, members, money, date, '2027-03-20')).toEqual({
      state: 'running',
      title: 'EMI · ₹5,000 a month',
      detail: '3 of 12 added · ₹45,000 left · next on 04-05',
      canPayOff: true,
    })
  })

  it('says a stopped plan stopped, with no pay-off', () => {
    const stopped = { ...running, recurrence: undefined }
    expect(emiCard(stopped, [stopped, copy(2), copy(3)], members, money, date)).toEqual({
      state: 'stopped',
      title: 'Stopped · 3 of 12 added',
      canPayOff: false,
    })
  })

  it('says a paid-off plan is paid off, counting the pay-off', () => {
    const ended = { ...running, recurrence: undefined }
    const payoff = copy(4, { id: 'e1_payoff', amount: 4500000, emi: { total: 6000000, months: 12, n: 4, payoff: true } })
    expect(emiCard(ended, [ended, copy(2), copy(3), payoff], members, money, date)).toMatchObject({
      state: 'paidOff',
      title: 'Paid off · 4 of 12',
      canPayOff: false,
    })
  })

  it('says a plan that ran its course is done', () => {
    const ended = { ...running, recurrence: undefined }
    const all = [ended, ...Array.from({ length: 11 }, (_, i) => copy(i + 2))]
    expect(emiCard(ended, all, members, money, date)).toMatchObject({ state: 'done', title: 'Done · 12 of 12', canPayOff: false })
  })

  it('offers no pay-off, and says why, when the instalments no longer add up to the plan', () => {
    const down = [running, copy(2, { id: 'e1_2027-02-05', date: '2027-02-05', amount: 100000 }), copy(3, { id: 'e1_2027-03-05', date: '2027-03-05' })]
    expect(emiCard(running, down, members, money, date, '2027-03-20')).toMatchObject({
      state: 'running',
      canPayOff: false,
      payOffNote: 'The instalments no longer add up to the plan, so it can’t be paid off here',
    })
  })

  it('offers no pay-off when the last instalment is due today (tapping it would do nothing)', () => {
    const two: Expense = { ...tpl, emi: { total: 1000000, months: 2, n: 1 }, recurrence: { freq: 'monthly', nextDate: '2027-02-05', until: '2027-02-05' } }
    const card = emiCard(two, [two], members, money, date, '2027-02-05')
    expect(card.canPayOff).toBe(false)
    expect(card.payOffNote).toBeUndefined()
    expect(emiCard(two, [two], members, money, date, '2027-02-04').canPayOff).toBe(true)
  })

  it('never shows a negative amount left, and offers no pay-off then', () => {
    const big = copy(2, { amount: 6000000 })
    const card = emiCard(running, [running, big], members, money, date)
    expect(card.canPayOff).toBe(false)
  })

  it('hides the pay-off while the plan waits for its OK, is flagged or is in the trash', () => {
    const pending = { ...running, requiresApproval: true }
    expect(emiCard(pending, [pending], members, money, date).canPayOff).toBe(false)
    const flagged: Expense = { ...running, dispute: { u2: { byUid: 'u2', memberId: 'b', reason: 'Wrong', at: 1 } } }
    expect(emiCard(flagged, [flagged], members, money, date).canPayOff).toBe(false)
    const trashed = { ...running, deletedAt: 5 }
    expect(emiCard(trashed, [trashed], members, money, date).canPayOff).toBe(false)
  })
})

describe('payOffFits', () => {
  const payoff = (amount: number, n: number) => copy(n, { id: 'e1_payoff', amount, emi: { total: 6000000, months: 12, n, payoff: true } })
  it('allows what is left after n - 1 instalments of at least the smallest one', () => {
    expect(payOffFits(payoff(4500000, 4), tpl)).toBe(true)
    expect(payOffFits(payoff(4500001, 4), tpl)).toBe(false)
  })
  it('needs the plan it belongs to', () => {
    expect(payOffFits(payoff(100, 4), { ...tpl, emi: { total: 6000000, months: 6, n: 1 } })).toBe(false)
    expect(payOffFits(payoff(100, 1), tpl)).toBe(false)
    expect(payOffFits(payoff(100, 4), { ...tpl, emi: undefined })).toBe(false)
  })
})

describe('emiRestoreRefusal', () => {
  // Instalment n on its own date (the template's day, n - 1 months on), in the trash.
  const trashed = (n: number, extra: Partial<Expense> = {}) =>
    copy(n, { id: `e1_${nthOccurrence(tpl.date, 'monthly', n - 1)}`, date: nthOccurrence(tpl.date, 'monthly', n - 1), deletedAt: 5, deletedBy: 'u1', ...extra })

  it('lets an instalment of an unchanged, running plan come back', () => {
    expect(emiRestoreRefusal(trashed(2), [tpl, trashed(2)])).toBeNull()
  })

  it('refuses an instalment of a plan whose total or months changed since', () => {
    const changed = { ...tpl, emi: { total: 7200000, months: 12, n: 1 } }
    expect(emiRestoreRefusal(trashed(2), [changed, trashed(2)])).toBe(EMI_RESTORE_CHANGED)
    const longer = { ...tpl, emi: { total: 6000000, months: 24, n: 1 } }
    expect(emiRestoreRefusal(trashed(2), [longer])).toBe(EMI_RESTORE_CHANGED)
  })

  it('refuses an instalment once the plan has a pay-off, in the trash or not', () => {
    const payoff = copy(3, { id: 'e1_payoff', emi: { total: 6000000, months: 12, n: 3, payoff: true } })
    expect(emiRestoreRefusal(trashed(2), [tpl, payoff])).toBe(EMI_RESTORE_PAID_OFF)
    expect(emiRestoreRefusal(trashed(2), [tpl, { ...payoff, deletedAt: 9 }])).toBe(EMI_RESTORE_PAID_OFF)
    // The pay-off itself can come back while the plan is unchanged.
    const trashedPayoff: Expense = { ...payoff, deletedAt: 9 }
    expect(emiRestoreRefusal(trashedPayoff, [tpl, payoff])).toBeNull()
  })

  it('refuses an instalment of a plan whose start date moved (catch-up made its own instalment under another id)', () => {
    // Every copy was trashed, which unlocked the plan, and the start moved a month on.
    const moved = { ...tpl, date: '2027-02-05' }
    const fresh2 = copy(2, { id: 'e1_2027-03-05', date: '2027-03-05' })
    expect(emiRestoreRefusal(trashed(2), [moved, fresh2, trashed(2)])).toBe(EMI_RESTORE_CHANGED)
    // On its own date for the plan as it stands, it can come back.
    expect(emiRestoreRefusal(trashed(2), [tpl, trashed(2)])).toBeNull()
  })

  it('refuses a restore that would take the plan past its total', () => {
    // Instalment 2 edited up to 52,000 leaves 3,000 of the 60,000; instalment 3 (5,000) won't fit back.
    const up = copy(2, { id: 'e1_2027-02-05', date: '2027-02-05', amount: 5200000 })
    expect(emiRestoreRefusal(trashed(3), [tpl, up, trashed(3)])).toBe(EMI_RESTORE_OVER)
    // Exactly what's left fits.
    const fits = { ...up, amount: 5000000 }
    expect(emiRestoreRefusal(trashed(3), [tpl, fits, trashed(3)])).toBeNull()
  })

  it('lets anything that isn’t an instalment come back, and an instalment whose plan isn’t here', () => {
    const trashedPlan: Expense = { ...tpl, deletedAt: 5 }
    expect(emiRestoreRefusal(trashedPlan, [tpl])).toBeNull()
    expect(emiRestoreRefusal({ ...copy(2), emi: undefined }, [tpl])).toBeNull()
    expect(emiRestoreRefusal(undefined, [tpl])).toBeNull()
    expect(emiRestoreRefusal(trashed(2), [])).toBeNull()
  })
})

describe('approval labels', () => {
  it('titles an EMI plan by its description only (the plan line carries the money)', () => {
    expect(approvalRowTitle(tpl, 'INR')).toBe('iPhone 17')
    expect(approvalRowTitle(copy(2), 'INR')).toMatch(/^iPhone 17 · .*5,000/)
    expect(approvalRowTitle({ ...tpl, emi: undefined }, 'INR')).toMatch(/^iPhone 17 · .*5,000/)
  })

  it('says my share is monthly on an EMI plan’s Inbox row', () => {
    expect(shareText(tpl, 166667, 'INR')).toMatch(/^.*1,666\.67 a month$/)
    expect(shareText(tpl, 250000, 'INR')).toMatch(/^.*2,500 a month$/)
    expect(shareText(copy(2), 250000, 'INR')).toMatch(/^.*2,500\.00$/)
    expect(shareText({ ...tpl, emi: undefined }, 250000, 'INR')).not.toMatch(/a month/)
  })

  it('names the monthly share on an EMI plan’s Approve button', () => {
    expect(approveLabel(tpl, 166667, 'INR')).toMatch(/^Approve .*1,666\.67 a month$/)
    // An even share drops ".00" like the plan's other lines.
    expect(approveLabel(tpl, 250000, 'INR')).toMatch(/^Approve .*2,500 a month$/)
    expect(approveLabel(copy(2), 250000, 'INR')).toMatch(/^Approve .*2,500\.00 share$/)
    expect(approveLabel({ ...tpl, emi: undefined }, 250000, 'INR')).toMatch(/^Approve .*2,500\.00 share$/)
  })
})
