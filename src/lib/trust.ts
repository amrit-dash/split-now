import type { Cents, Expense, ExpenseFlag, Group, MemberId, Settlement } from '@/types'
import { type ApprovalGroup, approvalNeeded, editApprovalOutcome, editAutoApproved, groupThreshold } from './approval'
import { activeMembers, isRemoved } from '../../shared/members'
import { PURGE_HOLD_DAYS, purgeHeld, purgeOpensAt, TRASH_DAYS } from '../../shared/group-trash'
import { tuning } from '../../shared/app-tuning'
import { awaitingOk, needsOkOnCreate, settlementCounts } from '../../shared/payment-ok'

/**
 * Trust features that aren't the activity log: soft delete (trash), disputes (flags) and
 * approvals. Pure, so both repos, the hooks and the rules tests agree on the semantics.
 */

export { PURGE_HOLD_DAYS, purgeOpensAt, TRASH_DAYS }
const DAY = 86_400_000

type Trashable = Pick<Expense, 'deletedAt' | 'deletedBy'>

export const isTrashed = (x: Trashable) => typeof x.deletedAt === 'number'
/** Items that count: everything not in the trash. */
export const liveItems = <T extends Trashable>(xs: T[]): T[] => xs.filter((x) => !isTrashed(x))
/** Trashed items still restorable (newest deletion first). */
export const trashedItems = <T extends Trashable>(xs: T[], now = Date.now()): T[] =>
  xs.filter((x) => isTrashed(x) && now - x.deletedAt! < tuning().trashDays * DAY).sort((a, b) => b.deletedAt! - a.deletedAt!)
/** Trashed longer than the trash period (config/app `tuning.trashDays`, 30 by default): due for purging. */
export const expiredTrash = <T extends Trashable>(xs: T[], now = Date.now()): T[] =>
  xs.filter((x) => isTrashed(x) && now - x.deletedAt! >= tuning().trashDays * DAY)
/**
 * What a group's Recently deleted entry shows: nothing while loading, a quiet "empty" line when there is
 * nothing to restore (no sheet to open), or a tappable row with the count.
 */
export function trashEntry(
  trash: { expenses: unknown[]; settlements: unknown[] } | null,
): { kind: 'loading' } | { kind: 'empty' } | { kind: 'items'; count: number } {
  if (!trash) return { kind: 'loading' }
  const count = trash.expenses.length + trash.settlements.length
  return count ? { kind: 'items', count } : { kind: 'empty' }
}
export const daysLeftInTrash = (x: Trashable, now = Date.now()) => Math.max(0, Math.ceil((x.deletedAt! + tuning().trashDays * DAY - now) / DAY))

/**
 * Hard delete is for whoever trashed it, or the group creator, and only once it has been in
 * Recently deleted for PURGE_HOLD_DAYS (matches firestore.rules), so the others always get a week
 * to see a delete and undo it.
 */
export function canPurge(x: Trashable, group: Pick<Group, 'createdBy'>, uid: string, now = Date.now()): boolean {
  return isTrashed(x) && purgeAllowedFor(x, group, uid) && !purgeHeld(x.deletedAt, now)
}

/** Whether this person may ever delete it for good (ignoring the first-week hold): for showing when they can. */
export const purgeAllowedFor = (x: Trashable, group: Pick<Group, 'createdBy'>, uid: string): boolean => x.deletedBy === uid || group.createdBy === uid

/**
 * The group's own threshold, else its currency's default (src/lib/approval.ts; firestore.rules
 * approvalThresholdOf carries the same table). No rate here: an off-table currency gets the flat
 * fallback, as in the rules.
 */
export const thresholdOf = groupThreshold

type ApprovalPolicy = ApprovalGroup

/** Whether an expense of this amount must be approved in this group (amount strictly above the threshold). */
export const needsApproval = approvalNeeded

/** Charged members (with an account, other than the author) who still have to approve. */
export function pendingApprovers(e: Pick<Expense, 'requiresApproval' | 'approvals' | 'splits' | 'createdBy'>, g: Pick<Group, 'members'>): MemberId[] {
  if (!e.requiresApproval) return []
  return Object.entries(e.splits)
    .filter(([id, v]) => {
      const u = g.members[id]?.uid
      // Someone who left can't approve any more (the same rule as shared/balances-core.ts).
      return v > 0 && !!u && u !== e.createdBy && !e.approvals?.[u] && !isRemoved(g.members[id])
    })
    .map(([id]) => id)
}

/** Pending expenses are listed but left out of balances until everyone charged approves. */
export const isPending = (e: Expense, g: Pick<Group, 'members'>) => !isTrashed(e) && pendingApprovers(e, g).length > 0

export function awaitingMyApproval(e: Expense, g: Pick<Group, 'members'>, uid: string): boolean {
  return !isTrashed(e) && pendingApprovers(e, g).some((id) => g.members[id]?.uid === uid)
}

/** Expenses that count towards balances: not trashed and not pending approval. */
export function countedExpenses(expenses: Expense[], g: Pick<Group, 'members'>): Expense[] {
  return expenses.filter((e) => !isTrashed(e) && !isPending(e, g))
}
/** Payments that count towards balances: not trashed and not waiting for the payee's OK (shared/payment-ok.ts). */
export const countedSettlements = (s: Settlement[], g: Pick<Group, 'members'>) => s.filter((x) => settlementCounts(x, g.members))

/** Payments waiting for the payee's OK (listed, not counted). */
export const waitingSettlements = (s: Settlement[], g: Pick<Group, 'members'>) => s.filter((x) => awaitingOk(x, g.members))

/**
 * A new payment as the rules expect it: needsOk exactly when the group asks for the payee's OK and
 * someone else records it (an import by the group's creator never), and none of the fields only
 * the payee or the server set.
 */
export function prepareSettlementSave(s: Settlement, g: Pick<Group, 'members' | 'paymentApproval' | 'createdBy'>, uid: string): Settlement {
  const { needsOk: _n, ok: _o, flag: _f, aiCheck: _a, ...rest } = s
  const creatorImport = !!s.importedFrom && g.createdBy === uid
  return !creatorImport && needsOkOnCreate(g.paymentApproval, s, g.members, uid) ? { ...rest, needsOk: true } : rest
}

/** What `from` has recorded as paid to `to` that is still waiting for the OK (so they don't pay it twice). */
export const waitingTotal = (waiting: Settlement[], from: MemberId, to: MemberId): Cents =>
  waiting.filter((s) => s.from === from && s.to === to).reduce((a, s) => a + s.amount, 0)

export interface PaymentState {
  /** the pill on the payment: waiting, flagged, or cleared by its screenshot */
  pill?: 'needs-ok' | 'flagged' | 'matched'
  /** I am the payee and may confirm it or say it hasn't arrived */
  canDecide: boolean
}

/** What a payment row shows about the recipient's OK (shared/payment-ok.ts). */
export function paymentState(s: Settlement, g: Pick<Group, 'members' | 'paymentApproval'>, uid: string): PaymentState {
  if (!s.needsOk) return { canDecide: false }
  const mine = g.members[s.to]?.uid === uid && !isRemoved(g.members[s.to])
  if (s.flag) return { pill: 'flagged', canDecide: mine }
  if (!s.ok) return { pill: 'needs-ok', canDecide: mine }
  // Cleared by the screenshot: the payee can still say it hasn't arrived.
  return s.ok.via === 'ai' ? { pill: 'matched', canDecide: mine } : { canDecide: false }
}

/** How long a payment cleared by its screenshot stays in the Inbox for the payee to check. */
export const MATCHED_INBOX_DAYS = 7

/**
 * The Inbox's "Payments to confirm": payments waiting for my OK (not ones I said haven't arrived:
 * that was my answer), and ones their screenshot cleared in the last week, which I can still say
 * haven't arrived. Newest first.
 */
export function paymentsToConfirm<G extends Pick<Group, 'members' | 'paymentApproval'>>(
  data: Array<{ group: G; waiting: Settlement[]; settlements: Settlement[] }>,
  uid: string,
  now: number,
): Array<{ s: Settlement; group: G; matched: boolean }> {
  const out: Array<{ s: Settlement; group: G; matched: boolean }> = []
  for (const d of data) {
    for (const s of d.waiting)
      if (paymentState(s, d.group, uid).pill === 'needs-ok' && paymentState(s, d.group, uid).canDecide) out.push({ s, group: d.group, matched: false })
    for (const s of d.settlements) {
      const st = paymentState(s, d.group, uid)
      if (st.pill === 'matched' && st.canDecide && now - (s.ok?.at ?? 0) <= MATCHED_INBOX_DAYS * DAY) out.push({ s, group: d.group, matched: true })
    }
  }
  return out.sort((a, b) => b.s.createdAt - a.s.createdAt)
}

/** Waiting for my OK: I am the payee. */
export const awaitingMyOk = (s: Settlement, g: Pick<Group, 'members' | 'paymentApproval'>, uid: string) =>
  awaitingOk(s, g.members) && g.members[s.to]?.uid === uid

export const flagsOf = (e: Pick<Expense, 'dispute'>): ExpenseFlag[] => Object.values(e.dispute ?? {}).sort((a, b) => a.at - b.at)
export const isDisputed = (e: Pick<Expense, 'dispute'>) => flagsOf(e).length > 0

/** The member id the user would flag as, if they are part of the expense (paid or owe). */
export function flaggableAs(e: Pick<Expense, 'paidBy' | 'splits'>, g: Pick<Group, 'members'>, uid: string): MemberId | undefined {
  const id = Object.entries(activeMembers(g.members)).find(([, m]) => m.uid === uid)?.[0]
  return id && (id in e.splits || id in e.paidBy) ? id : undefined
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
type PlanFields = Pick<Expense, 'date' | 'emi' | 'recurrence' | 'recurringFrom'>
type MoneyFields = Pick<Expense, 'amount' | 'paidBy' | 'splits'> & Partial<PlanFields>
/**
 * An EMI plan (the template) moved: its start date, total or months changed, or it became an
 * EMI. Its instalments are dated from the template, so moving the date back would let a whole
 * new set of instalments in on the old OK; the rules treat it as a money change
 * (firestore.rules emiPlanMoved). Clearing the schedule (Stop, the pay-off) is not a move, and
 * neither is the last date: Undo after Stop brings the schedule back, and copies are pinned by
 * n <= months and the date check anyway, so a new `until` can't let more in.
 */
export function emiPlanMoved(prev: Partial<PlanFields>, next: Partial<PlanFields>): boolean {
  if (!next.emi || next.recurringFrom) return false
  return prev.date !== next.date || prev.emi?.total !== next.emi.total || prev.emi?.months !== next.emi.months
}
/** Who pays/owes what changed, or an EMI's plan moved (approvals given for the old numbers no longer apply). */
export function moneyChanged(prev: MoneyFields, next: MoneyFields) {
  return (
    prev.amount !== next.amount ||
    prev.emi?.total !== next.emi?.total ||
    prev.emi?.months !== next.emi?.months ||
    emiPlanMoved(prev, next) ||
    !same(sortKeys(prev.paidBy), sortKeys(next.paidBy)) ||
    !same(sortKeys(prev.splits), sortKeys(next.splits))
  )
}
/**
 * The amount an approval threshold is judged on: an EMI plan (the template) by its total, since
 * agreeing to instalment 1 is agreeing to the whole plan (owner, 1 Dec 2026). Copies use their own.
 */
export const approvalAmount = (e: Pick<Expense, 'amount' | 'emi' | 'recurringFrom'>): Cents => (e.emi && !e.recurringFrom ? e.emi.total : e.amount)

/**
 * Whether the group's edit auto-approve let this edit's amount change through (approvals stay,
 * and the activity line says "Edit approved automatically"): judged on what the approval was for
 * (approvalAmount: an EMI plan's total), and never for an EMI plan that moved, which always asks again.
 */
export function editAutoApprovedFor(prev: Expense, next: Expense, g: ApprovalPolicy): boolean {
  if (emiPlanMoved(prev, next)) return false
  return editAutoApproved({
    group: g,
    before: { amount: approvalAmount(prev), requiresApproval: prev.requiresApproval },
    after: { amount: approvalAmount(next) },
  })
}
const sortKeys = (r: Record<string, number>) => Object.fromEntries(Object.entries(r).sort(([a], [b]) => a.localeCompare(b)))

/**
 * The document to write when saving an expense from the form. Trust fields come from the
 * stored copy (`prev`), never from the form, so an edit can't wipe someone's flag:
 *  - dispute and trash fields are kept as they are,
 *  - requiresApproval is set on create above the threshold (an EMI plan judged on its total,
 *    approvalAmount); on an edit it follows
 *    editApprovalOutcome (src/lib/approval.ts): 'clear' drops it (at or below the threshold, or
 *    approval off: the expense counts at once), 'keep' leaves it as it was (or sets it for an
 *    EMI plan that moved, emiPlanMoved), 'rerequest' sets it,
 *  - approvals survive unless the money changed or an EMI plan moved (then only the editor's own
 *    stays), except after an amount change the group's edit auto-approve let through ('keep'):
 *    all stay (never for a moved plan),
 *  - `g` undefined means the group isn't known on this device yet: nothing is cleared then,
 *    since the rules would refuse dropping the mark if the group still asks for it.
 */
export function prepareExpenseSave(prev: Expense | undefined, next: Expense, g: ApprovalPolicy | undefined, editorUid: string): Expense {
  const { dispute: _d, approvals: _a, requiresApproval: _r, deletedAt: _t, deletedBy: _b, updatedBy: _u, ...rest } = next
  const out: Expense = { ...rest }
  // Who edited it is whoever saves this edit, never what the form carried; a new expense has none (createdBy says it).
  if (prev) out.updatedBy = editorUid
  if (prev?.dispute && Object.keys(prev.dispute).length) out.dispute = prev.dispute
  if (prev && isTrashed(prev)) {
    out.deletedAt = prev.deletedAt
    out.deletedBy = prev.deletedBy
  }
  const before = prev && { amount: approvalAmount(prev), requiresApproval: prev.requiresApproval }
  const after = { amount: approvalAmount(next) }
  const outcome = g && before ? editApprovalOutcome({ group: g, before, after }) : undefined
  if (!g) {
    if (prev?.requiresApproval) out.requiresApproval = true
  } else if (!prev) {
    if (needsApproval(g, after.amount)) out.requiresApproval = true
  } else if (outcome === 'rerequest' || (outcome === 'keep' && (prev.requiresApproval || emiPlanMoved(prev, next)))) out.requiresApproval = true
  if (prev?.approvals) {
    // A moved plan always asks again, whatever edit auto-approve allows.
    const autoApproved = !!g && editAutoApprovedFor(prev, next, g)
    const kept = moneyChanged(prev, next) && !autoApproved ? (prev.approvals[editorUid] ? { [editorUid]: true as const } : undefined) : prev.approvals
    if (kept && Object.keys(kept).length) out.approvals = kept
  }
  return out
}

/** Fields with their own writes (flag, approve, trash): an edit never carries them. */
export const TRUST_FIELDS = ['dispute', 'approvals', 'deletedAt', 'deletedBy'] as const

export interface ExpenseEditPatch {
  /** fields whose value changed, with the new value */
  set: Record<string, unknown>
  /** fields present before that the edit removes */
  unset: string[]
  /**
   * What to write to `approvals`: untouched (undefined) when the money is the same, so an
   * approval that landed on the server after `prev` was cached survives; the editor's own
   * approval (or nothing) when the money changed, which also clears approvals this device
   * hasn't seen yet, as they were given for the old numbers. Untouched too after an amount
   * change edit auto-approve let through (`keepApprovals`).
   */
  approvals?: Record<string, true> | null
}

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/**
 * The minimal update that turns the stored `prev` into `next` (the output of prepareExpenseSave),
 * so a save only touches what the form changed and never overwrites concurrent trust writes
 * with stale copies. `requiresApproval` is added or removed like any other field: prepareExpenseSave
 * only drops it when the amount is no longer above the group's threshold, which the rules check.
 */
export function expenseEditPatch(prev: Expense, next: Expense, opts: { keepApprovals?: boolean } = {}): ExpenseEditPatch {
  const skip = new Set<string>([...TRUST_FIELDS, 'id'])
  const set: Record<string, unknown> = {}
  const unset: string[] = []
  const a = prev as unknown as Record<string, unknown>
  const b = next as unknown as Record<string, unknown>
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (skip.has(k) || sameValue(a[k], b[k])) continue
    if (b[k] === undefined) unset.push(k)
    else set[k] = b[k]
  }
  const out: ExpenseEditPatch = { set, unset }
  if (moneyChanged(prev, next) && (!opts.keepApprovals || emiPlanMoved(prev, next)))
    out.approvals = next.approvals && Object.keys(next.approvals).length ? next.approvals : null
  return out
}

/** An imported settlement starts live (never in the trash). */
export function prepareImportedSettlement(s: Settlement): Settlement {
  const { deletedAt: _t, deletedBy: _b, ...rest } = s
  return rest
}

/**
 * A generated recurring copy never inherits flags, approvals, trash or the receipt from its
 * template. Also used for imported rows: like any new expense, one above the group's approval
 * threshold is marked requiresApproval (the rules require it on every create).
 */
export function prepareOccurrence(o: Expense, g: ApprovalPolicy): Expense {
  // Nor the template's receipt or photos: the copy has no image of its own (purging it must not delete the template's).
  // Nor who last edited the template: a copy is new, and the rules refuse a new expense that names an editor.
  const {
    dispute: _d,
    approvals: _a,
    requiresApproval: _r,
    deletedAt: _t,
    deletedBy: _b,
    receiptUrl: _u,
    receiptPath: _p,
    photos: _ph,
    updatedBy: _e,
    ...rest
  } = o
  // An EMI instalment inherits the plan's OK (the template was judged on the total).
  return !o.emi && needsApproval(g, o.amount) ? { ...rest, requiresApproval: true } : rest
}

/**
 * An EMI's pay-off ("Pay off the rest now", planPayOff in src/lib/emi.ts) as written: an ordinary
 * create by whoever taps it (their createdBy), carrying none of the template's trust fields, editor,
 * schedule or photos, and never its own OK (it inherits the approved plan; the rules refuse
 * approvals, flags or trash fields on a create and an editor on a new expense).
 */
export function preparePayOff(o: Expense, uid: string): Expense {
  const { recurrence: _s, ...rest } = prepareOccurrence(o, {})
  const { requiresApproval: _r, ...out } = rest
  return { ...out, createdBy: uid }
}

/**
 * Groups someone else moved to Recently deleted that are still restorable, newest first: the
 * Inbox shows them with Restore, so a group deleted under you is never just gone.
 */
export const groupsDeletedByOthers = <G extends Trashable>(groups: readonly G[], uid: string, now = Date.now()): G[] =>
  trashedItems(groups.filter((g) => isTrashed(g) && g.deletedBy !== uid) as G[], now)
