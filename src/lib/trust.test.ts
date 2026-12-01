import { describe, expect, it } from 'vitest'
import type { Expense, Group } from '@/types'
import {
  awaitingMyApproval,
  awaitingMyOk,
  canPurge,
  groupsDeletedByOthers,
  purgeAllowedFor,
  paymentState,
  paymentsToConfirm,
  countedSettlements,
  countedExpenses,
  daysLeftInTrash,
  editAutoApprovedFor,
  expiredTrash,
  flaggableAs,
  isDisputed,
  isPending,
  liveItems,
  emiPlanMoved,
  expenseEditPatch,
  moneyChanged,
  needsApproval,
  pendingApprovers,
  prepareExpenseSave,
  prepareOccurrence,
  preparePayOff,
  prepareSettlementSave,
  thresholdOf,
  trashedItems,
  trashEntry,
  waitingSettlements,
  waitingTotal,
} from './trust'

const DAY = 86_400_000
const group: Group = {
  id: 'g',
  name: 'Trip',
  emoji: '🏝️',
  type: 'trip',
  currency: 'AUD',
  simplify: false,
  requireApproval: true,
  approvalThreshold: 10000,
  memberUids: ['ua', 'ub'],
  members: { a: { name: 'A', uid: 'ua', color: '' }, b: { name: 'B', uid: 'ub', color: '' }, c: { name: 'C', color: '' } },
  inviteCode: 'X',
  createdBy: 'ua',
  createdAt: 0,
  updatedAt: 0,
}
const exp = (over: Partial<Expense> = {}): Expense => ({
  id: 'e',
  groupId: 'g',
  description: 'Hotel',
  amount: 30000,
  category: 'stay',
  date: '2026-10-01',
  paidBy: { a: 30000 },
  splits: { a: 10000, b: 10000, c: 10000 },
  splitType: 'equal',
  splitInput: {},
  createdBy: 'ua',
  createdAt: 0,
  updatedAt: 0,
  ...over,
})

describe('trash', () => {
  const now = 100 * DAY
  const items = [exp({ id: '1' }), exp({ id: '2', deletedAt: now - DAY, deletedBy: 'ub' }), exp({ id: '3', deletedAt: now - 31 * DAY, deletedBy: 'ub' })]
  it('separates live, restorable and expired items', () => {
    expect(liveItems(items).map((e) => e.id)).toEqual(['1'])
    expect(trashedItems(items, now).map((e) => e.id)).toEqual(['2'])
    expect(expiredTrash(items, now).map((e) => e.id)).toEqual(['3'])
    expect(daysLeftInTrash(items[1], now)).toBe(29)
  })
  it('only the deleter or the group creator may purge', () => {
    expect(canPurge(items[2], group, 'ub', now)).toBe(true)
    expect(canPurge(items[2], group, 'ua', now)).toBe(true) // creator
    expect(canPurge(items[2], { createdBy: 'ua' }, 'uz', now)).toBe(false)
  })
  it('holds Delete forever for the first 7 days', () => {
    const fresh = { deletedAt: now - 6 * DAY, deletedBy: 'ub' }
    expect(canPurge(fresh, group, 'ub', now)).toBe(false)
    expect(canPurge(fresh, group, 'ua', now)).toBe(false)
    expect(purgeAllowedFor(fresh, group, 'ub')).toBe(true)
    expect(canPurge({ ...fresh, deletedAt: now - 7 * DAY }, group, 'ub', now)).toBe(true)
  })
  it('lists groups someone else deleted, still restorable, newest first', () => {
    const gs = [
      { id: 'a', deletedAt: now - 2 * DAY, deletedBy: 'ub' },
      { id: 'b', deletedAt: now - DAY, deletedBy: 'uc' },
      { id: 'c', deletedAt: now - DAY, deletedBy: 'ua' }, // mine
      { id: 'd' }, // live
      { id: 'e', deletedAt: now - 40 * DAY, deletedBy: 'ub' }, // past the trash days
    ]
    expect(groupsDeletedByOthers(gs, 'ua', now).map((g) => g.id)).toEqual(['b', 'a'])
  })
})

describe('approval', () => {
  it('only above the threshold and when the group asks for it', () => {
    expect(needsApproval(group, 10000)).toBe(false)
    expect(needsApproval(group, 10001)).toBe(true)
    expect(needsApproval({ ...group, requireApproval: false }, 50000)).toBe(false)
    expect(needsApproval({ requireApproval: true, currency: 'AUD' }, 10001)).toBe(true) // default A$100
    expect(needsApproval({ requireApproval: true, currency: 'INR' }, 10001)).toBe(false) // default ₹2,000
    expect(needsApproval({ requireApproval: true, currency: 'INR' }, 200001)).toBe(true)
    expect(needsApproval({ requireApproval: true, currency: 'JPY' }, 10001)).toBe(true) // ¥10,000
    expect(needsApproval({ requireApproval: true, currency: 'XOF' }, 10001)).toBe(true) // off the table: flat fallback
    expect(thresholdOf({ approvalThreshold: 500, currency: 'INR' })).toBe(500)
  })
  it('waits for charged members with accounts, other than the author', () => {
    const e = exp({ requiresApproval: true })
    expect(pendingApprovers(e, group)).toEqual(['b']) // a is the author, c is a placeholder
    expect(isPending(e, group)).toBe(true)
    expect(awaitingMyApproval(e, group, 'ub')).toBe(true)
    expect(awaitingMyApproval(e, group, 'ua')).toBe(false)
    const ok = { ...e, approvals: { ub: true as const } }
    expect(isPending(ok, group)).toBe(false)
    expect(isPending(exp(), group)).toBe(false) // not flagged as requiring approval
  })
  it('pending and trashed expenses are left out of balances', () => {
    const list = [exp({ id: '1' }), exp({ id: '2', requiresApproval: true }), exp({ id: '3', deletedAt: 1, deletedBy: 'ua' })]
    expect(countedExpenses(list, group).map((e) => e.id)).toEqual(['1'])
  })
})

describe('disputes', () => {
  it('a member can flag only expenses they are part of', () => {
    expect(flaggableAs(exp(), group, 'ub')).toBe('b')
    expect(flaggableAs(exp({ splits: { a: 30000 } }), group, 'ub')).toBeUndefined()
    expect(isDisputed(exp({ dispute: { ub: { byUid: 'ub', memberId: 'b', reason: 'no', at: 1 } } }))).toBe(true)
    expect(isDisputed(exp({ dispute: {} }))).toBe(false)
  })
})

describe('prepareExpenseSave', () => {
  const flag = { ub: { byUid: 'ub', memberId: 'b', reason: 'too much', at: 1 } }
  it('new expense above the threshold requires approval; form trust fields are ignored', () => {
    const out = prepareExpenseSave(undefined, exp({ dispute: flag, approvals: { ub: true }, deletedAt: 5 }), group, 'ua')
    expect(out.requiresApproval).toBe(true)
    expect(out.dispute).toBeUndefined()
    expect(out.approvals).toBeUndefined()
    expect(out.deletedAt).toBeUndefined()
    expect(prepareExpenseSave(undefined, exp({ amount: 5000, paidBy: { a: 5000 }, splits: { a: 5000 } }), group, 'ua').requiresApproval).toBeUndefined()
  })
  it('an edit names its editor; a new expense has none, whatever the form carried', () => {
    expect(prepareExpenseSave(undefined, exp({ updatedBy: 'ub' }), group, 'ua').updatedBy).toBeUndefined()
    expect(prepareExpenseSave(exp({ updatedBy: 'uc' }), exp({ updatedBy: 'uc', description: 'Villa' }), group, 'ub').updatedBy).toBe('ub')
  })
  it('an edit keeps flags and approvals when the money is unchanged', () => {
    const prev = exp({ dispute: flag, approvals: { ub: true }, requiresApproval: true })
    const out = prepareExpenseSave(prev, exp({ description: 'Villa' }), group, 'ua')
    expect(out.dispute).toEqual(flag)
    expect(out.approvals).toEqual({ ub: true })
    expect(out.requiresApproval).toBe(true)
  })
  it('changing the money clears other people’s approvals', () => {
    const prev = exp({ approvals: { ub: true, ua: true }, requiresApproval: true })
    const next = exp({ amount: 33000, paidBy: { a: 33000 }, splits: { a: 11000, b: 11000, c: 11000 } })
    expect(prepareExpenseSave(prev, next, group, 'ua').approvals).toEqual({ ua: true })
    expect(prepareExpenseSave(prev, next, group, 'uz').approvals).toBeUndefined()
  })
  it('occurrences never inherit trust fields or the receipt', () => {
    const o = prepareOccurrence(
      exp({
        dispute: flag,
        approvals: { ub: true },
        deletedAt: 1,
        deletedBy: 'ua',
        receiptUrl: 'https://x/r.jpg',
        photos: [{ path: 'receipts/g/a.jpg', at: 1 }],
        receiptPath: 'receipts/g/e-1.jpg',
        updatedBy: 'ub',
      }),
      group,
    )
    // A copy is a new expense: the template's last editor isn't its editor (and the rules refuse one on create).
    expect(o).not.toHaveProperty('updatedBy')
    expect(o).not.toHaveProperty('dispute')
    expect(o).not.toHaveProperty('approvals')
    expect(o).not.toHaveProperty('deletedAt')
    expect(o).not.toHaveProperty('receiptUrl')
    expect(o).not.toHaveProperty('photos')
    expect(o).not.toHaveProperty('receiptPath')
    expect(o.requiresApproval).toBe(true)
  })
})

describe('expenseEditPatch', () => {
  const flag = { ub: { byUid: 'ub', memberId: 'b', reason: 'too much', at: 1 } }
  const prev = exp({ notes: 'old', approvals: { ub: true, ua: true }, requiresApproval: true, dispute: flag })
  it('writes only the fields that changed and never the trust fields', () => {
    const next = prepareExpenseSave(prev, exp({ description: 'Hotel (2 nights)', notes: undefined, category: 'travel' }), group, 'ua')
    const p = expenseEditPatch(prev, next)
    // The editor is written with every edit (the rules require it to be the person saving).
    expect(p.set).toEqual({ description: 'Hotel (2 nights)', category: 'travel', updatedBy: 'ua' })
    expect(p.unset).toEqual(['notes'])
    expect(p.approvals).toBeUndefined()
    expect(Object.keys(p.set)).not.toContain('dispute')
  })
  it('replaces approvals when the money changed (own approval kept), clearing ones not seen here', () => {
    const next = prepareExpenseSave(prev, exp({ amount: 33000, paidBy: { a: 33000 }, splits: { a: 11000, b: 11000, c: 11000 } }), group, 'ua')
    const p = expenseEditPatch(prev, next)
    expect(p.set).toMatchObject({ amount: 33000, paidBy: { a: 33000 } })
    expect(p.approvals).toEqual({ ua: true })
    expect(
      expenseEditPatch(prev, prepareExpenseSave(prev, exp({ amount: 33000, paidBy: { a: 33000 }, splits: { a: 11000, b: 11000, c: 11000 } }), group, 'uz'))
        .approvals,
    ).toBeNull()
  })
  it('adds requiresApproval, and drops it when the amount falls to the threshold or below', () => {
    const plain = exp()
    const up = prepareExpenseSave(plain, exp({ amount: 30001, paidBy: { a: 30001 }, splits: { a: 10001, b: 10000, c: 10000 } }), group, 'ua')
    expect(expenseEditPatch(plain, up).set.requiresApproval).toBe(true)
    const down = prepareExpenseSave(prev, exp({ amount: 500, paidBy: { a: 500 }, splits: { a: 500 } }), group, 'ua')
    expect(down.requiresApproval).toBeUndefined()
    const p = expenseEditPatch(prev, down)
    expect(p.set).not.toHaveProperty('requiresApproval')
    expect(p.unset).toContain('requiresApproval')
  })
  it('keeps requiresApproval on an edit that stays above the threshold', () => {
    const still = prepareExpenseSave(prev, exp({ amount: 20000, paidBy: { a: 20000 }, splits: { a: 10000, b: 10000 } }), group, 'ua')
    expect(still.requiresApproval).toBe(true)
    expect(expenseEditPatch(prev, still).unset).not.toContain('requiresApproval')
  })
})

describe('approval on edit', () => {
  const pending = exp({ requiresApproval: true, approvals: { ub: true } })
  const small = { amount: 10000, paidBy: { a: 10000 }, splits: { a: 5000, b: 5000 } }
  it('an edit to exactly the threshold clears the mark (only amounts above it need an OK)', () => {
    const out = prepareExpenseSave(pending, exp(small), group, 'ua')
    expect(out.requiresApproval).toBeUndefined()
    expect(isPending(out, group)).toBe(false)
    expect(countedExpenses([out], group)).toHaveLength(1)
  })
  it('clears the mark when the group no longer asks for approval, even with the same amount', () => {
    const out = prepareExpenseSave(pending, exp({ description: 'Villa' }), { ...group, requireApproval: false }, 'ua')
    expect(out.requiresApproval).toBeUndefined()
    expect(expenseEditPatch(pending, out).unset).toEqual(['requiresApproval'])
  })
  it('keeps the mark on an unchanged amount still above the threshold', () => {
    expect(prepareExpenseSave(pending, exp({ description: 'Villa' }), group, 'ua').requiresApproval).toBe(true)
  })
  it('never clears it when the group is not known on this device', () => {
    expect(prepareExpenseSave(pending, exp(small), undefined, 'ua').requiresApproval).toBe(true)
    expect(prepareExpenseSave(undefined, exp(), undefined, 'ua').requiresApproval).toBeUndefined()
  })
  it('an amount change above the threshold asks again', () => {
    const plain = exp()
    expect(prepareExpenseSave(plain, exp({ amount: 40000, paidBy: { a: 40000 }, splits: { a: 40000 } }), group, 'ua').requiresApproval).toBe(true)
    // same amount, never marked: an unrelated edit doesn't start asking
    expect(prepareExpenseSave(plain, exp({ description: 'Villa' }), group, 'ua').requiresApproval).toBeUndefined()
  })
})

describe('edit auto-approve', () => {
  const g = { ...group, editAutoApprove: 1000 } // A$100 threshold, edits within A$10 keep approval
  const pending = exp({ requiresApproval: true, approvals: { ub: true } })
  const by = (amount: number) => exp({ amount, paidBy: { a: amount }, splits: { a: amount - 20000, b: 10000, c: 10000 } })
  it('a change within the limit keeps the mark and every approval', () => {
    const out = prepareExpenseSave(pending, by(30800), g, 'ua')
    expect(out.requiresApproval).toBe(true)
    expect(out.approvals).toEqual({ ub: true })
    const p = expenseEditPatch(pending, out, { keepApprovals: true })
    expect(p.approvals).toBeUndefined()
    expect(p.unset).not.toContain('requiresApproval')
  })
  it('a bigger change asks again: approvals reset to the editor’s own', () => {
    const out = prepareExpenseSave(pending, by(31001), g, 'ua')
    expect(out.requiresApproval).toBe(true)
    expect(out.approvals).toBeUndefined()
    expect(expenseEditPatch(pending, out).approvals).toBeNull()
  })
  it('with auto-approve off any amount change asks again', () => {
    const out = prepareExpenseSave(pending, by(30100), group, 'ub')
    expect(out.requiresApproval).toBe(true)
    expect(out.approvals).toEqual({ ub: true })
  })
  it('a still-pending expense stays pending after a small edit', () => {
    const out = prepareExpenseSave(exp({ requiresApproval: true }), by(29500), g, 'ua')
    expect(out.requiresApproval).toBe(true)
    expect(isPending(out, g)).toBe(true)
  })
})

describe('expenseEditPatch (more)', () => {
  const prev = exp({ notes: 'old', approvals: { ub: true, ua: true }, requiresApproval: true })
  it('only names the editor when nothing else changed; empty when the same person saves again', () => {
    const next = prepareExpenseSave(prev, exp({ notes: 'old' }), group, 'ua')
    expect(expenseEditPatch(prev, next)).toEqual({ set: { updatedBy: 'ua' }, unset: [] })
    const mine = { ...prev, updatedBy: 'ua' }
    expect(expenseEditPatch(mine, prepareExpenseSave(mine, exp({ notes: 'old' }), group, 'ua'))).toEqual({ set: {}, unset: [] })
  })
})

describe('payments that need the recipient’s OK', () => {
  const g = {
    members: { me: { name: 'Me', uid: 'u_me', color: '#000' }, b: { name: 'Bob', uid: 'u_b', color: '#111' }, c: { name: 'Cat', color: '#222' } },
    paymentApproval: true,
    createdBy: 'u_me',
  }
  const s = { id: 's1', groupId: 'g1', from: 'b', to: 'me', amount: 500, method: 'UPI', date: '2026-10-10', createdBy: 'u_b', createdAt: 1 }

  it('prepareSettlementSave marks a payment someone else records for the payee, and nothing else', () => {
    expect(prepareSettlementSave(s, g, 'u_b').needsOk).toBe(true)
    expect(prepareSettlementSave(s, g, 'u_me').needsOk).toBeUndefined()
    expect(prepareSettlementSave({ ...s, to: 'c' }, g, 'u_b').needsOk).toBeUndefined()
    expect(prepareSettlementSave(s, { ...g, paymentApproval: false }, 'u_b').needsOk).toBeUndefined()
    // An import skips the OK only for the group's creator; anyone else's import waits like any payment.
    expect(prepareSettlementSave({ ...s, to: 'b', from: 'me', importedFrom: 'csv' }, g, 'u_me').needsOk).toBeUndefined()
    expect(prepareSettlementSave({ ...s, to: 'b', from: 'me' }, g, 'u_me').needsOk).toBe(true)
    expect(prepareSettlementSave({ ...s, importedFrom: 'csv' }, g, 'u_b').needsOk).toBe(true)
    const sneaky = { ...s, ok: { by: 'u_b', at: 1, via: 'payee' as const }, aiCheck: { verdict: 'match' as const, reasons: [], at: 1 } }
    expect(prepareSettlementSave(sneaky, g, 'u_b')).not.toHaveProperty('ok')
    expect(prepareSettlementSave(sneaky, g, 'u_b')).not.toHaveProperty('aiCheck')
  })
  it('counted, waiting and mine to OK', () => {
    const waiting = { ...s, needsOk: true }
    expect(countedSettlements([waiting, { ...s, id: 's2' }], g).map((x) => x.id)).toEqual(['s2'])
    expect(waitingSettlements([waiting], g)).toHaveLength(1)
    expect(awaitingMyOk(waiting, g, 'u_me')).toBe(true)
    expect(awaitingMyOk(waiting, g, 'u_b')).toBe(false)
    // Turning the setting off later doesn't let a payment recorded while it was on count.
    const off = { ...g, paymentApproval: false }
    expect(countedSettlements([waiting], off)).toHaveLength(0)
  })
  it('paymentState: the pill and whether I decide', () => {
    const w = { ...s, needsOk: true }
    expect(paymentState(w, g, 'u_me')).toEqual({ pill: 'needs-ok', canDecide: true })
    expect(paymentState(w, g, 'u_b')).toEqual({ pill: 'needs-ok', canDecide: false })
    expect(paymentState({ ...w, flag: { by: 'u_me', at: 2 } }, g, 'u_me')).toEqual({ pill: 'flagged', canDecide: true })
    expect(paymentState({ ...w, ok: { by: 'ai', at: 2, via: 'ai' } }, g, 'u_me')).toEqual({ pill: 'matched', canDecide: true })
    expect(paymentState({ ...w, ok: { by: 'u_me', at: 2, via: 'payee' } }, g, 'u_me')).toEqual({ canDecide: false })
    expect(paymentState(s, g, 'u_me')).toEqual({ canDecide: false })
    expect(paymentState(w, { ...g, paymentApproval: false }, 'u_me')).toEqual({ pill: 'needs-ok', canDecide: true })
  })
  it('paymentsToConfirm: waiting for me, and cleared by a screenshot this week', () => {
    const now = 10 * 86_400_000
    const waiting = [
      { ...s, needsOk: true, createdAt: 3 },
      { ...s, id: 'flagged', needsOk: true, flag: { by: 'u_me', at: 1 } },
      { ...s, id: 'theirs', from: 'me', to: 'b', needsOk: true },
    ]
    const settlements = [
      { ...s, id: 'matched', needsOk: true, ok: { by: 'ai', at: now - 86_400_000, via: 'ai' as const }, createdAt: 5 },
      { ...s, id: 'old', needsOk: true, ok: { by: 'ai', at: now - 8 * 86_400_000, via: 'ai' as const } },
      { ...s, id: 'mine-ok', needsOk: true, ok: { by: 'u_me', at: now, via: 'payee' as const } },
    ]
    const out = paymentsToConfirm([{ group: g, waiting, settlements }], 'u_me', now)
    expect(out.map((x) => [x.s.id, x.matched])).toEqual([
      ['matched', true],
      ['s1', false],
    ])
    // Bob is the payee of the one recorded to him.
    expect(paymentsToConfirm([{ group: g, waiting, settlements }], 'u_b', now).map((x) => x.s.id)).toEqual(['theirs'])
  })
  it('waitingTotal adds up what one person recorded to another', () => {
    const w = [
      { ...s, needsOk: true },
      { ...s, id: 's2', amount: 250, needsOk: true },
      { ...s, id: 's3', from: 'me', to: 'b', needsOk: true },
    ]
    expect(waitingTotal(w, 'b', 'me')).toBe(750)
    expect(waitingTotal(w, 'me', 'b')).toBe(500)
    expect(waitingTotal([], 'b', 'me')).toBe(0)
  })
})

describe('trashEntry', () => {
  it('waits while loading, is a quiet empty line with nothing to restore, and counts both kinds', () => {
    expect(trashEntry(null)).toEqual({ kind: 'loading' })
    expect(trashEntry({ expenses: [], settlements: [] })).toEqual({ kind: 'empty' })
    expect(trashEntry({ expenses: [1, 2], settlements: [3] })).toEqual({ kind: 'items', count: 3 })
  })
})

describe('EMI approval is judged on the total', () => {
  const g50 = { ...group, approvalThreshold: 50000 }
  const emiTpl = (over: Partial<Expense> = {}) =>
    exp({
      amount: 10000,
      paidBy: { a: 10000 },
      splits: { a: 5000, b: 5000 },
      recurrence: { freq: 'monthly', nextDate: '2026-11-01' },
      emi: { total: 120000, months: 12, n: 1 },
      ...over,
    })
  it('a template whose instalment is small but total is above the threshold needs an OK', () => {
    expect(prepareExpenseSave(undefined, emiTpl(), g50, 'ua').requiresApproval).toBe(true)
    // An ordinary expense of the same amount does not.
    expect(prepareExpenseSave(undefined, emiTpl({ emi: undefined }), g50, 'ua').requiresApproval).toBeUndefined()
  })
  it('an instalment copy never needs its own OK', () => {
    const copy = { ...emiTpl({ amount: 60000, paidBy: { a: 60000 }, splits: { a: 30000, b: 30000 } }), recurringFrom: 'e', recurrence: undefined }
    expect(prepareOccurrence({ ...copy, emi: { total: 120000, months: 12, n: 2 } }, g50).requiresApproval).toBeUndefined()
  })
  it("a pay-off is a new expense by whoever taps it, with no OK of its own and nothing of the template's trust or photos", () => {
    const tpl = emiTpl({
      requiresApproval: true,
      approvals: { ub: true },
      dispute: { ub: { byUid: 'ub', memberId: 'b', reason: 'x', at: 1 } },
      updatedBy: 'ub',
      receiptUrl: 'https://x/r.jpg',
      receiptPath: 'receipts/g/r.jpg',
      photos: [{ path: 'receipts/g/p.jpg', at: 1 }],
      deletedAt: 3,
      deletedBy: 'ub',
    })
    const payoff = {
      ...tpl,
      id: 'e_payoff',
      recurringFrom: 'e',
      recurrence: undefined,
      amount: 110000,
      emi: { total: 120000, months: 12, n: 2, payoff: true as const },
    }
    const out = preparePayOff(payoff, 'uc')
    expect(out.createdBy).toBe('uc')
    for (const k of ['requiresApproval', 'approvals', 'dispute', 'updatedBy', 'receiptUrl', 'receiptPath', 'photos', 'deletedAt', 'deletedBy', 'recurrence'])
      expect(out).not.toHaveProperty(k)
    expect(out.emi).toEqual({ total: 120000, months: 12, n: 2, payoff: true })
  })
  it('changing the total or the months resets approvals, as any money edit', () => {
    const prev = emiTpl({ requiresApproval: true, approvals: { ub: true } })
    const months = prepareExpenseSave(prev, emiTpl({ emi: { total: 120000, months: 6, n: 1 } }), g50, 'ua')
    expect(months.requiresApproval).toBe(true)
    expect(months.approvals).toBeUndefined()
    const total = prepareExpenseSave(prev, emiTpl({ emi: { total: 120001, months: 12, n: 1 } }), g50, 'ua')
    expect(total.approvals).toBeUndefined()
    // A description edit keeps them.
    expect(prepareExpenseSave(prev, emiTpl({ description: 'Phone' }), g50, 'ua').approvals).toEqual({ ub: true })
    // The patch that writes the edit clears them too.
    expect(expenseEditPatch(prev, months).approvals).toBeNull()
  })
  it('an edit that brings the total under the threshold clears the mark', () => {
    const prev = emiTpl({ requiresApproval: true })
    expect(prepareExpenseSave(prev, emiTpl({ emi: { total: 40000, months: 12, n: 1 } }), g50, 'ua').requiresApproval).toBeUndefined()
  })
  it('moving the plan (its date or last date) asks for the OK again, as a money change', () => {
    const prev = emiTpl({ date: '2026-10-01', requiresApproval: true, approvals: { ub: true, ua: true } })
    const moved = emiTpl({ date: '2025-10-01' })
    expect(emiPlanMoved(prev, moved)).toBe(true)
    expect(moneyChanged(prev, moved)).toBe(true)
    const out = prepareExpenseSave(prev, moved, g50, 'uc')
    expect(out.requiresApproval).toBe(true)
    expect(out.approvals).toBeUndefined()
    // the editor's own approval stays, as for any money edit
    expect(prepareExpenseSave(prev, moved, g50, 'ua').approvals).toEqual({ ua: true })
    expect(expenseEditPatch(prev, out).approvals).toBeNull()
    // even when edit auto-approve would keep the approvals for an amount change this small
    expect(expenseEditPatch(prev, out, { keepApprovals: true }).approvals).toBeNull()
    const autoG = { ...g50, editAutoApprove: 1000 }
    expect(prepareExpenseSave(prev, emiTpl({ date: '2025-10-01', amount: 10001, paidBy: { a: 10001 } }), autoG, 'uc').approvals).toBeUndefined()
  })
  it('edit auto-approve (and its activity line) is judged on the plan’s total, never for a moved plan', () => {
    const autoG = { ...g50, editAutoApprove: 1000 }
    const prev = emiTpl({ date: '2026-10-01', requiresApproval: true, approvals: { ub: true } })
    // The total moves by 12, within the 1,000 allowed, but a new total moves the plan: never auto-approved.
    const small = emiTpl({ date: '2026-10-01', emi: { total: 120012, months: 12, n: 1 } })
    expect(editAutoApprovedFor(prev, small, autoG)).toBe(false) // a new total is a moved plan
    // Instalment 1 edited by a paisa with the same plan: the plan's total didn't change, so nothing was auto-approved.
    const instalment = emiTpl({ date: '2026-10-01', amount: 10001, paidBy: { a: 10001 }, splits: { a: 5001, b: 5000 } })
    expect(editAutoApprovedFor(prev, instalment, autoG)).toBe(false)
    // The date moved with an amount change inside the allowance: never auto-approved.
    expect(editAutoApprovedFor(prev, emiTpl({ date: '2025-10-01', amount: 10001, paidBy: { a: 10001 } }), autoG)).toBe(false)
    // An ordinary expense still is, on its own amount.
    const plainPrev = exp({ amount: 60000, paidBy: { a: 60000 }, splits: { a: 30000, b: 30000 }, requiresApproval: true })
    expect(editAutoApprovedFor(plainPrev, exp({ amount: 60500, paidBy: { a: 60500 }, splits: { a: 30250, b: 30250 } }), autoG)).toBe(true)
  })
  it('a new last date alone is not a move: copies are pinned by n <= months and the date check', () => {
    const prev = emiTpl({ date: '2026-10-01', recurrence: { freq: 'monthly', nextDate: '2026-11-01', until: '2027-09-01' } })
    expect(emiPlanMoved(prev, { ...prev, recurrence: { freq: 'monthly', nextDate: '2026-11-01', until: '2028-09-01' } })).toBe(false)
  })
  it('Undo after Stop (the schedule comes back) is not a move and keeps the approvals', () => {
    const running = emiTpl({
      date: '2026-10-01',
      requiresApproval: true,
      approvals: { ub: true, uc: true },
      recurrence: { freq: 'monthly', nextDate: '2026-11-01', until: '2027-09-01' },
    })
    const stopped = { ...running, recurrence: undefined }
    expect(emiPlanMoved(stopped, running)).toBe(false)
    expect(moneyChanged(stopped, running)).toBe(false)
    expect(prepareExpenseSave(stopped, running, g50, 'ua').approvals).toEqual({ ub: true, uc: true })
    expect(expenseEditPatch(stopped, running).approvals).toBeUndefined()
  })
  it('a moved plan above the threshold is marked even if it was not before', () => {
    const prev = emiTpl({ date: '2026-10-01' })
    expect(prepareExpenseSave(prev, emiTpl({ date: '2025-10-01' }), g50, 'ua').requiresApproval).toBe(true)
  })
  it('stopping, paying off or describing a plan, or moving an instalment or an ordinary repeat, is not a move', () => {
    const prev = emiTpl({ date: '2026-10-01', recurrence: { freq: 'monthly', nextDate: '2026-11-01', until: '2027-09-01' } })
    expect(emiPlanMoved(prev, { ...prev, recurrence: undefined })).toBe(false)
    expect(emiPlanMoved(prev, { ...prev, recurrence: { freq: 'monthly', nextDate: '2027-01-01', until: '2027-09-01' } })).toBe(false)
    expect(emiPlanMoved(prev, { ...prev, description: 'Phone' } as Expense)).toBe(false)
    expect(emiPlanMoved({ ...prev, recurringFrom: 'e' }, { ...prev, recurringFrom: 'e', date: '2026-12-01' })).toBe(false)
    expect(emiPlanMoved({ ...prev, emi: undefined }, { ...prev, emi: undefined, date: '2025-10-01' })).toBe(false)
    const plain = exp({ approvals: { ub: true }, requiresApproval: true })
    expect(prepareExpenseSave(plain, exp({ date: '2025-01-01' }), group, 'ua').approvals).toEqual({ ub: true })
  })
})
