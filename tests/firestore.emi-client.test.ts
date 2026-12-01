/**
 * The app's own EMI writes pass the rules: every instalment catch-up adds (src/lib/recurrence.ts
 * planCatchUp), written as one batch with the template's schedule moving on, and Pay off the rest
 * now (src/lib/emi.ts planPayOff), written the way firebaseRepo.payOffEmi does.
 *
 * Standing note: an EMI template's edit runs close to Firestore's 1000-expression limit per
 * request. Rerun this file after any change to firestore.rules, not only to the EMI block.
 */
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing'
import { deleteField, doc, setDoc, writeBatch } from 'firebase/firestore'
import type { Expense } from '../src/types'
import { EMI_PAYOFF_MISMATCH, emiInstalment, emiUntil, payOffDraft, payOffFits, payOffRefusal, planPayOff } from '../src/lib/emi'
import { firstNextDate, planCatchUp } from '../src/lib/recurrence'
import { prepareOccurrence, preparePayOff } from '../src/lib/trust'

let env: RulesTestEnvironment

const group = {
  id: 'g1',
  name: 'Flat',
  emoji: '🏠',
  type: 'home',
  currency: 'AUD',
  simplify: true,
  requireApproval: true,
  memberUids: ['alice', 'bob'],
  members: { alice: { name: 'Alice', uid: 'alice', color: '#000' }, bob: { name: 'Bob', uid: 'bob', color: '#111' } },
  inviteCode: 'ABCD2345',
  createdBy: 'alice',
  createdAt: 1,
  updatedAt: 1,
}

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-splitit-emi',
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
  })
})
afterAll(() => env.cleanup())
beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'groups/g1'), group))
})

/** A template the way the form saves one: instalment 1 of the total, repeating monthly until the last instalment. */
function template(start: string, total: number, months: number): Expense {
  const amount = emiInstalment(total, months, 1)
  const half = Math.floor(amount / 2)
  return {
    id: 'e1',
    groupId: 'g1',
    description: 'Phone',
    amount,
    category: 'other',
    date: start,
    paidBy: { alice: amount },
    splits: { alice: amount - half, bob: half },
    splitType: 'equal',
    splitInput: { selected: ['alice', 'bob'] },
    createdBy: 'alice',
    createdAt: 1,
    updatedAt: 1,
    recurrence: { freq: 'monthly', nextDate: firstNextDate(start, 'monthly'), until: emiUntil(start, months) },
    emi: { total, months, n: 1 },
    requiresApproval: true,
    approvals: { bob: true },
  } as Expense
}

const plain = (e: Expense) => JSON.parse(JSON.stringify(e)) as Record<string, unknown>

describe('EMI catch-up from the app', () => {
  const plans: [string, string, number, number][] = [
    ['a 31st start, back-dated across a leap February', '2027-12-31', 100001, 7],
    ['a mid-month start, back-dated over a year boundary', '2026-06-15', 60000, 12],
    ['the longest plan, all at once', '2026-01-29', 999999, 60],
    ['the shortest plan', '2026-11-30', 5, 2],
  ]
  for (const [name, start, total, months] of plans) {
    it(name, async () => {
      const tpl = template(start, total, months)
      const { id: _id, ...stored } = plain(tpl)
      await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'groups/g1/expenses/e1'), stored))
      const plan = planCatchUp(tpl, '2035-12-31')
      if (!plan) throw new Error('nothing due')
      if (plan.occurrences.length !== months - 1) throw new Error(`${plan.occurrences.length} copies for ${months} months`)
      // bob's phone catches up (isOccurrence) in one batch, exactly as firebaseRepo's catch-up writes it
      const fs = env.authenticatedContext('bob').firestore()
      const batch = writeBatch(fs)
      for (const o of plan.occurrences) {
        const { id, ...data } = plain(prepareOccurrence(o, group))
        batch.set(doc(fs, `groups/g1/expenses/${id}`), data)
      }
      batch.update(doc(fs, 'groups/g1/expenses/e1'), { recurrence: plan.template.recurrence ? plain(plan.template).recurrence : deleteField() })
      batch.update(doc(fs, 'groups/g1'), { updatedAt: Date.now() })
      await assertSucceeds(batch.commit())
    })
  }
})

describe('EMI catch-up capped at what is left', () => {
  it('accepts a smaller last instalment after an earlier one was edited up', async () => {
    const tpl = template('2026-06-15', 60000, 12)
    // Instalments 2 to 11 (Jul to Apr) are in, instalment 2 edited up from 5,000 to 7,000.
    const first = planCatchUp(tpl, '2027-04-20')
    if (first?.occurrences.length !== 10) throw new Error('instalments 2 to 11 not planned')
    const copies = first.occurrences
      .map((o) => prepareOccurrence(o, group))
      .map((c, i) => (i === 0 ? { ...c, amount: 7000, paidBy: { alice: 7000 }, splits: { alice: 3500, bob: 3500 } } : c))
    await env.withSecurityRulesDisabled(async (ctx) => {
      const fs = ctx.firestore()
      for (const e of [first.template, ...copies]) {
        const { id, ...data } = plain(e)
        await setDoc(doc(fs, `groups/g1/expenses/${id}`), data)
      }
    })
    const plan = planCatchUp(first.template, '2027-05-20', 5, { all: [first.template, ...copies] })
    if (plan?.occurrences.length !== 1) throw new Error('instalment 12 not planned')
    const last = plan.occurrences[0]
    if (last.id !== 'e1_2027-05-15' || last.amount !== 3000 || last.emi?.n !== 12) throw new Error(`instalment 12 is ${last.id} ${last.amount}`)
    const fs = env.authenticatedContext('bob').firestore()
    const batch = writeBatch(fs)
    const { id, ...data } = plain(prepareOccurrence(last, group))
    batch.set(doc(fs, `groups/g1/expenses/${id}`), data)
    batch.update(doc(fs, 'groups/g1/expenses/e1'), { recurrence: plan.template.recurrence ? plain(plan.template).recurrence : deleteField() })
    batch.update(doc(fs, 'groups/g1'), { updatedAt: Date.now() })
    await assertSucceeds(batch.commit())
  })
})

describe('EMI pay-off from the app', () => {
  /**
   * A plan started 15 Jun with instalments 2 to 4 added (Jul to Sep), stored as the app leaves them.
   * `edit` changes the stored instalments first (an instalment edited down).
   */
  async function stored(edit: (copies: Expense[]) => Expense[] = (c) => c) {
    const tpl = template('2026-06-15', 60000, 12)
    const caught = planCatchUp(tpl, '2026-09-20')
    if (!caught) throw new Error('nothing due')
    const copies = edit(caught.occurrences.map((o) => prepareOccurrence(o, group)))
    const now = caught.template
    await env.withSecurityRulesDisabled(async (ctx) => {
      const fs = ctx.firestore()
      for (const e of [now, ...copies]) {
        const { id, ...data } = plain(e)
        await setDoc(doc(fs, `groups/g1/expenses/${id}`), data)
      }
    })
    return { tpl: now, all: [now, ...copies] }
  }

  /** bob taps Pay off the rest now on 15 Oct, when instalment 5 is due and not yet added. */
  function payOffBatch(tpl: Expense, all: Expense[], build = planPayOff) {
    const plan = build(tpl, all, '2026-10-15', 5)
    if (!plan) throw new Error('nothing to pay off')
    const fs = env.authenticatedContext('bob').firestore()
    const batch = writeBatch(fs)
    for (const o of plan.occurrences) {
      const { id, ...data } = plain(prepareOccurrence(o, group))
      batch.set(doc(fs, `groups/g1/expenses/${id}`), data)
    }
    const payoff = preparePayOff(plan.payoff, 'bob')
    const { id, ...data } = plain(payoff)
    batch.set(doc(fs, `groups/g1/expenses/${id}`), data)
    batch.update(doc(fs, 'groups/g1/expenses/e1'), { recurrence: deleteField(), updatedAt: 6, updatedBy: 'bob' })
    batch.update(doc(fs, 'groups/g1'), { updatedAt: 6 })
    return { batch, plan, payoff }
  }

  it('writes the due instalment, the pay-off and the end of the schedule in one batch', async () => {
    const { tpl, all } = await stored()
    const { batch, plan, payoff } = payOffBatch(tpl, all)
    if (plan.occurrences.map((o) => o.id).join() !== 'e1_2026-10-15') throw new Error('instalment 5 not planned')
    if (payoff.amount !== 35000 || payoff.emi?.n !== 6) throw new Error(`pay-off ${payoff.amount} n ${payoff.emi?.n}`)
    if (!payOffFits(payoff, tpl)) throw new Error('payOffFits disagrees')
    await assertSucceeds(batch.commit())
  })

  it('is refused, as payOffFits says, after an instalment was edited down', async () => {
    const { tpl, all } = await stored((copies) =>
      copies.map((c, i) => (i === 0 ? { ...c, amount: 1000, paidBy: { alice: 1000 }, splits: { alice: 500, bob: 500 } } : c)),
    )
    // The app never builds it (planPayOff is null, the repos refuse it with EMI_PAYOFF_MISMATCH);
    // written anyway, unchecked, the rules refuse it too.
    if (planPayOff(tpl, all, '2026-10-15', 5)) throw new Error('planPayOff should refuse it')
    const { batch, payoff } = payOffBatch(tpl, all, payOffDraft)
    if (payOffFits(payoff, tpl)) throw new Error('payOffFits disagrees')
    if (payOffRefusal(tpl, payoff) !== EMI_PAYOFF_MISMATCH) throw new Error('payOffRefusal disagrees')
    await assertFails(batch.commit())
  })
})
