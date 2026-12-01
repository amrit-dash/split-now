import { describe, expect, it } from 'vitest'
import type { Expense, Recurrence } from '@/types'
import {
  catchUpOrder,
  daysInMonth,
  dueOccurrences,
  emiCapToLeft,
  firstNextDate,
  makeOccurrence,
  MAX_CATCH_UP,
  nextAfter,
  nthOccurrence,
  occurrenceId,
  planCatchUp,
} from './recurrence'
import { computeSplits } from './splits'

const tpl = (date: string, recurrence?: Recurrence) => ({ date, recurrence })

describe('daysInMonth', () => {
  it('knows month lengths and leap years', () => {
    expect(daysInMonth(2026, 1)).toBe(31)
    expect(daysInMonth(2026, 2)).toBe(28)
    expect(daysInMonth(2028, 2)).toBe(29)
    expect(daysInMonth(2100, 2)).toBe(28) // not a leap year
    expect(daysInMonth(2000, 2)).toBe(29) // divisible by 400
    expect(daysInMonth(2026, 4)).toBe(30)
    expect(daysInMonth(2026, 12)).toBe(31)
  })
})

describe('nthOccurrence', () => {
  it('weekly and fortnightly add days, crossing months and years', () => {
    expect(nthOccurrence('2026-12-28', 'weekly', 1)).toBe('2027-01-04')
    expect(nthOccurrence('2026-02-20', 'fortnightly', 1)).toBe('2026-03-06')
    expect(nthOccurrence('2028-02-22', 'weekly', 1)).toBe('2028-02-29')
    expect(nthOccurrence('2026-01-01', 'weekly', 0)).toBe('2026-01-01')
  })

  it('monthly clamps to the last day of short months without drifting', () => {
    const a = '2026-01-31'
    expect([1, 2, 3, 4, 5].map((n) => nthOccurrence(a, 'monthly', n))).toEqual(['2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31', '2026-06-30'])
  })

  it('monthly uses Feb 29 in leap years', () => {
    expect(nthOccurrence('2028-01-31', 'monthly', 1)).toBe('2028-02-29')
    expect(nthOccurrence('2028-01-30', 'monthly', 1)).toBe('2028-02-29')
    expect(nthOccurrence('2028-01-29', 'monthly', 1)).toBe('2028-02-29')
    expect(nthOccurrence('2028-01-28', 'monthly', 1)).toBe('2028-02-28')
  })

  it('monthly rolls over the year', () => {
    expect(nthOccurrence('2026-11-15', 'monthly', 2)).toBe('2027-01-15')
    expect(nthOccurrence('2026-12-31', 'monthly', 2)).toBe('2027-02-28')
    expect(nthOccurrence('2026-12-31', 'monthly', 14)).toBe('2028-02-29')
  })

  it('yearly clamps Feb 29 to Feb 28 and returns to Feb 29 on leap years', () => {
    expect(nthOccurrence('2028-02-29', 'yearly', 1)).toBe('2029-02-28')
    expect(nthOccurrence('2028-02-29', 'yearly', 4)).toBe('2032-02-29')
    expect(nthOccurrence('2026-07-04', 'yearly', 3)).toBe('2029-07-04')
  })

  it('firstNextDate is the occurrence after the anchor', () => {
    expect(firstNextDate('2026-01-31', 'monthly')).toBe('2026-02-28')
    expect(firstNextDate('2026-10-07', 'weekly')).toBe('2026-10-14')
  })
})

describe('nextAfter', () => {
  it('skips past occurrences up to and including the cutoff', () => {
    expect(nextAfter('2026-01-31', 'monthly', '2026-10-07')).toBe('2026-10-31')
    expect(nextAfter('2026-01-31', 'monthly', '2026-10-31')).toBe('2026-11-30')
    expect(nextAfter('2026-10-01', 'weekly', '2026-10-07')).toBe('2026-10-08')
  })
  it('never returns the anchor itself, even when the anchor is in the future', () => {
    expect(nextAfter('2026-12-25', 'yearly', '2026-10-07')).toBe('2027-12-25')
  })
})

describe('dueOccurrences', () => {
  it('returns nothing for non-recurring expenses', () => {
    expect(dueOccurrences(tpl('2026-01-01'), '2026-12-31')).toEqual({ dates: [], recurrence: undefined, changed: false })
  })

  it('returns nothing when the next date is in the future', () => {
    const r: Recurrence = { freq: 'monthly', nextDate: '2026-11-07' }
    expect(dueOccurrences(tpl('2026-10-07', r), '2026-10-31')).toEqual({ dates: [], recurrence: r, changed: false })
  })

  it('includes an occurrence due exactly today', () => {
    const r = dueOccurrences(tpl('2026-10-07', { freq: 'weekly', nextDate: '2026-10-14' }), '2026-10-14')
    expect(r.dates).toEqual(['2026-10-14'])
    expect(r.recurrence).toEqual({ freq: 'weekly', nextDate: '2026-10-21' })
    expect(r.changed).toBe(true)
  })

  it('catches up every missed weekly occurrence', () => {
    const r = dueOccurrences(tpl('2026-09-01', { freq: 'weekly', nextDate: '2026-09-08' }), '2026-10-07')
    expect(r.dates).toEqual(['2026-09-08', '2026-09-15', '2026-09-22', '2026-09-29', '2026-10-06'])
    expect(r.recurrence?.nextDate).toBe('2026-10-13')
  })

  it('catches up fortnightly', () => {
    const r = dueOccurrences(tpl('2026-08-01', { freq: 'fortnightly', nextDate: '2026-08-15' }), '2026-09-12')
    expect(r.dates).toEqual(['2026-08-15', '2026-08-29', '2026-09-12'])
    expect(r.recurrence?.nextDate).toBe('2026-09-26')
  })

  it('catches up monthly from the 31st with clamping', () => {
    const r = dueOccurrences(tpl('2026-01-31', { freq: 'monthly', nextDate: '2026-02-28' }), '2026-05-01')
    expect(r.dates).toEqual(['2026-02-28', '2026-03-31', '2026-04-30'])
    expect(r.recurrence?.nextDate).toBe('2026-05-31')
  })

  it('resumes mid-series without drifting from the anchor day', () => {
    // nextDate already advanced past a clamped February.
    const r = dueOccurrences(tpl('2026-01-31', { freq: 'monthly', nextDate: '2026-03-31' }), '2026-04-30')
    expect(r.dates).toEqual(['2026-03-31', '2026-04-30'])
    expect(r.recurrence?.nextDate).toBe('2026-05-31')
  })

  it('snaps a hand-edited nextDate to the next real occurrence', () => {
    const r = dueOccurrences(tpl('2026-01-10', { freq: 'monthly', nextDate: '2026-03-01' }), '2026-04-15')
    expect(r.dates).toEqual(['2026-03-10', '2026-04-10'])
  })

  it('catches up yearly across a leap day', () => {
    const r = dueOccurrences(tpl('2028-02-29', { freq: 'yearly', nextDate: '2029-02-28' }), '2032-03-01')
    expect(r.dates).toEqual(['2029-02-28', '2030-02-28', '2031-02-28', '2032-02-29'])
    expect(r.recurrence?.nextDate).toBe('2033-02-28')
  })

  it('stops at until (inclusive) and ends the series', () => {
    const r = dueOccurrences(tpl('2026-01-15', { freq: 'monthly', nextDate: '2026-02-15', until: '2026-04-15' }), '2026-10-07')
    expect(r.dates).toEqual(['2026-02-15', '2026-03-15', '2026-04-15'])
    expect(r.recurrence).toBeUndefined()
    expect(r.changed).toBe(true)
  })

  it('keeps the series alive while the next date is still before until', () => {
    const r = dueOccurrences(tpl('2026-01-15', { freq: 'monthly', nextDate: '2026-02-15', until: '2026-12-31' }), '2026-03-20')
    expect(r.dates).toEqual(['2026-02-15', '2026-03-15'])
    expect(r.recurrence).toEqual({ freq: 'monthly', nextDate: '2026-04-15', until: '2026-12-31' })
  })

  it('ends a series whose until is before the next date even with nothing due', () => {
    const r = dueOccurrences(tpl('2026-01-15', { freq: 'monthly', nextDate: '2026-02-15', until: '2026-02-01' }), '2026-01-20')
    expect(r.dates).toEqual([])
    expect(r.recurrence).toBeUndefined()
    expect(r.changed).toBe(true)
  })

  it('does not end a series early just because until is in the future', () => {
    const r = dueOccurrences(tpl('2026-10-01', { freq: 'weekly', nextDate: '2026-10-08', until: '2027-01-01' }), '2026-10-07')
    expect(r).toEqual({ dates: [], recurrence: { freq: 'weekly', nextDate: '2026-10-08', until: '2027-01-01' }, changed: false })
  })

  it('caps a very long catch-up and resumes on the next call', () => {
    const first = dueOccurrences(tpl('2000-01-01', { freq: 'weekly', nextDate: '2000-01-08' }), '2026-10-07')
    expect(first.dates).toHaveLength(MAX_CATCH_UP)
    const second = dueOccurrences(tpl('2000-01-01', first.recurrence), '2026-10-07')
    expect(second.dates[0]).toBe(first.recurrence!.nextDate)
    expect(second.dates[0] > first.dates.at(-1)!).toBe(true)
  })

  it('is idempotent: catching up twice yields nothing new', () => {
    const t = tpl('2026-08-31', { freq: 'monthly', nextDate: '2026-09-30' })
    const a = dueOccurrences(t, '2026-10-07')
    expect(a.dates).toEqual(['2026-09-30'])
    const b = dueOccurrences({ ...t, recurrence: a.recurrence }, '2026-10-07')
    expect(b).toEqual({ dates: [], recurrence: a.recurrence, changed: false })
  })

  it('is deterministic for two clients starting from the same state', () => {
    const t = tpl('2026-06-30', { freq: 'monthly', nextDate: '2026-07-30' })
    expect(dueOccurrences(t, '2026-10-07')).toEqual(dueOccurrences(t, '2026-10-07'))
  })
})

describe('occurrences', () => {
  const template: Expense = {
    id: 'e_rent',
    groupId: 'g1',
    description: 'Rent',
    amount: 120000,
    category: 'rent',
    date: '2026-01-31',
    paidBy: { a: 120000 },
    splits: { a: 60000, b: 60000 },
    splitType: 'equal',
    splitInput: { selected: ['a', 'b'] },
    receiptUrl: 'https://example.com/r.jpg',
    photos: [{ path: 'receipts/g/a.jpg', at: 1 }],
    receiptPath: 'receipts/g1/e_rent-abc.jpg',
    createdBy: 'u1',
    createdAt: 1,
    updatedAt: 1,
    recurrence: { freq: 'monthly', nextDate: '2026-02-28' },
  }

  it('uses deterministic ids', () => {
    expect(occurrenceId('e_rent', '2026-02-28')).toBe('e_rent_2026-02-28')
  })

  it('copies the split but not the recurrence or receipt', () => {
    const o = makeOccurrence(template, '2026-02-28', 99)
    expect(o.id).toBe('e_rent_2026-02-28')
    expect(o.date).toBe('2026-02-28')
    expect(o.recurringFrom).toBe('e_rent')
    expect(o.recurrence).toBeUndefined()
    expect(o.receiptUrl).toBeUndefined()
    expect(o.photos).toBeUndefined()
    expect(o).not.toHaveProperty('receiptPath')
    expect(o.splits).toEqual(template.splits)
    expect(o.createdAt).toBe(99)
  })

  it('planCatchUp returns occurrences and the advanced template', () => {
    const plan = planCatchUp(template, '2026-04-01', 5)!
    expect(plan.occurrences.map((o) => o.id)).toEqual(['e_rent_2026-02-28', 'e_rent_2026-03-31'])
    expect(plan.template.recurrence).toEqual({ freq: 'monthly', nextDate: '2026-04-30' })
    expect(planCatchUp(plan.template, '2026-04-01')).toBeNull()
  })

  it('planCatchUp returns null for a plain expense', () => {
    expect(planCatchUp({ ...template, recurrence: undefined }, '2026-12-01')).toBeNull()
  })
})

describe('EMI catch-up', () => {
  const emiTpl: Expense = {
    id: 'e_phone',
    groupId: 'g1',
    description: 'iPhone 17',
    amount: 334,
    category: 'shopping',
    date: '2027-01-05',
    paidBy: { a: 334 },
    // The form splits the total (600 / 400) and scales that to instalment 1.
    splits: { a: 200, b: 134 },
    splitType: 'exact',
    // The template's split input is in total units (the form edits the plan).
    splitInput: { exact: { a: 600, b: 400 } },
    createdBy: 'u1',
    createdAt: 1,
    updatedAt: 1,
    recurrence: { freq: 'monthly', nextDate: '2027-02-05', until: '2027-03-05' },
    emi: { total: 1000, months: 3, n: 1 },
  }
  const sum = (r: Record<string, number>) => Object.values(r).reduce((s, v) => s + v, 0)

  it('adds the remaining instalments with their own amounts and ends the plan', () => {
    const plan = planCatchUp(emiTpl, '2027-06-01', 5)!
    expect(plan.occurrences.map((o) => o.emi?.n)).toEqual([2, 3])
    expect(plan.occurrences.map((o) => o.amount)).toEqual([333, 333])
    for (const o of plan.occurrences) {
      expect(sum(o.splits)).toBe(o.amount)
      expect(sum(o.paidBy)).toBe(o.amount)
      expect(sum(o.splitInput.exact!)).toBe(o.amount)
      expect(o.emi).toEqual({ total: 1000, months: 3, n: o.emi!.n })
    }
    expect(plan.template.recurrence).toBeUndefined()
    expect(334 + sum(Object.fromEntries(plan.occurrences.map((o) => [o.id, o.amount])))).toBe(1000)
  })

  it('a copy’s shares are what its own split details give, so saving it unchanged moves no money', () => {
    for (const o of planCatchUp(emiTpl, '2027-06-01')!.occurrences) expect(o.splits).toEqual(o.splitInput.exact)
    const items: Expense = {
      ...emiTpl,
      splits: { a: 251, b: 83 },
      splitType: 'itemized',
      splitInput: {
        items: [
          { name: 'Phone', amount: 701, members: ['a'] },
          { name: 'Case', amount: 299, members: ['a', 'b'] },
        ],
      },
    }
    for (const o of planCatchUp(items, '2027-06-01')!.occurrences) {
      expect(o.splitInput.items!.reduce((s, it) => s + it.amount, 0)).toBe(o.amount)
      expect(o.splits).toEqual(computeSplits(o.amount, 'itemized', o.splitInput, ['a', 'b']))
    }
  })

  it('numbers a copy by its date, not by how many copies exist', () => {
    expect(makeOccurrence(emiTpl, '2027-03-05').emi?.n).toBe(3)
  })

  it('a plan back-dated 14 months with 12 instalments adds exactly 11', () => {
    const t: Expense = {
      ...emiTpl,
      amount: 100001,
      date: '2025-10-05',
      paidBy: { a: 100001 },
      splits: { a: 50001, b: 50000 },
      splitType: 'equal',
      splitInput: { selected: ['a', 'b'] },
      recurrence: { freq: 'monthly', nextDate: '2025-11-05', until: '2026-09-05' },
      emi: { total: 1200005, months: 12, n: 1 },
    }
    const plan = planCatchUp(t, '2026-12-05')!
    expect(plan.occurrences).toHaveLength(11)
    expect(plan.occurrences.map((o) => o.emi?.n)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
    expect(t.amount + plan.occurrences.reduce((s, o) => s + o.amount, 0)).toBe(1200005)
    expect(plan.template.recurrence).toBeUndefined()
  })
  it('gives a copy’s odd paisa by the group’s member order, as the form does, not by stored key order', () => {
    // Stored with b's key first; 333 split equally between a and b leaves one paisa over.
    const t: Expense = { ...emiTpl, splits: { b: 167, a: 167 }, splitType: 'equal', splitInput: { selected: ['b', 'a'] } }
    // The form orders people by name: here b ("Anil") before a ("Zoya").
    expect(makeOccurrence(t, '2027-02-05', 1, ['b', 'a']).splits).toEqual(computeSplits(333, 'equal', { selected: ['b', 'a'] }, ['b', 'a']))
    expect(makeOccurrence(t, '2027-02-05', 1, ['b', 'a']).splits).toEqual({ b: 167, a: 166 })
    expect(makeOccurrence(t, '2027-02-05', 1, ['a', 'b']).splits).toEqual({ a: 167, b: 166 })
    // Members unknown: by id, whatever order the keys were stored in.
    expect(makeOccurrence(t, '2027-02-05', 1).splits).toEqual({ a: 167, b: 166 })
    // Someone the order doesn't list (left the group) comes after everyone it does.
    expect(makeOccurrence(t, '2027-02-05', 1, ['b']).splits).toEqual({ b: 167, a: 166 })
  })

  it('caps catch-up at what’s left when an instalment was edited up, and adds nothing past it', () => {
    const t: Expense = { ...emiTpl, recurrence: { freq: 'monthly', nextDate: '2027-03-05', until: '2027-03-05' } }
    // Instalment 2 was edited up from 333 to 600: only 66 of the 1,000 is left for instalment 3.
    const two = { ...makeOccurrence(emiTpl, '2027-02-05'), amount: 600, paidBy: { a: 600 }, splits: { a: 360, b: 240 } }
    const plan = planCatchUp(t, '2027-06-01', 5, { all: [t, two] })!
    expect(plan.occurrences).toHaveLength(1)
    const last = plan.occurrences[0]
    expect(last.amount).toBe(66)
    expect(last.emi).toEqual({ total: 1000, months: 3, n: 3 })
    expect(sum(last.splits)).toBe(66)
    expect(sum(last.paidBy)).toBe(66)
    expect(last.splits).toEqual(last.splitInput.exact)
    // Edited up past the total: nothing more is added.
    expect(planCatchUp(t, '2027-06-01', 5, { all: [t, { ...two, amount: 700 }] })!.occurrences).toEqual([])
    // Without the group's expenses, nothing is capped (as before).
    expect(planCatchUp(t, '2027-06-01', 5)!.occurrences[0].amount).toBe(333)
  })

  it('a copy doesn’t carry the plan’s payers in total units: its own paidBy says who paid it', () => {
    const t: Expense = { ...emiTpl, paidBy: { a: 200, b: 134 }, splitInput: { exact: { a: 600, b: 400 }, payers: { a: 600, b: 400 } } }
    const o = makeOccurrence(t, '2027-02-05')
    expect(o.splitInput).toEqual({ exact: { a: 200, b: 133 } })
    expect(sum(o.paidBy)).toBe(o.amount)
  })

  it('catch-up orders people by name, except in a private group locked on this phone (names scrambled there)', () => {
    const members = { a: { name: 'Zoya', color: '#000' }, b: { name: 'Anil', color: '#111' } }
    expect(catchUpOrder({ members }, emiTpl, false)).toEqual(['b', 'a'])
    expect(catchUpOrder({ members, vault: true as const }, emiTpl, true)).toEqual(['b', 'a'])
    // Locked: no order, so the odd paisa goes by member id, the same on every phone.
    expect(catchUpOrder({ members, vault: true as const }, emiTpl, false)).toBeUndefined()
    expect(makeOccurrence(emiTpl, '2027-02-05', 1, catchUpOrder({ members, vault: true as const }, emiTpl, false)).splits).toEqual({ a: 200, b: 133 })
    expect(catchUpOrder(undefined, emiTpl, true)).toBeUndefined()
  })

  it('emiCapToLeft doesn’t count a copy another phone already added twice', () => {
    const copies = planCatchUp(emiTpl, '2027-06-01', 5)!.occurrences
    // Both copies already in the list (another phone wrote them): rewriting them changes nothing.
    expect(emiCapToLeft(emiTpl, copies, [emiTpl, ...copies]).map((c) => c.amount)).toEqual([333, 333])
  })
})
