import type { Cents, Expense, Group, MemberId, SplitInput } from '@/types'
import { reallocate } from './fx'
import { todayISO } from './id'
import { formatEmiMoney, formatMoney } from './money'
import { emiPart, nthOccurrence, planCatchUp } from './recurrence'
import { allocate } from './splits'
import { isDisputed, isTrashed, pendingApprovers } from './trust'

export const EMI_MIN_MONTHS = 2
export const EMI_MAX_MONTHS = 60

/** A pay-off for a plan that has already ended (paid off, stopped or run its course, maybe on another phone). */
export const EMI_ENDED = 'This EMI has already ended.'
/** A pay-off the rules would refuse (an instalment was edited down): said before anything is written. */
export const EMI_PAYOFF_MISMATCH = 'The instalments no longer add up to the plan, so it can’t be paid off here'

/**
 * Instalment `k` (1-based) of `total` over `months`. The remainder goes one minor unit at a time
 * to the earliest instalments, so the instalments always add up to the total exactly.
 */
export function emiInstalment(total: Cents, months: number, k: number): Cents {
  const base = Math.floor(total / months)
  const extra = total - base * months
  return k <= extra ? base + 1 : base
}

/** Date of the last instalment: the month-end-clamping monthly schedule, `months` instalments long. */
export function emiUntil(start: string, months: number): string {
  return nthOccurrence(start, 'monthly', months - 1)
}

/** The template plus its copies that are not in the trash. */
export function emiInstalments(template: Expense, all: Expense[]): Expense[] {
  return [template, ...all.filter((e) => e.recurringFrom === template.id && !isTrashed(e))]
}

export interface EmiProgress {
  added: number
  paid: Cents
  left: Cents
  paidOff: boolean
  ended: boolean
}

/**
 * Where a plan stands, worked out from the expenses themselves so a deleted instalment honestly
 * raises "left". `added` counts the template as the first instalment ("3 of 12 added").
 */
export function emiProgress(template: Expense, all: Expense[]): EmiProgress {
  const parts = emiInstalments(template, all)
  const paid = parts.reduce((s, e) => s + e.amount, 0)
  const left = (template.emi?.total ?? 0) - paid
  const paidOff = parts.some((e) => e.emi?.payoff)
  return { added: parts.length, paid, left, paidOff, ended: paidOff || left <= 0 || !template.recurrence }
}

/**
 * Whether catch-up must leave this EMI template alone. A phone with old data still sees
 * `recurrence` after someone paid the plan off, so the pay-off copy and what's left are checked
 * too, not just the recurrence. A plan waiting for its OK, or flagged, adds nothing until then;
 * without the members (group not loaded yet) that can't be judged, so a plan that needs an OK
 * waits for the next snapshot.
 */
export function emiCatchUpBlocked(template: Expense, all: Expense[], members?: Group['members']): boolean {
  if (all.some((e) => e.id === `${template.id}_payoff`)) return true
  if (emiProgress(template, all).left <= 0) return true
  // A flagged plan pauses until the flag is resolved, like one waiting for its OK.
  if (isDisputed(template)) return true
  if (!members) return !!template.requiresApproval
  return pendingApprovers(template, { members }).length > 0
}

/**
 * Rescale a split so it still describes `to` instead of `from` (a pay-off is smaller than a normal
 * instalment). Only amounts scale; percent, shares and the selected list are already relative.
 * Adjustments are signed offsets, which largest-remainder can't take, so they round one by one.
 */
export function scaleSplitInput(input: SplitInput | undefined, from: Cents, to: Cents): SplitInput | undefined {
  if (!input || from === to || from <= 0) return input
  const out: SplitInput = { ...input }
  if (input.exact) {
    const parts = reallocate(input.exact, to)
    out.exact = Object.fromEntries(Object.keys(input.exact).map((id) => [id, parts[id] ?? 0]))
  }
  if (input.adjust) out.adjust = Object.fromEntries(Object.entries(input.adjust).map(([id, v]) => [id, Math.round((v * to) / from)]))
  if (input.items) {
    const parts = allocate(
      to,
      input.items.map((it, i) => [String(i), it.amount]),
    )
    out.items = input.items.map((it, i) => ({ ...it, amount: parts[String(i)] ?? 0 }))
  }
  return out
}

/** A split input without the EMI plan's payers (a copy, a pay-off or a one-off made from the plan). */
export function withoutPayers<T extends SplitInput | undefined>(input: T): T {
  if (!input?.payers) return input
  const { payers: _p, ...rest } = input
  return rest as T
}

/**
 * What an approver is agreeing to on an EMI plan (the template): the whole plan, since that is what
 * the approval threshold judges ("EMI · ₹60,000 over 12 months"). Nothing for an instalment.
 */
export function emiApprovalLine(e: Pick<Expense, 'emi' | 'recurringFrom'>, currency: string): string | undefined {
  if (!e.emi || e.recurringFrom) return undefined
  return `EMI · ${formatEmiMoney(e.emi.total, currency)} over ${e.emi.months} months`
}

/**
 * The Inbox approval row's title: an EMI plan shows just its description, since the line under it
 * (emiApprovalLine) carries the money and an instalment beside the name would be cut off on a phone.
 */
export function approvalRowTitle(e: Pick<Expense, 'description' | 'amount' | 'emi' | 'recurringFrom'>, currency: string): string {
  return e.emi && !e.recurringFrom ? e.description : `${e.description} · ${formatMoney(e.amount, currency)}`
}

/** My share of an expense waiting for my OK, as its approval row and button say it: monthly on an EMI plan. */
export function shareText(e: Pick<Expense, 'emi' | 'recurringFrom'>, share: Cents, currency: string): string {
  return e.emi && !e.recurringFrom ? `${formatEmiMoney(share, currency)} a month` : formatMoney(share, currency)
}

/** The Approve button on an expense waiting for my OK: my share, and for an EMI plan that it's monthly. */
export function approveLabel(e: Pick<Expense, 'emi' | 'recurringFrom'>, share: Cents, currency: string): string {
  return e.emi && !e.recurringFrom ? `Approve ${shareText(e, share, currency)}` : `Approve ${shareText(e, share, currency)} share`
}

export const EMI_RESTORE_CHANGED = 'This instalment belongs to the plan before it was changed, so it can’t come back'
export const EMI_RESTORE_PAID_OFF = 'This EMI was paid off after this instalment was deleted, so it can’t come back'
export const EMI_RESTORE_OVER = 'Bringing this back would take the plan past its total'

/**
 * Why a trashed EMI instalment can't be restored, or null when it can (anything else always can).
 * Not once its plan changed: its total, months or start date (an instalment's date is fixed by
 * the start, so a moved plan has its own instalment n under another id); it was worked out for the
 * old plan. Not once the plan was paid off (the pay-off already counted what this instalment was).
 * And never when it would take the plan past its total (say another instalment was edited up and
 * the last one added since). A pay-off itself skips the date and paid-off checks. Without the
 * template on this phone there is nothing to check against.
 */
export function emiRestoreRefusal(item: Pick<Expense, 'id' | 'emi' | 'recurringFrom' | 'date' | 'amount'> | undefined, all: Expense[]): string | null {
  if (!item?.emi || !item.recurringFrom) return null
  const template = all.find((e) => e.id === item.recurringFrom)
  if (!template?.emi) return null
  if (template.emi.total !== item.emi.total || template.emi.months !== item.emi.months) return EMI_RESTORE_CHANGED
  if (!item.emi.payoff && item.date !== nthOccurrence(template.date, 'monthly', item.emi.n - 1)) return EMI_RESTORE_CHANGED
  if (!item.emi.payoff && all.some((e) => e.id === `${item.recurringFrom}_payoff`)) return EMI_RESTORE_PAID_OFF
  // what's left without it (it's in the trash, so emiProgress doesn't count it)
  const others = all.filter((e) => e.id !== item.id)
  if (emiProgress(template, others).left - item.amount < 0) return EMI_RESTORE_OVER
  return null
}

export function emiLabel(e: Pick<Expense, 'emi'>): string | undefined {
  if (!e.emi) return undefined
  return e.emi.payoff ? 'EMI paid off' : `EMI ${e.emi.n} of ${e.emi.months}`
}

/** The short label on a list row ("EMI 3/12"), where the full one doesn't fit. */
export function emiChip(e: Pick<Expense, 'emi'>): string | undefined {
  if (!e.emi) return undefined
  return e.emi.payoff ? 'EMI paid off' : `EMI ${e.emi.n}/${e.emi.months}`
}

export interface EmiPayOff {
  /** Regular instalments due by today and not added yet: written first, in the same batch. */
  occurrences: Expense[]
  /** What's left, dated today, as the last part of the plan. */
  payoff: Expense
  /** The template with its schedule cleared: the plan has ended. */
  template: Expense
}

/**
 * "Pay off the rest now". It can't wait for the fire-and-forget catch-up, so any instalment that
 * is due and not yet here is worked out (planCatchUp) and counted before what's left, so nothing
 * is counted twice; one already in the list (another phone added it) is neither written again
 * nor counted again. The pay-off has a fixed id, so two people tapping at once write one
 * document. Null when there is nothing to pay off: no plan, no schedule (stopped or ended; the
 * rules refuse it then), already paid off, nothing left, or a pay-off the rules would refuse
 * (payOffFits: an instalment was edited down). Who creates it is the repo's job.
 */
export function planPayOff(template: Expense, all: Expense[], today: string, now = Date.now(), order?: MemberId[]): EmiPayOff | null {
  const p = payOffDraft(template, all, today, now, order)
  return p && payOffFits(p.payoff, template) ? p : null
}

/**
 * planPayOff without the rules' bound: what the pay-off would be (for the card's reason, and the
 * rules tests). `order` is the group's member order, for the odd paisa (emiPart).
 */
export function payOffDraft(template: Expense, all: Expense[], today: string, now = Date.now(), order?: MemberId[]): EmiPayOff | null {
  const emi = template.emi
  if (!emi || template.recurringFrom || !template.recurrence) return null
  const progress0 = emiProgress(template, all)
  if (progress0.paidOff || progress0.left <= 0) return null
  const known = new Set(all.map((e) => e.id))
  // Capped at what's left like catch-up's (an instalment edited up), so the two never disagree.
  const occurrences = (planCatchUp(template, today, now, { order, all })?.occurrences ?? []).filter((o) => !known.has(o.id))
  const { added, left, paidOff } = emiProgress(template, [...all, ...occurrences])
  if (paidOff || left <= 0) return null
  const { recurrence: _r, receiptUrl: _u, receiptPath: _p, photos: _ph, ...rest } = template
  const base: Expense = { ...rest, id: `${template.id}_payoff`, date: today, recurringFrom: template.id, createdAt: now, updatedAt: now }
  const payoff = emiPart(template, base, left, { total: emi.total, months: emi.months, n: added + 1, payoff: true }, order)
  return { occurrences, payoff, template: { ...template, recurrence: undefined } }
}

/**
 * Whether an EMI template's schedule may be put back (the Undo after Stop): not once the plan has a
 * pay-off, which ended it for good (firestore.rules refuses `recurrence` coming back then too).
 * Anything that isn't an EMI template can always repeat again.
 */
export function emiCanRestart(template: Pick<Expense, 'id' | 'emi' | 'recurringFrom'>, all: Pick<Expense, 'id'>[]): boolean {
  if (!template.emi || template.recurringFrom) return true
  const payoff = `${template.id}_payoff`
  return !all.some((e) => e.id === payoff)
}

export type EmiCardState = 'running' | 'stopped' | 'paidOff' | 'done'

export interface EmiCardText {
  state: EmiCardState
  title: string
  /** Progress under the title, on a running plan only. */
  detail?: string
  /** Whether to offer Pay off the rest now (the rules would refuse it otherwise). */
  canPayOff: boolean
  /** Why a running plan can't be paid off here, when it isn't obvious (the instalments no longer add up). */
  payOffNote?: string
}

/**
 * What the template's EMI card says. Pay off the rest now is offered only while the plan runs,
 * isn't in the trash, isn't waiting for its OK or flagged (the rules refuse a pay-off then, as
 * they refuse the catch-up), and planPayOff has something to write today: not when the last
 * instalment is due today (catch-up adds it and nothing is left), nor when the rules would refuse
 * it (then the card says why).
 */
export function emiCard(
  template: Expense,
  all: Expense[],
  members: Group['members'] | undefined,
  money: (c: Cents) => string,
  date: (iso: string) => string,
  today = todayISO(),
): EmiCardText {
  const emi = template.emi
  if (!emi) return { state: 'done', title: '', canPayOff: false }
  const { added, left, paidOff } = emiProgress(template, all)
  const of = `${added} of ${emi.months}`
  if (paidOff) return { state: 'paidOff', title: `Paid off · ${of}`, canPayOff: false }
  if (left <= 0) return { state: 'done', title: `Done · ${of}`, canPayOff: false }
  if (!template.recurrence) return { state: 'stopped', title: `Stopped · ${of} added`, canPayOff: false }
  const card: EmiCardText = {
    state: 'running',
    title: `EMI · ${money(emiInstalment(emi.total, emi.months, emi.months))} a month`,
    detail: `${of} added · ${money(left)} left · next on ${date(template.recurrence.nextDate)}`,
    canPayOff: false,
  }
  if (isTrashed(template) || emiCatchUpBlocked(template, all, members)) return card
  const draft = payOffDraft(template, all, today)
  if (!draft) return card
  if (!payOffFits(draft.payoff, template)) return { ...card, payOffNote: EMI_PAYOFF_MISMATCH }
  return { ...card, canPayOff: true }
}

/**
 * Why a repo refuses a pay-off before writing anything, checked against the stored template: the
 * plan ended (stopped, paid off, in the trash), or the rules would refuse it (payOffFits). In
 * production the write is fire-and-forget, so without this a refused pay-off would show as done first.
 */
export function payOffRefusal(stored: Expense | undefined, payoff: Pick<Expense, 'amount' | 'emi'>): string | null {
  if (!stored || stored.deletedAt || !stored.recurrence) return EMI_ENDED
  return payOffFits(payoff, stored) ? null : EMI_PAYOFF_MISMATCH
}

/**
 * The bound firestore.rules puts on a pay-off (newCopyOk): part of the template's plan, after
 * instalment 1, and at most what's left after n - 1 instalments of at least floor(total / months).
 * It fails when an instalment was edited down (the honest "left" is then more than the bound).
 */
export function payOffFits(payoff: Pick<Expense, 'amount' | 'emi'>, template: Pick<Expense, 'emi'>): boolean {
  const p = payoff.emi
  const t = template.emi
  if (!p?.payoff || !t || p.total !== t.total || p.months !== t.months || p.n < 2) return false
  return payoff.amount > 0 && payoff.amount + (p.n - 1) * Math.floor(t.total / t.months) <= t.total
}
