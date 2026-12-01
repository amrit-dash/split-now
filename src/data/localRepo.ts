import { EMPTY_HELP_PROGRESS, type HelpProgress } from '@/lib/help-progress'
import { OPEN_ITEM_EDIT_FIELDS } from '@/lib/open-items'
import { withProAwarded } from '@/lib/pro'
import { MAX_ATTACHED } from '@/lib/receipt-photo'
import { blobToDataUrl } from '@/lib/image'
import { archiveWrite, balanceEditMembers, expenseMemberIds, uidsOfMembers, unarchiveInvolved } from '../../shared/archive'
import { personalView } from './personalView'
import { inviteNameFor } from '../../shared/names'
import { DELETED_GROUP_WRITE, isDeletedGroup, purgeDue } from '../../shared/group-trash'
import { EMPTY_INBOX_STATE, type InboxState } from '@/lib/inbox'
import { shownCapture } from '@/lib/capture'
import type { ActivityEntry, Capture, ChatMessage, Expense, ExpenseComment, Group, MergeRequest, OpenItem, Settlement, UserProfile, JoinRequest } from '@/types'
import { inviteCode, todayISO, uid } from '@/lib/id'
import { inboxToDraft, newCaptureToken } from '@/lib/capture'
import { downscale } from '@/lib/image'
import { isExpired, TABLE_TTL_MS, type LiveTable } from '@/lib/table'
import {
  disputeActivity,
  expenseEventActivity,
  expenseSaveActivity,
  groupSettingsActivity,
  importActivity,
  memberActivity,
  settlementActivity,
  type NewActivity,
} from '@/lib/activity'
import { editAutoApprovedFor, prepareExpenseSave, prepareImportedSettlement, prepareOccurrence, preparePayOff } from '@/lib/trust'
import { EMI_ENDED, emiRestoreRefusal, payOffRefusal } from '@/lib/emi'
import {
  activityCtxFor,
  byCreatedDesc,
  byDateDesc,
  changedSettings,
  compact,
  draftToCapture,
  errorChannel,
  groupPurgeBlocker,
  memberProfileOf,
  placeholdersOf,
  type AccountEmail,
  type AuthUser,
  type CaptureToken,
  type Repo,
  type SnapMeta,
  type TablePatch,
} from './repo'
import { seedDemo } from './seed'
import { defaultCurrency } from '@/lib/locale'
import type { MerchantMemory } from '@/lib/merchants'
import { netBalances } from '@/lib/balances'
import { isRemoved } from '@/lib/members'
import { canPurge, countedExpenses, countedSettlements, prepareSettlementSave, purgeAllowedFor } from '@/lib/trust'
import { formatMoney, minorDigits } from '@/lib/money'
import { claimStatus, claimSummary, markPaidPatch, payLinkState, planRecord, planRecordParts, sortClaims, triggerAction, type PayLinkDoc } from '@/lib/paylinks'
import { labelForUid, labelOf } from '@/lib/shortNames'
import {
  mergeApprover,
  mergedEntries,
  mergeDirection,
  mergeExpense,
  mergeOpenItem,
  mergePayLink,
  mergeProblem,
  mergeSettlement,
} from '../../shared/merge-members'
import { demoVault, privateProfile } from './vault-demo'
import { DEMO_ASK_REFUSAL, type JoinApprovalRequest } from '@/lib/join-approval'
import { planDeletion, type DeletionExpense, type DeletionGroup } from '../../shared/account-delete'
import { vaultKey } from '@/lib/vault-crypto'
import { blocksStopping, openDoc, sealDoc, type ConvertKind } from '../../shared/vault-convert'

/**
 * Demo-mode repository. Everything lives in this browser's localStorage, so the app
 * can be used and evaluated before Firebase is connected. Not multi-user.
 *
 * It mirrors the Firebase repo's observable behaviour where that is cheap: writes resolve at
 * once and a refusal (not found, not allowed) is reported through onError rather than thrown,
 * watchers report a server-equivalent SnapMeta, and the same edge cases (double trash, joining
 * twice, personal groups without an invite) end the same way.
 */
const EMPTY_EMAILS: AccountEmail[] = []

interface State {
  user: AuthUser | null
  profiles: Record<string, UserProfile>
  groups: Record<string, Group>
  expenses: Record<string, Expense>
  settlements: Record<string, Settlement>
  comments?: Record<string, StoredComment>
  openItems?: Record<string, OpenItem>
  /** chat messages keyed by id, tagged with their group */
  chat?: Record<string, ChatMessage & { groupId: string }>
  activity?: Record<string, ActivityEntry>

  /** captures keyed by id, tagged with the owner's uid */
  captures: Record<string, Capture & { owner: string }>
  captureTokens: Record<string, CaptureToken>
  /** live tables keyed by code */
  tables?: Record<string, LiveTable>
  /** merchant → category memory per user (users/{uid}/settings/merchants in Firebase) */
  merchants?: Record<string, MerchantMemory>
  /** Appearance settings per account (settings/appearance in Firestore); one device in the demo, kept for parity. */
  appearance?: Record<string, Record<string, unknown>>
  /** per user: what they cleared from Inbox → Updates */
  inbox?: Record<string, InboxState>
  help?: Record<string, HelpProgress>
  /** Pay me links keyed by code */
  payLinks?: Record<string, PayLinkDoc>
  /** payment screenshots by Storage-style path (small data: URLs) */
  payProofs?: Record<string, string>
  /** emails added to the demo account (users/{uid}/account/emails in Firebase) */
  accountEmails?: AccountEmail[]
  /** merge suggestions and requests, tagged with their group (groups/{gid}/mergeRequests) */
  mergeRequests?: Record<string, MergeRequest>
}

type StoredComment = ExpenseComment & { groupId: string; expenseId: string }

const KEY = 'splitit-demo-v1'

/** How many stand-in pictures the demo has drawn, so Draw another draws something else. */
let demoDraws = 0

function load(): State {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) return { captures: {}, captureTokens: {}, ...JSON.parse(raw) }
  } catch {
    /* storage unavailable */
  }
  return { user: null, profiles: {}, groups: {}, expenses: {}, settlements: {}, captures: {}, captureTokens: {} }
}

export function createLocalRepo(): Repo {
  let state = load()
  state.comments ??= {}
  const comments = () => (state.comments ??= {})
  const activity = () => (state.activity ??= {})
  const openItems = () => (state.openItems ??= {})
  const chat = () => (state.chat ??= {})
  const me = () => {
    const u = state.user
    return { uid: u?.uid ?? 'me', name: state.profiles[u?.uid ?? '']?.displayName ?? u?.displayName ?? 'You' }
  }
  /** A group and everything in it, gone for good (purgeGroup, and the 30-day purge below). */
  const removeGroup = (id: string) => {
    delete state.groups[id]
    for (const [k, e] of Object.entries(state.expenses)) if (e.groupId === id) delete state.expenses[k]
    for (const [k, s] of Object.entries(state.settlements)) if (s.groupId === id) delete state.settlements[k]
    for (const [k, c] of Object.entries(comments())) if (c.groupId === id) delete comments()[k]
    for (const [k, a] of Object.entries(activity())) if (a.groupId === id) delete activity()[k]
    for (const [k, o] of Object.entries(openItems())) if (o.groupId === id) delete openItems()[k]
    for (const [k, m] of Object.entries(chat())) if (m.groupId === id) delete chat()[k]
  }
  // Recently deleted groups past their 30 days go for good, as the daily purge does in Firebase.
  for (const g of Object.values(state.groups)) if (purgeDue(g, Date.now())) removeGroup(g.id)
  const ctx = (groupId: string, item?: object) => activityCtxFor(state.groups[groupId], me(), item)
  const log = (groupId: string, a: NewActivity | null) => {
    if (!a) return
    const id = uid('a_')
    activity()[id] = { ...a, id, groupId }
  }
  const actor = () => me().uid
  const mergeRequests = () => (state.mergeRequests ??= {})
  const myMid = (g: Group) => Object.entries(g.members).find(([, m]) => m.uid === actor() && !isRemoved(m))?.[0]
  /** The merge needs someone's OK (mergeApprover): a pending request and a chat card that @mentions them (as merge-members.ts does). */
  const askApprover = (g: Group, from: string, into: string, approver: string) => {
    const id = `r_${from}__${into}`
    const now = Date.now()
    mergeRequests()[id] = { id, groupId: g.id, from, into, status: 'pending', by: actor(), approverUid: approver, createdAt: now }
    const creator = Object.entries(g.members).find(([, m]) => m.uid === approver && !isRemoved(m))?.[0]
    const mid = uid('m_')
    const mine = myMid(g)
    chat()[mid] = compact({
      id: mid,
      groupId: g.id,
      authorUid: actor(),
      authorName: mine ? labelOf(g.members, mine, me().name) : me().name,
      text: creator ? `@${labelOf(g.members, creator, '')} can you OK this?` : '',
      kind: 'merge' as const,
      ref: id,
      mentions: creator ? [creator] : undefined,
      createdAt: now,
    })
  }
  /** Two entries become one person, in this device's data (functions/src/merge-members.ts in Firebase). */
  const localMerge = (groupId: string, from: string, into: string) => {
    const g = state.groups[groupId]!
    const now = Date.now()
    const names = { from: labelOf(g.members, from, 'Someone'), into: labelOf(g.members, into, 'Someone') }
    let expenses = 0
    let payments = 0
    for (const [k, e] of Object.entries(state.expenses)) {
      if (e.groupId !== groupId) continue
      const patch = mergeExpense(e, from, into)
      if (!patch) continue
      state.expenses[k] = { ...e, ...patch, updatedAt: now }
      expenses++
    }
    for (const [k, st] of Object.entries(state.settlements)) {
      if (st.groupId !== groupId) continue
      const r = mergeSettlement(st, from, into)
      if (!r) continue
      if (r === 'delete') delete state.settlements[k]
      else state.settlements[k] = { ...st, ...r }
      payments++
    }
    for (const [k, o] of Object.entries(openItems())) {
      if (o.groupId !== groupId) continue
      const patch = mergeOpenItem(o, from, into)
      if (patch) openItems()[k] = { ...o, ...patch }
    }
    for (const [code, l] of Object.entries(state.payLinks ?? {})) {
      if (l.groupId !== groupId) continue
      const patch = mergePayLink(l, from, into)
      if (patch) (state.payLinks as Record<string, PayLinkDoc>)[code] = { ...l, ...patch } as PayLinkDoc
    }
    const e = mergedEntries(g.members, from, into, now)
    state.groups[groupId] = {
      ...g,
      members: { ...g.members, [into]: { ...g.members[into]!, ...e.into }, [from]: { ...g.members[from]!, ...e.from } },
      updatedAt: now,
    }
    const mine = myMid(g)
    const by = mine ? labelOf(g.members, mine, me().name) : me().name
    const aid = uid('a_')
    activity()[aid] = {
      id: aid,
      groupId,
      type: 'member.merged',
      actorUid: actor(),
      actorName: by,
      targetId: into,
      summary: `${by} merged ${names.from} into ${names.into}`,
      after: { from, into, expenses, payments },
      createdAt: now,
    }
    for (const [id, r] of Object.entries(mergeRequests()))
      if (r.groupId === groupId && (r.status === 'suggested' || r.status === 'pending') && (r.from === from || r.into === from))
        mergeRequests()[id] = { ...r, status: 'done', decidedBy: actor(), decidedAt: now }
  }
  type DemoNudge = { groupId: string; memberId: string; debtorUid: string; currency: string; owed: number; owes: number }
  /** One group of a demo nudge: who, and what is owed each way (the server's nudgeAmount), or why not. */
  const demoNudge = (groupId: string, memberId: string, amount?: number): DemoNudge | { reason: 'not_member' | 'rate_limited' } => {
    const g = state.groups[groupId]
    if (!g) throw new Error('Group not found')
    const myId = Object.entries(g.members).find(([, m]) => m.uid === actor())?.[0]
    if (!myId) throw new Error('Not a member of this group')
    const debtorUid = g.members[memberId]?.uid
    if (!debtorUid || !g.memberUids.includes(debtorUid) || debtorUid === actor()) return { reason: 'not_member' }
    // Once a day per person and group, read from the feed like the app's "nudged today".
    const day = Date.now() - 86_400_000
    if (
      Object.values(activity()).some(
        (a) => a.groupId === groupId && a.type === 'settlement.nudged' && a.actorUid === actor() && a.targetId === memberId && a.createdAt > day,
      )
    )
      return { reason: 'rate_limited' }
    const expenses = countedExpenses(
      Object.values(state.expenses).filter((e) => e.groupId === groupId),
      g,
    )
    const settlements = countedSettlements(
      Object.values(state.settlements).filter((x) => x.groupId === groupId),
      g,
    )
    const net = netBalances(expenses, settlements)
    const cap = Math.max(0, Math.min(-(net[memberId] ?? 0), net[myId] ?? 0))
    const owes = Math.max(0, Math.min(-(net[myId] ?? 0), net[memberId] ?? 0))
    return { groupId, memberId, debtorUid, currency: g.currency, owed: Math.min(amount && amount > 0 ? amount : cap, cap), owes }
  }
  const logNudge = (n: DemoNudge, amount: number, total?: number) => {
    const g = state.groups[n.groupId]
    // Named as the functions name people (shared/names.ts).
    const name = labelForUid(g.members, actor()) ?? me().name
    const id = uid('a_')
    activity()[id] = {
      id,
      groupId: n.groupId,
      type: 'settlement.nudged',
      actorUid: actor(),
      actorName: name,
      targetId: n.memberId,
      summary: `${name} nudged ${labelOf(g.members, n.memberId, 'someone')} to settle up (${formatMoney(amount, g.currency)})`,
      after: total === undefined ? { amount, memberId: n.memberId } : { amount, memberId: n.memberId, total },
      createdAt: Date.now(),
    }
  }
  const listeners = new Set<() => void>()
  const commit = () => {
    try {
      localStorage.setItem(KEY, JSON.stringify(state))
    } catch {
      /* ignore */
    }
    for (const l of listeners) l()
  }
  // Another tab changed the demo data (e.g. a second "phone" at a live table): reload and notify.
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', (e) => {
      if (e.key !== KEY) return
      state = load()
      state.comments ??= {}
      for (const l of listeners) l()
    })
  }
  /** Demo stand-in for the vault callable's `convert`: every document of a group sealed (or opened) in place. */
  const convertGroup = async (groupId: string, on: boolean, dek: string) => {
    const k = await vaultKey(groupId, dek)
    const apply = async <T extends object>(kind: ConvertKind, doc: T): Promise<T> => {
      const p = on ? await sealDoc(k, kind, doc as Record<string, unknown>) : await openDoc(k, doc as Record<string, unknown>)
      if (!p) return doc
      // null in a patch is a field that goes (sealDoc drops an AI-drawn icon)
      const out: Record<string, unknown> = { ...doc, ...p }
      for (const [f, v] of Object.entries(p)) if (v === null) delete out[f]
      return out as T
    }
    const g = state.groups[groupId]
    if (!g) return
    const next = await apply('group', g)
    if (on) state.groups[groupId] = { ...next, vault: true }
    else {
      const { vault: _v, ...plain } = next
      state.groups[groupId] = plain
    }
    const each = async <T extends { groupId: string }>(rows: Record<string, T>, kind: ConvertKind) => {
      for (const [id, row] of Object.entries(rows)) if (row.groupId === groupId) rows[id] = await apply(kind, row)
    }
    await each(state.expenses, 'expense')
    await each(state.settlements, 'settlement')
    await each(comments(), 'comment')
    await each(openItems(), 'openItem')
    await each(chat(), 'chat')
    await each(activity(), 'activity')
    touch(groupId)
    commit()
  }
  /** Demo stand-in for addContact: someone from your other demo groups, in at once. */
  const addContactDemo = async (groupId: string, who: string, dek: string) => {
    const g = state.groups[groupId]
    if (!g || g.memberUids.includes(who)) return
    const known = Object.values(state.groups)
      .flatMap((x) => Object.values(x.members))
      .find((m) => m.uid === who)
    const id = `m_${who.slice(0, 8)}`
    state.groups[groupId] = {
      ...g,
      members: { ...g.members, [id]: { name: known?.name ?? 'Member', uid: who, color: known?.color ?? '#64748b' } },
      memberUids: [...g.memberUids, who],
    }
    // their name sealed like the rest of a private group's people
    await convertGroup(groupId, true, dek)
    touch(groupId)
    commit()
  }
  const tables = () => (state.tables ??= {})
  /** Demo stand-in for the security rules: guests can only write to open, unexpired tables. */
  const openTable = (code: string) => {
    const t = tables()[code]
    if (!t) throw new Error('Table not found')
    if (t.status !== 'open' || isExpired(t)) throw new Error('This table is closed')
    return t
  }
  // Everything is local and final, so a watcher's data is never "from cache" or pending.
  const META: SnapMeta = { fromCache: false, hasPendingWrites: false }
  const watch = <T>(select: () => T, cb: (v: T, meta?: SnapMeta) => void) => {
    let last = ''
    const run = () => {
      const v = select()
      const s = JSON.stringify(v)
      if (s !== last) {
        last = s
        cb(v, META)
      }
    }
    listeners.add(run)
    queueMicrotask(run)
    return () => {
      listeners.delete(run)
    }
  }
  // `archived` (and a 1:1's name and peer) are personal: derived for the signed-in person on read, as Firebase does.
  const asGroup = (g: Group): Group => personalView(g, me().uid)
  // A new expense or payment brings the group back for the people in it (the onExpenseCreated /
  // onSettlementCreated triggers do this in Firebase).
  const unarchiveFor = (groupId: string, memberIds: string[]) => {
    const g = state.groups[groupId]
    if (!g) return
    const w = unarchiveInvolved(g, uidsOfMembers(g.members, memberIds, g.memberUids))
    if (!w) return
    const { archived: _legacy, ...rest } = g
    state.groups[groupId] =
      'remove' in w ? { ...g, archivedBy: (g.archivedBy ?? []).filter((u) => !w.remove.includes(u)) } : { ...rest, archivedBy: w.convert.archivedBy }
  }
  /** Like onExpenseUpdated / onSettlementUpdated: an edit that moves balances brings the group back for those it touched. */
  const edited = (groupId: string, before: object, after: object) => unarchiveFor(groupId, balanceEditMembers(before, after))
  const touch = (groupId: string) => {
    const g = state.groups[groupId]
    if (g) state.groups[groupId] = { ...g, updatedAt: Date.now() }
  }

  const errors = errorChannel()
  /** Like a rejected Firestore batch: the call resolves, the refusal arrives through onError. */
  const refuse = (context: string, message: string) => queueMicrotask(() => errors.emit('write', new Error(message), context))
  /** Like the rules: nothing is added or changed in a group in Recently deleted until it's restored. */
  const inTrash = (groupId: string, context: string) => {
    if (typeof state.groups[groupId]?.deletedAt !== 'number') return false
    refuse(context, DELETED_GROUP_WRITE)
    return true
  }

  /** Demo stand-in for onGroupTrashed: a deleted group's open Pay me links wait until it's restored. */
  const holdLinks = (groupId: string, held: boolean) => {
    for (const [code, l] of Object.entries(state.payLinks ?? {})) {
      if (l.groupId !== groupId || l.status !== 'open') continue
      const { held: _h, ...rest } = l
      ;(state.payLinks as Record<string, PayLinkDoc>)[code] = held ? { ...rest, held: true } : rest
    }
  }

  /** Demo stand-in for the onPayLinkPaid trigger: what the server does when a link changes. */
  const payLinkChanged = (code: string, before: PayLinkDoc, after: PayLinkDoc, now: number) => {
    state.payLinks ??= {}
    state.payLinks[code] = after
    const action = triggerAction(before, after)
    const fmt = (m: number) => formatMoney(m, after.currency)
    if (action === 'claimed' && after.groupId && state.groups[after.groupId]) {
      log(after.groupId, {
        type: 'settlement.claimed',
        actorUid: after.paidBy ?? after.createdBy,
        actorName: after.payerName,
        targetId: code,
        summary: claimSummary(after, fmt),
        after: { amount: after.amount, from: after.from, to: after.to },
        createdAt: now,
      })
      return
    }
    if (action !== 'record') return
    if (after.parts?.length) {
      // Another currency or several groups: a payment per group, as the server's recordParts does.
      const parts = planRecordParts(code, after, state.groups, todayISO(now), now, formatMoney, minorDigits)
      for (const r of parts.records) {
        state.settlements[r.settlementId] = { id: r.settlementId, ...r.settlement }
        log(r.settlement.groupId, {
          type: 'settlement.created',
          actorUid: after.paidBy ?? after.createdBy,
          actorName: after.payerName,
          targetId: r.settlementId,
          summary: r.summary,
          after: { amount: r.settlement.amount, from: r.settlement.from, to: r.settlement.to, payLink: code },
          createdAt: now,
        })
        touch(r.settlement.groupId)
      }
      state.payLinks[code] = { ...after, settlementId: parts.records[0]?.settlementId, recordedAt: now }
      return
    }
    const g = after.groupId ? state.groups[after.groupId] : undefined
    const plan = planRecord(code, after, g, todayISO(now), now, fmt)
    if (plan.kind === 'record') {
      state.settlements[plan.settlementId] = { id: plan.settlementId, ...plan.settlement }
      log(plan.settlement.groupId, {
        type: 'settlement.created',
        actorUid: after.paidBy ?? after.createdBy,
        actorName: after.payerName,
        targetId: plan.settlementId,
        summary: plan.summary,
        after: { amount: after.amount, from: after.from, to: after.to, payLink: code },
        createdAt: now,
      })
      touch(plan.settlement.groupId)
      state.payLinks[code] = { ...after, settlementId: plan.settlementId, recordedAt: now }
    } else if (plan.kind === 'notify') state.payLinks[code] = { ...after, recordedAt: now }
    else state.payLinks[code] = { ...after, recordedAt: now, skipReason: plan.reason }
  }

  const repo: Repo = {
    mode: 'demo',
    onError: errors.on,
    // Asking to join needs a second person: the demo has one (as with a private group's).
    async joinApproval<T>(req: JoinApprovalRequest): Promise<T> {
      if (req.op === 'status') return { status: 'none' } as T
      throw new Error(DEMO_ASK_REFUSAL)
    },
    vault: demoVault(
      typeof localStorage === 'undefined' ? undefined : localStorage,
      undefined,
      () =>
        Object.entries(state.groups)
          .filter(([, g]) => g.vault && g.deletedAt === undefined && g.memberUids.includes(me().uid))
          .map(([id]) => id),
      convertGroup,
      addContactDemo,
      {
        made: () => Object.values(state.groups).filter((g) => blocksStopping(g, me().uid)).length,
        // everyone else in a group: nobody but you has a universal pattern in the demo
        others: (groupId) => (state.groups[groupId]?.memberUids ?? []).filter((u) => u !== me().uid),
        // As the server writes users/{uid}: on and off are each other's opposite.
        setPrivate: (to) => {
          const p = state.profiles[me().uid]
          if (!p) return
          const next = privateProfile(p, to)
          if (next === p) return
          state.profiles[me().uid] = next
          commit()
        },
      },
    ),
    // The demo has no admin console to read reports in.
    reportError: () => {},
    watchPendingWrites(cb) {
      cb(0)
      return () => {}
    },

    onAuth: (cb) => watch(() => state.user, cb),
    async signInDemo(name) {
      const user: AuthUser = { uid: 'me', displayName: name || 'You' }
      state = { ...state, user }
      if (!state.profiles.me) {
        state.profiles.me = { uid: 'me', displayName: user.displayName, currency: defaultCurrency(), payment: { upi: 'you@okaxis', phone: '+91 98765 43210' } }
        Object.assign(state, seedDemo(state, user))
      }
      commit()
    },
    async signInWithGoogle() {
      throw new Error('Connect Firebase to enable Google sign-in')
    },
    // Demo mode sends no email: an added email is on the account at once.
    async sendEmailLink(email) {
      const e = email.trim().toLowerCase()
      const list = state.accountEmails ?? []
      if (!list.some((x) => x.email === e)) state.accountEmails = [...list, { email: e, addedAt: Date.now() }]
      commit()
      return { added: true }
    },
    isEmailLink: () => false,
    async finishEmailLink() {
      return { already: true }
    },
    async removeEmail(email) {
      state.accountEmails = (state.accountEmails ?? []).filter((x) => x.email !== email)
      commit()
    },
    async mergeAccount() {
      return { groups: 0, suggested: 0, linked: 0 }
    },
    async accountDeletionPlan() {
      const uid = me().uid
      const groups = Object.values(state.groups).map((g) => ({
        group: g as unknown as DeletionGroup,
        expenses: Object.values(state.expenses).filter((e) => e.groupId === g.id) as unknown as DeletionExpense[],
        settlements: Object.values(state.settlements).filter((s) => s.groupId === g.id),
      }))
      return { ...planDeletion(uid, groups), admin: false }
    },
    // Demo mode has no sign-in to age: it always counts as just now.
    async signInCheck() {
      return { signedInAt: Date.now(), google: false, email: null }
    },
    async reauthWithGoogle() {},
    async sendReauthLink() {},
    isReauthLink: () => false,
    async finishReauthLink() {},
    // Demo mode has one account on this device: deleting it wipes everything the demo kept here.
    async deleteAccount() {
      state = { user: null, profiles: {}, groups: {}, expenses: {}, settlements: {}, captures: {}, captureTokens: {} }
      commit()
      for (const k of ['sn-demo-vault', 'sn-demo-vaults', 'sn-vault-lock'])
        try {
          localStorage.removeItem(k)
        } catch {
          /* storage unavailable */
        }
    },
    watchAccountEmails: (_uid, cb) => watch(() => state.accountEmails ?? EMPTY_EMAILS, cb),
    async signOut() {
      state = { ...state, user: null }
      commit()
    },

    watchProfile: (id, cb) => watch(() => state.profiles[id] ?? null, cb),
    async saveProfile(p) {
      state.profiles[p.uid] = p
      if (state.user?.uid === p.uid) state.user = { ...state.user, displayName: p.displayName }
      commit()
    },
    async markVoiceTried(id) {
      const p = state.profiles[id]
      if (!p || p.voiceTried) return
      state.profiles[id] = { ...p, voiceTried: Date.now() }
      commit()
    },
    async getProfile(id) {
      return state.profiles[id] ?? null
    },
    // The demo builds each group's copy from the profile when asked (getMemberProfile): nothing to store.
    async shareProfile() {},
    async getMemberProfile(groupId, id) {
      const p = state.groups[groupId]?.memberUids.includes(id) ? state.profiles[id] : undefined
      // The same shape the firebase repo shares (photo, currency and Collect in my currency included).
      return p ? { ...memberProfileOf(p), photoURL: p.photoURL } : null
    },
    async markPro(id) {
      const p = state.profiles[id]
      const next = p && withProAwarded(p, Date.now())
      if (next) await repo.saveProfile(next)
    },
    async setProHidden(id, hidden) {
      const p = state.profiles[id]
      if (p && (p.proHidden === true) !== hidden) await repo.saveProfile({ ...p, proHidden: hidden })
    },
    // The demo has no admins, so no Dev badge of your own; kept so the switch behaves the same.
    async setDevHidden(id, hidden) {
      const p = state.profiles[id]
      if (p && (p.devHidden === true) !== hidden) await repo.saveProfile({ ...p, devHidden: hidden })
    },
    async uploadAvatar(_uid, jpeg) {
      return blobToDataUrl(jpeg)
    },

    watchGroups: (userId, cb) =>
      watch(
        () =>
          Object.values(state.groups)
            .filter((g) => g.memberUids.includes(userId) && typeof g.deletedAt !== 'number')
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .map(asGroup),
        cb,
      ),
    watchDeletedGroups: (userId, cb) =>
      watch(
        () =>
          Object.values(state.groups)
            .filter((g) => g.memberUids.includes(userId) && typeof g.deletedAt === 'number')
            .sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0))
            .map(asGroup),
        cb,
      ),
    watchGroup: (id, cb) => watch(() => (state.groups[id] ? asGroup(state.groups[id]) : null), cb),
    async createGroup(g) {
      const id = uid('g_')
      state.groups[id] = { ...g, id, inviteCode: inviteCode(), createdAt: Date.now(), updatedAt: Date.now() }
      commit()
      return id
    },
    async updateGroupSettings(base, patch) {
      if (inTrash(base.id, 'Saving the group')) return
      const g = state.groups[base.id]
      const changed = changedSettings(base, patch)
      if (!g || !Object.keys(changed).length) return
      const next: Record<string, unknown> = { ...g, ...changed, updatedAt: Date.now() }
      for (const [k, v] of Object.entries(changed)) if (v === undefined) delete next[k]
      state.groups[base.id] = next as unknown as Group
      if (base.type !== 'personal') log(base.id, groupSettingsActivity(base, { ...base, ...changed }, ctx(base.id)))
      commit()
    },
    async refreshInviteName() {
      // Demo invites are read from the group itself (getInvite), so they are always right.
    },
    async setArchived(group, on) {
      if (inTrash(group.id, 'Archiving')) return
      const g = state.groups[group.id]
      const w = g && archiveWrite(g, me().uid, on)
      if (!g || !w) return
      const { archived: _legacy, ...rest } = g
      state.groups[group.id] =
        'add' in w
          ? { ...g, archivedBy: [...(g.archivedBy ?? []), w.add] }
          : 'remove' in w
            ? { ...g, archivedBy: (g.archivedBy ?? []).filter((u) => u !== w.remove) }
            : { ...rest, archivedBy: w.convert.archivedBy }
      commit()
    },
    async addMember(group, memberId, member) {
      if (inTrash(group.id, 'Adding a member')) return
      const g = state.groups[group.id]
      if (!g) return
      const former = g.members[memberId]
      if (isRemoved(former)) {
        // Back in as a placeholder, like Firebase (an account rejoins through the invite).
        const { removedAt: _r, uid: _u, ...rest } = former
        state.groups[group.id] = { ...g, members: { ...g.members, [memberId]: rest }, updatedAt: Date.now() }
        log(group.id, memberActivity('added', memberId, former.name, ctx(group.id)))
        commit()
        return
      }
      state.groups[group.id] = {
        ...g,
        members: { ...g.members, [memberId]: member },
        memberUids: member.uid ? [...new Set([...g.memberUids, member.uid])] : g.memberUids,
        updatedAt: Date.now(),
      }
      log(group.id, memberActivity('added', memberId, member.name, ctx(group.id)))
      commit()
    },
    async updateOwnMember(group, memberId, patch) {
      if (inTrash(group.id, 'Updating your name')) return
      const g = state.groups[group.id]
      const m = g?.members[memberId]
      if (!g || !m || m.uid !== actor()) return
      const { photoURL: _old, pro: _pro, dev: _dev, ...rest } = m
      state.groups[group.id] = {
        ...g,
        members: {
          ...g.members,
          [memberId]: {
            ...rest,
            name: patch.name,
            ...(patch.photoURL ? { photoURL: patch.photoURL } : {}),
            ...(patch.pro ? { pro: true } : {}),
            ...(patch.dev ? { dev: true } : {}),
          },
        },
      }
      commit()
    },
    async removeMember(group, memberId) {
      const g = state.groups[group.id]
      if (!g) return
      const removed = g.members[memberId]
      if (!removed || isRemoved(removed)) return
      // In Recently deleted only leaving yourself is allowed, and nothing is logged there.
      const deleted = typeof g.deletedAt === 'number'
      if (deleted && removed.uid !== actor()) return refuse('Removing a member', DELETED_GROUP_WRITE)
      if (!deleted) log(group.id, memberActivity('removed', memberId, removed.name, ctx(group.id), removed.uid === actor()))
      // A soft remove, as in Firebase: the entry stays with removedAt so history keeps the name.
      // Their archive mark goes with them, so the group isn't archived if they come back.
      state.groups[group.id] = {
        ...g,
        members: { ...g.members, [memberId]: { ...removed, removedAt: Date.now() } },
        memberUids: g.memberUids.filter((u) => u !== removed.uid),
        ...(removed.uid && g.archivedBy?.includes(removed.uid) ? { archivedBy: g.archivedBy.filter((u) => u !== removed.uid) } : {}),
        updatedAt: Date.now(),
      }
      commit()
    },
    async deleteGroup(group) {
      const g = state.groups[group.id]
      if (!g || typeof g.deletedAt === 'number') return
      // Like the rules: the creator, or any member once the creator has left.
      if (g.createdBy !== me().uid && g.memberUids.includes(g.createdBy)) return refuse('Deleting group', 'only the person who created it can delete it')
      state.groups[group.id] = { ...g, deletedAt: Date.now(), deletedBy: me().uid }
      holdLinks(group.id, true)
      commit()
    },
    async restoreGroup(group) {
      const g = state.groups[group.id]
      if (!g) return
      const { deletedAt: _a, deletedBy: _b, ...rest } = g
      state.groups[group.id] = rest
      holdLinks(group.id, false)
      commit()
    },
    async purgeGroup(id, opts) {
      const g = state.groups[id]
      if (!g) return
      // An admin may delete any group in Recently deleted at once (as adminPurgeGroup does).
      const blocker = opts?.asAdmin ? (isDeletedGroup(g) ? null : 'Delete the group first.') : groupPurgeBlocker(g, me().uid)
      if (blocker) throw new Error(blocker)
      removeGroup(id)
      commit()
    },

    async getInvite(code) {
      // Personal groups have no invite (Firebase never writes one for them).
      const g = Object.values(state.groups).find((x) => x.inviteCode === code.toUpperCase() && x.type !== 'personal')
      if (!g) return null
      return g.vault
        ? { groupId: g.id, groupName: inviteNameFor(g), emoji: '🔒', placeholders: {}, vault: true }
        : {
            groupId: g.id,
            groupName: inviteNameFor(g),
            emoji: g.emoji,
            placeholders: g.approveJoins ? {} : placeholdersOf(g),
            ...(g.approveJoins ? { approveJoins: true } : {}),
          }
    },
    async joinGroup(code, memberId, member) {
      const g = Object.values(state.groups).find((x) => x.inviteCode === code.toUpperCase())
      if (!g) throw new Error('Invite not found')
      if (member.uid && g.memberUids.includes(member.uid)) return g.id
      // Like the rules (isJoining): nobody joins from the invite where new people need the creator's OK.
      if (g.approveJoins) throw new Error(DEMO_ASK_REFUSAL)
      state.groups[g.id] = {
        ...g,
        memberUids: [...new Set([...g.memberUids, member.uid!])],
        members: { ...g.members, [memberId]: member },
        updatedAt: Date.now(),
      }
      commit()
      return g.id
    },

    watchExpenses: (groupId, cb) =>
      watch(
        () =>
          Object.values(state.expenses)
            .filter((e) => e.groupId === groupId)
            .sort(byDateDesc),
        cb,
      ),
    async saveExpense(e, opts) {
      if (inTrash(e.groupId, 'Saving expense')) return
      const prev = state.expenses[e.id]
      // Claiming an open item: the same check the rules make (unclaimed, or its expense deleted since).
      if (opts?.claim && !prev) {
        const item = openItems()[opts.claim]
        const claimedBy = item?.expenseId ? state.expenses[item.expenseId] : undefined
        if (!item || (item.status === 'claimed' && claimedBy && !claimedBy.deletedAt))
          return refuse(`Saving “${opts.description ?? e.description}”`, 'Someone has already claimed this')
        const now = Date.now()
        openItems()[opts.claim] = { ...item, status: 'claimed', expenseId: e.id, claimedBy: actor(), claimedAt: now, updatedAt: now }
      }
      const g = state.groups[e.groupId]
      const next = prepareExpenseSave(prev, e, g, actor())
      const autoApproved = !!prev && !!g && editAutoApprovedFor(prev, next, g)
      state.expenses[e.id] = next
      if (!prev) unarchiveFor(e.groupId, expenseMemberIds(next))
      else edited(e.groupId, prev, next)
      log(e.groupId, expenseSaveActivity(prev, next, ctx(e.groupId, next), { autoApprovedWithin: autoApproved ? g?.editAutoApprove : undefined }))
      touch(e.groupId)
      commit()
    },
    async deleteExpense(groupId, id) {
      if (inTrash(groupId, 'Deleting expense')) return
      const e = state.expenses[id]
      if (!e || e.deletedAt) return
      state.expenses[id] = { ...e, deletedAt: Date.now(), deletedBy: actor() }
      edited(groupId, e, state.expenses[id])
      log(groupId, expenseEventActivity('deleted', e, ctx(groupId, e)))
      touch(groupId)
      commit()
    },
    async restoreExpense(groupId, id) {
      if (inTrash(groupId, 'Restoring expense')) return
      const e = state.expenses[id]
      if (!e?.deletedAt) return
      // An EMI instalment from a plan that changed or was paid off since would make the plan add up wrong (as firebaseRepo).
      const why = emiRestoreRefusal(
        e,
        Object.values(state.expenses).filter((x) => x.groupId === groupId),
      )
      if (why) throw new Error(why)
      const { deletedAt: _t, deletedBy: _b, ...rest } = e
      state.expenses[id] = rest
      edited(groupId, e, rest)
      log(groupId, expenseEventActivity('restored', rest, ctx(groupId, e)))
      touch(groupId)
      commit()
    },
    async purgeExpense(groupId, id) {
      const e = state.expenses[id]
      if (!e) return
      const g = state.groups[groupId]
      // Same as firestore.rules canPurge: from Recently deleted, after its first week.
      if (g && !canPurge(e, g, actor()))
        return refuse(
          'Deleting expense',
          purgeAllowedFor(e, g, actor())
            ? 'it can be deleted for good a week after it was deleted'
            : 'only the person who deleted it, or the group creator, can delete it forever',
        )
      delete state.expenses[id]
      for (const [k, c] of Object.entries(comments())) if (c.expenseId === id) delete comments()[k]
      log(groupId, expenseEventActivity('purged', e, ctx(groupId, e)))
      commit()
    },
    async flagExpense(group, expense, reason) {
      if (inTrash(group.id, 'Flagging')) return
      const e = state.expenses[expense.id]
      const memberId = Object.entries(group.members).find(([, m]) => m.uid === actor())?.[0]
      if (!memberId) throw new Error('You are not a member of this group')
      if (!e) return
      const text = reason.trim().slice(0, 500) || 'Something looks wrong'
      state.expenses[e.id] = { ...e, dispute: { ...e.dispute, [actor()]: { byUid: actor(), memberId, reason: text, at: Date.now() } } }
      log(group.id, disputeActivity('disputed', e, ctx(group.id, e), text))
      commit()
    },
    async resolveFlag(group, expense) {
      if (inTrash(group.id, 'Resolving the flag')) return
      const e = state.expenses[expense.id]
      if (!e?.dispute?.[actor()]) return
      const { [actor()]: _f, ...rest } = e.dispute
      state.expenses[e.id] = { ...e, dispute: rest }
      log(group.id, disputeActivity('resolved', e, ctx(group.id, e)))
      commit()
    },
    async approveExpense(group, expense) {
      if (inTrash(group.id, 'Approving')) return
      const e = state.expenses[expense.id]
      if (!e) return
      state.expenses[e.id] = { ...e, approvals: { ...e.approvals, [actor()]: true } }
      edited(group.id, e, state.expenses[e.id])
      log(group.id, disputeActivity('approved', e, ctx(group.id, e)))
      commit()
    },
    attachReceipt(_groupId, expenseId, file, opts) {
      // Store a small data URL so the demo can show the photo (a private group's sealed first, as on the server).
      downscale(file, 900, 0.7)
        .then((small) => (opts?.seal ? opts.seal(small) : small))
        .then(
          (blob) =>
            new Promise<string>((res, rej) => {
              const r = new FileReader()
              r.onload = () => res(String(r.result))
              r.onerror = rej
              r.readAsDataURL(blob)
            }),
        )
        .then((url) => {
          const e = state.expenses[expenseId]
          if (!e) return
          if (opts?.slot === 'attached') {
            // The server's rules keep four at most; so does the demo.
            if ((e.photos?.length ?? 0) >= MAX_ATTACHED) throw new Error(`An expense keeps up to ${MAX_ATTACHED} attached photos`)
            // Its own path, as on the server, so two copies of the same picture stay two photos.
            state.expenses[expenseId] = {
              ...e,
              photos: [...(e.photos ?? []), { url, path: `receipts/${_groupId}/${expenseId}-a${uid()}.jpg`, at: Date.now() }],
              updatedBy: actor(),
              updatedAt: Date.now(),
            }
          } else state.expenses[expenseId] = { ...e, receiptUrl: url, updatedBy: actor(), updatedAt: Date.now() }
          commit()
        })
        .catch((e) => errors.emit('write', e, opts?.slot === 'attached' ? 'Photo attach failed' : 'Receipt attach failed'))
      return true
    },
    async removePhoto(_groupId, expenseId, photo) {
      const e = state.expenses[expenseId]
      if (!e?.photos) return
      const photos = e.photos.filter((p) => (photo.path ? p.path !== photo.path : p.url !== photo.url))
      const { photos: _p, ...rest } = e
      state.expenses[expenseId] = { ...(photos.length ? { ...rest, photos } : rest), updatedBy: actor(), updatedAt: Date.now() }
      commit()
    },

    watchSettlements: (groupId, cb) =>
      watch(
        () =>
          Object.values(state.settlements)
            .filter((s) => s.groupId === groupId)
            .sort(byDateDesc),
        cb,
      ),
    async saveSettlement(input, opts) {
      if (inTrash(input.groupId, 'Recording payment')) return
      const g = state.groups[input.groupId]
      let s = g ? prepareSettlementSave(input, g, actor()) : input
      if (opts?.proof) {
        // Kept on this device (no server here, so nothing checks it: it waits for the payee).
        const proofPath = `settleproofs/${s.groupId}/${s.id}.jpg`
        state.payProofs ??= {}
        const small = await downscale(opts.proof, 900, 0.7)
        state.payProofs[proofPath] = await blobToDataUrl(opts.seal ? await opts.seal(small) : small)
        s = { ...s, proofPath }
      }
      if (!state.settlements[s.id]) {
        log(s.groupId, settlementActivity('created', s, ctx(s.groupId)))
        unarchiveFor(s.groupId, [s.from, s.to])
      }
      state.settlements[s.id] = s
      touch(s.groupId)
      commit()
    },
    async confirmPayment(groupId, id) {
      if (inTrash(groupId, 'Confirming the payment')) return
      const s = state.settlements[id]
      if (!s) return
      const { flag: _f, ...rest } = s
      state.settlements[id] = { ...rest, ok: { by: actor(), at: Date.now(), via: 'payee' } }
      edited(groupId, s, state.settlements[id])
      log(groupId, settlementActivity('approved', s, ctx(groupId)))
      touch(groupId)
      commit()
    },
    async flagPayment(groupId, id, reason) {
      if (inTrash(groupId, 'Flagging the payment')) return
      const s = state.settlements[id]
      if (!s) return
      const text = reason?.trim().slice(0, 500)
      const { ok: _o, ...rest } = s
      state.settlements[id] = { ...rest, flag: { by: actor(), at: Date.now(), ...(text ? { reason: text } : {}) } }
      edited(groupId, s, state.settlements[id])
      log(groupId, settlementActivity('flagged', s, ctx(groupId), text))
      touch(groupId)
      commit()
    },
    async settleProofUrl(s) {
      return (s.proofPath && state.payProofs?.[s.proofPath]) || null
    },
    async photoUrl(_groupId, photo) {
      return photo.url ?? (photo.path ? (state.payProofs?.[photo.path] ?? null) : null)
    },
    async fileBytes(path) {
      // A payment screenshot by its path, or a receipt (stored as the expense's data URL) by its path or URL.
      // An attached photo's path stands for its data URL here (attachReceipt gives each its own).
      const attachedUrl = path.startsWith('receipts/')
        ? Object.values(state.expenses)
            .flatMap((e) => e.photos ?? [])
            .find((p) => p.path === path)?.url
        : undefined
      const url = state.payProofs?.[path] ?? attachedUrl ?? (path.startsWith('data:') ? path : undefined)
      if (!url) return null
      try {
        return new Uint8Array(await (await fetch(url)).arrayBuffer())
      } catch {
        return null
      }
    },
    async deleteSettlement(groupId, id) {
      if (inTrash(groupId, 'Deleting payment')) return
      const s = state.settlements[id]
      if (!s || s.deletedAt) return
      state.settlements[id] = { ...s, deletedAt: Date.now(), deletedBy: actor() }
      edited(groupId, s, state.settlements[id])
      log(groupId, settlementActivity('deleted', s, ctx(groupId)))
      touch(groupId)
      commit()
    },
    async restoreSettlement(groupId, id) {
      if (inTrash(groupId, 'Restoring payment')) return
      const s = state.settlements[id]
      if (!s?.deletedAt) return
      const { deletedAt: _t, deletedBy: _b, ...rest } = s
      state.settlements[id] = rest
      edited(groupId, s, rest)
      log(groupId, settlementActivity('restored', rest, ctx(groupId)))
      touch(groupId)
      commit()
    },
    async purgeSettlement(groupId, id) {
      const s = state.settlements[id]
      if (!s) return
      const g = state.groups[groupId]
      // Same as firestore.rules canPurge: from Recently deleted, after its first week.
      if (g && !canPurge(s, g, actor()))
        return refuse(
          'Deleting payment',
          purgeAllowedFor(s, g, actor())
            ? 'it can be deleted for good a week after it was deleted'
            : 'only the person who deleted it, or the group creator, can delete it forever',
        )
      delete state.settlements[id]
      log(groupId, settlementActivity('purged', s, ctx(groupId)))
      commit()
    },

    watchActivity: (groupId, cb, max = 50) =>
      watch(
        () =>
          Object.values(activity())
            .filter((a) => a.groupId === groupId)
            .sort(byCreatedDesc)
            .slice(0, max),
        cb,
      ),
    watchHistory: (groupId, targetId, cb) =>
      watch(
        () =>
          Object.values(activity())
            .filter((a) => a.groupId === groupId && a.targetId === targetId)
            .sort(byCreatedDesc),
        cb,
      ),

    async uploadReceipt(_groupId, file) {
      const blob = await downscale(file, 900, 0.7)
      return new Promise((res, rej) => {
        const r = new FileReader()
        r.onload = () => res(String(r.result))
        r.onerror = rej
        r.readAsDataURL(blob)
      })
    },

    async saveRecurringOccurrences(template, occurrences) {
      if (inTrash(template.groupId, 'Adding recurring expenses')) return
      const current = state.expenses[template.id]
      if (!current) return
      for (const o of occurrences) state.expenses[o.id] = prepareOccurrence(o, state.groups[o.groupId] ?? {})
      state.expenses[template.id] = { ...current, recurrence: template.recurrence }
      if (occurrences.length) touch(template.groupId)
      commit()
    },

    async payOffEmi(template, occurrences, payoff, opts) {
      const context = `Paying off “${opts?.description ?? template.description}”`
      if (inTrash(template.groupId, context)) return
      const current = state.expenses[template.id]
      // The checks firestore.rules makes, before anything is written (as firebaseRepo does):
      // the plan still runs, the pay-off is within what's left of the total, one per plan.
      const why = payOffRefusal(current, payoff)
      if (why) throw new Error(why)
      const next = preparePayOff(payoff, actor())
      if (state.expenses[next.id]) throw new Error(EMI_ENDED)
      const g = state.groups[template.groupId] ?? {}
      for (const o of occurrences) if (!state.expenses[o.id]) state.expenses[o.id] = prepareOccurrence(o, g)
      state.expenses[next.id] = next
      const { recurrence: _r, ...ended } = current
      state.expenses[template.id] = { ...ended, updatedAt: Date.now(), updatedBy: actor() }
      unarchiveFor(template.groupId, expenseMemberIds(next))
      log(template.groupId, expenseSaveActivity(undefined, next, ctx(template.groupId, next)))
      touch(template.groupId)
      commit()
    },

    async bulkImport(groupId, expenses, settlements) {
      if (inTrash(groupId, 'Importing')) return
      const g = state.groups[groupId]
      if (!g) return refuse('Importing', 'group not found')
      for (const e of expenses) state.expenses[e.id] = prepareOccurrence({ ...e, groupId }, g)
      for (const s of settlements) state.settlements[s.id] = prepareSettlementSave(prepareImportedSettlement({ ...s, groupId }), g, actor())
      log(groupId, importActivity(groupId, expenses.length, settlements.length, expenses[0]?.importedFrom ?? settlements[0]?.importedFrom, ctx(groupId)))
      touch(groupId)
      commit()
    },

    // Asking to join needs a second person: the demo has none.
    watchJoinRequests: (_groupId, cb) => watch(() => [] as JoinRequest[], cb),
    watchOpenItems: (groupId, cb) => watch(() => Object.values(openItems()).filter((o) => o.groupId === groupId), cb),
    async saveOpenItem(item) {
      if (inTrash(item.groupId, 'Saving open item')) return
      const prev = openItems()[item.id]
      openItems()[item.id] = prev
        ? // An edit writes only the item's own fields; status, claim and trash have their own writes.
          compact({
            ...prev,
            ...Object.fromEntries(OPEN_ITEM_EDIT_FIELDS.map((k) => [k, item[k]])),
            updatedAt: Date.now(),
          })
        : compact(item)
      commit()
    },
    async deleteOpenItem(groupId, id) {
      if (inTrash(groupId, 'Deleting open item')) return
      const o = openItems()[id]
      if (!o || o.deletedAt) return
      openItems()[id] = { ...o, deletedAt: Date.now(), deletedBy: actor(), updatedAt: Date.now() }
      commit()
    },
    async restoreOpenItem(groupId, id) {
      if (inTrash(groupId, 'Restoring open item')) return
      const o = openItems()[id]
      if (!o) return
      const { deletedAt: _d, deletedBy: _b, ...rest } = o
      openItems()[id] = { ...rest, updatedAt: Date.now() }
      commit()
    },

    watchChat: (groupId, cb, max) =>
      watch(
        () =>
          Object.values(chat())
            .filter((m) => m.groupId === groupId)
            .sort((a, b) => a.createdAt - b.createdAt)
            .slice(-max)
            .map(({ groupId: _g, ...m }) => m),
        cb,
      ),
    async fetchChatBefore(groupId, before, max) {
      return Object.values(chat())
        .filter((m) => m.groupId === groupId && m.createdAt < before)
        .sort((a, b) => a.createdAt - b.createdAt)
        .slice(-max)
        .map(({ groupId: _g, ...m }) => m)
    },
    async postChat(groupId, m, id) {
      const mid = id ?? uid('m_')
      if (inTrash(groupId, 'Sending message')) return mid
      chat()[mid] = compact({ ...m, id: mid, groupId })
      commit()
      return mid
    },
    async mergeMembers(group, a, b) {
      const g = state.groups[group.id]
      if (!g) throw new Error('Group not found')
      const problem = mergeProblem(g.members, a, b)
      if (problem) throw new Error(problem)
      const { from, into } = mergeDirection(g.members, a, b)
      const approver = mergeApprover(g, into, actor())
      if (approver) {
        askApprover(g, from, into, approver)
        commit()
        return { status: 'pending' as const }
      }
      localMerge(g.id, from, into)
      commit()
      return { status: 'done' as const }
    },
    async decideMerge(group, requestId, approve) {
      const r = mergeRequests()[requestId]
      const g = state.groups[group.id]
      if (!r || !g || (r.status !== 'suggested' && r.status !== 'pending')) throw new Error('This was already decided')
      if (r.status === 'pending' && r.approverUid !== actor()) throw new Error('Only the person asked can decide this')
      const decided = { decidedBy: actor(), decidedAt: Date.now() }
      if (!approve) {
        mergeRequests()[requestId] = { ...r, status: 'declined', ...decided }
        commit()
        return { status: 'declined' as const }
      }
      const approver = r.status === 'suggested' ? mergeApprover(g, r.into, actor()) : null
      if (approver) {
        mergeRequests()[requestId] = { ...r, status: 'declined', ...decided }
        askApprover(g, r.from, r.into, approver)
        commit()
        return { status: 'pending' as const }
      }
      const problem = mergeProblem(g.members, r.from, r.into)
      if (problem) throw new Error(problem)
      localMerge(g.id, r.from, r.into)
      commit()
      return { status: 'done' as const }
    },
    watchMergeRequests: (groupId, cb) =>
      watch(
        () =>
          Object.values(mergeRequests())
            .filter((r) => r.groupId === groupId)
            .sort((x, y) => y.createdAt - x.createdAt),
        cb,
      ),
    watchMergeApprovals: (userId, cb) =>
      watch(
        () =>
          Object.values(mergeRequests())
            .filter((r) => r.approverUid === userId && r.status === 'pending')
            .sort((x, y) => y.createdAt - x.createdAt),
        cb,
      ),
    async deleteChat(_groupId, id) {
      if (chat()[id]?.authorUid !== actor()) return
      delete chat()[id]
      commit()
    },
    async editChat(_groupId, id, { text, mentions }) {
      const m = chat()[id]
      if (!m || m.authorUid !== actor()) return
      const { mentions: _m, ...rest } = m
      chat()[id] = { ...rest, text, ...(mentions.length ? { mentions } : {}), editedAt: Date.now() }
      commit()
    },

    watchComments: (groupId, expenseId, cb) =>
      watch(
        () =>
          Object.values(comments())
            .filter((c) => c.groupId === groupId && c.expenseId === expenseId)
            .sort((a, b) => a.createdAt - b.createdAt)
            .map(({ groupId: _g, expenseId: _e, ...c }) => c),
        cb,
      ),
    async addComment(groupId, expenseId, c) {
      if (inTrash(groupId, 'Adding comment')) return
      const id = uid('c_')
      comments()[id] = { ...c, id, groupId, expenseId }
      commit()
    },
    async deleteComment(_g, _e, id) {
      delete comments()[id]
      commit()
    },

    watchCaptures: (userId, cb) =>
      watch(
        () =>
          Object.values(state.captures)
            .filter((c) => c.owner === userId && shownCapture(c, Date.now()))
            .map(({ owner: _, ...c }) => c)
            .sort(byCreatedDesc),
        cb,
      ),
    async saveCapture(userId, c) {
      state.captures[c.id] = { ...c, owner: userId }
      commit()
    },
    async updateCapture(userId, id, patch) {
      const c = state.captures[id]
      if (!c || c.owner !== userId) return refuse('Updating capture', 'capture not found')
      const next: Record<string, unknown> = { ...c, ...patch, updatedAt: Date.now() }
      for (const [k, v] of Object.entries(patch)) if (v === undefined) delete next[k]
      state.captures[id] = next as unknown as Capture & { owner: string }
      commit()
    },
    async deleteCapture(userId, id) {
      if (state.captures[id]?.owner === userId) delete state.captures[id]
      commit()
    },
    async deleteCaptures(userId, ids) {
      for (const id of ids) if (state.captures[id]?.owner === userId) delete state.captures[id]
      commit()
    },

    watchMerchants: (userId, cb) => watch(() => state.merchants?.[userId] ?? null, cb),
    watchInboxState: (userId, cb) => watch(() => state.inbox?.[userId] ?? EMPTY_INBOX_STATE, cb),
    async saveInboxState(userId, s) {
      state.inbox ??= {}
      state.inbox[userId] = s
      commit()
    },
    watchHelpProgress: (userId, cb) => watch(() => state.help?.[userId] ?? EMPTY_HELP_PROGRESS, cb),
    async saveHelpProgress(userId, p) {
      state.help ??= {}
      state.help[userId] = p
      commit()
    },
    async fetchActivityBefore(groupIds, before, max) {
      const ids = new Set(groupIds)
      return Object.values(activity())
        .filter((a) => ids.has(a.groupId) && a.createdAt < before)
        .sort(byCreatedDesc)
        .slice(0, max)
    },
    async saveMerchants(userId, memory) {
      state.merchants ??= {}
      state.merchants[userId] = memory
      commit()
    },
    watchAppearance: (userId, cb) => watch(() => state.appearance?.[userId] ?? null, cb),
    async saveAppearance(userId, data) {
      state.appearance ??= {}
      state.appearance[userId] = data
      commit()
    },
    async nudge(groupId, memberId, amount) {
      // No push in the demo: say it went out when it would have (they owe you), so the flow can be tried.
      const n = demoNudge(groupId, memberId, amount)
      if ('reason' in n) return { sent: false, reason: n.reason }
      if (n.owed <= 0) return { sent: false, reason: 'not_owed' }
      logNudge(n, n.owed)
      commit()
      return { sent: true, amount: n.owed }
    },
    async nudgeAcross(items) {
      // The callable's rules in miniature: one person, the groups' net in one currency, a feed entry per group they owe in.
      const all = items.map((it) => {
        try {
          return demoNudge(it.groupId, it.memberId, it.amount)
        } catch {
          return null
        }
      })
      const ok = all.filter((n): n is DemoNudge => !!n && !('reason' in n))
      if (all.some((n) => n && 'reason' in n && n.reason === 'rate_limited')) return { sent: false, reason: 'rate_limited' }
      const debtor = ok[0]?.debtorUid
      if (!debtor) return { sent: false, reason: 'not_member' }
      const first = ok.find((n) => n.debtorUid === debtor && n.owed > 0)
      if (!first) return { sent: false, reason: 'not_owed' }
      const same = ok.filter((n) => n.debtorUid === debtor && n.currency === first.currency)
      const total = same.reduce((t, n) => t + n.owed - n.owes, 0)
      if (!(total > 0)) return { sent: false, reason: 'not_owed' }
      const owed = same.filter((n) => n.owed > 0)
      for (const n of owed) logNudge(n, n.owed, owed.length > 1 ? total : undefined)
      commit()
      return { sent: true, amount: total, groups: owed.length }
    },

    watchCaptureTokens: (userId, cb) =>
      watch(
        () =>
          Object.values(state.captureTokens)
            .filter((t) => t.uid === userId)
            .sort(byCreatedDesc),
        cb,
      ),
    async createCaptureToken(userId, opts = {}) {
      const token = newCaptureToken()
      state.captureTokens[token] = compact({
        token,
        uid: userId,
        createdAt: Date.now(),
        groupId: opts.groupId || undefined,
        label: opts.label?.slice(0, 60) || undefined,
      })
      commit()
      return token
    },
    async revokeCaptureToken(token) {
      delete state.captureTokens[token]
      commit()
    },
    async submitToInbox(entry, id) {
      // Demo mode has no server inbox: validate the token and file the capture straight away.
      const t = state.captureTokens[entry.token]
      if (!t || t.uid !== entry.uid) throw new Error('Unknown capture token')
      const draft = inboxToDraft(entry, todayISO())
      if (!draft) throw new Error('No amount')
      const cid = id ?? uid('c_')
      state.captures[cid] = { ...draftToCapture(draft, cid), owner: t.uid }
      commit()
    },
    async claimInbox() {
      return 0
    },

    async createTable(t) {
      let code = inviteCode()
      while (tables()[code]) code = inviteCode()
      const now = Date.now()
      tables()[code] = { ...t, code, claims: {}, status: 'open', createdAt: now, expiresAt: now + TABLE_TTL_MS }
      commit()
      return code
    },
    watchTable: (code, cb) => watch(() => state.tables?.[code] ?? null, cb),
    async joinTable(code, pid, p) {
      const t = openTable(code)
      tables()[code] = { ...t, participants: { ...t.participants, [pid]: p } }
      commit()
    },
    async setTableClaims(code, pid, claims) {
      const t = openTable(code)
      if (!t.participants[pid]) throw new Error('Join the table first')
      tables()[code] = { ...t, claims: { ...t.claims, [pid]: claims } }
      commit()
    },
    async updateTable(code, patch) {
      const t = tables()[code]
      if (!t) throw new Error('Table not found')
      tables()[code] = applyTablePatch(t, patch)
      commit()
    },
    async deleteTable(code) {
      delete tables()[code]
      commit()
    },

    async createPayLink(code, link) {
      state.payLinks ??= {}
      state.payLinks[code] = { ...link, status: 'open' }
      commit()
    },
    watchPayLink: (code, cb) =>
      watch(() => {
        const l = state.payLinks?.[code]
        return l ? { ...l, code } : null
      }, cb),
    async markPayLinkPaid(code, claim, proof) {
      // Demo stand-in for the rules (open, unexpired) and the onPayLinkPaid trigger (record the
      // settlement in the group straight away, or log the claim for the host), so the whole flow
      // can be tried in one browser.
      const l = state.payLinks?.[code]
      if (!l) throw new Error('This Pay me link doesn’t exist')
      const now = Date.now()
      const st = payLinkState(l, now)
      if (st !== 'open')
        throw new Error(
          st === 'paid' ? 'This link is already marked paid' : st === 'claimed' ? 'Already marked paid, waiting for the host' : `This link is ${st}`,
        )
      if (l.held) throw new Error('This request is on hold while its group is in Recently deleted')
      // Like the rules: a member's own payment must really exist, between the same two people, for this link.
      if (claim.settlementId) {
        const s = state.settlements[claim.settlementId]
        if (!s || s.payLink !== code || s.from !== l.from || s.to !== l.to || s.deletedAt) throw new Error('That payment wasn’t recorded')
      }
      let proofPath = claim.proofPath
      if (proof) {
        proofPath = `payproofs/${code}/${uid('p')}.jpg`
        state.payProofs ??= {}
        state.payProofs[proofPath] = await blobToDataUrl(await downscale(proof, 900, 0.7))
      }
      const after: PayLinkDoc = { ...l, ...markPaidPatch(code, { ...claim, proofPath }, state.user?.uid ?? 'guest', now, claimStatus(l, claim)) }
      payLinkChanged(code, l, after, now)
      commit()
    },
    watchClaimedPayLinks: (userId, cb) =>
      watch(
        () =>
          sortClaims(
            Object.entries(state.payLinks ?? {})
              .filter(([, l]) => l.createdBy === userId && l.status === 'claimed')
              .map(([code, l]) => ({ ...l, code })),
          ),
        cb,
      ),
    async confirmPayLinkClaim(code) {
      const l = state.payLinks?.[code]
      if (l?.status !== 'claimed') return
      if (l.createdBy !== actor()) return refuse('Confirming the payment', 'only the person who made the link can confirm it')
      payLinkChanged(code, l, { ...l, status: 'paid' }, Date.now())
      commit()
    },
    async dismissPayLinkClaim(code) {
      const l = state.payLinks?.[code]
      if (l?.status !== 'claimed') return
      if (l.createdBy !== actor()) return refuse('Dismissing the payment', 'only the person who made the link can dismiss it')
      const { paidAt: _a, paidBy: _b, method: _m, proofPath: _p, ...rest } = l
      state.payLinks![code] = { ...rest, status: 'open' }
      commit()
    },
    async cancelPayLink(code) {
      const l = state.payLinks?.[code]
      if (l?.status !== 'open') return
      state.payLinks![code] = { ...l, status: 'cancelled', cancelledAt: Date.now() }
      commit()
    },
    async payProofUrl(path) {
      return state.payProofs?.[path] ?? null
    },

    // No shared rates in demo mode: src/lib/fx.ts calls Frankfurter directly.
    async getFxRates() {
      return null
    },
    async refreshFx() {
      return null
    },
    async readReceiptAi() {
      return null
    },
    async parseTextAi() {
      return null
    },
    async chatIntentAi() {
      return null
    },
    async quickAddAi(req) {
      // The server's reader isn't here: a small stand-in on the phone reads the "create a group …
      // and add …" shape (loaded on first use, with the Quick add grammar it builds on).
      const { demoQuickAi } = await import('@/lib/quick-ai-demo')
      return { result: demoQuickAi(req) }
    },
    async iconsAi(req) {
      // No server here: a stand-in on the phone answers from the icon catalogue (loaded on first use).
      const { demoIcons } = await import('@/lib/icon-ai-demo')
      return demoIcons(req)
    },
    async iconPictureAi(req) {
      // No image model here: the stand-in drawing comes back as the "picture" (the app turns it into a small image).
      const { demoIcons } = await import('@/lib/icon-ai-demo')
      // A different stand-in each time, like a model drawing again.
      const { svgs } = demoIcons(req)
      const svg = svgs[(1 + demoDraws++) % svgs.length] ?? svgs[0]
      // Like a real model's answer: the object small in the middle of a magenta square, shaded the way
      // models paint it (not one exact colour), which the phone keys out and crops.
      const inner = svg.replace('<svg ', '<svg x="300" y="300" width="424" height="424" ')
      const picture = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024"><defs><linearGradient id="m" x2="1" y2="1"><stop offset="0" stop-color="#FF12F4"/><stop offset="1" stop-color="#CE3ED6"/></linearGradient></defs><rect width="1024" height="1024" fill="url(#m)"/>${inner}</svg>`
      return { image: btoa(picture), mimeType: 'image/svg+xml', via: 'app', model: 'gemini-3.1-flash-lite-image' }
    },
    async iconPickAi(req) {
      // No AI here: the stand-in picks from the catalogue by the title's words (loaded on first use).
      const { demoIconPick } = await import('@/lib/icon-ai-demo')
      return demoIconPick(req)
    },
    async transcribeAi() {
      // No server here: the demo's voice is the phone's own recognition.
      return null
    },
    async transcribeKey() {
      throw new Error('AI features aren’t available in the demo')
    },
    async aiKey() {
      throw new Error('AI features aren’t available in the demo')
    },
    async aiModels() {
      return []
    },
    async pictureTest() {
      throw new Error('AI features aren’t available in the demo')
    },
    async aiStatus() {
      return null
    },
    watchAiState(_u, cb) {
      cb(null)
      return () => {}
    },
    watchAppAi(cb) {
      cb(null)
      return () => {}
    },
    async saveAppAi() {
      throw new Error('Not in the demo')
    },
    async aiUsage() {
      return null
    },
    // Demo: a fixed sample (no AI), dated relative to today, so the review flow can be tried.
    async readStatementAi(_images, today) {
      await new Promise((r) => setTimeout(r, 600))
      const day = (n: number) => {
        const d = new Date(today + 'T00:00:00')
        d.setDate(d.getDate() - n)
        return d.toLocaleDateString('en-CA')
      }
      return {
        statement: {
          currency: 'INR',
          transactions: [
            { date: day(1), name: 'SWIGGY INSTAMART', amount: 52100, direction: 'debit', kind: 'payment' },
            { date: day(2), name: 'Axis Bank ••••2697 to UPI Lite', amount: 50000, direction: 'debit', kind: 'self_transfer' },
            { date: day(2), name: 'Shree Panjurli Cafe', amount: 6000, direction: 'debit', kind: 'payment' },
            { date: day(2), name: 'RAJA S', amount: 8200, direction: 'debit', kind: 'payment', note: 'Paid for aradhi' },
            { date: day(2), name: 'Fresh Lemonade', amount: 7000, direction: 'debit', kind: 'payment' },
            { date: day(3), name: 'Md Minahaj Khan', amount: 32200, direction: 'credit', kind: 'payment' },
          ],
        },
      }
    },
  }
  return repo
}

function applyTablePatch(t: LiveTable, patch: TablePatch): LiveTable {
  const next: LiveTable = { ...t, items: { ...t.items }, participants: { ...t.participants }, claims: { ...t.claims } }
  for (const k of ['merchant', 'extras', 'taxSplit', 'status', 'expenseId', 'closedGroupId'] as const) {
    if (patch[k] !== undefined) (next as unknown as Record<string, unknown>)[k] = patch[k]
  }
  if (patch.groupId !== undefined) {
    if (patch.groupId === null) delete next.groupId
    else next.groupId = patch.groupId
  }
  if (patch.payLinks) next.payLinks = { ...t.payLinks }
  for (const k of ['items', 'participants', 'claims', 'payLinks'] as const) {
    const target = next[k] as Record<string, unknown>
    for (const [id, v] of Object.entries(patch[k] ?? {})) {
      if (v === null) delete target[id]
      else target[id] = v
    }
  }
  return next
}
