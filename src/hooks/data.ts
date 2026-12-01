import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { repo } from '@/data'
import { groupsKey, peekShared, peekSharedMeta, subscribeShared } from '@/data/store'
import type { AccountEmail, AiState, CaptureToken, NewGroup, SnapMeta, Unsub } from '@/data/repo'
import type { ActivityEntry, Capture, ChatMessage, Expense, ExpenseComment, Group, MemberId, MergeRequest, OpenItem, Settlement, JoinRequest } from '@/types'
import type { PayLink } from '@/lib/paylinks'
import { countable, netBalances, pairwiseDebts } from '@/lib/balances'
import { simplifyDebts } from '@/lib/simplify'
import { planCatchUp } from '@/lib/recurrence'
import { emiCatchUpBlocked } from '@/lib/emi'
import { todayISO } from '@/lib/id'
import { mergeFeeds } from '@/lib/activity'
import { canPurge, countedSettlements, expiredTrash, isDisputed, isPending, liveItems, trashedItems, waitingSettlements } from '@/lib/trust'
import { markCreated, rewatchWhileFresh, watchGroupSettled } from '@/lib/fresh'
import { expenseMemberIds, isRemoved, orderMembers } from '@/lib/members'
import { openedGroupsWatch, openedWatch } from '@/lib/vault-open'
import { isUnlocked, onVaultChange, vaultVersion } from '@/lib/vault-keys'
import { useMe } from './auth'

/*
 * Live data for screens. Every hook reads a shared, refcounted live query (src/data/store.ts)
 * keyed by what it watches, so Home, Groups, GroupDetail and the Inbox all share one listener
 * per group, a tab switch reuses the open listeners instead of re-syncing, and a screen that
 * mounts after the data has arrived renders it at once (no loading flash).
 *
 * The all-groups aggregate (useAllGroupData) is computed once in GroupDataProvider (hooks/
 * groupData.tsx, mounted in App) and handed to pages through context.
 */

/** Activity entries per group kept live: shared by the group's Activity tab and the Inbox feed. */
export const ACTIVITY_LIMIT = 50

const EMPTY: never[] = []

/** One shared live query by key: its current value, synchronously, or undefined until it reports. */
function useShared<T>(key: string | null, start: (cb: (v: T, meta?: SnapMeta) => void) => Unsub): T | undefined {
  // `start` only matters when the entry is first opened, so the latest one is fine.
  const startRef = useRef(start)
  startRef.current = start
  const subscribe = useCallback(
    (onChange: () => void) =>
      key
        ? subscribeShared<T>(
            key,
            (cb) => startRef.current(cb),
            () => onChange(),
          )
        : () => {},
    [key],
  )
  const read = useCallback(() => (key ? peekShared<T>(key) : undefined), [key])
  return useSyncExternalStore(subscribe, read, read)
}

/** Where a shared query's current value came from (undefined until it reports). */
function useSharedMeta(key: string | null, start: (cb: (v: unknown, meta?: SnapMeta) => void) => Unsub): SnapMeta | undefined {
  const startRef = useRef(start)
  startRef.current = start
  const subscribe = useCallback(
    (onChange: () => void) =>
      key
        ? subscribeShared<unknown>(
            key,
            (cb) => startRef.current(cb),
            () => onChange(),
          )
        : () => {},
    [key],
  )
  const read = useCallback(() => (key ? peekSharedMeta(key) : undefined), [key])
  return useSyncExternalStore(subscribe, read, read)
}

// ---- Keys and starters (one place, so the provider and the hooks share entries) ----------

const keys = {
  groups: groupsKey,
  deletedGroups: (uid: string) => `deletedGroups/${uid}`,
  captures: (uid: string) => `captures/${uid}`,
  group: (id: string) => `group/${id}`,
  expenses: (id: string) => `expenses/${id}`,
  settlements: (id: string) => `settlements/${id}`,
  activity: (id: string, max: number) => `activity/${id}/${max}`,
  history: (gid: string, tid: string) => `history/${gid}/${tid}`,
  comments: (gid: string, eid: string) => `comments/${gid}/${eid}`,
  openItems: (gid: string) => `openItems/${gid}`,
  joinRequests: (gid: string) => `joinRequests/${gid}`,
  chat: (gid: string, max: number) => `chat/${gid}/${max}`,
  captureTokens: (uid: string) => `captureTokens/${uid}`,
  aiState: (uid: string) => `aiState/${uid}`,
  accountEmails: (uid: string) => `accountEmails/${uid}`,
  mergeRequests: (groupId: string) => `mergeRequests/${groupId}`,
  mergeApprovals: (uid: string) => `mergeApprovals/${uid}`,
  // The viewer's uid is part of the key: an anonymous sign-in (or signing out) clears the store,
  // and a new key makes the screen subscribe again instead of keeping a dropped listener.
  payLink: (code: string, viewer: string) => `payLink/${viewer}/${code}`,
  claimedPayLinks: (uid: string) => `claimedPayLinks/${uid}`,
}

// A converted private group's name, emoji and people's names are tokens too (vault-open.ts).
const startGroups = (uid: string) => openedGroupsWatch<Group, SnapMeta>((cb) => repo.watchGroups(uid, cb))
const startCaptures = (uid: string) => (cb: (c: Capture[], m?: SnapMeta) => void) => repo.watchCaptures(uid, cb)
/**
 * Each watched group's last expenses snapshot as stored (a private group's words still sealed):
 * what recurring catch-up copies. The store holds the opened copy, which must never be written back
 * (a locked group's is scrambled), so catch-up keeps its own.
 */
const storedExpenses = new Map<string, Expense[]>()
// A group created a moment ago may not be on the server yet: wait for it rather than say "not found" (lib/fresh).
// An EMI plan that needs an OK waits for the group's members (emiCatchUpBlocked); when the group
// arrives after the expenses, catch-up runs again on the expenses already here, from the same
// listener (attempted keeps it from writing anything twice).
const startGroup = (id: string) => {
  const watch = openedWatch<Group | null, SnapMeta>(id, (cb) => watchGroupSettled(repo.watchGroup, id, cb))
  return (cb: (g: Group | null, m?: SnapMeta) => void): Unsub =>
    watch((g, m) => {
      cb(g, m)
      const stored = storedExpenses.get(id)
      if (g?.members && stored) catchUpRecurring(stored, undefined, g.members)
    })
}
/** The group's expenses; the one place recurring catch-up runs (once per snapshot, whoever is watching). */
// A private group's words arrive as tokens: openedWatch (lib/vault-open.ts) opens them with the
// group's key, or shows them locked, for every query of that group below. Recurring catch-up
// copies the stored tokens as they are.
const startExpenses = (id: string) => {
  const watch = openedWatch<Expense[], SnapMeta>(id, (cb) =>
    rewatchWhileFresh(id, () =>
      repo.watchExpenses(id, (l, m) => {
        cb(l, m)
        storedExpenses.set(id, l)
        // The group's members, when this device already has the group, for an EMI's approval check.
        catchUpRecurring(l, undefined, peekShared<Group | null>(keys.group(id))?.members)
      }),
    ),
  )
  return (cb: (l: Expense[], m?: SnapMeta) => void): Unsub => {
    const unsub = watch(cb)
    return () => {
      unsub()
      storedExpenses.delete(id)
    }
  }
}
const startSettlements = (id: string) => openedWatch<Settlement[], SnapMeta>(id, (cb) => rewatchWhileFresh(id, () => repo.watchSettlements(id, cb)))
const startActivity = (id: string, max: number) =>
  openedWatch<ActivityEntry[], SnapMeta>(id, (cb) => rewatchWhileFresh(id, () => repo.watchActivity(id, cb, max)))

// ---- Hooks ---------------------------------------------------------------------------------

/** The user's groups in Recently deleted (newest deletion first); null while loading. */
export function useDeletedGroups(): Group[] | null {
  const { user } = useMe()
  return (
    useShared(
      keys.deletedGroups(user.uid),
      openedGroupsWatch<Group, SnapMeta>((cb) => repo.watchDeletedGroups(user.uid, cb)),
    ) ?? null
  )
}

export function useGroups(): Group[] | null {
  const { user } = useMe()
  return useShared(keys.groups(user.uid), startGroups(user.uid)) ?? null
}

/** The signed-in user's capture keys (Settings hub, Automation, the setup wizard share one listener). */
export function useCaptureTokens(): CaptureToken[] | null {
  const { user } = useMe()
  return useShared(keys.captureTokens(user.uid), (cb: (t: CaptureToken[], m?: SnapMeta) => void) => repo.watchCaptureTokens(user.uid, cb)) ?? null
}

/** The emails added to this account with a code (not its own sign-in email). */
export function useAccountEmails(): AccountEmail[] | null {
  const { user } = useMe()
  return useShared(keys.accountEmails(user.uid), (cb: (e: AccountEmail[], m?: SnapMeta) => void) => repo.watchAccountEmails(user.uid, cb)) ?? null
}

/** A group's merge suggestions and requests, newest first (open and decided). */
export function useMergeRequests(groupId: string | undefined): MergeRequest[] | null {
  return (
    useShared(groupId ? keys.mergeRequests(groupId) : null, (cb: (r: MergeRequest[], m?: SnapMeta) => void) => repo.watchMergeRequests(groupId ?? '', cb)) ??
    null
  )
}

/** Merges waiting for my OK, across my groups (Inbox → To sort). */
export function useMergeApprovals(): MergeRequest[] | null {
  const { user } = useMe()
  return useShared(keys.mergeApprovals(user.uid), (cb: (r: MergeRequest[], m?: SnapMeta) => void) => repo.watchMergeApprovals(user.uid, cb)) ?? null
}

/** Whether the user has their own AI key (users/{uid}/secrets summary); null while loading, when absent, or when `enabled` is false. */
export function useAiState(enabled = true): AiState | null {
  const { user } = useMe()
  return useShared(enabled ? keys.aiState(user.uid) : null, (cb: (s: AiState | null) => void) => repo.watchAiState(user.uid, cb)) ?? null
}

/** The signed-in user's captured transactions (newest first). */
export function useCaptures(): Capture[] | null {
  const { user } = useMe()
  return useShared(keys.captures(user.uid), startCaptures(user.uid)) ?? null
}

/**
 * Sync state of the captures list: `fromCache` while the server hasn't confirmed it (the
 * Inbox can say "Checking for new captured payments…" instead of showing an empty list as final).
 */
export function useCapturesMeta(): SnapMeta | undefined {
  const { user } = useMe()
  return useSharedMeta(keys.captures(user.uid), startCaptures(user.uid))
}

export function usePendingCaptures() {
  const list = useCaptures()
  return useMemo(() => list?.filter((c) => c.status === 'pending') ?? null, [list])
}

/**
 * A Pay me link by its code: undefined while loading, null when there is none. Works without an
 * account (the /r/ page signs in anonymously first), so it takes the viewer's uid instead of
 * useMe(); pass null for either to wait.
 */
export function usePayLink(code: string | null | undefined, viewer: string | null | undefined): PayLink | null | undefined {
  return useShared<PayLink | null>(code && viewer ? keys.payLink(code, viewer) : null, (cb) => repo.watchPayLink(code ?? '', cb))
}

/** The signed-in user's links a table guest says are paid, waiting for them to confirm (Inbox, group card); null while loading. */
export function useClaimedPayLinks(): PayLink[] | null {
  const { user } = useMe()
  return useShared(keys.claimedPayLinks(user.uid), (cb: (l: PayLink[], m?: SnapMeta) => void) => repo.watchClaimedPayLinks(user.uid, cb)) ?? null
}

/** undefined while loading, null when the group doesn't exist or the user can't read it. */
export function useGroup(id: string | undefined): Group | null | undefined {
  return useShared<Group | null>(id ? keys.group(id) : null, startGroup(id ?? ''))
}

/** Creates a group; screens opened right after treat it as loading until the server has it (see lib/fresh). */
export async function createGroup(g: NewGroup) {
  const id = await repo.createGroup(g)
  markCreated(id)
  return id
}

// Catch-up keys already attempted this session (template + nextDate), so repeated
// snapshots don't re-send the same write and a failing write isn't retried in a loop.
const attempted = new Set<string>()

/**
 * Recurring expenses: create any occurrences that came due since the group was last
 * opened. Runs on every expense snapshot for a member, and again when the group's members arrive
 * after them; writes are idempotent. An EMI's copies stop at what's left of its total (emiCapToLeft).
 * An EMI plan waits while it is paid off, used up or waiting for its OK (emiCatchUpBlocked);
 * it isn't marked attempted then, so a later snapshot (the approval, the group arriving) retries.
 */
export function catchUpRecurring(expenses: Expense[], today = todayISO(), members?: Group['members']) {
  for (const e of expenses) {
    if (!e.recurrence || e.deletedAt) continue
    if (e.emi && emiCatchUpBlocked(e, expenses, members)) continue
    const key = `${e.groupId}/${e.id}@${e.recurrence.nextDate}|${e.recurrence.until ?? ''}`
    if (attempted.has(key)) continue
    // The group's member order, as the form uses it, so an EMI copy's odd paisa lands where an edit would put it.
    const order = members ? orderMembers(members, expenseMemberIds(e)) : undefined
    const plan = planCatchUp(e, today, undefined, { order, all: expenses })
    if (!plan) continue
    attempted.add(key)
    repo.saveRecurringOccurrences(plan.template, plan.occurrences).catch((err) => console.warn('Recurring catch-up failed', err))
  }
}

/** Every expense of the group, including those in "Recently deleted". */
export function useAllExpenses(groupId: string | undefined): Expense[] | null {
  return useShared(groupId ? keys.expenses(groupId) : null, startExpenses(groupId ?? '')) ?? null
}

/** The group's expenses, without trashed ones. */
export function useExpenses(groupId: string | undefined): Expense[] | null {
  const all = useAllExpenses(groupId)
  return useMemo(() => (all ? liveItems(all) : null), [all])
}

export function useAllSettlements(groupId: string | undefined): Settlement[] | null {
  return useShared(groupId ? keys.settlements(groupId) : null, startSettlements(groupId ?? '')) ?? null
}

/** The group's settlements, without trashed ones. */
export function useSettlements(groupId: string | undefined): Settlement[] | null {
  const all = useAllSettlements(groupId)
  return useMemo(() => (all ? liveItems(all) : null), [all])
}

// Expired trash already purged this session.
const purged = new Set<string>()

/**
 * "Recently deleted" for a group (last 30 days, newest first). Items older than that are
 * purged by whoever is allowed to (the deleter or the group creator) when they open it.
 */
export function useTrash(group: Group | null | undefined) {
  const { user } = useMe()
  const expenses = useAllExpenses(group?.id)
  const settlements = useAllSettlements(group?.id)
  useEffect(() => {
    if (!group || !expenses || !settlements) return
    for (const e of expiredTrash(expenses)) {
      if (purged.has(e.id) || !canPurge(e, group, user.uid)) continue
      purged.add(e.id)
      repo.purgeExpense(group.id, e.id).catch((err) => console.warn('Trash purge failed', err))
    }
    for (const s of expiredTrash(settlements)) {
      if (purged.has(s.id) || !canPurge(s, group, user.uid)) continue
      purged.add(s.id)
      repo.purgeSettlement(group.id, s.id).catch((err) => console.warn('Trash purge failed', err))
    }
  }, [group, expenses, settlements, user.uid])
  return useMemo(() => (expenses && settlements ? { expenses: trashedItems(expenses), settlements: trashedItems(settlements) } : null), [expenses, settlements])
}

/** A group's activity feed, newest first. */
export function useActivity(groupId: string | undefined, max = ACTIVITY_LIMIT): ActivityEntry[] | null {
  return useShared(groupId ? keys.activity(groupId, max) : null, startActivity(groupId ?? '', max)) ?? null
}

/** Edit history of one expense or settlement, newest first. */
export function useHistory(groupId: string | undefined, targetId: string | undefined): ActivityEntry[] | null {
  const key = groupId && targetId ? keys.history(groupId, targetId) : null
  return (
    useShared(
      key,
      openedWatch<ActivityEntry[], SnapMeta>(groupId ?? '', (cb) => repo.watchHistory(groupId ?? '', targetId ?? '', cb)),
    ) ?? null
  )
}

/**
 * Newest activity across the given groups. Each group's feed is a shared entry (the same one
 * its Activity tab reads), subscribed per id so a group joining or leaving the set doesn't
 * restart the others.
 */
export function useRecentActivity(groupIds: string[] | null, max = ACTIVITY_LIMIT): ActivityEntry[] | null {
  const [feeds, setFeeds] = useState<Record<string, ActivityEntry[]>>({})
  const key = groupIds ? [...groupIds].sort().join(',') : null
  const subs = useRef(new Map<string, Unsub>())
  useEffect(() => {
    const want = new Set(key ? key.split(',') : [])
    for (const [id, unsub] of subs.current) {
      if (want.has(id)) continue
      unsub()
      subs.current.delete(id)
      setFeeds(({ [id]: _, ...rest }) => rest)
    }
    for (const id of want) {
      if (subs.current.has(id)) continue
      subs.current.set(
        id,
        subscribeShared<ActivityEntry[]>(keys.activity(id, max), startActivity(id, max), (a) => setFeeds((p) => (p[id] === a ? p : { ...p, [id]: a }))),
      )
    }
  }, [key, max])
  useEffect(() => {
    const map = subs.current
    return () => {
      for (const u of map.values()) u()
      map.clear()
    }
  }, [])
  return useMemo(() => (key === null ? null : mergeFeeds(Object.values(feeds), max)), [feeds, key, max])
}

export function useComments(groupId: string | undefined, expenseId: string | undefined): ExpenseComment[] | null {
  const key = groupId && expenseId ? keys.comments(groupId, expenseId) : null
  return (
    useShared(
      key,
      openedWatch<ExpenseComment[], SnapMeta>(groupId ?? '', (cb) => repo.watchComments(groupId ?? '', expenseId ?? '', cb)),
    ) ?? null
  )
}

/** The group's open items, claimed and deleted ones included (src/lib/open-items.ts sorts them); null while loading. */
export function useOpenItems(groupId: string | undefined): OpenItem[] | null {
  return (
    useShared(
      groupId ? keys.openItems(groupId) : null,
      openedWatch<OpenItem[], SnapMeta>(groupId ?? '', (cb) => repo.watchOpenItems(groupId ?? '', cb)),
    ) ?? null
  )
}

/** Messages kept live in the chat screen; older ones are read on scroll (repo.fetchChatBefore). */
export const CHAT_WINDOW = 50

/**
 * The newest `max` chat messages of a group, oldest first; null while loading. The group screen
 * asks for 1 (the unread dot), the chat screen for CHAT_WINDOW: two small listeners, not 50 reads
 * every time the group opens.
 */
export function useChat(groupId: string | undefined, max = CHAT_WINDOW, enabled = true): ChatMessage[] | null {
  const key = groupId && enabled ? keys.chat(groupId, max) : null
  return (
    useShared(
      key,
      openedWatch<ChatMessage[], SnapMeta>(groupId ?? '', (cb) => repo.watchChat(groupId ?? '', cb, max)),
    ) ?? null
  )
}

export function myMemberId(g: Group, uid: string): MemberId | undefined {
  // Your current entry first; an entry you left behind only if there is no other.
  const all = Object.entries(g.members).filter(([, m]) => m.uid === uid)
  return (all.find(([, m]) => !isRemoved(m)) ?? all[0])?.[0]
}

/**
 * The people in the group now, by name: what every picker offers. `keep` adds removed members
 * that must still show (the people in an old expense being edited), so editing never drops them.
 */
export function memberOrder(g: Group, keep?: Iterable<MemberId>): MemberId[] {
  return orderMembers(g.members, keep)
}

export interface GroupData {
  group: Group
  expenses: Expense[]
  settlements: Settlement[]
  me?: MemberId
  net: Record<MemberId, number>
  debts: ReturnType<typeof simplifyDebts>
  rawDebts: ReturnType<typeof simplifyDebts>
  /** waiting for approval: listed, but not in net/debts */
  pending: Expense[]
  /** flagged by someone: still counted in net/debts */
  disputed: Expense[]
  /**
   * A private group that is locked on this device (docs/VAULT.md): shown in lists as locked, with
   * nothing of its expenses or payments in any total until it's opened.
   */
  locked?: boolean
  /** payments waiting for the payee's OK (Payments need the recipient's OK): listed, not in net/debts or `settlements` */
  waiting: Settlement[]
}

// Malformed expenses (shares that don't add up) already reported in the console this session.
const reported = new Set<string>()

/**
 * Balances for a group. Trashed items never count; expenses still waiting for approval are
 * listed (in `expenses` and `pending`) but left out of `net` and the debts, and so are payments
 * waiting for the payee's OK (in `waiting`, not in `settlements`).
 */
export function computeGroupData(group: Group, expenses: Expense[], settlements: Settlement[], uid: string): GroupData {
  const live = liveItems(expenses)
  const liveSettlements = countedSettlements(settlements, group)
  // Checked once here, then every balance function gets the vetted list.
  const { ok, rejected } = countable(live.filter((e) => !isPending(e, group)))
  for (const e of rejected) {
    if (reported.has(e.id)) continue
    reported.add(e.id)
    console.warn(`Ignoring expense ${e.id} (“${e.description}”): paidBy/splits don’t add up to the amount`, e)
  }
  const net = netBalances(ok, liveSettlements)
  const rawDebts = pairwiseDebts(ok, liveSettlements)
  const debts = group.simplify ? simplifyDebts(net) : rawDebts
  return {
    group,
    expenses: live,
    settlements: liveSettlements,
    me: myMemberId(group, uid),
    net,
    debts,
    rawDebts,
    pending: live.filter((e) => isPending(e, group)),
    disputed: ok.filter(isDisputed),
    waiting: waitingSettlements(settlements, group),
  }
}

/** Set by GroupDataProvider; pages read it through useAllGroupData(). */
export const GroupDataCtx = createContext<GroupData[] | null | undefined>(undefined)

/** How long the all-groups view waits for the server to confirm an empty cached list before showing it. */
const SETTLE_WAIT_MS = 4000

/** A snapshot that is safe to show: confirmed by the server, has data, failed, or we're offline. */
const settled = (list: unknown[], meta: SnapMeta | undefined) =>
  !meta?.fromCache || meta.error || list.length > 0 || (typeof navigator !== 'undefined' && navigator.onLine === false)

interface Slot {
  exp?: Expense[]
  set?: Settlement[]
  expOk?: boolean
  setOk?: boolean
}

/**
 * Live data for every group the user belongs to. Normally called once, by GroupDataProvider;
 * `enabled: false` makes it inert (a page that finds the provider uses the context instead).
 * Per-group results are memoised on the identity of the group document and its two lists, so
 * a change in one group recomputes that group only.
 */
export function useAllGroupDataImpl(enabled: boolean): GroupData[] | null {
  const { user } = useMe()
  const groups = useShared(enabled ? keys.groups(user.uid) : null, startGroups(user.uid)) ?? null
  const [slots, setSlots] = useState<Record<string, Slot>>({})
  // Sorted, so re-ordering (every save bumps updatedAt) doesn't look like a change.
  const ids = groups
    ? groups
        .map((g) => g.id)
        .sort()
        .join(',')
    : null
  const subs = useRef(new Map<string, Unsub>())
  const [initialLoadDone, setInitialLoadDone] = useState(false)
  const [waited, setWaited] = useState(false)

  // Subscribe to new groups and drop removed ones without restarting the others.
  useEffect(() => {
    if (ids === null) return
    const want = new Set(ids ? ids.split(',') : [])
    for (const [id, unsub] of subs.current) {
      if (want.has(id)) continue
      unsub()
      subs.current.delete(id)
      setSlots(({ [id]: _, ...rest }) => rest)
    }
    for (const id of want) {
      if (subs.current.has(id)) continue
      const a = subscribeShared<Expense[]>(keys.expenses(id), startExpenses(id), (e, m) =>
        setSlots((p) => (p[id]?.exp === e && p[id]?.expOk ? p : { ...p, [id]: { ...p[id], exp: e, expOk: settled(e, m) } })),
      )
      const b = subscribeShared<Settlement[]>(keys.settlements(id), startSettlements(id), (s, m) =>
        setSlots((p) => (p[id]?.set === s && p[id]?.setOk ? p : { ...p, [id]: { ...p[id], set: s, setOk: settled(s, m) } })),
      )
      subs.current.set(id, () => {
        a()
        b()
      })
    }
  }, [ids])
  useEffect(() => {
    const map = subs.current
    return () => {
      for (const u of map.values()) u()
      map.clear()
    }
  }, [])

  // Every group has reported, and nothing is an unconfirmed empty cache (which would read as
  // "all settled" for a beat on a device that is online but can't reach the server: hence the
  // grace period, after which whatever we have is shown).
  const allReported = !!groups && groups.every((g) => slots[g.id]?.exp && slots[g.id]?.set)
  const allSettled = allReported && groups!.every((g) => slots[g.id].expOk && slots[g.id].setOk)
  useEffect(() => {
    if (!enabled || !groups || allSettled) return
    const t = setTimeout(() => setWaited(true), SETTLE_WAIT_MS)
    return () => clearTimeout(t)
  }, [enabled, groups, allSettled])
  const loaded = allSettled || (allReported && waited)
  useEffect(() => {
    if (loaded) setInitialLoadDone(true)
  }, [loaded])

  const cache = useRef(new Map<string, { group: Group; exp: Expense[]; set: Settlement[]; uid: string; data: GroupData }>())
  // Re-read when a private group opens or locks.
  const vaultV = useSyncExternalStore(onVaultChangeAny, vaultVersion, vaultVersion)
  // biome-ignore lint/correctness/useExhaustiveDependencies: vaultV stands for the open private groups, read through isUnlocked.
  return useMemo(() => {
    // Until every group has reported once, show a loader rather than a misleading "all settled".
    if (!groups || (!loaded && !initialLoadDone)) return null
    const next = new Map<string, { group: Group; exp: Expense[]; set: Settlement[]; uid: string; data: GroupData }>()
    const out = groups.map((g) => {
      // A locked private group adds nothing anywhere: no amount of it shows until it's opened.
      if (g.vault && !isUnlocked(g.id)) return { ...computeGroupData(g, EMPTY, EMPTY, user.uid), locked: true }
      const exp = slots[g.id]?.exp ?? EMPTY
      const set = slots[g.id]?.set ?? EMPTY
      const c = cache.current.get(g.id)
      const data = c && c.group === g && c.exp === exp && c.set === set && c.uid === user.uid ? c.data : computeGroupData(g, exp, set, user.uid)
      next.set(g.id, { group: g, exp, set, uid: user.uid, data })
      return data
    })
    cache.current = next
    return out
  }, [groups, slots, user.uid, loaded, initialLoadDone, vaultV])
}

const onVaultChangeAny = (cb: () => void) => onVaultChange(() => cb())

/** Live data for every group the user belongs to (for dashboard / friends / insights). */
export function useAllGroupData(): GroupData[] | null {
  const ctx = useContext(GroupDataCtx)
  const own = useAllGroupDataImpl(ctx === undefined)
  return ctx === undefined ? own : ctx
}

/**
 * The waiting requests to join the private groups you made (their names opened with each group's
 * key, or shown locked), one live query per group in the shared store; null while none has answered.
 */
export function useJoinRequests(groupIds: string[] | null): JoinRequest[] | null {
  const [lists, setLists] = useState<Record<string, JoinRequest[]>>({})
  const key = groupIds ? [...groupIds].sort().join(',') : null
  const subs = useRef(new Map<string, Unsub>())
  useEffect(() => {
    const want = new Set(key ? key.split(',').filter(Boolean) : [])
    for (const [id, unsub] of subs.current) {
      if (want.has(id)) continue
      unsub()
      subs.current.delete(id)
      setLists(({ [id]: _, ...rest }) => rest)
    }
    for (const id of want) {
      if (subs.current.has(id)) continue
      subs.current.set(
        id,
        subscribeShared<JoinRequest[]>(
          keys.joinRequests(id),
          openedWatch<JoinRequest[], SnapMeta>(id, (cb) => repo.watchJoinRequests(id, cb)),
          (l) => setLists((p) => (p[id] === l ? p : { ...p, [id]: l })),
        ),
      )
    }
  }, [key])
  useEffect(() => {
    const map = subs.current
    return () => {
      for (const u of map.values()) u()
      map.clear()
    }
  }, [])
  return useMemo(
    () =>
      key === null
        ? null
        : Object.values(lists)
            .flat()
            .sort((a, b) => a.createdAt - b.createdAt),
    [lists, key],
  )
}
