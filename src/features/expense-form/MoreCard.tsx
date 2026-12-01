import { useEffect, useState } from 'react'
import { Repeat, SlidersHorizontal } from 'lucide-react'
import type { Expense } from '@/types'
import { formatDate } from '@/lib/locale'
import { buildRecurrence, REPEAT_LABEL, REPEAT_OPTIONS, repeatSummary, type Action, type Draft, type Errors } from '@/lib/expense-draft'
import { Collapsible } from '@/components/Collapsible'
import { DateField } from '@/components/DateField'
import { Select } from '@/components/Select'
import { HintText, useShows } from '@/components/Hint'

/**
 * Repeat and notes, folded away until needed; the summary line says what is set. An EMI is picked
 * at the top of the form and its plan sits under the Total, so here it hides Repeat (notes only)
 * and the folded summary still says "EMI · 12 months".
 */
export function MoreCard({ draft, dispatch, existing, errors }: { draft: Draft; dispatch: (a: Action) => void; existing?: Expense; errors: Errors }) {
  const isOccurrence = !!existing?.recurringFrom
  const emi = draft.repeat === 'emi'
  const repeats = draft.repeat !== 'never' && !emi
  const summary = [repeatSummary(draft, isOccurrence), draft.notes.trim() ? 'Has notes' : 'No notes'].filter(Boolean).join(' · ')
  const next = repeats ? buildRecurrence(draft.repeat, draft.date, draft.until, existing)?.nextDate : undefined
  // The Minimal look shows just the title while folded; the summary is a nicety.
  const showSummary = useShows(2)
  const [open, setOpen] = useState(!!((existing?.recurrence && !existing.emi) || draft.notes.trim()))
  // A problem with the end date or the repeat must be visible, so the card opens itself.
  useEffect(() => {
    if (errors.until || (errors.repeat && !emi)) setOpen(true)
  }, [errors.until, errors.repeat, emi])
  return (
    <Collapsible
      title="More"
      summary={showSummary ? summary : undefined}
      icon={<SlidersHorizontal size={18} aria-hidden />}
      open={open}
      onOpenChange={setOpen}
      testId="more-card"
    >
      {!isOccurrence && !emi && (
        <>
          <div className={`grid gap-3 ${repeats ? 'grid-cols-2' : 'grid-cols-1'}`}>
            <div className="min-w-0">
              <label htmlFor="expense-repeat" className="label flex items-center gap-1.5">
                <Repeat size={14} aria-hidden /> Repeat
              </label>
              <Select
                id="expense-repeat"
                aria-label="Repeat"
                value={draft.repeat}
                onChange={(v) => dispatch({ type: 'repeat', repeat: v })}
                options={REPEAT_OPTIONS.map((f) => ({ value: f, label: REPEAT_LABEL[f] }))}
              />
            </div>
            {repeats && (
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
            )}
          </div>
          {errors.repeat && (
            <p role="alert" className="neg mt-1 text-sm">
              {errors.repeat}
            </p>
          )}
          {repeats && (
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
      <div className={isOccurrence || emi ? '' : 'mt-3'}>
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
