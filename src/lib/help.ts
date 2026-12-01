/*
 * Help: the in-app guide's shape and the decisions its screen makes (search, the step player,
 * which chapter a section opens under). The words live in src/lib/help-content.ts; the animated
 * scenes in src/features/help/. Pure: no React, no storage.
 */

import type { FlagName } from './flags'
import type { Mode } from './mode'
import type { UiIconName } from './ui-icons'

export type ChapterId = 'start' | 'groups' | 'expenses' | 'receipts' | 'settle' | 'capture' | 'private' | 'account'

export interface Chapter {
  id: ChapterId
  title: string
}

export interface HelpStep {
  /** one instruction, starting with the verb ("Tap **Add expense**"); **bold** marks the words on screen */
  text: string
  /**
   * What the scene points at for this step (src/features/help/scenes.tsx): a name the scene gives
   * one of its parts. Absent: the scene shows the step's screen without a pointer.
   */
  mark?: string
}

/**
 * The explainers' pictures (src/features/help/Story.tsx): an everyday picture of how a part of
 * Split Now thinks, not a list of taps. Each draws a fixed number of beats (STORY_BEATS), and
 * the section's `story.beats` are the captions, one per beat.
 */
export type StoryKind = 'pot' | 'seesaw' | 'untangle' | 'remainder' | 'vault' | 'filter' | 'knife' | 'jug' | 'jars' | 'doors' | 'pro' | 'charge'

export const STORY_BEATS: Record<StoryKind, number> = {
  pot: 4,
  seesaw: 3,
  untangle: 3,
  remainder: 3,
  vault: 3,
  filter: 3,
  knife: 3,
  jug: 3,
  jars: 3,
  doors: 3,
  pro: 4,
  charge: 5,
}

export interface HelpSection {
  id: string
  chapter: ChapterId
  title: string
  /** one line: what it is for */
  summary: string
  /** one of the main features: listed first and given a playable scene */
  core?: boolean
  /** not listed on the guide's front page (it is reached from links: What's new, Related); search still finds it */
  unlisted?: boolean
  /**
   * only in Advanced's guide: its feature is one Simple hides (docs/SIMPLE_MODE.md). Absent: both
   * modes show it. What arrives for someone (an expense to approve, a captured payment) stays in Simple.
   */
  advanced?: true
  /**
   * the feature switch (src/lib/flags.ts) its feature sits behind: while an admin has it off, the
   * section is gone from the guide, search, Related links and its own page, as the feature is
   */
  flag?: FlagName
  /** the icon on its card and row (src/lib/ui-icons.ts) */
  icon?: UiIconName
  steps?: HelpStep[]
  /**
   * an explainer: an animated picture and a caption per beat, in place of steps. `alt` is another
   * picture of the same idea, shown instead now and then (`chance` of the visits) for variety.
   */
  story?: { kind: StoryKind; beats: string[]; alt?: { kind: StoryKind; beats: string[]; chance: number } }
  /**
   * an explainer listed in its own chapter, not under How it works on the front page: one that is
   * a quiet extra (Earn Pro), not a picture of how the app thinks
   */
  inChapter?: true
  /** what to know: rules, limits and edge cases, one sentence each */
  points: string[]
  /** where to try it: a button to that place in the app */
  open?: { label: string; to: string }
  /** other sections it leads to (ids) */
  related?: string[]
  /** extra words people may search with ("refund", "UPI") */
  keywords?: string[]
}

/**
 * How long a played step stays before the next one (a tap on a step jumps to it): long enough to
 * read its words, so a short step doesn't drag and a long one isn't cut off. 45 ms a character on
 * top of the pointer's move and press, kept between 3.2 s and 6 s.
 */
export function stepMs(text: string): number {
  return Math.min(6000, Math.max(3200, 2400 + 45 * plain(text).length))
}

/**
 * When each explainer beat's own motion has finished (ms after the beat starts), as drawn in
 * src/features/help/Story.tsx. Keep these in step with its delays and durations.
 */
export const STORY_ANIM_MS: Record<StoryKind, number[]> = {
  pot: [2000, 1720, 1280, 2950],
  seesaw: [2220, 1000, 3650],
  untangle: [1930, 1910, 3250],
  remainder: [2240, 1800, 2400],
  vault: [3020, 2970, 2020],
  filter: [1490, 2620, 2740],
  knife: [1400, 1750, 1850],
  jug: [900, 4100, 700],
  jars: [1350, 1800, 1850],
  doors: [1700, 1500, 2300],
  pro: [1600, 2100, 1300, 1300],
  charge: [1500, 2050, 3000, 2600, 1300],
}

/** An explainer beat stays until its caption is read and its picture has finished, plus a moment to take it in. */
export function beatMs(kind: StoryKind, beat: number, caption: string): number {
  return Math.max(stepMs(caption), (STORY_ANIM_MS[kind][beat] ?? 0) + 1200)
}

/** The next step while playing: round to the start after the last, so the scene loops. */
export const nextStep = (i: number, count: number): number => (count <= 0 ? 0 : (i + 1) % count)

/** A step index kept within the steps (a stale index after a section change starts over). */
export const clampStep = (i: number, count: number): number => (i >= 0 && i < count ? i : 0)

/** **bold** spans in a step's text, as parts to render: the words on screen stand out. */
export function boldParts(text: string): Array<{ text: string; bold: boolean }> {
  const out: Array<{ text: string; bold: boolean }> = []
  const re = /\*\*(.+?)\*\*/g
  let last = 0
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push({ text: text.slice(last, m.index), bold: false })
    out.push({ text: m[1], bold: true })
    last = m.index + m[0].length
  }
  if (last < text.length) out.push({ text: text.slice(last), bold: false })
  return out
}

/** Plain text (no ** marks), for search and for screen readers' labels. */
export const plain = (text: string): string => text.replace(/\*\*/g, '')

const fold = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[’']/g, '')

/**
 * The guide's search: sections whose words start with every word typed, best first. A word in
 * the title counts most, then the summary and keywords, then the steps and points. Empty finds
 * nothing (the screen shows the chapters instead).
 */
export function searchHelp(query: string, sections: HelpSection[]): HelpSection[] {
  const words = fold(query)
    .split(/[^a-z0-9₹$]+/)
    .filter((w) => w.length >= 2)
  if (!words.length) return []
  const scored: Array<{ s: HelpSection; score: number; i: number }> = []
  sections.forEach((s, i) => {
    const fields: Array<[string, number]> = [
      [s.title, 6],
      [`${s.summary} ${(s.keywords ?? []).join(' ')}`, 3],
      [[...(s.steps ?? []).map((x) => plain(x.text)), ...(s.story?.beats ?? []).map(plain), ...s.points].join(' '), 1],
    ]
    const tokens = fields.map(([t, w]) => [fold(t).split(/[^a-z0-9₹$]+/), w] as const)
    let score = 0
    for (const w of words) {
      let best = 0
      for (const [ts, weight] of tokens) if (ts.some((t) => t.startsWith(w))) best = Math.max(best, weight)
      if (!best) return
      score += best
    }
    scored.push({ s, score: score + (s.core ? 0.5 : 0), i })
  })
  return scored.sort((a, b) => b.score - a.score || a.i - b.i).map((x) => x.s)
}

/**
 * The guide's front page: the explainers first (how it works), then the main features, then each
 * chapter with the rest, in order. A section is listed once. An explainer marked `inChapter`
 * stays in its chapter with the rest.
 */
export function guideLayout(
  chapters: Chapter[],
  sections: HelpSection[],
): { stories: HelpSection[]; core: HelpSection[]; chapters: Array<{ chapter: Chapter; sections: HelpSection[] }> } {
  const listed = sections.filter((s) => !s.unlisted)
  const howItWorks = (s: HelpSection) => !!s.story && !s.inChapter
  return {
    stories: listed.filter(howItWorks),
    core: listed.filter((s) => s.core && !howItWorks(s)),
    chapters: chapters
      .map((chapter) => ({ chapter, sections: listed.filter((s) => s.chapter === chapter.id && !s.core && !howItWorks(s)) }))
      .filter((c) => c.sections.length),
  }
}

/**
 * The guide in reading order, as its front page lists it: How it works, the main features, then
 * each chapter. nextInGuide is the section after `id` in it (null after the last one, or for a
 * section the guide doesn't list), for the Up next card at the end of a section.
 */
export function guideOrder(chapters: Chapter[], sections: HelpSection[]): HelpSection[] {
  const g = guideLayout(chapters, sections)
  return [...g.stories, ...g.core, ...g.chapters.flatMap((c) => c.sections)]
}
export function nextInGuide(id: string, order: HelpSection[]): HelpSection | null {
  const i = order.findIndex((s) => s.id === id)
  return i < 0 ? null : (order[i + 1] ?? null)
}

/**
 * The guide a mode shows: Advanced has every section; Simple leaves out the ones for features it
 * hides, so its guide (and its search, front page and Related links, given this list) only talks
 * about what the person can see. A section whose feature an admin switched off (`flag`) is left out
 * in both modes. Order is kept.
 */
export function sectionsFor(mode: Mode, sections: HelpSection[], flags?: Partial<Record<FlagName, boolean>>): HelpSection[] {
  return sections.filter((s) => (mode === 'advanced' || !s.advanced) && !flagHides(s, flags))
}

/** Whether a section's feature switch is off (a switch that is missing counts as on, as useFlag does). */
export const flagHides = (s: HelpSection, flags?: Partial<Record<FlagName, boolean>>): boolean => !!s.flag && flags?.[s.flag] === false

/** The sections Help's progress counts: the ones the guide lists (an unlisted one can't be found from it). */
export const countedSections = (shown: HelpSection[]): string[] => shown.filter((s) => !s.unlisted).map((s) => s.id)

/** Related sections that exist, in the order given (a link to one not written yet is left out). */
export function relatedOf(s: HelpSection, sections: HelpSection[]): HelpSection[] {
  return (s.related ?? []).map((id) => sections.find((x) => x.id === id)).filter((x): x is HelpSection => !!x)
}

/** Help's screenshots come in every theme and accent the app has (scripts/help-media.mjs). */
export const SHOT_ACCENTS = ['violet', 'ocean', 'neon', 'berry', 'koi', 'gold', 'graphite'] as const

/**
 * Which picture of a section's screen to show: the one in the person's own theme and accent, so
 * the screenshot looks like their app. An accent the pictures don't have falls back to violet.
 */
export function shotSrc(id: string, o: { dark: boolean; accent: string | null | undefined }): string {
  // The name comes from the page (<html data-accent>); the URL only ever gets one of our own constants.
  const accent = SHOT_ACCENTS.find((a) => a === o.accent) ?? 'violet'
  return `/help/${o.dark ? 'dark' : 'light'}/${accent}/${id}.webp`
}

/** One screenshot in Help (scripts/help-media.mjs writes them): its size and a marker per step. */
export interface HelpShot {
  w: number
  h: number
  /** the marked part's centre and size, as fractions of the picture */
  marks: Array<{ step: number; x: number; y: number; w: number; h: number }>
}

/**
 * Where a marker's outline goes, in % of the picture: the part's box with a little room around
 * it, kept inside the picture. The numbered badge sits on its top-left corner.
 */
export function markBox(m: HelpShot['marks'][number], pad = 0.012): { left: number; top: number; width: number; height: number } {
  const pct = (n: number) => Math.round(n * 1000) / 10
  const l = Math.max(0, m.x - m.w / 2 - pad)
  const t = Math.max(0, m.y - m.h / 2 - pad * 1.5)
  const r = Math.min(1, m.x + m.w / 2 + pad)
  const b = Math.min(1, m.y + m.h / 2 + pad * 1.5)
  return { left: pct(l), top: pct(t), width: pct(r - l), height: pct(b - t) }
}

/**
 * Which picture an explainer plays this visit: usually its own, now and then its `alt` (the owner
 * keeps the jar for Why a captured payment waits as an occasional variant of the doors). `still`
 * (automated runs, screenshots) always gets the main one, so they stay repeatable.
 */
export function pickStory(story: NonNullable<HelpSection['story']>, rand: () => number, still = false): { kind: StoryKind; beats: string[] } {
  if (!story.alt || still || rand() >= story.alt.chance) return { kind: story.kind, beats: story.beats }
  return { kind: story.alt.kind, beats: story.alt.beats }
}
