import { useRef, useState } from 'react'
import { ImagePlus, Paperclip, ReceiptText, ScanText, Users, X } from 'lucide-react'
import { type FormPhoto, formPhotosView, photoStrip, stripLine } from '@/lib/receipt-photo'
import type { Group } from '@/types'
import { CATEGORIES } from '@/lib/categories'
import { expenseEmoji } from '@/lib/icons'
import { IconFace } from '@/components/IconFace'
import { useLongPress } from '@/hooks/useLongPress'
import { centsToInput, currencySymbol } from '@/lib/money'
import type { Action, Draft, Errors } from '@/lib/expense-draft'
import { draftEmoji, EMI_MONTH_CHIPS, emiCurrencyNote, emiMonthsPick } from '@/lib/expense-draft'
import { addDaysISO, quickDay, type Suggestion } from '@/lib/recents'
import { todayISO } from '@/lib/id'
import { formatDate } from '@/lib/locale'
import { DateField } from '@/components/DateField'
import { MoneyInput } from '@/components/MoneyInput'
import { Spinner } from '@/components/Misc'
import { Detail, HintText, InfoTip, type Hint } from '@/components/Hint'
import { FxLine } from './FxLine'
import type { useFxRate } from './useFxRate'
import { useEdgeFade } from '@/hooks/useEdgeFade'

const ITEMS_OFFER_HINT: Hint = { full: 'Split it by who had what', tier: 'help' }
// An EMI's amount is the whole plan; the line stops someone typing the price before interest.
const EMI_TOTAL_HINT: Hint = { full: 'What you’ll pay in all, interest and fees included', tier: 'key' }

/**
 * What, how much, when: category tile + description (with past-description chips), the big
 * amount with its currency, the exchange-rate line for a foreign currency, and the date row
 * whose Scan button fills the remaining width (icon only on the narrowest phones).
 */
export function AmountCard({
  draft,
  dispatch,
  group,
  existing,
  history,
  suggestions,
  onPickSuggestion,
  errors,
  fx,
  converted,
  onApplyRate,
  onOpenCategory,
  onOpenIcon,
  onOpenCurrency,
  scan,
  photo,
  photoSrc,
  onAttachPhoto,
  onRemovePhoto,
  onOpenPhoto,
  attached,
  onRemoveAttached,
  scannedItems,
  onAssignItems,
  onSplitAtTable,
  emi,
}: {
  draft: Draft
  dispatch: (a: Action) => void
  group: Group
  existing: boolean
  history: Suggestion[]
  suggestions: Suggestion[]
  onPickSuggestion: (s: Suggestion) => void
  errors: Errors
  fx: ReturnType<typeof useFxRate>
  converted?: number
  onApplyRate: () => void
  onOpenCategory: () => void
  /** press and hold on the icon: every icon (src/components/IconSheet.tsx) */
  onOpenIcon: () => void
  onOpenCurrency: () => void
  scan: { busy: boolean; label: string; onPick: () => void }
  /** the scanned receipt: none, one scanned here, or the saved one (src/lib/receipt-photo.ts) */
  photo: FormPhoto
  /** the scanned receipt itself, for the thumbnail (a picked file's object URL, or the saved one opened) */
  photoSrc: string | null
  /** attach photos to keep with the expense without reading them */
  onAttachPhoto: () => void
  /** open the strip's photo at this place in the full-screen viewer */
  onOpenPhoto: (index: number) => void
  /** drop the receipt scanned here (the saved one stays until a new scan replaces it) */
  onRemovePhoto: () => void
  /** the attached photos: the saved ones (removed on the expense screen) and the ones picked here */
  attached: Array<{ id: string; src: string | null; saved: boolean }>
  onRemoveAttached: (id: string) => void
  /** a scanned bill with this many line items can be assigned item by item */
  scannedItems: number
  onAssignItems: () => void
  onSplitAtTable: () => void
  /**
   * EMI picked at the top: the amount is the plan's Total, with Months, the plan line and its bar
   * under it (ExpenseEditor works them out); `fixed` when the plan can't change here.
   */
  emi: EmiView
}) {
  const fade = useEdgeFade()
  const today = todayISO()
  const yesterday = addDaysISO(today, -1)
  const cat = CATEGORIES[draft.category]
  const press = useLongPress({ onTap: onOpenCategory, onHold: onOpenIcon })
  const hasReceipt = photo !== 'none'
  const photoView = formPhotosView({ scan: photo, attachedSaved: attached.filter((a) => a.saved).length, attachedNew: attached.filter((a) => !a.saved).length })
  // One strip: the scanned receipt first (badged), then the attached ones; five at most.
  const strip = photoStrip({ scan: hasReceipt ? { src: photoSrc, saved: photo === 'saved' } : null, attached })
  const line = stripLine({ scan: hasReceipt, attached: attached.length })
  // An EMI is in the group's currency: on it, the symbol is shown but not changeable; on another
  // one (picked before EMI), it stays changeable and the note says why it must go back.
  const curNote = errors.cur ? undefined : emiCurrencyNote(draft, group.currency)
  const curLocked = emi.fixed || (emi.on && draft.cur === group.currency)
  return (
    <div className="card mt-3 p-5">
      <div className="flex items-center gap-3">
        {/* Tap: the category. Press and hold (or the context menu): the icon. */}
        <button
          type="button"
          {...press}
          className="flex h-14 w-14 shrink-0 press-hold select-none items-center justify-center rounded-2xl text-3xl [-webkit-touch-callout:none]"
          style={{ background: cat.color + '22' }}
          aria-label={`Category: ${cat.label}. Change. Press and hold for the icon`}
          aria-haspopup="dialog"
          data-testid="expense-icon"
        >
          <span aria-hidden>
            <IconFace iconSvg={draft.iconSvg} iconImage={draft.iconImage} emoji={draftEmoji(draft)} />
          </span>
        </button>
        <div className="min-w-0 flex-1">
          <input
            id="expense-description"
            className="w-full bg-transparent text-lg font-semibold outline-none placeholder:text-slate-500 dark:placeholder:text-slate-400 focus-visible:ring-2 focus-visible:ring-brand-500 rounded-lg"
            placeholder={draft.category !== 'other' && !draft.description ? cat.label : 'What was it for?'}
            aria-label="Description"
            aria-invalid={errors.description ? true : undefined}
            aria-describedby={errors.description ? 'expense-description-error' : undefined}
            autoComplete="off"
            enterKeyHint="next"
            // A private group stores it encrypted, which takes more room (lib/vault-crypto.ts plainBytesFor).
            maxLength={group.vault ? 100 : undefined}
            value={draft.description}
            onChange={(e) => dispatch({ type: 'description', value: e.target.value, history })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                document.getElementById('expense-amount')?.focus()
              }
            }}
          />
          {errors.description && (
            <p id="expense-description-error" role="alert" className="neg mt-0.5 text-sm">
              {errors.description}
            </p>
          )}
        </div>
        {/* Scan reads a bill into the form (total, items, description) and keeps the photo. */}
        <button
          type="button"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-brand-600 hover:bg-slate-100 disabled:opacity-60 dark:text-brand-300 dark:hover:bg-ink-800"
          onClick={scan.onPick}
          disabled={scan.busy}
          aria-label={scan.busy ? scan.label : hasReceipt ? 'Scan another receipt' : 'Scan receipt'}
          aria-busy={scan.busy || undefined}
          data-testid="receipt-scan"
        >
          {scan.busy ? <Spinner className="!h-5 !w-5" label={scan.label} /> : <ScanText size={22} aria-hidden />}
        </button>
      </div>
      {/* Past descriptions are a shortcut, not a choice: the Minimal look leaves them out. */}
      {suggestions.length > 0 && (
        <Detail min={2}>
          <div
            ref={fade}
            className="-mx-1 mt-3 flex gap-1.5 overflow-x-auto px-1 py-1"
            data-testid="desc-suggestions"
            role="group"
            aria-label="Past descriptions"
          >
            {suggestions.map((sg) => (
              <button key={sg.description} type="button" onClick={() => onPickSuggestion(sg)} className="chip min-h-9 shrink-0 !py-1.5 text-sm">
                <span aria-hidden>{expenseEmoji(sg)}</span>
                <span className="max-w-[10rem] truncate">{sg.description}</span>
              </button>
            ))}
          </div>
        </Detail>
      )}
      {emi.on && (
        <label htmlFor="expense-amount" className="label mt-4 border-t border-slate-100 pt-4 dark:border-white/5">
          Total
        </label>
      )}
      <div className={`flex items-baseline gap-3 ${emi.on ? '' : 'mt-4 border-t border-slate-100 pt-4 dark:border-white/5'}`}>
        {/* The symbol itself is the currency button (opens the list); sized to sit with the amount. */}
        <button
          type="button"
          id="expense-currency"
          onClick={onOpenCurrency}
          disabled={curLocked}
          className={`min-h-11 min-w-11 shrink-0 rounded-xl pl-1 pr-0.5 font-extrabold leading-none tracking-tight transition active:scale-95 ${currencySymbol(draft.cur).length > 2 ? 'text-3xl' : 'text-5xl'} ${fx.foreign ? 'text-brand-600 dark:text-brand-300' : 'text-muted'}`}
          aria-label={curLocked ? `Currency: ${draft.cur}, the group’s currency for an EMI` : `Currency: ${draft.cur}. Change`}
          aria-haspopup="dialog"
          data-testid="amount-currency"
        >
          {currencySymbol(draft.cur)}
        </button>
        <MoneyInput
          bare
          id="expense-amount"
          className="w-full min-w-0 rounded-lg bg-transparent text-5xl font-extrabold tabular-nums tracking-tight outline-none placeholder:text-slate-400 focus-visible:ring-2 focus-visible:ring-brand-500 dark:placeholder:text-slate-500"
          placeholder={centsToInput(0, draft.cur)}
          aria-label={`${emi.on ? 'Total' : 'Amount'} in ${draft.cur}`}
          aria-invalid={errors.amount ? true : undefined}
          aria-describedby={errors.amount ? 'expense-amount-error' : undefined}
          readOnly={emi.fixed}
          enterKeyHint="done"
          value={draft.amount}
          currency={draft.cur}
          onChange={(v) => dispatch({ type: 'amount', amount: v })}
          autoFocus={!existing}
        />
      </div>
      {emi.on && !emi.fixed && <HintText hint={EMI_TOTAL_HINT} className="text-muted mt-1 text-xs" />}
      {errors.amount && (
        <p id="expense-amount-error" role="alert" className="neg mt-1 text-sm">
          {errors.amount}
        </p>
      )}
      {errors.cur && (
        <p role="alert" className="neg mt-1 text-sm">
          {errors.cur}
        </p>
      )}
      {curNote && (
        <p className="neg mt-1 text-sm" data-testid="emi-currency-note">
          {curNote}
        </p>
      )}
      {emi.on && <EmiFields draft={draft} dispatch={dispatch} errors={errors} emi={emi} />}
      {fx.foreign && (
        <FxLine
          cur={draft.cur}
          to={group.currency}
          fx={draft.fx}
          loading={fx.loading}
          converted={converted}
          rateEdit={fx.rateEdit}
          setRateEdit={fx.setRateEdit}
          onApply={onApplyRate}
          error={errors.fx}
        />
      )}
      {/* Date chips keep their size; Attach takes what's left (icon only on the narrowest phones). */}
      <div className="mt-4 flex gap-1.5">
        {/* With Today or Yesterday picked, the box is just its calendar icon: the chip already says the date. */}
        {/* A fixed EMI plan's start date is shown, not changeable (like its Total and Months); the chips are off too. */}
        <DateField
          id="expense-date"
          max={emi.on && !emi.fixed ? today : undefined}
          aria-label={
            emi.fixed
              ? `Date: ${formatDate(draft.date, 'dayYear')}, fixed by the EMI plan`
              : quickDay(draft.date, today)
                ? `Date: ${quickDay(draft.date, today) === 'today' ? 'today' : 'yesterday'}. Pick another`
                : 'Date'
          }
          iconOnly={!emi.fixed && !!quickDay(draft.date, today)}
          disabled={emi.fixed}
          className={`!w-auto shrink-0 !py-2 text-sm ${!emi.fixed && quickDay(draft.date, today) ? 'min-w-11 justify-center' : ''}`}
          value={draft.date}
          onChange={(v) => dispatch({ type: 'date', date: v || todayISO() })}
        />
        {[
          { d: today, label: 'Today' },
          { d: yesterday, label: 'Yesterday' },
        ].map((o) => (
          <button
            key={o.label}
            type="button"
            onClick={() => dispatch({ type: 'date', date: o.d })}
            aria-pressed={draft.date === o.d}
            disabled={emi.fixed}
            className={`min-h-10 shrink-0 rounded-2xl px-2 text-xs font-semibold disabled:opacity-40 ${draft.date === o.d ? 'accent-live bg-fill text-on-fill' : 'bg-slate-100 text-slate-700 dark:bg-ink-800 dark:text-slate-300'}`}
          >
            {o.label}
          </button>
        ))}
        {/* Attach keeps photos without reading them (a card slip, a second page, a screenshot); Scan is beside the description.
            Up to four attached: when full, this stays in place, disabled. The scanned receipt is separate (a new scan replaces it). */}
        <button
          type="button"
          className="@container btn-secondary !min-h-10 min-w-0 flex-1 !gap-1.5 !px-2 !py-2 text-sm disabled:opacity-40"
          onClick={onAttachPhoto}
          disabled={scan.busy || photoView.attachDisabled}
          aria-label={photoView.attachDisabled ? 'Attach photos (four are attached: the most an expense keeps)' : 'Attach photos'}
          data-testid="receipt-attach"
        >
          <ImagePlus size={16} className="shrink-0" aria-hidden />
          <span className="hidden @[3.75rem]:inline">Attach</span>
        </button>
      </div>
      {errors.date && (
        <p role="alert" className="neg mt-1 text-sm">
          {errors.date}
        </p>
      )}
      {strip.length > 0 && (
        <div className="mt-3 rounded-2xl bg-slate-50 p-2 dark:bg-ink-800" data-testid="attached-photos">
          <ul className="flex flex-wrap gap-2.5">
            {strip.map((p, i) => (
              <li key={p.key} className="relative" data-testid={p.kind === 'scan' ? 'receipt-attached' : p.removable ? 'attached-new' : 'attached-saved'}>
                {/* Every thumbnail opens full screen. */}
                <button
                  type="button"
                  onClick={() => onOpenPhoto(i)}
                  aria-label={`Open ${p.label.toLowerCase()}`}
                  className="flex h-14 w-14 items-center justify-center overflow-hidden rounded-xl bg-white ring-1 ring-slate-200 transition active:scale-95 dark:bg-ink-900 dark:ring-white/10"
                  data-testid="photo-thumb"
                >
                  {p.src ? <img src={p.src} alt="" className="h-full w-full object-cover" /> : <Paperclip size={16} className="text-muted" aria-hidden />}
                </button>
                {/* The scanned receipt says so with a badge in its corner (its details are already in the form). */}
                {p.kind === 'scan' && (
                  <span
                    className="pointer-events-none absolute -bottom-1 -left-1 flex h-5 w-5 items-center justify-center rounded-full bg-fill text-on-fill shadow ring-2 ring-slate-50 dark:ring-ink-800"
                    title="Scanned receipt"
                    data-testid="scan-badge"
                  >
                    <ScanText size={11} strokeWidth={2.5} aria-hidden />
                    <span className="sr-only">Scanned receipt</span>
                  </span>
                )}
                {/* One picked here can be crossed out (a scanned one keeps what it filled in); a saved one is removed on the expense screen.
                    The cross is small to look at, with a 24px place to tap. */}
                {p.removable && (
                  <button
                    type="button"
                    className="absolute -right-2 -top-2 flex h-6 w-6 items-center justify-center rounded-full"
                    onClick={() => (p.kind === 'scan' ? onRemovePhoto() : onRemoveAttached(p.key))}
                    aria-label={`Remove ${p.label.toLowerCase()}`}
                    data-testid={p.kind === 'scan' ? 'receipt-remove' : 'attached-remove'}
                  >
                    <span className="flex h-[1.125rem] w-[1.125rem] items-center justify-center rounded-full bg-slate-700/90 text-white shadow ring-2 ring-slate-50 dark:bg-ink-600 dark:ring-ink-800">
                      <X size={10} strokeWidth={3} aria-hidden />
                    </span>
                  </button>
                )}
              </li>
            ))}
          </ul>
          {line && (
            <p className="text-muted mt-1.5 px-1 text-xs" data-testid="attached-line">
              {line}
            </p>
          )}
        </div>
      )}
      {scannedItems >= 2 && !existing && (
        <div className="mt-3 rounded-2xl bg-brand-50 p-3 dark:bg-brand-900/30" data-testid="split-items-offer">
          <div className="flex items-center gap-3">
            <ReceiptText size={22} className="shrink-0 text-brand-600 dark:text-brand-300" aria-hidden />
            <div className="min-w-0 flex-1 text-sm">
              <div className="flex items-center">
                <div className="font-semibold">{scannedItems} items on this bill</div>
                <InfoTip hint={ITEMS_OFFER_HINT} label="About splitting by items" />
              </div>
              <HintText hint={ITEMS_OFFER_HINT} as="div" className="text-muted" />
            </div>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button type="button" className="btn-primary btn-sm" onClick={onAssignItems} data-testid="assign-items">
              <ReceiptText size={16} aria-hidden /> Assign items myself
            </button>
            <button type="button" className="btn-secondary btn-sm" onClick={onSplitAtTable} data-testid="split-at-table">
              <Users size={16} aria-hidden /> Split at the table
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

export interface EmiView {
  on: boolean
  fixed: boolean
  /** "₹5,000 a month · 12 instalments · last on 1 Nov 2027" (emiSummary) */
  plan?: string
  /** instalments a back-dated plan adds the moment it's saved (emiAddedNow) */
  addedNow: number
  /** a fixed plan: how to change it, or that it has ended (emiPlanNote) */
  note?: string
  /** emiPlanBar */
  bar?: { months: number; filled: number; segments: number | null }
}

/**
 * Months as chips (3, 6, 12, 24, Other: Other reveals the typed number), then the plan spelled out
 * and its bar: a segment a month, the ones added on saving in the accent. Shown in every look: it's
 * what the person is agreeing to. Read-only once the plan is fixed.
 */
function EmiFields({ draft, dispatch, errors, emi }: { draft: Draft; dispatch: (a: Action) => void; errors: Errors; emi: EmiView }) {
  const [otherOpen, setOtherOpen] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const pick = emiMonthsPick(draft.months, otherOpen)
  const chips: Array<{ value: number | 'other'; label: string }> = [
    ...EMI_MONTH_CHIPS.map((n) => ({ value: n, label: String(n) })),
    { value: 'other', label: 'Other' },
  ]
  const choose = (v: number | 'other') => {
    if (v === 'other') {
      setOtherOpen(true)
      // After the field appears.
      requestAnimationFrame(() => input.current?.focus())
      return
    }
    setOtherOpen(false)
    dispatch({ type: 'months', months: String(v) })
  }
  return (
    <div className="mt-4" data-testid="emi-fields">
      <div id="emi-months-label" className="label">
        Months
      </div>
      <div role="radiogroup" aria-labelledby="emi-months-label" className="grid grid-cols-5 gap-1.5">
        {chips.map((c) => {
          const on = pick === c.value
          return (
            <button
              key={c.label}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={c.value === 'other' ? 'Other number of months' : `${c.label} months`}
              disabled={emi.fixed && !on}
              onClick={() => !emi.fixed && choose(c.value)}
              className={`min-h-11 min-w-0 rounded-2xl px-1 text-sm font-semibold tabular-nums transition-colors disabled:opacity-40 ${on ? 'accent-live bg-fill text-on-fill' : 'bg-slate-100 text-slate-700 dark:bg-ink-800 dark:text-slate-300'}`}
              data-testid={`emi-months-${c.value}`}
            >
              {c.label}
            </button>
          )
        })}
      </div>
      {pick === 'other' && (
        <input
          ref={input}
          id="emi-months"
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          autoComplete="off"
          enterKeyHint="done"
          className="input mt-2 tabular-nums"
          placeholder="2 to 60 months"
          aria-label="Number of months"
          readOnly={emi.fixed}
          value={draft.months}
          onChange={(e) => dispatch({ type: 'months', months: e.target.value.replace(/\D/g, '').slice(0, 2) })}
          aria-invalid={errors.months ? true : undefined}
          aria-describedby={errors.months ? 'emi-months-error' : undefined}
          data-testid="emi-months-input"
        />
      )}
      {errors.months && (
        <p id="emi-months-error" role="alert" className="neg mt-1 text-sm">
          {errors.months}
        </p>
      )}
      {(emi.plan || emi.bar || emi.addedNow > 0 || emi.note) && (
        <div className="mt-3 space-y-2" data-testid="emi-plan">
          {emi.plan && <p className="text-sm font-semibold tabular-nums">{emi.plan}</p>}
          {emi.bar && <PlanBar {...emi.bar} fixed={emi.fixed} />}
          {emi.addedNow > 0 && <p className="text-muted text-xs">{emi.addedNow} instalments will be added now</p>}
          {emi.note && <p className="text-muted text-xs">{emi.note}</p>}
        </div>
      )}
    </div>
  )
}

/** One segment a month (a continuous bar past 24); the filled ones carry one accent gradient across the bar. */
function PlanBar({ months, filled, segments, fixed }: { months: number; filled: number; segments: number | null; fixed: boolean }) {
  const gradient = 'linear-gradient(to right, var(--color-fill), var(--color-fill-to))'
  const label = fixed ? `${filled} of ${months} instalments added` : `${filled} of ${months} instalments added when you save`
  return (
    <div role="img" aria-label={label} className="flex h-2 gap-0.5" data-testid="emi-bar">
      {segments === null ? (
        <div className="relative h-full flex-1 overflow-hidden rounded-full bg-fill/15 dark:bg-fill-400/35">
          <div className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${(filled / months) * 100}%`, backgroundImage: gradient }} />
        </div>
      ) : (
        Array.from({ length: segments }, (_, i) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: the segments are the months, in order
            key={i}
            className={`h-full flex-1 rounded-full ${i < filled ? '' : 'bg-fill/15 dark:bg-fill-400/35'}`}
            style={
              i < filled
                ? {
                    backgroundImage: gradient,
                    backgroundSize: `${segments * 100}% 100%`,
                    backgroundPosition: `${segments > 1 ? (i / (segments - 1)) * 100 : 0}% 0`,
                  }
                : undefined
            }
          />
        ))
      )}
    </div>
  )
}
