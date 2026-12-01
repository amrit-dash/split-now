import type { Capture, Category, Cents, Expense, Group, MemberId, OriginalAmount, Recurrence, RecurrenceFreq, SplitInput, SplitType } from '@/types'
import { CATEGORIES } from './categories'
import { expenseEmoji, guessExpenseIcon, isIcon } from './icons'
import { cleanSvg } from '../../shared/svg-icon'
import { cleanIconImage } from '../../shared/icon-ai'
import { CURRENCIES, formatEmiMoney, formatMoney, fromHundredths, minorDigits } from './money'
import { convertExpense, reallocate, toOriginal, type FxRate } from './fx'
import { EMI_MAX_MONTHS, EMI_MIN_MONTHS, emiInstalment, emiInstalments, emiProgress, emiUntil, scaleSplitInput, withoutPayers } from './emi'
import { formatDate } from './locale'
import { computeSplits, SplitError } from './splits'
import type { ParsedReceipt } from './ocr-parse'
import { suggestCategory, type MerchantMemory } from './merchants'
import type { QuickPrefill } from './nl-expense'
import { sanitizeSplit, type LastSplit, type Suggestion } from './recents'
import { dueOccurrences, FREQ_LABEL, firstNextDate, nextAfter } from './recurrence'
import { groupLabels } from './shortNames'
import { todayISO, uid } from './id'
import { titleCase } from './text'
import { handlersOf, isReceived } from '../../shared/received'

/*
 * The expense form's state machine, kept pure so the trickiest rules in the app (seeding from
 * the last split, switching group, scanned bills, FX, recurrence, edit mode) are unit-tested.
 * The form (src/features/expense-form) is a thin view over `reduce` + the selectors here.
 *
 * Money in a draft is always integer minor units of `draft.cur` (the entry currency), never
 * strings: the inputs keep their own text (src/components/MoneyInput.tsx) and report minor
 * units, so re-rendering never rewrites what is being typed. An absent entry means "empty".
 */

/** Minor units per member; an absent key is an empty field. */
export type Amounts = Partial<Record<MemberId, Cents>>
export type Numbers = Partial<Record<MemberId, number>>

export interface ItemDraft {
  /** stable key for the row (never stored) */
  id: string
  name: string
  /** minor units of the entry currency; undefined while empty */
  amount?: Cents
  members: MemberId[]
  /** portions per member (2 of 3 beers); absent means equal */
  shares?: Record<MemberId, number>
}

export interface SplitDraft {
  /** members included (equal / adjust) */
  selected: MemberId[]
  exact: Amounts
  percent: Numbers
  shares: Numbers
  adjust: Amounts
  items: ItemDraft[]
}

export interface Draft {
  /** entry currency; a foreign one is converted to the group's at a locked rate on save */
  cur: string
  /** minor units of `cur`; undefined while empty */
  amount?: Cents
  description: string
  category: Category
  /** the category was chosen by hand, so typing no longer changes it */
  catTouched: boolean
  /** an icon chosen by hand (one emoji); absent: the automatic one (src/lib/icons.ts expenseEmoji) */
  icon?: string
  /**
   * The automatic icon's AI pick for this description (iconPickAi), asked only when the app's own
   * rules found none. Saved as the icon with `iconAuto`, so Automatic stays chosen; typing drops it.
   */
  autoIcon?: string
  /** an AI-drawn icon (cleaned SVG, shared/svg-icon.ts); shown over `icon`; never in a private group */
  iconSvg?: string
  /** a picture from Draw a picture (a small image data: URL); shown over both; never in a private group */
  iconImage?: string
  date: string
  notes: string
  /**
   * Money received (a refund or reimbursement to share) instead of an expense: `payer` / `payers`
   * are then who received it, and the split is how it's shared (shared/received.ts). Never in a
   * personal group.
   */
  received: boolean
  /** the single payer (or receiver) */
  payer: MemberId
  multiPay: boolean
  /** what each person paid, when several did */
  payers: Amounts
  splitType: SplitType
  split: SplitDraft
  /** a suggestion was just picked: hide the chips until the description is typed again */
  picked: boolean
  repeat: Repeat
  /** last date of the repeat, or '' for never (not used by an EMI, which ends after `months`) */
  until: string
  /** an EMI's number of monthly instalments, as typed ('' while empty) */
  months: string
  /** the exchange rate locked for a foreign-currency expense; null until known */
  fx: FxRate | null
  /** the group (and its currency) the payer and split were seeded for; a different group re-seeds */
  seededFor: { id: string; currency: string }
}

export const SPLIT_TYPE_LABEL: Record<SplitType, string> = {
  equal: 'Split equally',
  exact: 'Exact amounts',
  percent: 'By percentage',
  shares: 'By shares',
  adjust: 'Equal with adjustments',
  itemized: 'Split by items',
}

/**
 * How the draft repeats: a frequency, or an EMI (a total paid in equal monthly instalments,
 * src/lib/emi.ts). EMI is stored here but picked at the top of the form (entryModes), not in Repeat.
 */
export type Repeat = RecurrenceFreq | 'never' | 'emi'

/** Repeat's dropdown in the More card: the frequencies only (EMI is its own choice, owner Dec 2026). */
export const REPEAT_OPTIONS: Repeat[] = ['never', 'weekly', 'fortnightly', 'monthly', 'yearly']

export const REPEAT_LABEL: Record<Repeat, string> = { never: 'Never', ...FREQ_LABEL, emi: 'EMI' }

// ---- Seeding -------------------------------------------------------------------------

export const emptySplit = (order: MemberId[]): SplitDraft => ({ selected: [...order], exact: {}, percent: {}, shares: {}, adjust: {}, items: [] })

const newItem = (it: Partial<ItemDraft> & { members: MemberId[] }): ItemDraft => ({ id: uid('it_'), name: '', ...it })

/** A stored split input (an expense's, or the remembered one) over a blank split. */
export function fromSplitInput(input: SplitInput | undefined, order: MemberId[]): SplitDraft {
  const s = emptySplit(order)
  if (!input) return s
  if (input.selected) s.selected = [...input.selected]
  if (input.exact) s.exact = { ...input.exact }
  if (input.percent) s.percent = { ...input.percent }
  if (input.shares) s.shares = { ...input.shares }
  if (input.adjust) s.adjust = { ...input.adjust }
  if (input.items)
    s.items = input.items.map((it) => newItem({ name: it.name, amount: it.amount, members: [...it.members], shares: it.shares && { ...it.shares } }))
  return s
}

/** Only what the chosen split type uses gets stored (the rest was scratch while switching types). */
export function toSplitInput(s: SplitDraft, t: SplitType): SplitInput {
  const defined = <T>(r: Partial<Record<MemberId, T>>): Record<MemberId, T> =>
    Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined)) as Record<MemberId, T>
  switch (t) {
    case 'equal':
      return { selected: [...s.selected] }
    case 'exact':
      return { exact: defined(s.exact) }
    case 'percent':
      return { percent: defined(s.percent) }
    case 'shares':
      return { shares: defined(s.shares) }
    case 'adjust':
      return { selected: [...s.selected], adjust: defined(s.adjust) }
    case 'itemized':
      return {
        items: s.items.map((it) => ({ name: it.name, amount: it.amount ?? 0, members: [...it.members], ...(it.shares ? { shares: { ...it.shares } } : {}) })),
      }
  }
}

const hasEntries = (r: object) => Object.values(r).some((v) => v !== undefined)

/** When switching split type, pre-fill sensible defaults from what's already chosen. */
export function seedSplit(s: SplitDraft, t: SplitType, order: MemberId[], amount: Cents | undefined, cur?: string): SplitDraft {
  const sel = s.selected.length ? s.selected : [...order]
  switch (t) {
    case 'equal':
    case 'adjust':
      return { ...s, selected: sel }
    case 'shares':
      return hasEntries(s.shares) ? s : { ...s, selected: sel, shares: Object.fromEntries(sel.map((m) => [m, 1])) }
    case 'percent': {
      if (hasEntries(s.percent)) return s
      const each = Math.floor(10000 / sel.length) / 100
      const pct: Numbers = Object.fromEntries(sel.map((m) => [m, each]))
      pct[sel[0]] = Math.round((100 - each * (sel.length - 1)) * 100) / 100
      return { ...s, selected: sel, percent: pct }
    }
    case 'exact': {
      if (hasEntries(s.exact) || !amount || amount <= 0) return { ...s, selected: sel }
      return { ...s, selected: sel, exact: computeSplits(amount, 'equal', { selected: sel }, order, cur) }
    }
    case 'itemized':
      return s.items.length ? s : { ...s, selected: sel, items: [newItem({ amount: amount && amount > 0 ? amount : undefined, members: [...sel] })] }
  }
}

export interface SeedArgs {
  group: Group
  order: MemberId[]
  me: MemberId
  /** the expense being edited */
  existing?: Expense
  /** "Add again": a copy dated today */
  again?: Expense
  /** a captured payment being filed */
  capture?: Capture
  /** Quick add: what the typed or spoken line said (src/lib/nl-expense.ts) */
  quick?: QuickPrefill
  /** notes to start with (an open item's, when it's claimed) */
  notes?: string
  history: Suggestion[]
  /** what this device used last time in this group (src/lib/recents.ts) */
  last: LastSplit
  lastCurrency?: string
  /** the user's merchant → category memory (src/lib/merchants.ts) */
  memory?: MerchantMemory | null
  today?: string
}

/** A stored icon, drawn icon and picture to start from (each checked again); `iconAuto` marks the AI's pick as automatic. */
function iconSeed(src: { icon?: string; iconAuto?: true; iconSvg?: string; iconImage?: string } | undefined): Partial<Draft> {
  if (!src) return {}
  const svg = cleanSvg(src.iconSvg)
  return {
    ...(isIcon(src.icon) ? (src.iconAuto ? { autoIcon: src.icon } : { icon: src.icon }) : {}),
    ...(svg ? { iconSvg: svg } : {}),
    ...(cleanIconImage(src.iconImage) ? { iconImage: src.iconImage } : {}),
  }
}

/**
 * Where the form starts: the expense being edited (in its original currency, with its locked
 * rate), a copy for "add again" (dated today, not repeating), a captured payment (always paid by
 * you), a Quick add line (its amount, people and words), or a blank one seeded from what was
 * used last time in this group, else "you paid, split equally".
 */
export function initialDraft(a: SeedArgs): Draft {
  const { group, order, me, existing, capture, history, last, quick: q } = a
  const src = existing ?? a.again
  const today = a.today ?? todayISO()
  const cur = src ? (src.original?.currency ?? group.currency) : (q?.currency ?? capture?.currency ?? a.lastCurrency ?? group.currency)
  // Money received keeps its receiver in `splits`: that's who the form shows under "Received by".
  const handled = src ? handlersOf(src) : {}
  // An EMI template is edited as its plan: the form shows the total, so who paid is what was typed
  // towards it (emiSeedPayers).
  const plan = existing?.emi && !existing.recurringFrom ? existing.emi : undefined
  const paidBy = src ? (src.original ? toOriginal(handled, src.original) : plan ? emiSeedPayers(existing!) : handled) : {}
  // "Add again" of an EMI template is one instalment, but its stored split input is in total units
  // (and its payers in total units are the plan's, not the one-off's).
  const againPlan = !existing && src?.emi && !src.recurringFrom ? src.emi : undefined
  const srcInput = againPlan ? withoutPayers(scaleSplitInput(src?.splitInput, againPlan.total, src?.amount ?? 0)) : src?.splitInput
  const payerIds = Object.keys(paidBy)
  const multiPay = payerIds.length > 1
  const description = src?.description ?? q?.description ?? capture?.merchant ?? ''
  const suggested = !src && description ? suggestCategory(description, { memory: a.memory, history }) : null
  const quickPeople = q?.participants?.filter((id) => order.includes(id))
  // Exact amounts from the line (Quick add with AI) only when every person is in the group and they add up.
  const quickExact =
    q?.exact && q.amount !== undefined && Object.keys(q.exact).length && Object.keys(q.exact).every((id) => order.includes(id))
      ? Object.values(q.exact).reduce((a, b) => a + b, 0) === q.amount
        ? q.exact
        : undefined
      : undefined
  return {
    cur,
    amount: plan ? plan.total : src ? (src.original?.amount ?? src.amount) : (q?.amount ?? capture?.amount),
    description,
    category: src?.category ?? q?.category ?? suggested ?? 'other',
    catTouched: !!src || !!q?.category,
    // The icon of what it starts from: the expense, or what the prefill carries (a claimed open item keeps its icon).
    ...iconSeed(src ?? q),
    date: existing?.date ?? q?.date ?? capture?.date ?? today,
    notes: src?.notes ?? capture?.note ?? a.notes ?? '',
    received: src ? isReceived(src) : !!q?.received && group.type !== 'personal',
    payer: payerIds[0] ?? (q?.payer && order.includes(q.payer) ? q.payer : !capture && !q && last.payer ? last.payer : me),
    multiPay,
    payers: multiPay ? { ...paidBy } : {},
    splitType: src?.splitType ?? (quickExact ? 'exact' : quickPeople?.length ? 'equal' : (last.splitType ?? 'equal')),
    split: fromSplitInput(
      srcInput ??
        (quickExact
          ? { selected: Object.keys(quickExact), exact: { ...quickExact } }
          : quickPeople?.length
            ? { selected: quickPeople }
            : (last.input ?? { selected: order })),
      order,
    ),
    picked: !!src,
    // A stopped or finished plan still opens as an EMI (it keeps its label); saving doesn't restart it.
    repeat: plan ? 'emi' : (existing?.recurrence?.freq ?? 'never'),
    until: plan ? '' : (existing?.recurrence?.until ?? ''),
    months: plan ? String(plan.months) : '',
    fx: existing?.original ? { rate: existing.original.rate, date: existing.original.rateDate, source: existing.original.source } : null,
    seededFor: { id: group.id, currency: group.currency },
  }
}

// ---- Reducer -------------------------------------------------------------------------

export type Action =
  | { type: 'amount'; amount?: Cents }
  | { type: 'description'; value: string; history: Suggestion[]; memory?: MerchantMemory | null }
  | { type: 'category'; category: Category }
  /** an icon picked in the icon sheet; none goes back to the automatic one. Either drops a drawn icon. */
  | { type: 'icon'; icon?: string }
  /** an AI-drawn icon picked in the icon sheet (drops a picture) */
  | { type: 'iconSvg'; svg: string }
  /** a picture from Draw a picture (drops a drawn icon) */
  | { type: 'iconImage'; image: string }
  /** the AI's pick for the automatic icon; ignored once the description has changed, and its category only while none was chosen */
  | { type: 'autoPick'; title: string; icon?: string; category?: Category }
  | { type: 'received'; on: boolean }
  /** the choice at the top of the form: Money spent, EMI or Money received (entryModes) */
  | { type: 'mode'; mode: EntryMode }
  | { type: 'currency'; cur: string }
  | { type: 'date'; date: string }
  | { type: 'notes'; notes: string }
  | { type: 'repeat'; repeat: Repeat }
  | { type: 'until'; until: string }
  | { type: 'months'; months: string }
  | { type: 'fx'; fx: FxRate | null }
  | { type: 'payer'; id: MemberId }
  | { type: 'multiPay'; on: boolean }
  | { type: 'payerAmount'; id: MemberId; amount?: Cents }
  | { type: 'splitType'; splitType: SplitType; order: MemberId[] }
  | { type: 'selected'; ids: MemberId[] }
  | { type: 'toggleMember'; id: MemberId }
  | { type: 'exact'; id: MemberId; amount?: Cents }
  | { type: 'percent'; id: MemberId; value?: number }
  | { type: 'shares'; id: MemberId; value?: number }
  | { type: 'adjust'; id: MemberId; amount?: Cents }
  | { type: 'items'; items: ItemDraft[] }
  /** the expense moved to another group: keep what was typed, re-seed payer and split from the new members */
  | { type: 'switchGroup'; group: Group; order: MemberId[]; me: MemberId; capture?: Capture; last: LastSplit; lastCurrency?: string }
  /** a scanned bill: total, merchant, date and (when the reader saw one) currency */
  | { type: 'applyReceipt'; parsed: ParsedReceipt; memory?: MerchantMemory | null }
  /** "Assign items myself": the scanned line items become an itemised split */
  | { type: 'assignItems'; items: ParsedReceipt['items']; order: MemberId[] }
  /** a past description: repeat its category, payer and split when they still fit the group */
  | { type: 'pickSuggestion'; s: Suggestion; order: MemberId[]; personal: boolean }

/** Minor units of one currency re-expressed in another's digits (₹12.50 → ¥13), so a typed figure survives a currency switch. */
export function rescaleMinor(v: Cents, from: string, to: string): Cents {
  const dd = minorDigits(to) - minorDigits(from)
  return dd === 0 ? v : Math.round(v * 10 ** dd)
}

const mapAmounts = (r: Amounts, f: (v: Cents) => Cents): Amounts =>
  Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v === undefined ? undefined : f(v)]))

const setEntry = <T>(r: Partial<Record<MemberId, T>>, id: MemberId, v: T | undefined): Partial<Record<MemberId, T>> => {
  const next = { ...r }
  if (v === undefined) delete next[id]
  else next[id] = v
  return next
}

export function reduce(d: Draft, a: Action): Draft {
  switch (a.type) {
    case 'amount':
      return { ...d, amount: a.amount }
    case 'description': {
      // What the user taught the app, then this group's own habit for the description, then the keyword guess.
      const category = d.catTouched ? d.category : (suggestCategory(a.value, { memory: a.memory, history: a.history }) ?? 'other')
      const { autoIcon: _a, ...rest } = d
      return { ...rest, description: a.value, category, picked: false }
    }
    case 'category':
      return { ...d, category: a.category, catTouched: true }
    case 'icon': {
      const { icon: _i, iconSvg: _s, iconImage: _p, ...rest } = d
      return isIcon(a.icon) ? { ...rest, icon: a.icon } : rest
    }
    case 'iconSvg': {
      const svg = cleanSvg(a.svg)
      const { iconImage: _p, ...rest } = d
      return svg ? { ...rest, iconSvg: svg } : d
    }
    case 'iconImage': {
      const image = cleanIconImage(a.image)
      const { iconSvg: _s, ...rest } = d
      return image ? { ...rest, iconImage: image } : d
    }
    case 'autoPick': {
      if (a.title !== d.description) return d
      const category = a.category && a.category in CATEGORIES && !d.catTouched && d.category === 'other' ? a.category : d.category
      return { ...d, ...(isIcon(a.icon) ? { autoIcon: a.icon } : {}), category }
    }
    case 'received':
      // Money received is never an EMI, so a picked EMI goes back to Never.
      return { ...d, received: a.on, repeat: a.on && d.repeat === 'emi' ? 'never' : d.repeat }
    case 'mode':
      // EMI starts at 12 months (the chip picked) unless months were already typed; leaving it repeats never.
      if (a.mode === 'emi') return { ...d, received: false, repeat: 'emi', months: d.months.trim() ? d.months : String(EMI_DEFAULT_MONTHS) }
      return { ...d, received: a.mode === 'received', repeat: d.repeat === 'emi' ? 'never' : d.repeat }
    case 'currency': {
      if (a.cur === d.cur) return d
      const f = (v: Cents) => rescaleMinor(v, d.cur, a.cur)
      return {
        ...d,
        cur: a.cur,
        amount: d.amount === undefined ? undefined : f(d.amount),
        payers: mapAmounts(d.payers, f),
        split: {
          ...d.split,
          exact: mapAmounts(d.split.exact, f),
          adjust: mapAmounts(d.split.adjust, f),
          items: d.split.items.map((it) => ({ ...it, amount: it.amount === undefined ? undefined : f(it.amount) })),
        },
      }
    }
    case 'date':
      return { ...d, date: a.date }
    case 'notes':
      return { ...d, notes: a.notes }
    case 'repeat':
      return { ...d, repeat: a.repeat }
    case 'until':
      return { ...d, until: a.until }
    case 'months':
      return { ...d, months: a.months }
    case 'fx':
      return { ...d, fx: a.fx }
    case 'payer':
      return { ...d, payer: a.id, multiPay: false }
    case 'multiPay':
      // Turning it on starts from the single payer covering the whole amount.
      return a.on === d.multiPay ? d : { ...d, multiPay: a.on, payers: a.on ? (d.amount ? { [d.payer]: d.amount } : {}) : {} }
    case 'payerAmount':
      return { ...d, payers: setEntry(d.payers, a.id, a.amount) }
    case 'splitType':
      return { ...d, splitType: a.splitType, split: seedSplit(d.split, a.splitType, a.order, d.amount, d.cur) }
    case 'selected':
      return { ...d, split: { ...d.split, selected: [...a.ids] } }
    case 'toggleMember': {
      const sel = d.split.selected
      return { ...d, split: { ...d.split, selected: sel.includes(a.id) ? sel.filter((x) => x !== a.id) : [...sel, a.id] } }
    }
    case 'exact':
      return { ...d, split: { ...d.split, exact: setEntry(d.split.exact, a.id, a.amount) } }
    case 'percent':
      return { ...d, split: { ...d.split, percent: setEntry(d.split.percent, a.id, a.value) } }
    case 'shares':
      return { ...d, split: { ...d.split, shares: setEntry(d.split.shares, a.id, a.value) } }
    case 'adjust':
      return { ...d, split: { ...d.split, adjust: setEntry(d.split.adjust, a.id, a.amount) } }
    case 'items':
      return { ...d, split: { ...d.split, items: a.items } }
    case 'switchGroup': {
      if (d.seededFor.id === a.group.id) return d
      // Typing in the old group's own currency: follow the new group's. A foreign currency stays.
      const cur = d.cur === d.seededFor.currency ? (a.lastCurrency ?? a.group.currency) : d.cur
      const base = reduce(d, { type: 'currency', cur })
      return {
        ...base,
        payer: !a.capture && a.last.payer ? a.last.payer : a.me,
        multiPay: false,
        payers: {},
        splitType: a.last.splitType ?? 'equal',
        split: fromSplitInput(a.last.input ?? { selected: a.order }, a.order),
        seededFor: { id: a.group.id, currency: a.group.currency },
      }
    }
    case 'applyReceipt': {
      const p = a.parsed
      const cur = p.currency && CURRENCIES.includes(p.currency) ? p.currency : d.cur
      const base = reduce(d, { type: 'currency', cur })
      // The reader gives hundredths; the group may count in whole yen.
      const total = p.total ? fromHundredths(p.total, cur) : undefined
      const guess = p.merchant ? suggestCategory(p.merchant, { memory: a.memory }) : null
      return {
        ...base,
        amount: total ?? base.amount,
        description: p.merchant ? titleCase(p.merchant) : base.description,
        category: guess && !base.catTouched ? guess : base.category,
        date: p.date ?? base.date,
      }
    }
    case 'assignItems': {
      const items = a.items.map((it) => newItem({ name: it.name, amount: fromHundredths(it.amount, d.cur), members: [...a.order] }))
      return { ...d, splitType: 'itemized', split: { ...d.split, items } }
    }
    case 'pickSuggestion': {
      const next: Draft = { ...d, description: a.s.description, category: a.s.category, picked: true }
      if (a.personal) return next
      // Repeat who paid and how it was split last time (when that still fits the group).
      const payer = Object.keys(a.s.last.paidBy)
      if (payer.length === 1 && a.order.includes(payer[0])) {
        next.payer = payer[0]
        next.multiPay = false
        next.payers = {}
      }
      const sp = sanitizeSplit({ splitType: a.s.last.splitType, input: a.s.last.splitInput }, a.order)
      if (sp.splitType && sp.input) {
        next.splitType = sp.splitType
        next.split = fromSplitInput(sp.input, a.order)
      }
      return next
    }
  }
}

// ---- Selectors -----------------------------------------------------------------------

export const validAmount = (d: Pick<Draft, 'amount'>): d is Draft & { amount: Cents } => d.amount !== undefined && Number.isFinite(d.amount) && d.amount > 0

/** The face the form shows: a chosen icon, else the automatic one (its AI pick when the app's rules found none). */
export const draftEmoji = (d: Pick<Draft, 'icon' | 'autoIcon' | 'description' | 'category'>) => expenseEmoji({ ...d, icon: d.icon ?? d.autoIcon })

/** The Automatic row's emoji: the AI's pick for this description, else the app's own. */
export const draftAutoEmoji = (d: Pick<Draft, 'autoIcon' | 'description' | 'category'>) => d.autoIcon ?? expenseEmoji({ ...d, icon: undefined })

/** The automatic icon may ask AI: nothing chosen, nothing picked yet, and the app's own rules find no icon for the description. */
export const needsAutoPick = (d: Pick<Draft, 'icon' | 'autoIcon' | 'iconSvg' | 'iconImage' | 'description' | 'category'>) =>
  !d.icon && !d.autoIcon && !d.iconSvg && !d.iconImage && !!d.description.trim() && guessExpenseIcon(d.description, d.category) === null

/**
 * The icon as stored (an expense's or, for Save as open item, an item's): the chosen one, else the
 * AI's pick marked `iconAuto`, and a drawn icon or picture (each checked again; none in a private group).
 */
export function draftIconFields(
  d: Pick<Draft, 'icon' | 'autoIcon' | 'iconSvg' | 'iconImage'>,
  vault: boolean,
): { icon?: string; iconAuto?: true; iconSvg?: string; iconImage?: string } {
  const out: { icon?: string; iconAuto?: true; iconSvg?: string; iconImage?: string } = {}
  if (isIcon(d.icon)) out.icon = d.icon
  else if (isIcon(d.autoIcon)) {
    out.icon = d.autoIcon
    out.iconAuto = true
  }
  const svg = vault ? null : cleanSvg(d.iconSvg)
  if (svg) out.iconSvg = svg
  const image = vault ? null : cleanIconImage(d.iconImage)
  if (image) out.iconImage = image
  return out
}

/** No description: a category says enough ("Groceries"); "Other" doesn't. */
export const descriptionOf = (d: Pick<Draft, 'description' | 'category'>) =>
  d.description.trim() || (d.category !== 'other' ? CATEGORIES[d.category].label : '')

export function selectPaidBy(d: Draft, me: MemberId, personal: boolean): Record<MemberId, Cents> {
  if (!validAmount(d)) return {}
  if (personal) return { [me]: d.amount }
  if (!d.multiPay) return { [d.payer]: d.amount }
  return Object.fromEntries(Object.entries(d.payers).filter((e): e is [string, number] => typeof e[1] === 'number' && e[1] > 0))
}

export const sumOf = (r: Partial<Record<string, number>>) => Object.values(r).reduce<number>((s, v) => s + (v ?? 0), 0)

export function selectSplits(d: Draft, order: MemberId[], me: MemberId, personal: boolean): { splits?: Record<MemberId, Cents>; error?: string } {
  if (!validAmount(d)) return {}
  if (personal) return { splits: { [me]: d.amount } }
  try {
    // The message for a short exact split is formatted in the currency being typed.
    return { splits: computeSplits(d.amount, d.splitType, toSplitInput(d.split, d.splitType), order, d.cur) }
  } catch (e) {
    return { error: e instanceof SplitError ? e.message : String(e) }
  }
}

export type ErrorKey = 'amount' | 'description' | 'payers' | 'split' | 'fx' | 'until' | 'months' | 'date' | 'cur' | 'repeat'
export type Errors = Partial<Record<ErrorKey, string>>

export interface DraftCtx {
  group: Group
  order: MemberId[]
  me: MemberId
  personal: boolean
  /** today's local date (an EMI can't start later); defaults to the real one */
  today?: string
  /** the expense being edited */
  existing?: Expense
  /**
   * The group's expenses, so an EMI's plan stays fixed once a second instalment exists and a
   * repeat with copies isn't turned into an EMI. Left out, an edited template counts as having
   * copies (fail closed).
   */
  all?: Expense[]
}

/** An EMI's months as a whole number from 2 to 60, else undefined. */
export function emiMonths(d: Pick<Draft, 'months'>): number | undefined {
  const n = Number(d.months.trim() || Number.NaN)
  return Number.isInteger(n) && n >= EMI_MIN_MONTHS && n <= EMI_MAX_MONTHS ? n : undefined
}

/**
 * Whether an EMI template's plan (total, months, start date and end) is fixed: once a second
 * instalment is added, changing it would leave the added ones wrong. Description, payer and split
 * can still change; they apply to the instalments added from then on.
 */
export function emiLocked(existing?: Expense, all?: Expense[]): boolean {
  if (!existing?.emi || existing.recurringFrom) return false
  return !all || emiInstalments(existing, all).length > 1
}

/**
 * A repeating expense (not an EMI) that already has live copies: those copies sit on the dates an
 * EMI's instalments would take, at the full amount, so it can't become an EMI.
 */
export function repeatHasCopies(existing?: Expense, all?: Expense[]): boolean {
  if (!existing || existing.emi || existing.recurringFrom) return false
  if (!all) return !!existing.recurrence
  return emiInstalments(existing, all).length > 1
}

/** A locked plan's fixed fields (total, months, start date) put back over whatever the draft says. */
function lockedDraft(d: Draft, ctx: DraftCtx): Draft {
  const e = ctx.existing
  if (!e?.emi || !emiLocked(e, ctx.all)) return d
  return { ...d, amount: e.emi.total, months: String(e.emi.months), date: e.date }
}

const EMI_STAYS = 'An EMI can’t change to another repeat. Stop it instead'
const EMI_HAS_COPIES = 'This repeat already has copies. Add the EMI as a new expense'

/** "₹5,000 a month · 12 instalments · last on 5 Nov 2027", with the paise note when the total doesn't divide evenly. */
export function emiSummary(d: Draft, currency: string): string | undefined {
  const months = emiMonths(d)
  if (d.repeat !== 'emi' || !validAmount(d) || !months || d.amount < months) return undefined
  const base = emiInstalment(d.amount, months, months)
  const extra = d.amount % months
  const line = `${formatEmiMoney(base, currency)} a month · ${months} instalments · last on ${formatDate(emiUntil(d.date, months), 'dayYear')}`
  return extra ? `${line} · first ${extra} are ${formatEmiMoney(base + 1, currency)}` : line
}

/** The choice at the top of Add expense: Money spent, EMI (its own mode, owner Dec 2026) or Money received. */
export type EntryMode = 'expense' | 'emi' | 'received'

export const ENTRY_MODE_LABEL: Record<EntryMode, string> = { expense: 'Money spent', emi: 'EMI', received: 'Money received' }

export function entryModeOf(d: Pick<Draft, 'repeat' | 'received'>): EntryMode {
  return d.received ? 'received' : d.repeat === 'emi' ? 'emi' : 'expense'
}

export interface EntryModes {
  mode: EntryMode
  /** the radio group's accessible name; says so when a fixed plan can't switch */
  label: string
  choices: Array<{ value: EntryMode; label: string; disabled: boolean }>
}

/**
 * The Money spent | EMI | Money received control, or undefined when it would offer one choice.
 * EMI shows while the feature is on or the expense already is one (or the draft is one, so the
 * control always shows what's set), never on an instalment copy, and not for a repeat that
 * already has copies (they sit on the instalments' dates). Money received shows when the editor
 * offers it (`received`: the flag, personal wallet, capture rules stay in the editor). A saved money
 * received entry stays one (the rules keep its kind), so it offers nothing else; `noEmi` hides EMI
 * where it makes no sense (a captured payment, claiming an open item). A plan that
 * can't change any more (a second instalment, stopped or ended: emiReadOnly) shows EMI picked with
 * the others disabled; validate would refuse the switch anyway.
 */
export function entryModes(a: {
  emiOn: boolean
  received: boolean
  /** a captured payment or an open item being claimed: no EMI there */
  noEmi?: boolean
  draft: Pick<Draft, 'repeat' | 'received'>
  existing?: Expense
  all?: Expense[]
}): EntryModes | undefined {
  const mode = entryModeOf(a.draft)
  if (a.existing?.recurringFrom || (a.existing && isReceived(a.existing))) return undefined
  const emi = mode === 'emi' || (!a.noEmi && (a.emiOn || !!a.existing?.emi) && !repeatHasCopies(a.existing, a.all))
  const values: EntryMode[] = ['expense', ...(emi ? (['emi'] as const) : []), ...(a.received || mode === 'received' ? (['received'] as const) : [])]
  if (values.length < 2) return undefined
  const fixed = mode === 'emi' && emiReadOnly(a.existing, a.all)
  return {
    mode,
    label: fixed ? 'What is it. This EMI plan is fixed' : 'What is it',
    choices: values.map((v) => ({ value: v, label: ENTRY_MODE_LABEL[v], disabled: fixed && v !== 'emi' })),
  }
}

/** Months as chips under an EMI's Total; anything else is typed under Other. */
export const EMI_MONTH_CHIPS = [3, 6, 12, 24] as const
export const EMI_DEFAULT_MONTHS = 12

/** Which Months chip is picked: a chip's number, or 'other' (typed, empty, or Other tapped). */
export function emiMonthsPick(months: string, otherOpen: boolean): number | 'other' {
  const n = Number(months.trim())
  return !otherOpen && (EMI_MONTH_CHIPS as readonly number[]).includes(n) ? n : 'other'
}

/**
 * The plan bar under Months: one segment a month (a continuous bar past 24, where segments would
 * be slivers), `filled` of them in the accent: the instalments added the moment it's saved (a
 * back-dated plan adds the months already due; a new one at least instalment 1), or those already
 * added on a plan that exists. Undefined without a valid number of months.
 */
export function emiPlanBar(
  d: Pick<Draft, 'repeat' | 'date' | 'months'>,
  existing?: Expense,
  all: Expense[] = [],
  today = todayISO(),
): { months: number; filled: number; segments: number | null } | undefined {
  const months = emiMonths(d)
  if (d.repeat !== 'emi' || !months) return undefined
  const saved = existing?.emi && !existing.recurringFrom && existing.date === d.date ? emiProgress(existing, all).added : 0
  const filled = Math.min(months, Math.max(1, saved, emiAddedNow(d, existing, today)))
  return { months, filled, segments: months > 24 ? null : months }
}

/**
 * An EMI template whose plan the form shows read-only (Repeat, Total, Months): a second instalment
 * exists, or the plan was stopped or has finished.
 */
export function emiReadOnly(existing?: Expense, all?: Expense[]): boolean {
  if (!existing?.emi || existing.recurringFrom) return false
  return !existing.recurrence || emiLocked(existing, all)
}

/**
 * The line under a fixed plan's Months: how to change it while it still repeats, else that it
 * has ended (stopped, paid off or run its course), where "pay off the rest or stop it" makes no sense.
 */
export function emiPlanNote(existing?: Expense, all: Expense[] = []): string | undefined {
  if (!existing?.emi || existing.recurringFrom) return undefined
  return emiProgress(existing, all).ended ? 'This EMI has ended' : 'To change the plan, pay off the rest or stop it'
}

/**
 * The split card's one-line preview: "₹300.00 each" when everyone pays the same, else the first
 * few shares. Under EMI the form's amount is the plan's total, so the shares are shown per month,
 * from instalment 1 as it will be stored (toExpense: reallocate to emiInstalment(total, months, 1)).
 */
export function splitPreview(d: Draft, splits: Record<MemberId, Cents> | undefined, order: MemberId[], name: (id: MemberId) => string): string | undefined {
  if (!splits) return undefined
  const months = emiMonths(d)
  const monthly = d.repeat === 'emi' && !!months && validAmount(d) && d.amount >= months
  const shown = monthly ? reallocate(splits, emiInstalment(d.amount as Cents, months, 1)) : splits
  const parts = order.filter((id) => shown[id] !== undefined).map((id) => [id, shown[id]] as const)
  const values = parts.map(([, v]) => v)
  // An EMI split equally reads as one amount a month even when instalment 1 doesn't divide evenly
  // (one person a paisa more): the largest share, so nobody is told less than they pay.
  const even =
    parts.length > 1 && (Math.max(...values) === Math.min(...values) || (monthly && d.splitType === 'equal' && Math.max(...values) - Math.min(...values) <= 1))
  // An EMI's monthly shares drop ".00" like its other lines (formatEmiMoney).
  const money = (v: Cents) => (monthly ? formatEmiMoney(v, d.cur) : formatMoney(v, d.cur))
  const line = even
    ? `${money(Math.max(...values))} each`
    : parts
        .slice(0, 3)
        .map(([id, v]) => `${name(id)} ${money(v)}`)
        .join(' · ') + (parts.length > 3 ? ` · +${parts.length - 3}` : '')
  // "a month" goes where a narrow card won't cut it off: after "each", else in front of the list.
  if (!monthly) return line
  return even ? `${line} a month` : `A month: ${line}`
}

/**
 * How many instalments a back-dated EMI adds the moment it's saved, the first one included; 0 when
 * it's just the first (a plan starting today, or an edit that keeps the stored start date and schedule).
 */
export function emiAddedNow(d: Pick<Draft, 'repeat' | 'date' | 'months'>, existing?: Expense, today = todayISO()): number {
  const months = emiMonths(d)
  if (d.repeat !== 'emi' || !months || d.date > today) return 0
  if (existing?.emi && existing.date === d.date) return 0
  const due = dueOccurrences(
    { date: d.date, recurrence: { freq: 'monthly', nextDate: firstNextDate(d.date, 'monthly'), until: emiUntil(d.date, months) } },
    today,
  )
  const n = 1 + due.dates.length
  return n > 1 ? n : 0
}

/** The folded More card's repeat part: "EMI · 12 months", "Repeats monthly", "Doesn’t repeat"; nothing for a copy. */
export function repeatSummary(d: Pick<Draft, 'repeat' | 'months'>, isOccurrence: boolean): string {
  if (isOccurrence) return ''
  if (d.repeat === 'emi') {
    const months = emiMonths(d)
    return months ? `EMI · ${months} months` : 'EMI'
  }
  return d.repeat === 'never' ? 'Doesn’t repeat' : `Repeats ${FREQ_LABEL[d.repeat].toLowerCase()}`
}

/** Everything that stops a save, keyed by the field to point at. Empty when the draft is good. */
export function validate(draft: Draft, ctx: DraftCtx): Errors {
  const errors: Errors = {}
  const locked = emiLocked(ctx.existing, ctx.all)
  // The plan's own fields can't be changed while it's locked, so they're judged as stored.
  const d = lockedDraft(draft, ctx)
  if (locked && d.repeat !== 'emi') errors.repeat = EMI_STAYS
  if (d.repeat === 'emi' && repeatHasCopies(ctx.existing, ctx.all)) errors.repeat = EMI_HAS_COPIES
  if (!validAmount(d)) errors.amount = 'Enter an amount'
  if (!descriptionOf(d)) errors.description = 'Add a description'
  const emi = d.repeat === 'emi'
  if (!emi && d.repeat !== 'never' && d.until && d.until < d.date) errors.until = 'The repeat end date is before the expense date'
  if (emi && !locked) {
    const months = emiMonths(d)
    if (!months) errors.months = `Between ${EMI_MIN_MONTHS} and ${EMI_MAX_MONTHS} months`
    if (d.date > (ctx.today ?? todayISO())) errors.date = 'An EMI starts today or earlier'
    if (d.cur !== ctx.group.currency) errors.cur = EMI_CURRENCY
    else if (months && validAmount(d) && d.amount < months) errors.amount = 'Too small to split into that many months'
  }
  if (!validAmount(d)) return errors
  const paidBy = selectPaidBy(d, ctx.me, ctx.personal)
  const paidSum = sumOf(paidBy)
  if (paidSum !== d.amount)
    errors.payers = `${d.received && !ctx.personal ? 'Amounts received' : 'Payers'} add up to ${formatMoney(paidSum, d.cur)}, not ${formatMoney(d.amount, d.cur)}`
  const sp = selectSplits(d, ctx.order, ctx.me, ctx.personal)
  if (sp.error || !sp.splits) errors.split = sp.error ?? 'Check the split'
  else if (sumOf(sp.splits) !== d.amount) errors.split = 'The split doesn’t add up to the total'
  const foreign = d.cur !== ctx.group.currency
  if (foreign && !emi) {
    if (!d.fx) errors.fx = `Enter the ${d.cur} → ${ctx.group.currency} exchange rate`
    else if (sp.splits && !errors.payers && !convertExpense({ amount: d.amount, paidBy, splits: sp.splits }, d.cur, ctx.group.currency, d.fx.rate)) {
      errors.fx = `That’s less than the smallest ${ctx.group.currency} amount`
    }
  }
  return errors
}

export interface SaveCtx extends DraftCtx {
  /** the signed-in user's uid */
  userUid: string
  now: number
}

export const EMI_CURRENCY = 'An EMI is in the group’s currency'

/** Said under the amount as soon as an EMI is in another currency, not only after Save (validate says it then). */
export function emiCurrencyNote(d: Pick<Draft, 'repeat' | 'cur'>, groupCurrency: string): string | undefined {
  return d.repeat === 'emi' && d.cur !== groupCurrency ? EMI_CURRENCY : undefined
}

/**
 * The expense to store. Converts a foreign-currency draft to the group currency once, here
 * (balances only ever see group-currency amounts) and keeps the typed amount in `original`.
 * Assumes `validate()` passed; throws otherwise.
 */
export function toExpense(draft: Draft, ctx: SaveCtx): { expense: Expense; remember: LastSplit } {
  const { group, order, me, personal, existing } = ctx
  // A template that is an EMI never loses it once a second instalment exists, and a repeat with copies never becomes one.
  if (emiLocked(existing, ctx.all) && draft.repeat !== 'emi') throw new Error(EMI_STAYS)
  if (draft.repeat === 'emi' && repeatHasCopies(existing, ctx.all)) throw new Error(EMI_HAS_COPIES)
  // A locked plan's money is built on its stored total, so paid-by, the split and its input stay in the plan's units.
  const d = lockedDraft(draft, ctx)
  if (!validAmount(d)) throw new Error('Enter an amount')
  const paidBy = selectPaidBy(d, me, personal)
  const sp = selectSplits(d, order, me, personal)
  if (!sp.splits) throw new Error(sp.error ?? 'Check the split')
  // Money received swaps the roles (shared/received.ts): the receiver is charged it all, and
  // each person it's shared with is credited their part.
  const received = d.received && !personal
  let money = received ? { amount: d.amount, paidBy: sp.splits, splits: paidBy } : { amount: d.amount, paidBy, splits: sp.splits }
  let original: OriginalAmount | undefined
  const isOccurrence = !!existing?.recurringFrom
  // An EMI template: the form's money is the plan's total; what's stored is instalment 1 of it.
  const plan = d.repeat === 'emi' && !isOccurrence ? emiPlan(d, ctx) : undefined
  if (plan) {
    if (d.cur !== group.currency) throw new Error(EMI_CURRENCY)
    const amount = emiInstalment(plan.emi.total, plan.emi.months, 1)
    // Payers the person didn't touch keep what's stored: scaling them up to the total and back
    // down can move a paisa or two between several payers (emiPayersKept).
    const keep = !received && emiPayersKept(existing, money.paidBy, amount)
    money = { amount, paidBy: keep && existing ? existing.paidBy : reallocate(money.paidBy, amount), splits: reallocate(money.splits, amount) }
  } else if (d.cur !== group.currency) {
    if (!d.fx) throw new Error(`Enter the ${d.cur} → ${group.currency} exchange rate`)
    const c = convertExpense(money, d.cur, group.currency, d.fx.rate)
    if (!c) throw new Error(`That’s less than the smallest ${group.currency} amount`)
    money = c
    original = { currency: d.cur, amount: d.amount, rate: d.fx.rate, rateDate: d.fx.date, source: d.fx.source }
  }
  // An EMI plan paid by several people keeps what each paid towards the total, so reopening it shows
  // exactly that (paidBy holds instalment 1, which can't be scaled back up without rounding).
  const typed = personal ? { selected: [me] } : toSplitInput(d.split, d.splitType)
  const splitInput: SplitInput = plan && !received && Object.keys(paidBy).length > 1 ? { ...typed, payers: { ...paidBy } } : typed
  const expense: Expense = {
    id: existing?.id ?? uid('e_'),
    groupId: group.id,
    description: descriptionOf(d),
    amount: money.amount,
    category: d.category,
    // The automatic icon's AI pick is stored like a chosen one (text, pushes and other phones show it), marked so Automatic stays chosen.
    icon: isIcon(d.icon) ? d.icon : isIcon(d.autoIcon) ? d.autoIcon : undefined,
    iconAuto: !isIcon(d.icon) && isIcon(d.autoIcon) ? true : undefined,
    // A private group has no drawn icons (they can't be sealed; the rules refuse them).
    iconSvg: group.vault ? undefined : (cleanSvg(d.iconSvg) ?? undefined),
    iconImage: group.vault ? undefined : (cleanIconImage(d.iconImage) ?? undefined),
    date: plan?.date ?? d.date,
    notes: d.notes.trim() || undefined,
    paidBy: money.paidBy,
    splits: money.splits,
    splitType: personal ? 'equal' : d.splitType,
    splitInput,
    receiptUrl: existing?.receiptUrl,
    receiptPath: existing?.receiptPath,
    photos: existing?.photos,
    recurrence: isOccurrence ? undefined : plan ? plan.recurrence : buildRecurrence(d.repeat, d.date, d.until, existing, ctx.today),
    recurringFrom: existing?.recurringFrom,
    // A copy (an instalment or the pay-off) keeps its place in the plan exactly; the rules refuse any change to it.
    emi: isOccurrence ? existing?.emi : plan?.emi,
    original,
    importedFrom: existing?.importedFrom,
    kind: received ? 'received' : undefined,
    createdBy: existing?.createdBy ?? ctx.userUid,
    createdAt: existing?.createdAt ?? ctx.now,
    updatedAt: ctx.now,
  }
  const remember: LastSplit = { payer: d.multiPay ? undefined : d.payer, splitType: d.splitType, input: splitInput }
  return { expense, remember }
}

/**
 * Who paid what towards an EMI template's total, as the form shows it: the amounts typed (the split
 * input's `payers`) while they still match who paid instalment 1 and add up to the total, else
 * instalment 1's payers scaled up (a plan saved before `payers` existed, or one changed elsewhere).
 */
export function emiSeedPayers(e: Expense): Record<MemberId, Cents> {
  const paid = handlersOf(e)
  const total = e.emi?.total ?? e.amount
  const typed = e.splitInput?.payers
  const ids = Object.keys(paid)
  const fits =
    !!typed &&
    Object.keys(typed).length === ids.length &&
    ids.every((id) => typeof typed[id] === 'number' && typed[id] > 0) &&
    Object.values(typed).reduce((a, b) => a + b, 0) === total
  return fits ? { ...typed } : reallocate(paid, total)
}

/**
 * Whether an EMI template's saved payers stay exactly as stored: the form opened it with them
 * scaled up to the total (initialDraft), and the draft still has those very amounts, for the same
 * instalment. Scaling back down would otherwise round again and could move a paisa between payers.
 */
export function emiPayersKept(existing: Expense | undefined, draftPaidBy: Record<MemberId, Cents>, amount: Cents): boolean {
  if (!existing?.emi || existing.recurringFrom || isReceived(existing) || existing.amount !== amount) return false
  const seeded = emiSeedPayers(existing)
  const ids = Object.keys(seeded)
  return ids.length === Object.keys(draftPaidBy).length && ids.every((id) => draftPaidBy[id] === seeded[id])
}

/**
 * An EMI template's plan as it will be stored. Locked (a second instalment exists) keeps the stored
 * total, months, date and schedule whatever the draft says. Otherwise the schedule restarts from
 * the start date when it moved (nothing after instalment 1 exists yet, so catch-up adds the
 * back-dated instalments), and a stopped or finished plan isn't restarted by an edit.
 */
function emiPlan(d: Draft & { amount: Cents }, ctx: SaveCtx): { emi: Expense['emi'] & {}; date: string; recurrence?: Recurrence } {
  const { existing } = ctx
  if (existing?.emi && emiLocked(existing, ctx.all)) {
    return { emi: { total: existing.emi.total, months: existing.emi.months, n: 1 }, date: existing.date, recurrence: existing.recurrence }
  }
  const months = emiMonths(d)
  if (!months) throw new Error(`Between ${EMI_MIN_MONTHS} and ${EMI_MAX_MONTHS} months`)
  const emi = { total: d.amount, months, n: 1 }
  const prev = existing?.recurrence
  if (existing?.emi && !prev) return { emi, date: d.date }
  const nextDate = existing?.emi && prev && existing.date === d.date ? prev.nextDate : firstNextDate(d.date, 'monthly')
  return { emi, date: d.date, recurrence: { freq: 'monthly', nextDate, until: emiUntil(d.date, months) } }
}

/**
 * New templates start right after their date (so a back-dated monthly bill catches up).
 * When an existing template's schedule changes, start after today instead so already
 * generated copies aren't recreated on different dates.
 */
export function buildRecurrence(repeat: Repeat, date: string, until: string, existing?: Expense, today = todayISO()): Recurrence | undefined {
  if (repeat === 'never') return undefined
  // An EMI is monthly (its own end comes from emiPlan when it's saved).
  const freq = repeat === 'emi' ? 'monthly' : repeat
  const prev = existing?.recurrence
  let nextDate: string
  if (prev && prev.freq === freq && existing.date === date) nextDate = prev.nextDate
  else if (existing) nextDate = nextAfter(date, freq, today)
  else nextDate = firstNextDate(date, freq)
  return { freq, nextDate, until: until || undefined }
}

// ---- Summaries (the collapsed "You paid" / "Split equally · 4 people" rows) -------------------

type Named = Pick<Group, 'members'> & { type?: Group['type'] }

/**
 * Paid by / Split labels: first names ("Rahul S." when two share one, src/lib/shortNames.ts), in
 * every kind of group, 1:1s included; "You" for me.
 */
export function memberLabels(group: Named, me: MemberId): Record<MemberId, string> {
  return groupLabels(group.members, me)
}

/** One member's label; someone no longer in the group keeps a plain placeholder. */
export const nameOf = (group: Named, me: MemberId, id: MemberId) => (id === me ? 'You' : (memberLabels(group, me)[id] ?? 'Former member'))

const list = (names: string[]) => (names.length <= 2 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`)

export function describePayer(d: Draft, group: Named, me: MemberId, personal: boolean): string {
  const verb = d.received && !personal ? 'received' : 'paid'
  if (personal || !d.multiPay) return `${nameOf(group, me, personal ? me : d.payer)} ${verb}`
  const who = Object.entries(d.payers)
    .filter(([, v]) => typeof v === 'number' && v > 0)
    .map(([id]) => nameOf(group, me, id))
  if (who.length === 0) return 'Nobody yet'
  if (who.length <= 3) return `${list(who)} ${verb}`
  return `${who.length} people ${verb}`
}

export function describeSplit(d: Draft, order: MemberId[], group: Named, me: MemberId): string {
  switch (d.splitType) {
    case 'equal': {
      const sel = order.filter((m) => d.split.selected.includes(m))
      if (sel.length === 0) return 'Nobody selected'
      if (sel.length === order.length) return `Split equally · ${sel.length} ${sel.length === 1 ? 'person' : 'people'}`
      if (sel.length === 1) return `Only ${nameOf(group, me, sel[0])}`
      return `Split equally · ${sel.length} of ${order.length}`
    }
    case 'itemized': {
      const n = d.split.items.length
      return `${SPLIT_TYPE_LABEL.itemized} · ${n} ${n === 1 ? 'item' : 'items'}`
    }
    default:
      return SPLIT_TYPE_LABEL[d.splitType]
  }
}

// ---- Dirty check and on-device persistence ---------------------------------------------

/** Compared without the bookkeeping flags, so only what the user typed or chose counts. */
const comparable = ({ catTouched: _c, picked: _p, seededFor: _s, ...rest }: Draft) => JSON.stringify(rest)

export const isDirty = (a: Draft, b: Draft) => comparable(a) !== comparable(b)

export interface StoredDraft {
  v: 1
  groupId: string
  /** the "add again" / capture the draft started from, so a different one doesn't restore it */
  again?: string
  capture?: string
  /** the open item being claimed */
  open?: string
  /** the scanned receipt kept in IndexedDB for this draft (src/lib/draft-blob.ts), when there is one */
  receipt?: string
  /** the attached photos kept there too (src/features/expense-form/useAttachedPhotos.ts) */
  photos?: string[]
  draft: Draft
  at: number
}

export interface DraftStorage {
  getItem(k: string): string | null
  setItem(k: string, v: string): void
  removeItem(k: string): void
}

let storage: DraftStorage | undefined = (() => {
  try {
    return typeof sessionStorage === 'undefined' ? undefined : sessionStorage
  } catch {
    return undefined
  }
})()

/** Tests: swap in an in-memory store (or undefined for "no storage"). */
export function setDraftStorage(s: DraftStorage | undefined) {
  storage = s
}

const PREFIX = 'splitit-expense-draft:'

/** One draft per route: the new-expense form, or the edit form of one expense. */
export const draftKey = (expenseId?: string) => PREFIX + (expenseId ? `edit:${expenseId}` : 'new')

export function loadDraft(key: string): StoredDraft | null {
  try {
    const raw = storage?.getItem(key)
    if (!raw) return null
    const rec = JSON.parse(raw) as Partial<StoredDraft>
    if (rec?.v !== 1 || typeof rec.groupId !== 'string' || !rec.draft || typeof rec.draft !== 'object') return null
    if (rec.receipt !== undefined && typeof rec.receipt !== 'string') delete rec.receipt
    if (rec.photos !== undefined && !(Array.isArray(rec.photos) && rec.photos.length <= 8 && rec.photos.every((k) => typeof k === 'string'))) delete rec.photos
    return rec as StoredDraft
  } catch {
    return null
  }
}

export function saveDraft(key: string, rec: Omit<StoredDraft, 'v' | 'at'>, now = Date.now()) {
  try {
    storage?.setItem(key, JSON.stringify({ v: 1, at: now, ...rec } satisfies StoredDraft))
  } catch {
    /* storage unavailable or full */
  }
}

export function clearDraft(key: string) {
  try {
    storage?.removeItem(key)
  } catch {
    /* storage unavailable */
  }
}

/** A stored draft fitted to the group as it is now: members who left are dropped, missing fields filled in. */
export function hydrateDraft(stored: Partial<Draft>, base: Draft, order: MemberId[], me: MemberId): Draft {
  const has = (id: MemberId) => order.includes(id)
  const pick = <T>(r: Partial<Record<MemberId, T>> | undefined): Partial<Record<MemberId, T>> =>
    Object.fromEntries(Object.entries(r ?? {}).filter(([k, v]) => has(k) && v !== undefined && v !== null))
  const s = stored.split
  const split: SplitDraft = {
    selected: (s?.selected ?? base.split.selected).filter(has),
    exact: pick(s?.exact),
    percent: pick(s?.percent),
    shares: pick(s?.shares),
    adjust: pick(s?.adjust),
    items: (s?.items ?? [])
      .filter((it) => it && typeof it.name === 'string' && Array.isArray(it.members))
      .map((it) =>
        newItem({
          name: it.name,
          amount: typeof it.amount === 'number' ? it.amount : undefined,
          members: it.members.filter(has),
          shares: it.shares && Object.fromEntries(Object.entries(it.shares).filter(([k]) => has(k))),
        }),
      ),
  }
  const d: Draft = { ...base, ...stored, split, payers: pick(stored.payers), seededFor: base.seededFor }
  if (!has(d.payer)) d.payer = has(base.payer) ? base.payer : me
  d.received = d.received === true
  if (typeof d.cur !== 'string' || !d.cur) d.cur = base.cur
  if (typeof d.amount !== 'number' || !Number.isFinite(d.amount)) d.amount = undefined
  if (!(d.splitType in SPLIT_TYPE_LABEL)) d.splitType = base.splitType
  if (!REPEAT_OPTIONS.includes(d.repeat) && d.repeat !== 'emi') d.repeat = 'never'
  if (typeof d.months !== 'string') d.months = ''
  if (!(d.category in CATEGORIES)) d.category = base.category
  if (!isIcon(d.icon)) delete d.icon
  if (!isIcon(d.autoIcon)) delete d.autoIcon
  if (d.iconImage !== undefined && !cleanIconImage(d.iconImage)) delete d.iconImage
  if (d.iconSvg !== undefined) {
    const svg = cleanSvg(d.iconSvg)
    if (svg) d.iconSvg = svg
    else delete d.iconSvg
  }
  if (d.fx && (typeof d.fx.rate !== 'number' || !Number.isFinite(d.fx.rate) || d.fx.rate <= 0)) d.fx = null
  return d
}

/**
 * A stored draft brought back into the form. Typed in another group (the URL named a different
 * one): keep what was typed and seed payer and split for this group, as a group switch would.
 */
export function restoreDraft(stored: Partial<Draft>, base: Draft, a: SeedArgs): Draft {
  const h = hydrateDraft(stored, base, a.order, a.me)
  const from = stored.seededFor
  if (from && typeof from.id === 'string' && from.id !== a.group.id) {
    const seededFor = { id: from.id, currency: typeof from.currency === 'string' ? from.currency : h.cur }
    return reduce(
      { ...h, seededFor },
      { type: 'switchGroup', group: a.group, order: a.order, me: a.me, capture: a.capture, last: a.last, lastCurrency: a.lastCurrency },
    )
  }
  return h
}

// ---- Small helpers shared with the split-by-items page ---------------------------------

/** "12.5" → 12.5 with at most `maxDecimals` places; NaN when it isn't a plain non-negative number. */
export function parseDecimal(text: string, maxDecimals = 2): number {
  const t = text.trim().replace(',', '.')
  if (!/\d/.test(t) || !new RegExp(`^\\d*(\\.\\d{0,${maxDecimals}})?$`).test(t)) return NaN
  return Number(t)
}

export { titleCase }
