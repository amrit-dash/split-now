import type { Cents, Expense, Group, SplitInput } from '@/types'
import { reallocate } from './fx'
import { nthOccurrence } from './recurrence'
import { allocate } from './splits'
import { isDisputed, isTrashed, pendingApprovers } from './trust'

export const EMI_MIN_MONTHS = 2
export const EMI_MAX_MONTHS = 60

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

export function emiLabel(e: Pick<Expense, 'emi'>): string | undefined {
  if (!e.emi) return undefined
  return e.emi.payoff ? 'EMI paid off' : `EMI ${e.emi.n} of ${e.emi.months}`
}
