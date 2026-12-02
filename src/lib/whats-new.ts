/*
 * What's new in the app: every release of the current major version, newest first, in a few
 * plain lines each, and each line linked to the Help section that explains it (src/lib/help-content.ts).
 * CHANGELOG.md stays the full record in the repository; this is the in-app entry point, and a
 * test keeps the two in step (every CHANGELOG version of this major has an entry here, and every
 * link points to a section that exists). A new major starts an empty list.
 */

import { compareSemver, semverOf } from './flags'

export interface WhatsNewItem {
  /** one short line, in the app's words */
  text: string
  /** the Help section it opens */
  section: string
}

export interface Release {
  version: string
  /** as CHANGELOG.md writes it: "October 2026" */
  date: string
  items: WhatsNewItem[]
}

export const RELEASES: Release[] = [
  {
    version: '10.0.1',
    date: 'December 2026',
    items: [{ text: 'How EMIs work is now a fridge built one jigsaw piece a month, with amounts that add up', section: 'how-emi-works' }],
  },
  {
    version: '10.0.0',
    date: 'December 2026',
    items: [
      { text: 'EMI: tap EMI at the top of Add expense, enter the total and the months, and each month’s instalment adds itself', section: 'emi' },
      { text: 'How EMIs work: a phone that charges one bar a month, in How it works', section: 'how-emi-works' },
      { text: 'Pay off the rest now ends an EMI early with one last instalment', section: 'emi' },
    ],
  },
]

/** The major part of a version ("8.3.4" or "8.3.4+c94f47f" → 8); NaN for anything else. */
export const majorOf = (v: string): number => (/^\s*v?\d/.test(v) ? Number(semverOf(v).split('.')[0]) : Number.NaN)

/** Semver order, as the minimum-version check uses (src/lib/flags.ts). */
export const compareVersions = compareSemver

/** The releases What's new lists: the current major's, newest first, none newer than the app itself. */
export function releasesFor(current: string, all: Release[] = RELEASES): Release[] {
  const major = majorOf(current)
  return all.filter((r) => majorOf(r.version) === major && compareVersions(r.version, current) <= 0).sort((a, b) => compareVersions(b.version, a.version))
}

/** Releases newer than what this device last looked at; none when it never looked (a first visit marks everything read). */
export function unseenReleases(o: { current: string; lastSeen: string | null }, all: Release[] = RELEASES): Release[] {
  if (!o.lastSeen) return []
  return releasesFor(o.current, all).filter((r) => compareVersions(r.version, o.lastSeen as string) > 0)
}

/**
 * The "Updated to 8.3.4 · See what's new" banner: shown once after an update on this device,
 * while the admin's switch (flags.whatsNew) is on and the new version has something listed.
 * A first visit (nothing stored yet) shows nothing and just remembers the version.
 */
export function updateBanner(o: { current: string; lastSeen: string | null; flag: boolean }, all: Release[] = RELEASES): { version: string } | null {
  if (!o.flag || !o.lastSeen) return null
  if (compareVersions(o.current, o.lastSeen) <= 0) return null
  return unseenReleases(o, all).length ? { version: o.current } : null
}
