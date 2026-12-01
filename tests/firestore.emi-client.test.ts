/**
 * The app's own EMI writes pass the rules: every instalment catch-up adds (src/lib/recurrence.ts
 * planCatchUp), written as one batch with the template's schedule moving on, the way the repo does.
 */
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'
import { assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing'
import { deleteField, doc, setDoc, writeBatch } from 'firebase/firestore'
import type { Expense } from '../src/types'
import { emiInstalment, emiUntil } from '../src/lib/emi'
import { firstNextDate, planCatchUp } from '../src/lib/recurrence'
import { prepareOccurrence } from '../src/lib/trust'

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
