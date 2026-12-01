import { useEffect, useState } from 'react'
import { Repeat, SlidersHorizontal } from 'lucide-react'
import type { Expense } from '@/types'
import { formatDate } from '@/lib/locale'
import {
  buildRecurrence,
  emiAddedNow,
  emiPlanNote,
  emiSummary,
  REPEAT_LABEL,
  repeatSummary,
  type Action,
  type Draft,
  type Errors,
  type Repeat as RepeatChoice,
} from '@/lib/expense-draft'
import { Collapsible } from '@/components/Collapsible'
import { DateField } from '@/components/DateField'
import { Select } from '@/components/Select'
import { HintText, useShows } from '@/components/Hint'

/**
 * Repeat and notes, folded away until needed; the summary line says what is set. With EMI picked,
 * Ends gives way to Months and the plan is spelled out under them (src/lib/expense-draft.ts).
 * `options` is what Repeat offers here (`repeatOptions`); `planFixed` shows an EMI's plan read-only.
 */
export function MoreCard({
  draft,
  dispatch,
  existing,
  errors,
  options,
  planFixed,
  currency,
  all,
}: {
  draft: Draft
  dispatch: (a: Action) => void
  existing?: Expense
  errors: Errors
  options: RepeatChoice[]
  planFixed: boolean
  /** the group's currency, the one an EMI is in */
  currency: string
  /** the group's expenses, to tell a plan that still repeats from one that has ended */
  all?: Expense[]
}) {
  const isOccurrence = !!existing?.recurringFrom
  const repeats = draft.repeat !== 'never'
  const emi = draft.repeat === 'emi'
  const summary = [repeatSummary(draft, isOccurrence), draft.notes.trim() ? 'Has notes' : 'No notes'].filter(Boolean).join(' · ')
  const next = repeats && !emi ? buildRecurrence(draft.repeat, draft.date, draft.until, existing)?.nextDate : undefined
  const plan = emi ? emiSummary(draft, currency) : undefined
  const addedNow = emi && !planFixed ? emiAddedNow(draft, existing) : 0
  const note = planFixed ? emiPlanNote(existing, all) : undefined
  // The Minimal look shows just the title while folded; the summary is a nicety.
  const showSummary = useShows(2)
  const [open, setOpen] = useState(!!(existing?.recurrence || existing?.emi || draft.notes.trim()))
  // A problem with the end date, the months or the repeat must be visible, so the card opens itself.
  useEffect(() => {
    if (errors.until || errors.months || errors.repeat) setOpen(true)
  }, [errors.until, errors.months, errors.repeat])
  return (
    <Collapsible
      title="More"
      summary={showSummary ? summary : undefined}
      icon={<SlidersHorizontal size={18} aria-hidden />}
      open={open}
      onOpenChange={setOpen}
      testId="more-card"
    >
      {!isOccurrence && (
        <>
          <div className={`grid gap-3 ${repeats ? 'grid-cols-2' : 'grid-cols-1'}`}>
            <div className="min-w-0">
              <label htmlFor="expense-repeat" className="label flex items-center gap-1.5">
                <Repeat size={14} aria-hidden /> Repeat
              </label>
              {planFixed ? (
                <input id="expense-repeat" className="input" readOnly value={REPEAT_LABEL[draft.repeat]} />
              ) : (
                <Select
                  id="expense-repeat"
                  aria-label="Repeat"
                  value={draft.repeat}
                  onChange={(v) => dispatch({ type: 'repeat', repeat: v })}
                  options={options.map((f) => ({ value: f, label: REPEAT_LABEL[f] }))}
                />
              )}
            </div>
            {emi ? (
              <div className="min-w-0">
                <label htmlFor="emi-months" className="label">
                  Months
                </label>
                <input
                  id="emi-months"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  autoComplete="off"
                  enterKeyHint="done"
                  className="input tabular-nums"
                  placeholder="2 to 60"
                  readOnly={planFixed}
                  value={draft.months}
                  onChange={(e) => dispatch({ type: 'months', months: e.target.value.replace(/\D/g, '').slice(0, 2) })}
                  aria-invalid={errors.months ? true : undefined}
                  aria-describedby={errors.months ? 'emi-months-error' : undefined}
                />
                {errors.months && (
                  <p id="emi-months-error" role="alert" className="neg mt-1 text-sm">
                    {errors.months}
                  </p>
                )}
              </div>
            ) : (
              repeats && (
                <div className="min-w-0">
                  <label htmlFor="repeat-until" className="label">
                    Ends
                  </label>
                  <DateField
                    id="repeat-until"
                    aria-label="Repeat until"
                    placeholder="Never"
                    clearable
                    value={draft.until}
                    min={draft.date}
                    onChange={(v) => dispatch({ type: 'until', until: v })}
                  />
                  {errors.until && (
                    <p role="alert" className="neg mt-1 text-sm">
                      {errors.until}
                    </p>
                  )}
                </div>
              )
            )}
          </div>
          {errors.repeat && (
            <p role="alert" className="neg mt-1 text-sm">
              {errors.repeat}
            </p>
          )}
          {/* An EMI's plan is spelled out in every look: it's what the person is agreeing to. */}
          {emi && (plan || addedNow > 0 || note) && (
            <div className="mt-3 space-y-1 text-xs text-muted" data-testid="emi-plan">
              {plan && <p>{plan}</p>}
              {addedNow > 0 && <p>{addedNow} instalments will be added now</p>}
              {note && <p>{note}</p>}
            </div>
          )}
          {repeats && !emi && (
            <HintText
              className="mt-3 text-xs text-muted"
              hint={{
                full: <>Next copy on {next ? formatDate(next, 'dayYear') : '—'}. Added when anyone in the group opens the app.</>,
                short: <>Next copy on {next ? formatDate(next, 'dayYear') : '—'}</>,
                tier: 'help',
              }}
            />
          )}
        </>
      )}
      <div className={isOccurrence ? '' : 'mt-3'}>
        <label htmlFor="expense-notes" className="label">
          Notes
        </label>
        <textarea
          id="expense-notes"
          className="input min-h-20"
          placeholder="Optional"
          value={draft.notes}
          onChange={(e) => dispatch({ type: 'notes', notes: e.target.value })}
        />
      </div>
    </Collapsible>
  )
}
