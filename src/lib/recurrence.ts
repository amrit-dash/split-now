import type { Expense, Group, MemberId, Recurrence, RecurrenceFreq, SplitInput } from '@/types'
import { expenseMemberIds, orderMembers } from './members'
import { emiInstalment, emiProgress, scaleSplitInput, withoutPayers } from './emi'
import { reallocate } from './fx'
import { computeSplits, SplitError } from './splits'

/**
 * Recurring expenses without a server.
 *
 * A *template* expense carries `recurrence`. Whenever a member opens the group, the client
 * asks `dueOccurrences(template, today)` which dates are due, writes one copy per date with
 * a deterministic id (`occurrenceId`), and advances `recurrence.nextDate`. Two clients
 * catching up at the same moment write the same ids, so nothing is duplicated.
 *
 * Occurrence dates are always computed from the template's own `date` (the anchor), never
 * from the previous occurrence, so month-end clamping doesn't drift:
 * Jan 31 → Feb 28 (29 in leap years) → Mar 31 → Apr 30 …
 */

export const FREQ_LABEL: Record<RecurrenceFreq, string> = {
  weekly: 'Weekly',
  fortnightly: 'Fortnightly',
  monthly: 'Monthly',
  yearly: 'Yearly',
}

/** Upper bound on occurrences created in one catch-up (e.g. a weekly bill left for years). */
export const MAX_CATCH_UP = 120

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/

function parts(iso: string): [number, number, number] {
  const m = ISO.exec(iso)
  if (!m) throw new Error(`Invalid date: ${iso}`)
  return [Number(m[1]), Number(m[2]), Number(m[3])]
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0')
const fmt = (y: number, m: number, d: number) => `${pad(y, 4)}-${pad(m)}-${pad(d)}`

export function daysInMonth(year: number, month: number): number {
  // month is 1-12; day 0 of the next month is the last day of this one.
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

function addDays(iso: string, days: number): string {
  const [y, m, d] = parts(iso)
  const t = new Date(Date.UTC(y, m - 1, d + days))
  return fmt(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate())
}

function addMonths(iso: string, months: number): string {
  const [y, m, d] = parts(iso)
  const idx = y * 12 + (m - 1) + months
  const ny = Math.floor(idx / 12)
  const nm = (idx % 12) + 1
  return fmt(ny, nm, Math.min(d, daysInMonth(ny, nm)))
}

/** The n-th occurrence (n = 0 is the anchor itself). */
export function nthOccurrence(anchor: string, freq: RecurrenceFreq, n: number): string {
  switch (freq) {
    case 'weekly':
      return addDays(anchor, 7 * n)
    case 'fortnightly':
      return addDays(anchor, 14 * n)
    case 'monthly':
      return addMonths(anchor, n)
    case 'yearly':
      return addMonths(anchor, 12 * n)
  }
}

/** The first occurrence after the anchor, i.e. the initial `nextDate` for a new template. */
export function firstNextDate(anchor: string, freq: RecurrenceFreq): string {
  return nthOccurrence(anchor, freq, 1)
}

/** The first occurrence after the anchor (n >= 1) that falls strictly after `after`. */
export function nextAfter(anchor: string, freq: RecurrenceFreq, after: string): string {
  let n = 1
  let d = nthOccurrence(anchor, freq, n)
  while (d <= after && n < 100_000) d = nthOccurrence(anchor, freq, ++n)
  return d
}

export interface DueResult {
  /** Dates (yyyy-mm-dd, ascending) that should exist as occurrences now. */
  dates: string[]
  /**
   * The template's new recurrence after catching up: `nextDate` advanced past `today`,
   * or `undefined` when the series has ended (past `until`).
   * Equal to the input recurrence when nothing changed.
   */
  recurrence: Recurrence | undefined
  /** True when `recurrence` differs from the template's current value. */
  changed: boolean
}

/**
 * Pure: which occurrences of `template` are due on or before `today`, and what the
 * template's recurrence should become afterwards.
 */
export function dueOccurrences(template: Pick<Expense, 'date' | 'recurrence'>, today: string): DueResult {
  const r = template.recurrence
  if (!r) return { dates: [], recurrence: undefined, changed: false }
  const anchor = template.date

  // Find the occurrence index that nextDate points at. nextDate normally lands exactly on
  // an occurrence; if it was hand-edited, resume at the first occurrence on/after it.
  let n = 1
  while (nthOccurrence(anchor, r.freq, n) < r.nextDate && n < 100_000) n++

  const dates: string[] = []
  let next = nthOccurrence(anchor, r.freq, n)
  while (next <= today && (!r.until || next <= r.until) && dates.length < MAX_CATCH_UP) {
    dates.push(next)
    n++
    next = nthOccurrence(anchor, r.freq, n)
  }

  if (r.until && next > r.until) {
    return { dates, recurrence: undefined, changed: true }
  }
  const recurrence: Recurrence = { ...r, nextDate: next }
  return { dates, recurrence, changed: next !== r.nextDate }
}

export function occurrenceId(templateId: string, date: string): string {
  return `${templateId}_${date}`
}

/**
 * Build the concrete expense for one occurrence of a template. The receipt (URL and Storage
 * path) belongs to the template: a copy carrying the path would delete the template's image
 * when purged or when a photo is attached to it. `order` is the group's member order
 * (memberOrder), which an EMI copy's shares use for the odd paisa, as the form does.
 */
export function makeOccurrence(template: Expense, date: string, now = Date.now(), order?: MemberId[]): Expense {
  const { recurrence: _r, receiptUrl: _receipt, receiptPath: _path, photos: _photos, ...rest } = template
  const copy: Expense = {
    ...rest,
    id: occurrenceId(template.id, date),
    date,
    recurringFrom: template.id,
    createdAt: now,
    updatedAt: now,
  }
  return template.emi ? emiCopy(template, copy, order) : copy
}

/** Index of `date` in the series anchored at `anchor` (0 is the anchor itself). */
function occurrenceIndex(anchor: string, freq: RecurrenceFreq, date: string): number {
  let n = 0
  while (nthOccurrence(anchor, freq, n) < date && n < 100_000) n++
  return n
}

/**
 * An EMI copy is instalment n, numbered by its date (the template is 1) rather than by counting
 * the copies, so a deleted instalment or two phones catching up never shift the numbers. Its
 * amount is that instalment's share of the total, and who paid is scaled to it.
 *
 * The template's split input is in total units, so it is scaled from the total once, and the
 * shares are worked out from that scaled input the way the form does. Scaling the template's
 * shares (already rounded once to instalment 1) would round twice and could differ from the
 * input by a paisa, so opening an unchanged instalment and saving it would move money.
 */
function emiCopy(template: Expense, copy: Expense, order?: MemberId[]): Expense {
  const emi = template.emi!
  const n = occurrenceIndex(template.date, template.recurrence?.freq ?? 'monthly', copy.date) + 1
  return emiPart(template, copy, emiInstalment(emi.total, emi.months, n), { total: emi.total, months: emi.months, n }, order)
}

/**
 * `copy` turned into one part of the template's EMI plan worth `amount` (an instalment, or the
 * pay-off): who paid and the shares scaled to it, the shares worked out from the split input the
 * way emiCopy explains. The odd paisa goes the way the form sends it: by the group's member order
 * (`order`), else by member id, never by the order the template's keys happen to be stored in, so
 * opening an unchanged instalment and saving it moves nothing.
 */
export function emiPart(template: Expense, copy: Expense, amount: number, emi: NonNullable<Expense['emi']>, order?: MemberId[]): Expense {
  const total = template.emi?.total ?? template.amount
  // The plan's payers in total units (SplitInput.payers) only seed the template's form: a part's
  // own paidBy says who paid it, so it doesn't carry them.
  const splitInput = withoutPayers(scaleSplitInput(template.splitInput, total, amount) ?? template.splitInput)
  const out: Expense = { ...copy, amount, splitInput, emi }
  if (amount !== template.amount) out.paidBy = reallocate(template.paidBy, amount)
  try {
    out.splits = computeSplits(amount, template.splitType, splitInput, splitMembers(template.splits, splitInput, order))
  } catch (e) {
    // An input the form would refuse (someone's item left the group): keep the old scaling rather than skip the instalment.
    if (!(e instanceof SplitError)) throw e
    out.splits = reallocate(template.splits, amount)
  }
  return out
}

/**
 * Everyone a split names, in the order computeSplits hands out the odd paisa: the group's member
 * order where it's known (people it doesn't list after, by id), else by id.
 */
function splitMembers(splits: Expense['splits'], input: SplitInput, order?: MemberId[]): MemberId[] {
  const ids = [
    ...Object.keys(splits),
    ...(input.selected ?? []),
    ...(input.items ?? []).flatMap((it) => it.members),
    ...[input.exact, input.percent, input.shares, input.adjust].flatMap((r) => Object.keys(r ?? {})),
  ]
  const rank = new Map((order ?? []).map((id, i) => [id, i]))
  const at = (id: MemberId) => rank.get(id) ?? Number.MAX_SAFE_INTEGER
  return [...new Set(ids)].sort((a, b) => at(a) - at(b) || (a < b ? -1 : a > b ? 1 : 0))
}

/**
 * The member order catch-up gives an EMI copy's odd paisa by: the form's (people by name), so an
 * unchanged edit moves nothing. Not in a private group that's locked on this phone: its names are
 * scrambled there, so every phone would sort them differently; it falls back to member ids, the
 * same everywhere. Nothing without the members.
 */
export function catchUpOrder(group: Pick<Group, 'members' | 'vault'> | null | undefined, template: Expense, unlocked: boolean): MemberId[] | undefined {
  if (!group?.members || (group.vault && !unlocked)) return undefined
  return orderMembers(group.members, expenseMemberIds(template))
}

export interface CatchUpOpts {
  /** The group's member order (memberOrder), for an EMI copy's odd paisa, as the form uses it. */
  order?: MemberId[]
  /** The group's expenses: an EMI's new copies are capped at what's left of its total (emiCapToLeft). */
  all?: Expense[]
}

/** Everything a client needs to write to catch a template up, or null if nothing is due. */
export function planCatchUp(template: Expense, today: string, now = Date.now(), opts: CatchUpOpts = {}): { occurrences: Expense[]; template: Expense } | null {
  const due = dueOccurrences(template, today)
  if (!due.dates.length && !due.changed) return null
  const made = due.dates.map((d) => makeOccurrence(template, d, now, opts.order))
  return {
    occurrences: template.emi && opts.all ? emiCapToLeft(template, made, opts.all, opts.order) : made,
    template: { ...template, recurrence: due.recurrence },
  }
}

/**
 * An EMI's new copies, each at most what's left of the plan's total: an instalment edited up
 * leaves less for the rest, so the last copy is smaller (its shares worked out again, emiPart) and
 * any after it aren't added. What's left is counted without the copies being written, so one
 * another phone already added isn't counted twice.
 */
export function emiCapToLeft(template: Expense, copies: Expense[], all: Expense[], order?: MemberId[]): Expense[] {
  const ids = new Set(copies.map((c) => c.id))
  let left = emiProgress(
    template,
    all.filter((e) => !ids.has(e.id)),
  ).left
  const out: Expense[] = []
  for (const c of copies) {
    if (left <= 0 || !c.emi) break
    const part = c.amount <= left ? c : emiPart(template, c, left, c.emi, order)
    out.push(part)
    left -= part.amount
  }
  return out
}
