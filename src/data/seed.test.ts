import { describe, expect, it } from 'vitest'
import { seedDemo } from './seed'
import { settleMethods } from '@/lib/payments'
import { todayISO } from '@/lib/id'
import { planCatchUp } from '@/lib/recurrence'

describe('demo seed', () => {
  const s = seedDemo(null, { uid: 'me', displayName: 'You' })
  const expenses = Object.values(s.expenses)

  it('is an Indian friend group in INR', () => {
    expect(Object.values(s.groups).map((g) => [g.name, g.currency])).toEqual([
      ['Goa Trip', 'INR'],
      ['Indiranagar Flat', 'INR'],
      ['Coldplay Night', 'INR'],
    ])
  })

  it('Rohan is Pro and Ananya Dev, so both badges show in the demo; nobody else has one', () => {
    const marks = Object.values(s.groups).flatMap((g) =>
      Object.values(g.members)
        .filter((m) => m.pro === true || m.dev === true)
        .map((m) => [m.name, m.pro === true ? 'pro' : 'dev']),
    )
    expect(marks).toEqual([
      ['Rohan', 'pro'],
      ['Ananya', 'dev'],
    ])
  })

  it('every expense balances to the paisa', () => {
    for (const e of expenses) {
      expect(Object.values(e.splits).reduce((a, b) => a + b, 0)).toBe(e.amount)
      expect(Object.values(e.paidBy).reduce((a, b) => a + b, 0)).toBe(e.amount)
    }
  })

  it('keeps the feature coverage: split types, recurring, foreign currency, settlement, capture, activity', () => {
    expect(new Set(expenses.map((e) => e.splitType))).toEqual(new Set(['equal', 'shares', 'exact', 'percent']))
    expect(expenses.filter((e) => e.recurrence && !e.emi)).toHaveLength(1)
    const fx = expenses.find((e) => e.original)!
    expect(fx.original).toMatchObject({ currency: 'USD', amount: 7200 })
    expect(fx.amount).toBe(605664)
    const [st] = Object.values(s.settlements)
    expect(settleMethods('INR')).toContain(st.method)
    const goa = s.groups.g_goa
    const cap = s.captures.c_demo
    expect(cap.currency).toBe('INR')
    expect(cap.date >= goa.startDate! && cap.date <= goa.endDate!).toBe(true)
    // Dates are local calendar days (the same "today" the app uses everywhere).
    expect(expenses.every((e) => e.date <= todayISO())).toBe(true)
    expect(Object.values(s.activity).every((a) => a.summary.includes('₹'))).toBe(true)
    expect(s.activity.a_e_g_goa_8.summary).toMatch(/US\$72\.00|\$72\.00/)
  })

  it('has a phone on a 12-month EMI started three months ago, so opening the flat adds instalments 2 to 4', () => {
    const phone = expenses.find((e) => e.emi)!
    expect(phone).toMatchObject({ groupId: 'g_flat', description: 'Phone', amount: 500000, emi: { total: 6000000, months: 12, n: 1 } })
    const plan = planCatchUp(phone, todayISO())!
    expect(plan.occurrences.map((o) => o.emi?.n)).toEqual([2, 3, 4])
    // On the 29th–31st the start clamps to a shorter month, so the 4th can fall a day or two before today.
    expect(plan.occurrences.at(-1)!.date <= todayISO()).toBe(true)
    expect(plan.template.recurrence).toBeDefined()
  })
})
