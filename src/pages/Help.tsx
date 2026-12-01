import { useEffect, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { ArrowRight, Check, ChevronRight, Search } from 'lucide-react'
import { Empty, PageHeader, Segmented } from '@/components/Misc'
import { FeatureIcon } from '@/components/Icon'
import { StepPlayer, StepText } from '@/features/help/StepPlayer'
import { StoryPlayer } from '@/features/help/StoryPlayer'
import { APP_SEMVER, useWhatsNew } from '@/hooks/useWhatsNew'
import { usePageTitle } from '@/lib/brand'
import { countedSections, flagHides, guideLayout, guideOrder, type HelpSection, nextInGuide, pickStory, relatedOf, searchHelp, sectionsFor } from '@/lib/help'
import { countsAsRead, dwellFor, EMPTY_HELP_PROGRESS, helpProgress, withDone } from '@/lib/help-progress'
import { ProCelebration } from '@/features/help/ProCelebration'
import { repo } from '@/data'
import { useMe } from '@/hooks/auth'
import { useHelpProgressLoaded, useHelpProgressState } from '@/hooks/useHelpProgress'
import { useMode } from '@/hooks/useMode'
import { useAppConfig } from '@/hooks/useAppConfig'
import { HelpRing } from '@/features/help/HelpRing'
import { CHAPTERS, SECTIONS } from '@/lib/help-content'
import { type Release, releasesFor } from '@/lib/whats-new'
import { useEdgeFade } from '@/hooks/useEdgeFade'

type Tab = 'guide' | 'new'

/**
 * Help (Profile → Help): the guide, searchable, with the explainers (How it works) and the main features first, and What's new,
 * every release of this major version with each line linked to its section. /help/<id> is one
 * section: its explainer or its steps (played), what to know, Try it, and related sections.
 */
export default function Help() {
  const { sectionId } = useParams()
  // Keyed: Up next swaps the id in place, and a new section starts unread with its own clock.
  if (sectionId) return <SectionPage key={sectionId} id={sectionId} />
  return <HelpHome />
}

function HelpHome() {
  const [params, setParams] = useSearchParams()
  const tab: Tab = params.get('tab') === 'new' ? 'new' : 'guide'
  usePageTitle(tab === 'new' ? 'What’s new' : 'Help')
  const { unseen } = useWhatsNew()
  const { progress } = useGuide()
  return (
    <div>
      <PageHeader title="Help" back="/profile" right={<HelpRing pct={progress.pct} done={progress.done} total={progress.total} />} />
      <Segmented<Tab>
        value={tab}
        onChange={(t) => setParams(t === 'new' ? { tab: 'new' } : {}, { replace: true })}
        label="Help"
        testId="help-tabs"
        options={[
          { value: 'guide', label: 'Guide' },
          {
            value: 'new',
            label: (
              <span className="inline-flex items-center gap-1.5">
                What’s new
                {unseen.length > 0 && (
                  <>
                    <span className="h-2 w-2 rounded-full bg-rose-500" aria-hidden />
                    <span className="sr-only">, new releases</span>
                  </>
                )}
              </span>
            ),
          },
        ]}
      />
      <div className="mt-4 space-y-4">
        <ProCelebration pct={progress.pct} />
        {tab === 'new' ? <WhatsNew /> : <Guide />}
      </div>
    </div>
  )
}

// The cards pop in the first time the guide is shown in a visit; switching tabs or coming back
// from a section shows them as they are, so the page doesn't look like it reloaded.
let guideShown = false

function Guide() {
  const fade = useEdgeFade()
  const [popIn] = useState(() => !guideShown)
  useEffect(() => {
    guideShown = true
  }, [])
  // The search is in the address (replaced, not a new entry per letter), so back from a result
  // finds the results it was opened from.
  const [params, setParams] = useSearchParams()
  const q = params.get('q') ?? ''
  const setQ = (v: string) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        if (v) next.set('q', v)
        else next.delete('q')
        return next
      },
      { replace: true },
    )
  // Only what this person's mode shows (Simple leaves out what it hides), with what they've finished.
  const { shown, done } = useGuide()
  const found = searchHelp(q, shown)
  const layout = guideLayout(CHAPTERS, shown)
  return (
    <div className="space-y-5">
      <form role="search" className="relative" onSubmit={(e) => e.preventDefault()}>
        <Search size={16} className="text-muted pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" aria-hidden />
        <input
          className="input !pl-9"
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value.slice(0, 60))}
          placeholder="Search, e.g. split, UPI, refund"
          aria-label="Search help"
          enterKeyHint="search"
          autoComplete="off"
          data-testid="help-search"
        />
      </form>
      {q.trim().length >= 2 ? (
        found.length ? (
          <div className="card divide-y divide-slate-100 overflow-hidden dark:divide-white/5" data-testid="help-results">
            {found.map((s) => (
              <SectionRow key={s.id} s={s} done={done.has(s.id)} />
            ))}
          </div>
        ) : (
          <Empty icon="search" title="Nothing found">
            Try another word, or browse the features below.
          </Empty>
        )
      ) : (
        <>
          <section aria-labelledby="help-how">
            <h2 id="help-how" className="label mb-2">
              How it works
            </h2>
            {/* data-keep-scroll: back from an explainer finds the row where it was left (useScrollMemory). */}
            <div
              ref={fade}
              className="-mx-4 flex snap-x scroll-px-4 gap-2 overflow-x-auto px-4 pb-1"
              data-testid="help-stories"
              data-keep-scroll="help-stories"
            >
              {layout.stories.map((s, i) => (
                <Link
                  key={s.id}
                  to={`/help/${s.id}`}
                  className={`card relative flex min-h-24 w-40 shrink-0 snap-start flex-col gap-1 bg-gradient-to-br from-brand-50 to-duo-50 p-3 transition active:scale-[0.98] dark:from-brand-900/30 dark:to-duo-900/20 ${doneRing(done.has(s.id))} ${popIn ? 'animate-pop' : ''}`}
                  style={popIn ? { animationDelay: `${i * 40}ms` } : undefined}
                  data-testid="help-story-card"
                  data-done={done.has(s.id) || undefined}
                >
                  <DoneMark done={done.has(s.id)} />
                  {s.icon && <FeatureIcon name={s.icon} size={30} />}
                  <span className="line-clamp-2 break-words text-sm font-bold leading-tight">{s.title}</span>
                  <span className="text-muted line-clamp-2 text-xs">{s.summary}</span>
                </Link>
              ))}
            </div>
          </section>
          <section aria-labelledby="help-main">
            <h2 id="help-main" className="label mb-2">
              Main features
            </h2>
            <div className="grid grid-cols-2 gap-2" data-testid="help-core">
              {layout.core.map((s, i) => (
                <Link
                  key={s.id}
                  to={`/help/${s.id}`}
                  className={`card relative flex min-h-24 flex-col gap-1 p-3 transition active:scale-[0.98] ${doneRing(done.has(s.id))} ${popIn ? 'animate-pop' : ''}`}
                  style={popIn ? { animationDelay: `${i * 40}ms` } : undefined}
                  data-testid="help-core-card"
                  data-done={done.has(s.id) || undefined}
                >
                  <DoneMark done={done.has(s.id)} />
                  {s.icon && <FeatureIcon name={s.icon} size={30} />}
                  <span className="line-clamp-2 break-words text-sm font-bold leading-tight">{s.title}</span>
                  <span className="text-muted line-clamp-2 text-xs">{s.summary}</span>
                </Link>
              ))}
            </div>
          </section>
          {layout.chapters.map(({ chapter, sections }) => (
            <section key={chapter.id} aria-labelledby={`help-${chapter.id}`}>
              <h2 id={`help-${chapter.id}`} className="label mb-2">
                {chapter.title}
              </h2>
              <div className="card divide-y divide-slate-100 overflow-hidden dark:divide-white/5">
                {sections.map((s) => (
                  <SectionRow key={s.id} s={s} done={done.has(s.id)} />
                ))}
              </div>
            </section>
          ))}
        </>
      )}
    </div>
  )
}

/**
 * Done (owner, 22 Oct 2026): a thin accent outline and a tick in the corner. Not read yet: a small
 * accent dot, no outline. The words say it too, for screen readers.
 */
const doneRing = (done: boolean) => (done ? 'ring-[1.5px] ring-inset ring-brand-500/70' : '')

function DoneMark({ done }: { done: boolean }) {
  return done ? (
    <span className="absolute right-2 top-2 flex h-[18px] w-[18px] items-center justify-center rounded-full bg-fill text-on-fill" data-testid="help-done">
      <Check size={12} strokeWidth={3} aria-hidden />
      <span className="sr-only">Done</span>
    </span>
  ) : (
    <span className="absolute right-2.5 top-2.5 h-2 w-2 rounded-full bg-brand-500" data-testid="help-unread">
      <span className="sr-only">Not read yet</span>
    </span>
  )
}

/** The sections this person's mode shows, which they've finished, and the ring's numbers. */
function useGuide() {
  const shown = sectionsFor(useMode(), SECTIONS, useAppConfig().flags)
  const p = useHelpProgressState()
  const done = new Set(p.done)
  return {
    shown,
    done,
    progress: helpProgress(p, countedSections(shown)),
  }
}

function SectionRow({ s, done }: { s: HelpSection; done?: boolean }) {
  return (
    <Link
      to={`/help/${s.id}`}
      className="flex min-h-11 items-center gap-3 p-3 transition active:bg-slate-50 dark:active:bg-ink-800"
      data-testid="help-row"
      data-done={done || undefined}
    >
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-50 dark:bg-brand-900/30" aria-hidden>
        <FeatureIcon name={s.icon ?? 'file'} size={22} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 break-words text-sm font-semibold leading-snug">{s.title}</span>
        <span className="text-muted block truncate text-xs">{s.summary}</span>
      </span>
      {done === undefined ? (
        <ChevronRight size={18} className="text-muted shrink-0" aria-hidden />
      ) : done ? (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-fill text-on-fill" data-testid="help-done">
          <Check size={12} strokeWidth={3} aria-hidden />
          <span className="sr-only">Done</span>
        </span>
      ) : (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center" data-testid="help-unread">
          <span className="h-2 w-2 rounded-full bg-brand-500" />
          <span className="sr-only">Not read yet</span>
        </span>
      )}
    </Link>
  )
}

function WhatsNew() {
  const { unseen, markSeen } = useWhatsNew()
  // What was new when the tab opened stays marked for this visit; opening it marks it all seen.
  const [fresh] = useState(() => new Set(unseen.map((r) => r.version)))
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, on opening the tab
  useEffect(() => markSeen(), [])
  const releases = releasesFor(APP_SEMVER)
  if (!releases.length)
    return (
      <Empty icon="plant" title="Nothing yet">
        This version has just started. Its changes will be listed here.
      </Empty>
    )
  return (
    <div className="space-y-3" data-testid="whats-new">
      {releases.map((r, i) => (
        <ReleaseCard key={r.version} r={r} fresh={fresh.has(r.version)} first={i === 0} />
      ))}
      <p className="text-muted px-1 text-center text-xs">The full list of changes is in CHANGELOG.md on GitHub.</p>
    </div>
  )
}

function ReleaseCard({ r, fresh, first }: { r: Release; fresh: boolean; first: boolean }) {
  return (
    <section className={`card p-4 ${fresh ? 'ring-2 ring-brand-500' : ''}`} aria-labelledby={`v-${r.version}`} data-testid="release">
      <div className="mb-2 flex items-center gap-2">
        <h2 id={`v-${r.version}`} className="text-base font-extrabold">
          {r.version}
        </h2>
        <span className="text-muted text-xs">{r.date}</span>
        {/* The newest release this app has: the accent pill. New since this phone last looked: an outlined one beside it. */}
        {first && (
          <span className="rounded-full bg-fill px-2 py-0.5 text-[0.65rem] font-bold text-on-fill" data-testid="release-latest">
            Latest
          </span>
        )}
        {fresh && <span className="rounded-full px-2 py-0.5 text-[0.65rem] font-bold text-brand-700 ring-1 ring-brand-500 dark:text-brand-200">New</span>}
      </div>
      <ul className="space-y-0.5">
        {r.items.map((it) => (
          <li key={it.text}>
            <Link
              to={`/help/${it.section}`}
              className="flex min-h-11 items-center gap-2 rounded-xl py-1.5 text-sm transition active:bg-slate-50 dark:active:bg-ink-800"
              data-testid="release-item"
            >
              <span className="min-w-0 flex-1">{it.text}</span>
              <ChevronRight size={16} className="text-muted shrink-0" aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}

/**
 * How long this section has been on screen, against this visit's random 5–7.5 s (src/lib/help-progress.ts):
 * the clock runs only while the page is visible, and re-renders once, when the time is up.
 */
function useStayed(): { ms: number; need: number } {
  const [need] = useState(() => dwellFor(Math.random))
  const [ms, setMs] = useState(0)
  useEffect(() => {
    let total = 0
    let since = document.visibilityState === 'visible' ? performance.now() : null
    let timer: ReturnType<typeof setTimeout> | undefined
    const arm = () => {
      clearTimeout(timer)
      if (since === null) return
      timer = setTimeout(() => setMs(total + (performance.now() - (since ?? performance.now()))), Math.max(0, need - total))
    }
    const onVis = () => {
      if (document.visibilityState === 'visible') since ??= performance.now()
      else if (since !== null) {
        total += performance.now() - since
        since = null
      }
      arm()
    }
    arm()
    document.addEventListener('visibilitychange', onVis)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [need])
  return { ms, need }
}

function SectionPage({ id }: { id: string }) {
  const { user } = useMe()
  const { flags } = useAppConfig()
  const shown = sectionsFor(useMode(), SECTIONS, flags)
  const progress = useHelpProgressLoaded()
  // Read means all three (owner, 23 Oct 2026): the steps or story played to the end, the page
  // scrolled to its end, and the random 5–7.5 s on it (useStayed). The header's tick follows.
  const [played, setPlayed] = useState(false)
  const [endSeen, setEndSeen] = useState(false)
  const stayed = useStayed()
  // a section for a feature that's switched off isn't here, even from an old link
  const s = SECTIONS.find((x) => x.id === id && !flagHides(x, flags))
  useEffect(() => {
    const finished = endSeen && (played || !(s?.story || s?.steps?.length))
    if (countsAsRead(finished, stayed.ms, stayed.need) && progress && !progress.done.includes(id)) void repo.saveHelpProgress(user.uid, withDone(progress, id))
  }, [played, endSeen, stayed, progress, id, user.uid, s])
  usePageTitle(s ? s.title : 'Help')
  if (!s)
    return (
      <div>
        <PageHeader title="Help" back="/help" />
        <Empty icon="compass" title="That page isn’t here">
          <Link to="/help" className="font-semibold text-brand-700 dark:text-brand-300">
            Back to Help
          </Link>
        </Empty>
      </div>
    )
  const related = relatedOf(s, shown)
  const next = nextInGuide(s.id, guideOrder(CHAPTERS, shown))
  // Finished: saved once the account's progress has loaded (never over a list not seen yet).
  const finish = () => setPlayed(true)
  const read = !!progress?.done.includes(s.id)
  return (
    <div className="space-y-4" data-testid="help-section">
      <PageHeader
        title={s.title}
        back="/help"
        subtitle={s.summary}
        right={
          read ? (
            // The section counts towards Help (and Pro): played, read to the end and stayed on.
            <span
              className="animate-pop flex h-9 w-9 items-center justify-center rounded-full bg-emerald-500 text-white shadow-sm"
              role="img"
              aria-label="Read"
              data-testid="help-read-tick"
            >
              <Check size={20} strokeWidth={3} aria-hidden />
            </span>
          ) : undefined
        }
      />
      <ProCelebration pct={helpProgress(progress ?? EMPTY_HELP_PROGRESS, countedSections(shown)).pct} />
      {s.story ? <SectionStory key={s.id} story={s.story} onLast={finish} /> : null}
      {s.steps?.length ? <StepPlayer key={s.id} sectionId={s.id} steps={s.steps} onLast={finish} /> : null}
      {s.open && (
        <Link to={s.open.to} className="btn-primary w-full" data-testid="help-try">
          Try it: {s.open.label} <ArrowRight size={16} aria-hidden />
        </Link>
      )}
      {s.points.length > 0 && (
        <section className="card p-4" aria-labelledby="help-know">
          <h2 id="help-know" className="mb-2 text-sm font-bold">
            What to know
          </h2>
          <ul className="space-y-2.5 pl-1">
            {s.points.map((p) => (
              <li key={p} className="flex gap-3 text-sm leading-5">
                {/* The dot in a box one line tall: level with the first line's middle, at any number of lines. */}
                <span className="flex h-5 shrink-0 items-center" aria-hidden>
                  <span className="h-1.5 w-1.5 rounded-full bg-brand-500" />
                </span>
                <StepText text={p} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {/* Its end on screen: every section must be read down to here. */}
      <EndSeen onSeen={() => setEndSeen(true)} />
      {related.length > 0 && (
        <section aria-labelledby="help-related">
          <h2 id="help-related" className="label mb-2">
            Related
          </h2>
          <div className="card divide-y divide-slate-100 overflow-hidden dark:divide-white/5">
            {related.map((r) => (
              <SectionRow key={r.id} s={r} />
            ))}
          </div>
        </section>
      )}
      {/* On to the next section in the guide's order, so reading on doesn't mean going back each time (owner). */}
      {next && (
        <Link to={`/help/${next.id}`} replace className="card flex min-h-16 items-center gap-3 p-4 transition active:scale-[0.99]" data-testid="help-up-next">
          <span className="min-w-0 flex-1">
            <span className="label block">Up next</span>
            <span className="block truncate font-semibold">{next.title}</span>
          </span>
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-fill text-on-fill" aria-hidden>
            <ArrowRight size={18} />
          </span>
        </Link>
      )}
    </div>
  )
}

/** Calls onSeen once this point of the page has scrolled into view (a section read to its end). */
function EndSeen({ onSeen }: { onSeen: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per section
  useEffect(() => {
    const el = ref.current
    if (!el || typeof IntersectionObserver === 'undefined') return onSeen()
    const io = new IntersectionObserver((es) => {
      if (es.some((e) => e.isIntersecting)) {
        io.disconnect()
        onSeen()
      }
    })
    io.observe(el)
    return () => io.disconnect()
  }, [])
  return <div ref={ref} aria-hidden className="h-px" />
}

/** An explainer, with its picture chosen once per visit (now and then its alternative). */
function SectionStory({ story, onLast }: { story: NonNullable<HelpSection['story']>; onLast: () => void }) {
  const [pick] = useState(() => pickStory(story, Math.random, typeof navigator !== 'undefined' && navigator.webdriver))
  return <StoryPlayer kind={pick.kind} beats={pick.beats} onLast={onLast} />
}
