/**
 * Security-rule tests. Run with: npm run test:rules (starts the Firestore emulator; needs Java 11+).
 */
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing'
import { arrayUnion, collection, deleteDoc, deleteField, doc, getDoc, getDocs, query, setDoc, updateDoc, where, writeBatch } from 'firebase/firestore'

let env: RulesTestEnvironment

const group = {
  id: 'g1',
  name: 'Trip',
  emoji: '🏝️',
  type: 'trip',
  currency: 'AUD',
  simplify: true,
  memberUids: ['alice'],
  members: { alice: { name: 'Alice', uid: 'alice', color: '#000' }, p_bob: { name: 'Bob', color: '#111' } },
  inviteCode: 'ABCD2345',
  createdBy: 'alice',
  createdAt: 1,
  updatedAt: 1,
}

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-splitit',
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
  })
})
afterAll(() => env.cleanup())
beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'groups/g1'), group))
})

const db = (uid?: string) => (uid ? env.authenticatedContext(uid).firestore() : env.unauthenticatedContext().firestore())

describe('groups', () => {
  it('members can read, others cannot', async () => {
    await assertSucceeds(getDoc(doc(db('alice'), 'groups/g1')))
    await assertFails(getDoc(doc(db('mallory'), 'groups/g1')))
    await assertFails(getDoc(doc(db(), 'groups/g1')))
  })

  it('creator must be a member', async () => {
    await assertSucceeds(setDoc(doc(db('carol'), 'groups/g2'), { ...group, id: 'g2', memberUids: ['carol'], createdBy: 'carol' }))
    await assertFails(setDoc(doc(db('carol'), 'groups/g3'), { ...group, id: 'g3', memberUids: ['alice'], createdBy: 'carol' }))
  })

  it('invite codes must be at least 8 characters', async () => {
    await assertFails(setDoc(doc(db('carol'), 'groups/g2'), { ...group, id: 'g2', memberUids: ['carol'], createdBy: 'carol', inviteCode: 'ABC234' }))
  })

  it('members cannot change the invite code', async () => {
    await assertFails(updateDoc(doc(db('alice'), 'groups/g1'), { inviteCode: 'ZZZZZZ' }))
    await assertSucceeds(updateDoc(doc(db('alice'), 'groups/g1'), { name: 'Renamed' }))
  })
})

describe('joining', () => {
  const join = (uid: string, code: string, memberId: string, extra: Record<string, unknown> = {}) =>
    updateDoc(doc(db(uid), 'groups/g1'), {
      memberUids: arrayUnion(uid),
      [`members.${memberId}`]: { name: 'Bob', uid, color: '#111' },
      joinCode: code,
      joinMemberId: memberId,
      updatedAt: 2,
      ...extra,
    })

  it('can claim a placeholder with the right code', async () => {
    await assertSucceeds(join('bob', 'ABCD2345', 'p_bob'))
  })
  it('can join as a new member', async () => {
    await assertSucceeds(join('bob', 'ABCD2345', 'bob'))
  })
  it('rejects a wrong code', async () => {
    await assertFails(join('bob', 'WRONG123', 'p_bob'))
  })
  it('cannot take over a claimed member', async () => {
    await assertFails(join('mallory', 'ABCD2345', 'alice'))
  })
  it('cannot change other fields while joining', async () => {
    await assertFails(join('bob', 'ABCD2345', 'p_bob', { name: 'Hijacked' }))
  })
  it('cannot add someone else’s uid', async () => {
    await assertFails(
      updateDoc(doc(db('bob'), 'groups/g1'), {
        memberUids: arrayUnion('bob', 'mallory'),
        'members.p_bob': { name: 'Bob', uid: 'bob', color: '#111' },
        joinCode: 'ABCD2345',
        joinMemberId: 'p_bob',
      }),
    )
  })
})

describe('expenses', () => {
  const expense = {
    id: 'e1',
    groupId: 'g1',
    description: 'Dinner',
    amount: 1000,
    paidBy: { alice: 1000 },
    splits: { alice: 500, p_bob: 500 },
    createdBy: 'alice',
  }
  it('members can write, others cannot', async () => {
    await assertSucceeds(setDoc(doc(db('alice'), 'groups/g1/expenses/e1'), expense))
    await assertFails(setDoc(doc(db('mallory'), 'groups/g1/expenses/e2'), { ...expense, id: 'e2' }))
    await assertFails(getDoc(doc(db('mallory'), 'groups/g1/expenses/e1')))
  })
  it('amount must be a positive integer (cents)', async () => {
    await assertFails(setDoc(doc(db('alice'), 'groups/g1/expenses/e3'), { ...expense, amount: 10.5 }))
    await assertFails(setDoc(doc(db('alice'), 'groups/g1/expenses/e4'), { ...expense, amount: -5 }))
  })
})

describe('expense comments', () => {
  const expense = { id: 'e1', groupId: 'g1', description: 'Dinner', amount: 1000, paidBy: { alice: 1000 }, splits: { alice: 500, bob: 500 } }
  const path = 'groups/g1/expenses/e1/comments'
  const comment = (uid: string, extra: Record<string, unknown> = {}) => ({
    text: 'Was tip included?',
    authorUid: uid,
    authorName: 'Someone',
    createdAt: 1,
    ...extra,
  })

  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const fs = ctx.firestore()
      await setDoc(doc(fs, 'groups/g1'), {
        ...group,
        memberUids: ['alice', 'bob'],
        members: { ...group.members, bob: { name: 'Bob', uid: 'bob', color: '#111' } },
      })
      await setDoc(doc(fs, 'groups/g1/expenses/e1'), expense)
      await setDoc(doc(fs, `${path}/c_alice`), comment('alice'))
    })
  })

  it('members can read and create, others cannot', async () => {
    await assertSucceeds(getDocs(collection(db('bob'), path)))
    await assertSucceeds(setDoc(doc(db('bob'), `${path}/c1`), comment('bob')))
    await assertFails(getDocs(collection(db('mallory'), path)))
    await assertFails(getDoc(doc(db('mallory'), `${path}/c_alice`)))
    await assertFails(setDoc(doc(db('mallory'), `${path}/c2`), comment('mallory')))
    await assertFails(setDoc(doc(db(), `${path}/c3`), comment('alice')))
  })

  it('cannot post as someone else', async () => {
    await assertFails(setDoc(doc(db('bob'), `${path}/c4`), comment('alice')))
  })

  it('validates the comment shape', async () => {
    await assertFails(setDoc(doc(db('bob'), `${path}/c5`), comment('bob', { text: '' })))
    await assertFails(setDoc(doc(db('bob'), `${path}/c6`), comment('bob', { text: 'x'.repeat(2001) })))
    await assertFails(setDoc(doc(db('bob'), `${path}/c7`), comment('bob', { pinned: true })))
    await assertFails(setDoc(doc(db('bob'), `${path}/c8`), comment('bob', { createdAt: 'yesterday' })))
  })

  it('comments cannot be edited', async () => {
    await assertFails(updateDoc(doc(db('alice'), `${path}/c_alice`), { text: 'edited' }))
  })

  it('only the author can delete', async () => {
    await assertFails(deleteDoc(doc(db('bob'), `${path}/c_alice`)))
    await assertFails(deleteDoc(doc(db('mallory'), `${path}/c_alice`)))
    await assertSucceeds(deleteDoc(doc(db('alice'), `${path}/c_alice`)))
  })

  it('members can remove others’ comments together with the expense', async () => {
    // Hard delete (purge) is for whoever trashed the expense, or the group creator.
    await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'groups/g1/expenses/e1'), { ...expense, deletedAt: 1, deletedBy: 'bob' }))
    const fs = db('bob')
    const batch = writeBatch(fs)
    batch.delete(doc(fs, `${path}/c_alice`))
    batch.delete(doc(fs, 'groups/g1/expenses/e1'))
    await assertSucceeds(batch.commit())
  })

  it('non-members cannot use the expense-deletion path', async () => {
    await env.withSecurityRulesDisabled((ctx) => deleteDoc(doc(ctx.firestore(), 'groups/g1/expenses/e1')))
    await assertFails(deleteDoc(doc(db('mallory'), `${path}/c_alice`)))
    await assertSucceeds(deleteDoc(doc(db('bob'), `${path}/c_alice`)))
  })
})

describe('recurring catch-up', () => {
  it('two members writing the same deterministic occurrence id both succeed', async () => {
    await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'groups/g1'), { ...group, memberUids: ['alice', 'bob'] }))
    const tpl = {
      id: 'e1',
      groupId: 'g1',
      description: 'Rent',
      amount: 1000,
      date: '2026-01-31',
      paidBy: { alice: 1000 },
      splits: { alice: 500, p_bob: 500 },
      createdBy: 'alice',
      recurrence: { freq: 'monthly', nextDate: '2026-02-28' },
    }
    await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'groups/g1/expenses/e1'), tpl))
    // occurrences keep the template's author even when another member's client writes them
    const occ = { ...tpl, id: 'e1_2026-02-28', date: '2026-02-28', recurringFrom: 'e1' }
    await assertSucceeds(setDoc(doc(db('bob'), 'groups/g1/expenses/e1_2026-02-28'), occ))
    await assertSucceeds(setDoc(doc(db('alice'), 'groups/g1/expenses/e1_2026-02-28'), occ))
    // …but the id must match the template + date, and the author must match the template
    await assertFails(setDoc(doc(db('bob'), 'groups/g1/expenses/e1_2026-03-31'), occ))
    await assertFails(setDoc(doc(db('bob'), 'groups/g1/expenses/e1_2026-04-30'), { ...occ, id: 'e1_2026-04-30', date: '2026-04-30', createdBy: 'mallory' }))
  })

  it('occurrences and the advanced template commit in one batch', async () => {
    const tpl = {
      id: 'e1',
      groupId: 'g1',
      description: 'Rent',
      amount: 1000,
      date: '2026-01-31',
      paidBy: { alice: 1000 },
      splits: { alice: 500, p_bob: 500 },
      createdBy: 'alice',
      recurrence: { freq: 'monthly', nextDate: '2026-02-28' },
    }
    await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'groups/g1/expenses/e1'), tpl))
    const fs = db('alice')
    const batch = writeBatch(fs)
    batch.set(doc(fs, 'groups/g1/expenses/e1_2026-02-28'), { ...tpl, id: 'e1_2026-02-28', date: '2026-02-28', recurrence: null, recurringFrom: 'e1' })
    batch.update(doc(fs, 'groups/g1/expenses/e1'), { recurrence: { freq: 'monthly', nextDate: '2026-03-31' } })
    await assertSucceeds(batch.commit())
    await assertSucceeds(updateDoc(doc(fs, 'groups/g1/expenses/e1'), { recurrence: deleteField() }))
  })
})

describe('EMI', () => {
  // ₹600 over 12 months in an AUD group (threshold 10000): instalments of 5000 sit below it, the total above.
  const tpl = {
    id: 'e1',
    groupId: 'g1',
    description: 'Phone',
    amount: 5000,
    date: '2026-01-05',
    paidBy: { alice: 5000 },
    splits: { alice: 2500, p_bob: 2500 },
    createdBy: 'alice',
    recurrence: { freq: 'monthly', nextDate: '2026-02-05' },
    emi: { total: 60000, months: 12, n: 1 },
  }
  const { recurrence: _r, ...noRecurrence } = tpl
  const copyOf = (n: number, date: string, extra: Record<string, unknown> = {}) => ({
    ...noRecurrence,
    id: `e1_${date}`,
    date,
    recurringFrom: 'e1',
    emi: { total: 60000, months: 12, n },
    ...extra,
  })
  const seed = (data: Record<string, unknown>, id = 'e1') =>
    env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), `groups/g1/expenses/${id}`), data))
  const withGroup = (extra: Record<string, unknown>) =>
    env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'groups/g1'), { ...group, memberUids: ['alice', 'bob'], ...extra }))
  beforeEach(() => withGroup({}))

  it('a template with a valid plan is accepted; a bad plan is refused', async () => {
    const fs = db('alice')
    await assertSucceeds(setDoc(doc(fs, 'groups/g1/expenses/e1'), tpl))
    const bad = [
      { total: 60000, months: 61, n: 1 },
      { total: 60000, months: 1, n: 1 },
      { total: 60000, months: 12, n: 0 },
      { total: 60000, months: 12, n: 14 },
      { total: 0, months: 12, n: 1 },
      { total: 600.5, months: 12, n: 1 },
      { total: 60000, months: 12, n: 1, payoff: false },
      { total: 60000, months: 12, n: 1, extra: 1 },
      { total: 60000, months: 12 },
    ]
    for (const [i, emi] of bad.entries()) await assertFails(setDoc(doc(fs, `groups/g1/expenses/bad${i}`), { ...tpl, id: `bad${i}`, emi }))
    await assertFails(setDoc(doc(fs, 'groups/g1/expenses/bad_str'), { ...tpl, id: 'bad_str', emi: 'monthly' }))
  })

  it('catch-up copies are accepted while the template repeats', async () => {
    await seed(tpl)
    await assertSucceeds(setDoc(doc(db('bob'), 'groups/g1/expenses/e1_2026-02-05'), copyOf(2, '2026-02-05')))
    await assertSucceeds(setDoc(doc(db('alice'), 'groups/g1/expenses/e1_2026-03-05'), copyOf(3, '2026-03-05')))
  })

  it('a copy is refused once the template has stopped repeating, whoever writes it', async () => {
    await seed(noRecurrence)
    await assertFails(setDoc(doc(db('bob'), 'groups/g1/expenses/e1_2026-02-05'), copyOf(2, '2026-02-05')))
    await assertFails(setDoc(doc(db('alice'), 'groups/g1/expenses/e1_2026-02-05'), copyOf(2, '2026-02-05')))
  })

  it('a copy past the last instalment is refused', async () => {
    await seed(tpl)
    await assertFails(setDoc(doc(db('bob'), 'groups/g1/expenses/e1_2027-01-05'), copyOf(13, '2027-01-05')))
    await assertFails(setDoc(doc(db('alice'), 'groups/g1/expenses/e1_2027-01-05'), copyOf(13, '2027-01-05')))
  })

  it('the last copy and the template ending its schedule commit in one batch', async () => {
    await seed({ ...tpl, recurrence: { freq: 'monthly', nextDate: '2026-12-05' } })
    const fs = db('bob')
    const batch = writeBatch(fs)
    batch.set(doc(fs, 'groups/g1/expenses/e1_2026-12-05'), copyOf(12, '2026-12-05'))
    batch.update(doc(fs, 'groups/g1/expenses/e1'), { recurrence: deleteField() })
    await assertSucceeds(batch.commit())
  })

  it('a schedule-only write cannot add recurrence back to a template that has none', async () => {
    await seed(noRecurrence)
    await assertFails(updateDoc(doc(db('bob'), 'groups/g1/expenses/e1'), { recurrence: { freq: 'monthly', nextDate: '2026-03-05' } }))
    // …while advancing one that repeats still works, and an edit that names its editor may start it again
    await seed(tpl, 'e2')
    await assertSucceeds(updateDoc(doc(db('bob'), 'groups/g1/expenses/e2'), { recurrence: { freq: 'monthly', nextDate: '2026-03-05' } }))
    await assertSucceeds(updateDoc(doc(db('alice'), 'groups/g1/expenses/e1'), { recurrence: { freq: 'monthly', nextDate: '2026-03-05' }, updatedBy: 'alice' }))
  })

  it('the same holds for an ordinary repeat that was stopped', async () => {
    const { emi: _e, ...plain } = noRecurrence
    await seed(plain)
    await assertFails(setDoc(doc(db('bob'), 'groups/g1/expenses/e1_2026-02-05'), { ...plain, id: 'e1_2026-02-05', date: '2026-02-05', recurringFrom: 'e1' }))
    await assertFails(updateDoc(doc(db('bob'), 'groups/g1/expenses/e1'), { recurrence: { freq: 'monthly', nextDate: '2026-03-05' } }))
  })

  it('with approval on, the plan is judged on its total', async () => {
    await withGroup({ requireApproval: true })
    const fs = db('alice')
    await assertFails(setDoc(doc(fs, 'groups/g1/expenses/e1'), tpl))
    await assertSucceeds(setDoc(doc(fs, 'groups/g1/expenses/e1'), { ...tpl, requiresApproval: true }))
    // the same instalment without a plan is below the threshold
    const { emi: _e, ...plain } = tpl
    await assertSucceeds(setDoc(doc(fs, 'groups/g1/expenses/e2'), { ...plain, id: 'e2' }))
  })

  it('an edit can neither raise the total past the threshold nor drop the mark without approval', async () => {
    await withGroup({ requireApproval: true })
    await seed({ ...tpl, emi: { total: 9000, months: 12, n: 1 }, amount: 750, paidBy: { alice: 750 }, splits: { alice: 375, p_bob: 375 } })
    await assertFails(updateDoc(doc(db('alice'), 'groups/g1/expenses/e1'), { emi: { total: 60000, months: 12, n: 1 }, updatedBy: 'alice' }))
    await assertSucceeds(
      updateDoc(doc(db('alice'), 'groups/g1/expenses/e1'), { emi: { total: 60000, months: 12, n: 1 }, requiresApproval: true, updatedBy: 'alice' }),
    )
    await assertFails(updateDoc(doc(db('alice'), 'groups/g1/expenses/e1'), { requiresApproval: deleteField(), updatedBy: 'alice' }))
  })

  it('no copy is added while the plan waits for its OK; once approved, copies need no OK of their own', async () => {
    await withGroup({ requireApproval: true })
    // 20000 an instalment: above the threshold on its own
    const big = { ...tpl, amount: 20000, paidBy: { alice: 20000 }, splits: { alice: 10000, p_bob: 10000 }, emi: { total: 240000, months: 12, n: 1 } }
    const copy = {
      ...copyOf(2, '2026-02-05'),
      amount: 20000,
      paidBy: { alice: 20000 },
      splits: { alice: 10000, p_bob: 10000 },
      emi: { total: 240000, months: 12, n: 2 },
    }
    await seed({ ...big, requiresApproval: true })
    await assertFails(setDoc(doc(db('bob'), 'groups/g1/expenses/e1_2026-02-05'), copy))
    await assertFails(setDoc(doc(db('alice'), 'groups/g1/expenses/e1_2026-02-05'), copy))
    await seed({ ...big, requiresApproval: true, approvals: { bob: true } })
    await assertSucceeds(setDoc(doc(db('bob'), 'groups/g1/expenses/e1_2026-02-05'), copy))
  })

  it('anyone can pay off the rest, with the template’s schedule cleared in the same batch', async () => {
    await withGroup({ requireApproval: true })
    await seed({ ...tpl, requiresApproval: true, approvals: { bob: true } })
    const payoff = {
      ...copyOf(4, '2026-03-20'),
      id: 'e1_payoff',
      amount: 45000,
      paidBy: { alice: 45000 },
      splits: { alice: 22500, p_bob: 22500 },
      createdBy: 'bob',
      emi: { total: 60000, months: 12, n: 4, payoff: true },
    }
    const fs = db('bob')
    // the id is fixed, and a pay-off must point at its plan
    await assertFails(setDoc(doc(fs, 'groups/g1/expenses/e1_paid'), { ...payoff, id: 'e1_paid' }))
    const { recurringFrom: _f, ...orphan } = payoff
    await assertFails(setDoc(doc(fs, 'groups/g1/expenses/x_payoff'), { ...orphan, id: 'x_payoff' }))
    const batch = writeBatch(fs)
    batch.set(doc(fs, 'groups/g1/expenses/e1_payoff'), payoff)
    batch.update(doc(fs, 'groups/g1/expenses/e1'), { recurrence: deleteField(), updatedBy: 'bob' })
    await assertSucceeds(batch.commit())
    // and a phone with old data can't add the next instalment afterwards
    await assertFails(setDoc(doc(db('alice'), 'groups/g1/expenses/e1_2026-04-05'), copyOf(4, '2026-04-05')))
  })

  it('Undo after Stop stays under the expression limit: an approved plan, approval on, eight people', async () => {
    const ids = ['alice', 'p_bob', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8']
    const members = Object.fromEntries(ids.map((id, i) => [id, id === 'alice' ? group.members.alice : { name: `P${i}`, color: '#222' }]))
    await withGroup({ requireApproval: true, members })
    const splits = Object.fromEntries(ids.map((id) => [id, 625]))
    const big = { ...tpl, splits, emi: { total: 60000, months: 12, n: 1 }, requiresApproval: true, approvals: { bob: true }, updatedBy: 'alice' }
    const { recurrence: _x, ...stopped } = big
    await seed(stopped)
    // the app's Undo writes the whole template back, as it was before Stop
    await assertSucceeds(setDoc(doc(db('alice'), 'groups/g1/expenses/e1'), { ...big, updatedAt: 2 }))
    // and with a pay-off in place, the same write is refused
    await seed(stopped)
    await seed(
      { ...copyOf(4, '2026-03-20'), id: 'e1_payoff', amount: 45000, paidBy: { alice: 45000 }, splits, emi: { total: 60000, months: 12, n: 4, payoff: true } },
      'e1_payoff',
    )
    await assertFails(setDoc(doc(db('alice'), 'groups/g1/expenses/e1'), { ...big, updatedAt: 3 }))
  })

  it('a paid-off plan can never repeat again, by an edit or a schedule-only write', async () => {
    const payoff = {
      ...copyOf(4, '2026-03-20'),
      id: 'e1_payoff',
      amount: 45000,
      paidBy: { alice: 45000 },
      splits: { alice: 22500, p_bob: 22500 },
      emi: { total: 60000, months: 12, n: 4, payoff: true },
    }
    // the template after the pay-off batch, last edited by alice (so a schedule-only write keeps her as its editor)
    await seed({ ...noRecurrence, updatedBy: 'alice' })
    await seed(payoff, 'e1_payoff')
    const back = { recurrence: { freq: 'monthly', nextDate: '2026-04-05' } }
    // an edit that names its editor (the Undo after Stop on old data)
    await assertFails(updateDoc(doc(db('alice'), 'groups/g1/expenses/e1'), { ...back, updatedBy: 'alice' }))
    await assertFails(updateDoc(doc(db('bob'), 'groups/g1/expenses/e1'), { ...back, updatedBy: 'bob' }))
    // the schedule-only write, by the last editor
    await assertFails(updateDoc(doc(db('alice'), 'groups/g1/expenses/e1'), back))
    // a whole-document edit with other changes too
    await assertFails(setDoc(doc(db('alice'), 'groups/g1/expenses/e1'), { ...tpl, ...back, description: 'Phone 17', updatedBy: 'alice' }))
    // other edits of the ended plan still work
    await assertSucceeds(updateDoc(doc(db('alice'), 'groups/g1/expenses/e1'), { notes: 'Closed early', updatedBy: 'alice' }))
    // Undo after Stop without a pay-off is still allowed
    await seed({ ...noRecurrence, id: 'e2', updatedBy: 'alice' }, 'e2')
    await assertSucceeds(updateDoc(doc(db('alice'), 'groups/g1/expenses/e2'), { recurrence: { freq: 'monthly', nextDate: '2026-02-05' }, updatedBy: 'alice' }))
  })

  describe('approval cannot be dodged with an EMI-shaped expense', () => {
    // 10,000,000 is far above the AUD threshold (10000)
    const huge = { amount: 10000000, paidBy: { alice: 10000000 }, splits: { alice: 5000000, p_bob: 5000000 } }
    beforeEach(() => withGroup({ requireApproval: true }))

    it('a plan is never smaller than its own amount, is instalment 1 and starts out repeating', async () => {
      const fs = db('alice')
      await assertFails(setDoc(doc(fs, 'groups/g1/expenses/t1'), { ...tpl, ...huge, id: 't1', emi: { total: 1, months: 2, n: 1 } }))
      await assertFails(setDoc(doc(fs, 'groups/g1/expenses/t2'), { ...tpl, ...huge, id: 't2', recurringFrom: null, emi: { total: 1, months: 2, n: 1 } }))
      await assertFails(setDoc(doc(fs, 'groups/g1/expenses/t3'), { ...tpl, id: 't3', emi: { total: 60000, months: 12, n: 2 }, requiresApproval: true }))
      await assertFails(setDoc(doc(fs, 'groups/g1/expenses/t4'), { ...noRecurrence, id: 't4', requiresApproval: true }))
    })

    it('an edit cannot shrink the total under the amount to drop the mark', async () => {
      await seed({ ...tpl, requiresApproval: true })
      await assertFails(
        updateDoc(doc(db('alice'), 'groups/g1/expenses/e1'), { emi: { total: 1, months: 12, n: 1 }, requiresApproval: deleteField(), updatedBy: 'alice' }),
      )
      await assertFails(updateDoc(doc(db('alice'), 'groups/g1/expenses/e1'), { ...huge, emi: { total: 1, months: 12, n: 1 }, updatedBy: 'alice' }))
      // a stopped plan's template can still be edited, and the pay-off batch clears its schedule
      await assertSucceeds(updateDoc(doc(db('alice'), 'groups/g1/expenses/e1'), { recurrence: deleteField(), description: 'Phone 17', updatedBy: 'alice' }))
      await assertSucceeds(updateDoc(doc(db('alice'), 'groups/g1/expenses/e1'), { notes: 'Bank EMI', updatedBy: 'alice' }))
    })

    it('an instalment must belong to an approved EMI plan with the same total and months', async () => {
      const { emi: _e, ...rent } = tpl
      await seed({ ...rent, id: 'r1' }, 'r1')
      // an ordinary repeat can't be turned into "instalments" that skip approval
      await assertFails(
        setDoc(doc(db('alice'), 'groups/g1/expenses/r1_2026-02-05'), {
          ...rent,
          ...huge,
          id: 'r1_2026-02-05',
          date: '2026-02-05',
          recurringFrom: 'r1',
          emi: { total: 1, months: 2, n: 2 },
        }),
      )
      await seed({ ...tpl, requiresApproval: true, approvals: { bob: true } })
      await assertFails(setDoc(doc(db('alice'), 'groups/g1/expenses/e1_2026-02-05'), copyOf(2, '2026-02-05', { emi: { total: 120000, months: 12, n: 2 } })))
      await assertFails(setDoc(doc(db('alice'), 'groups/g1/expenses/e1_2026-02-05'), copyOf(2, '2026-02-05', { emi: { total: 60000, months: 6, n: 2 } })))
      await assertFails(setDoc(doc(db('alice'), 'groups/g1/expenses/e1_2026-02-05'), copyOf(1, '2026-02-05')))
    })

    it('an instalment is at most one minor unit over total / months, by its author or anyone', async () => {
      await seed({ ...tpl, requiresApproval: true, approvals: { bob: true } })
      for (const uid of ['alice', 'bob']) {
        await assertFails(setDoc(doc(db(uid), 'groups/g1/expenses/e1_2026-02-05'), copyOf(2, '2026-02-05', huge)))
        await assertFails(setDoc(doc(db(uid), 'groups/g1/expenses/e1_2026-02-05'), copyOf(2, '2026-02-05', { amount: 5002 })))
      }
      await assertSucceeds(setDoc(doc(db('bob'), 'groups/g1/expenses/e1_2026-02-05'), copyOf(2, '2026-02-05', { amount: 5001 })))
    })

    it('an instalment’s id is <templateId>_<date>, by its author too', async () => {
      await seed({ ...tpl, requiresApproval: true, approvals: { bob: true } })
      await assertFails(setDoc(doc(db('alice'), 'groups/g1/expenses/e1_extra'), { ...copyOf(2, '2026-02-05'), id: 'e1_extra' }))
      await assertFails(setDoc(doc(db('alice'), 'groups/g1/expenses/e1_2026-02-06'), copyOf(2, '2026-02-05')))
    })

    it('a pay-off needs an approved EMI plan, comes after instalment 1 and is at most the total', async () => {
      const payoff = (extra: Record<string, unknown> = {}) => ({
        ...copyOf(4, '2026-03-20'),
        id: 'e1_payoff',
        amount: 45000,
        createdBy: 'bob',
        emi: { total: 60000, months: 12, n: 4, payoff: true },
        ...extra,
      })
      // the real pay-off batch: the pay-off, and the template's schedule cleared by whoever taps it
      const write = (data: Record<string, unknown>) => {
        const fs = db('bob')
        const batch = writeBatch(fs)
        batch.set(doc(fs, 'groups/g1/expenses/e1_payoff'), data)
        batch.update(doc(fs, 'groups/g1/expenses/e1'), { recurrence: deleteField(), updatedBy: 'bob' })
        return batch.commit()
      }
      // still waiting for its OK
      await seed({ ...tpl, requiresApproval: true })
      await assertFails(write(payoff()))
      // not an EMI at all
      const { emi: _e, ...rent } = tpl
      await seed({ ...rent, ...huge })
      await assertFails(write(payoff()))
      await assertFails(write(payoff({ ...huge, emi: { total: 10000000, months: 12, n: 4, payoff: true } })))
      // an approved plan that has stopped repeating can't be paid off
      await seed({ ...noRecurrence, requiresApproval: true, approvals: { bob: true } })
      await assertFails(write(payoff()))
      // an approved plan: more than the total, more than what's left after n - 1 instalments, a different plan, or n 1 are refused
      await seed({ ...tpl, requiresApproval: true, approvals: { bob: true } })
      await assertFails(write(payoff({ amount: 60001 })))
      await assertFails(write(payoff({ amount: 45001 })))
      await assertFails(write(payoff({ emi: { total: 120000, months: 12, n: 4, payoff: true } })))
      await assertFails(write(payoff({ emi: { total: 60000, months: 12, n: 1, payoff: true } })))
      // on its own, without ending the schedule, it is refused: the plan would keep adding instalments
      await assertFails(setDoc(doc(db('bob'), 'groups/g1/expenses/e1_payoff'), payoff()))
      await assertSucceeds(write(payoff({ amount: 45000 })))
    })

    it('moving an approved plan asks for its OK again, and no instalments come meanwhile', async () => {
      await seed({ ...tpl, requiresApproval: true, approvals: { bob: true } })
      const e1 = doc(db('alice'), 'groups/g1/expenses/e1')
      // a year earlier: a fresh set of instalments would be due, so the old OK can't stay
      await assertFails(updateDoc(e1, { date: '2025-01-05', recurrence: { freq: 'monthly', nextDate: '2025-02-05' }, updatedBy: 'alice' }))
      // a new last date alone is not a move: copies are still pinned by n <= months and their date
      await assertSucceeds(updateDoc(e1, { recurrence: { freq: 'monthly', nextDate: '2026-02-05', until: '2027-12-05' }, updatedBy: 'alice' }))
      await assertFails(setDoc(doc(db('bob'), 'groups/g1/expenses/e1_2027-01-05'), copyOf(13, '2027-01-05')))
      await assertSucceeds(
        updateDoc(e1, { date: '2025-01-05', recurrence: { freq: 'monthly', nextDate: '2025-02-05' }, approvals: deleteField(), updatedBy: 'alice' }),
      )
      // pending again: no instalment for the new schedule
      await assertFails(setDoc(doc(db('bob'), 'groups/g1/expenses/e1_2025-02-05'), copyOf(2, '2025-02-05')))
      // advancing the schedule (catch-up) or stopping it is not a move
      await seed({ ...tpl, requiresApproval: true, approvals: { bob: true } })
      await assertSucceeds(updateDoc(doc(db('bob'), 'groups/g1/expenses/e1'), { recurrence: { freq: 'monthly', nextDate: '2026-03-05' } }))
      await assertSucceeds(updateDoc(e1, { recurrence: deleteField(), updatedBy: 'alice' }))
    })

    it('Stop then Undo on an approved plan keeps its OK', async () => {
      const recurrence = { freq: 'monthly', nextDate: '2026-02-05', until: '2026-12-05' }
      await seed({ ...tpl, recurrence, requiresApproval: true, approvals: { bob: true } })
      const e1 = doc(db('alice'), 'groups/g1/expenses/e1')
      await assertSucceeds(updateDoc(e1, { recurrence: deleteField(), updatedBy: 'alice' }))
      // Undo writes the schedule back as it was, approvals untouched
      await assertSucceeds(updateDoc(e1, { recurrence, updatedBy: 'alice' }))
      let approvals: unknown
      await env.withSecurityRulesDisabled(async (ctx) => {
        approvals = (await getDoc(doc(ctx.firestore(), 'groups/g1/expenses/e1'))).data()?.approvals
      })
      expect(approvals).toEqual({ bob: true })
      // and the plan still counts as approved: the next instalment can come
      await assertSucceeds(setDoc(doc(db('bob'), 'groups/g1/expenses/e1_2026-02-05'), copyOf(2, '2026-02-05')))
    })

    it('a moved plan above the threshold must carry the mark, and edit auto-approve does not cover a move', async () => {
      // approval was turned on after the plan was added
      await seed(tpl)
      const e1 = doc(db('alice'), 'groups/g1/expenses/e1')
      await assertFails(updateDoc(e1, { date: '2025-01-05', updatedBy: 'alice' }))
      await assertSucceeds(updateDoc(e1, { date: '2025-01-05', requiresApproval: true, updatedBy: 'alice' }))
      await withGroup({ requireApproval: true, editAutoApprove: 100000 })
      await seed({ ...tpl, requiresApproval: true, approvals: { bob: true } })
      await assertFails(updateDoc(e1, { emi: { total: 60012, months: 12, n: 1 }, updatedBy: 'alice' }))
      await assertSucceeds(updateDoc(e1, { emi: { total: 60012, months: 12, n: 1 }, approvals: deleteField(), updatedBy: 'alice' }))
    })

    it('a plan’s link and a copy’s plan never change on an edit', async () => {
      // a pending plan given a recurringFrom would be judged on its instalment and could drop its OK
      await seed({ ...tpl, requiresApproval: true })
      await assertFails(updateDoc(doc(db('alice'), 'groups/g1/expenses/e1'), { recurringFrom: 'zz', requiresApproval: deleteField(), updatedBy: 'alice' }))
      await assertFails(updateDoc(doc(db('alice'), 'groups/g1/expenses/e1'), { recurringFrom: 'zz', updatedBy: 'alice' }))
      await seed(copyOf(2, '2026-02-05'), 'e1_2026-02-05')
      const copy = doc(db('alice'), 'groups/g1/expenses/e1_2026-02-05')
      await assertFails(updateDoc(copy, { recurringFrom: deleteField(), updatedBy: 'alice' }))
      await assertFails(updateDoc(copy, { recurringFrom: 'e9', updatedBy: 'alice' }))
      await assertFails(updateDoc(copy, { emi: { total: 6000, months: 12, n: 2 }, updatedBy: 'alice' }))
      await assertFails(updateDoc(copy, { emi: { total: 60000, months: 12, n: 3 }, updatedBy: 'alice' }))
      await assertSucceeds(updateDoc(copy, { notes: 'Paid by card', updatedBy: 'alice' }))
    })
  })

  describe('one instalment per month', () => {
    it('an instalment’s date follows from its number, and nothing else is accepted', async () => {
      await seed(tpl)
      for (const uid of ['alice', 'bob']) {
        const put = (id: string, data: Record<string, unknown>) => setDoc(doc(db(uid), `groups/g1/expenses/${id}`), data)
        // a suffix that isn't a date
        await assertFails(put('e1_abc', { ...copyOf(2, 'abc') }))
        await assertFails(put('e1_2026-2-5', { ...copyOf(2, '2026-2-5') }))
        // month aliases (14 is February of the next year, 00 December of the last)
        await assertFails(put('e1_2025-14-05', copyOf(2, '2025-14-05')))
        await assertFails(put('e1_2027-00-05', copyOf(12, '2027-00-05')))
        await assertFails(put('e1_2026-00-05', copyOf(2, '2026-00-05')))
        await assertFails(put('e1_2026-02-35', copyOf(2, '2026-02-35')))
        // the wrong n for the date
        await assertFails(put('e1_2026-02-05', copyOf(3, '2026-02-05')))
        await assertFails(put('e1_2026-03-05', copyOf(2, '2026-03-05')))
        // a second copy in the same month, another day
        await assertFails(put('e1_2026-02-06', copyOf(2, '2026-02-06')))
        await assertFails(put('e1_2026-02-04', copyOf(2, '2026-02-04')))
      }
      await assertSucceeds(setDoc(doc(db('bob'), 'groups/g1/expenses/e1_2026-02-05'), copyOf(2, '2026-02-05')))
    })

    it('nothing after the plan’s last date', async () => {
      await seed({ ...tpl, recurrence: { freq: 'monthly', nextDate: '2026-02-05', until: '2026-03-05' } })
      await assertSucceeds(setDoc(doc(db('bob'), 'groups/g1/expenses/e1_2026-03-05'), copyOf(3, '2026-03-05')))
      await assertFails(setDoc(doc(db('bob'), 'groups/g1/expenses/e1_2026-04-05'), copyOf(4, '2026-04-05')))
    })

    it('a 31st start lands on the last day of shorter months, 29 Feb in a leap year', async () => {
      await seed({ ...tpl, date: '2026-01-31', recurrence: { freq: 'monthly', nextDate: '2026-02-28' } })
      await assertFails(setDoc(doc(db('bob'), 'groups/g1/expenses/e1_2026-02-27'), copyOf(2, '2026-02-27')))
      await assertFails(setDoc(doc(db('bob'), 'groups/g1/expenses/e1_2026-02-29'), copyOf(2, '2026-02-29')))
      await assertSucceeds(setDoc(doc(db('bob'), 'groups/g1/expenses/e1_2026-02-28'), copyOf(2, '2026-02-28')))
      await assertSucceeds(setDoc(doc(db('bob'), 'groups/g1/expenses/e1_2026-03-31'), copyOf(3, '2026-03-31')))
      await assertSucceeds(setDoc(doc(db('bob'), 'groups/g1/expenses/e1_2026-04-30'), copyOf(4, '2026-04-30')))
      await assertFails(setDoc(doc(db('bob'), 'groups/g1/expenses/e1_2026-04-31'), copyOf(4, '2026-04-31')))
      await seed({ ...tpl, id: 'e1', date: '2028-01-31', recurrence: { freq: 'monthly', nextDate: '2028-02-29' } })
      await assertFails(setDoc(doc(db('bob'), 'groups/g1/expenses/e1_2028-02-28'), copyOf(2, '2028-02-28')))
      await assertSucceeds(setDoc(doc(db('bob'), 'groups/g1/expenses/e1_2028-02-29'), copyOf(2, '2028-02-29')))
      // a year boundary: December start, January copy
      await seed({ ...tpl, date: '2026-12-15', recurrence: { freq: 'monthly', nextDate: '2027-01-15' } })
      await assertSucceeds(setDoc(doc(db('bob'), 'groups/g1/expenses/e1_2027-01-15'), copyOf(2, '2027-01-15')))
    })

    it('a plan repeats monthly and its own amount is one instalment', async () => {
      const fs = db('alice')
      await assertFails(setDoc(doc(fs, 'groups/g1/expenses/w1'), { ...tpl, id: 'w1', recurrence: { freq: 'weekly', nextDate: '2026-01-12' } }))
      await assertFails(setDoc(doc(fs, 'groups/g1/expenses/w2'), { ...tpl, id: 'w2', amount: 5002, paidBy: { alice: 5002 } }))
      await assertSucceeds(setDoc(doc(fs, 'groups/g1/expenses/w3'), { ...tpl, id: 'w3', amount: 5001, paidBy: { alice: 5001 } }))
    })
  })
})

describe('users', () => {
  it('only the owner writes their profile', async () => {
    await assertSucceeds(setDoc(doc(db('alice'), 'users/alice'), { uid: 'alice', displayName: 'A', currency: 'AUD' }))
    await assertFails(setDoc(doc(db('mallory'), 'users/alice'), { uid: 'alice', displayName: 'X', currency: 'AUD' }))
    // private: email and handles are only shared per group (groups/{id}/profiles)
    await assertSucceeds(getDoc(doc(db('alice'), 'users/alice')))
    await assertFails(getDoc(doc(db('bob'), 'users/alice')))
  })
})

describe('captures', () => {
  const capture = { id: 'c1', amount: 1250, merchant: 'Cafe', date: '2026-10-07', source: 'ios-shortcut', status: 'pending', createdAt: 1, updatedAt: 1 }
  it('only the owner can read and write their captures', async () => {
    await assertSucceeds(setDoc(doc(db('alice'), 'users/alice/captures/c1'), capture))
    await assertSucceeds(getDoc(doc(db('alice'), 'users/alice/captures/c1')))
    await assertSucceeds(getDocs(collection(db('alice'), 'users/alice/captures')))
    await assertFails(getDoc(doc(db('bob'), 'users/alice/captures/c1')))
    await assertFails(setDoc(doc(db('bob'), 'users/alice/captures/c2'), capture))
    await assertFails(getDoc(doc(db(), 'users/alice/captures/c1')))
    await assertFails(deleteDoc(doc(db('bob'), 'users/alice/captures/c1')))
    await assertSucceeds(deleteDoc(doc(db('alice'), 'users/alice/captures/c1')))
  })
  it('amount must be a positive integer (cents)', async () => {
    await assertFails(setDoc(doc(db('alice'), 'users/alice/captures/c3'), { ...capture, amount: 12.5 }))
    await assertFails(setDoc(doc(db('alice'), 'users/alice/captures/c4'), { ...capture, amount: 0 }))
    await assertFails(setDoc(doc(db('alice'), 'users/alice/captures/c5'), { ...capture, amount: '1250' }))
  })
  it('status must be known', async () => {
    await assertFails(setDoc(doc(db('alice'), 'users/alice/captures/c6'), { ...capture, status: 'paid' }))
  })
})

describe('capture tokens and inbox', () => {
  const TOKEN = 'abcdefghijkmnpqrstuvwxyz234'
  const entry = { token: TOKEN, uid: 'alice', raw: 'A$12.50', merchant: 'Cafe', ts: '2026-10-07T09:30:00+11:00', src: 'ios-shortcut' }
  beforeEach(async () => {
    await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), `captureTokens/${TOKEN}`), { uid: 'alice', createdAt: 1 }))
  })

  it('users create tokens only for themselves, and only long ones', async () => {
    await assertSucceeds(setDoc(doc(db('bob'), 'captureTokens/bbbbbbbbbbbbbbbbbbbbbbbbbbbb'), { uid: 'bob', createdAt: 1 }))
    await assertFails(setDoc(doc(db('bob'), 'captureTokens/cccccccccccccccccccccccccccc'), { uid: 'alice', createdAt: 1 }))
    await assertFails(setDoc(doc(db('bob'), 'captureTokens/short'), { uid: 'bob', createdAt: 1 }))
    await assertFails(setDoc(doc(db(), 'captureTokens/dddddddddddddddddddddddddddd'), { uid: 'bob', createdAt: 1 }))
  })
  it('tokens may be scoped to a trip with a label, but nothing else', async () => {
    // g1's only signed-up member is alice (a scope must be a group the owner is in; see firestore.push.test.ts)
    await assertSucceeds(
      setDoc(doc(db('alice'), 'captureTokens/eeeeeeeeeeeeeeeeeeeeeeeeeeee'), { uid: 'alice', createdAt: 1, groupId: 'g1', label: 'Goa trip' }),
    )
    await assertFails(setDoc(doc(db('bob'), 'captureTokens/ffffffffffffffffffffffffffff'), { uid: 'bob', createdAt: 1, groupId: 5 }))
    await assertFails(setDoc(doc(db('bob'), 'captureTokens/gggggggggggggggggggggggggggg'), { uid: 'bob', createdAt: 1, label: 'x'.repeat(61) }))
    await assertFails(setDoc(doc(db('bob'), 'captureTokens/hhhhhhhhhhhhhhhhhhhhhhhhhhhh'), { uid: 'bob', createdAt: 1, admin: true }))
  })
  it('only the owner can see or revoke a token', async () => {
    await assertSucceeds(getDoc(doc(db('alice'), `captureTokens/${TOKEN}`)))
    await assertSucceeds(getDocs(query(collection(db('alice'), 'captureTokens'), where('uid', '==', 'alice'))))
    await assertFails(getDoc(doc(db('bob'), `captureTokens/${TOKEN}`)))
    await assertFails(getDoc(doc(db(), `captureTokens/${TOKEN}`)))
    await assertFails(deleteDoc(doc(db('bob'), `captureTokens/${TOKEN}`)))
    await assertSucceeds(deleteDoc(doc(db('alice'), `captureTokens/${TOKEN}`)))
  })

  it('a valid token can create an inbox entry without signing in', async () => {
    await assertSucceeds(setDoc(doc(db(), 'captureInbox/i1'), entry))
    const { raw: _, ...noRaw } = entry
    await assertSucceeds(setDoc(doc(db(), 'captureInbox/i2'), { ...noRaw, amount: 1250, currency: 'AUD', card: 'Amex' }))
  })
  it('rejects a bad token, or a token used for someone else', async () => {
    await assertFails(setDoc(doc(db(), 'captureInbox/i3'), { ...entry, token: 'zzzzzzzzzzzzzzzzzzzzzzzzzzzz' }))
    await assertFails(setDoc(doc(db(), 'captureInbox/i4'), { ...entry, uid: 'bob' }))
  })
  it('rejects extra keys, bad types and missing amounts', async () => {
    await assertFails(setDoc(doc(db(), 'captureInbox/i5'), { ...entry, status: 'assigned' }))
    await assertFails(setDoc(doc(db(), 'captureInbox/i6'), { ...entry, amount: 12.5 }))
    await assertFails(setDoc(doc(db(), 'captureInbox/i7'), { ...entry, amount: -100 }))
    await assertFails(setDoc(doc(db(), 'captureInbox/i8'), { ...entry, merchant: 'x'.repeat(101) }))
    await assertFails(setDoc(doc(db(), 'captureInbox/i9'), { token: TOKEN, uid: 'alice', merchant: 'Cafe' }))
  })
  it('nobody but the owner can read, update or delete inbox entries', async () => {
    await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'captureInbox/i10'), entry))
    await assertFails(getDoc(doc(db(), 'captureInbox/i10')))
    await assertFails(getDoc(doc(db('bob'), 'captureInbox/i10')))
    await assertFails(setDoc(doc(db(), 'captureInbox/i10'), { ...entry, merchant: 'Changed' }))
    await assertFails(deleteDoc(doc(db(), 'captureInbox/i10')))
    await assertFails(deleteDoc(doc(db('bob'), 'captureInbox/i10')))
    await assertSucceeds(getDoc(doc(db('alice'), 'captureInbox/i10')))
    await assertSucceeds(getDocs(query(collection(db('alice'), 'captureInbox'), where('uid', '==', 'alice'))))
    await assertFails(getDocs(collection(db('bob'), 'captureInbox')))
    await assertSucceeds(deleteDoc(doc(db('alice'), 'captureInbox/i10')))
  })
})
