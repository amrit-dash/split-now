import type { ChatAiIntent } from '../../shared/chat-ai'
import type { VaultRequest } from '@/lib/vault-api'
import type { JoinApprovalRequest } from '@/lib/join-approval'
import type { AppErrorReport } from '@/lib/app-errors'
import type {
  ExpensePhoto,
  ActivityEntry,
  Capture,
  Cents,
  ChatMessage,
  MergeRequest,
  Expense,
  ExpenseComment,
  Group,
  Member,
  MemberId,
  OpenItem,
  PaymentHandles,
  Settlement,
  UserProfile,
  JoinRequest,
} from '@/types'
import type { CaptureDraft, InboxDoc } from '@/lib/capture'
import type { HelpProgress } from '@/lib/help-progress'
import type { ItemId, LiveTable, NewTable, ParticipantId, TableExtras, TableItem, TableParticipant, TableStatus, TaxSplit } from '@/lib/table'
import type { ActivityCtx } from '@/lib/activity'
import type { NewPayLink, PayLink, PayLinkClaim } from '@/lib/paylinks'
import type { FxRatesDoc, FxRefreshResult } from '@/lib/fx'
import type { ParsedReceipt } from '@/lib/ocr-parse'
import type { AppAiConfig } from '@/lib/ai-config'
import type { MerchantMemory } from '@/lib/merchants'
import type { InboxState } from '@/lib/inbox'
import type { AiTextExpense } from '@/lib/nl-expense'
import type { NudgeItem, NudgeResult } from '@/lib/nudge'
import type { AiUnavailableReason } from '../../shared/ai-config'
import type { QuickAiRequest, QuickAiResponse } from '../../shared/quick-ai'
import type { TranscribeRequest, TranscribeResponse, TranscribeTestResult } from '../../shared/transcribe'
import type { IconAiResponse, IconPickRequest, IconPickResponse, IconPictureResponse, IconRequest, PictureTestResult } from '../../shared/icon-ai'
import type { DeletionBlocker, DeletionStep } from '../../shared/account-delete'
import { defaultCurrency, formatDate } from '@/lib/locale'
import { groupPurgeHeld, purgeOpensAt } from '../../shared/group-trash'
import type { OwnMemberPatch } from '@/lib/memberSync'
import { sharedProfileCopy } from '../../shared/profile-share'
import { labelForUid, labelOf, memberIdOfUid } from '@/lib/shortNames'

export type Unsub = () => void

/**
 * Where a live query's data came from. Passed as the optional second argument of every
 * `watch*` callback so screens can tell "nothing here yet (cached)" from "nothing here (server)".
 * The demo repo always reports a server-equivalent snapshot.
 */
export interface SnapMeta {
  /** The snapshot came from this device's cache and the server hasn't confirmed it yet. */
  fromCache: boolean
  /** Some of the data was written on this device and hasn't reached the server. */
  hasPendingWrites: boolean
  /** The query itself failed (access lost, deleted): the value is a fallback (empty / null). */
  error?: boolean
}
export type Watch<T> = (value: T, meta?: SnapMeta) => void

export interface AuthUser {
  uid: string
  displayName: string
  email?: string
  photoURL?: string
  /** The Google account photo, when signed in with Google (offered as "Use Google photo"). */
  googlePhotoURL?: string
  /** Firebase anonymous sign-in (a guest at a live table). Such users only see /t/ pages. */
  isAnonymous?: boolean
  /** Sign-in methods on this account: 'google.com', 'password'. */
  providers?: string[]
  /** Whether the account's own email is confirmed (Google accounts always are). */
  emailVerified?: boolean
  /** Has no name yet (made by an email link): the app asks once. */
  needsName?: boolean
}

/** An email added to the account with a code (users/{uid}/account/emails). */
export interface AccountEmail {
  email: string
  addedAt: number
}

/** What opening the sign-in link for another email did (functions/src/accounts.ts claimEmail). */
export interface EmailLinkResult {
  /** the email is on the account now */
  added?: boolean
  /** it already was (or it's this account's own email) */
  already?: boolean
  /** groups that were waiting for this email and are now linked */
  linked?: number
  /** the email has its own account; mergeAccount brings it in */
  otherAccount?: { name: string; email: string; groups: number }
  /** the link was opened on a phone that doesn't know which email it was for: ask, then call again */
  needEmail?: boolean
}

/** What deleting the account would do (functions/src/delete-account.ts; shared/account-delete.ts plans it). */
export interface AccountDeletionPlan {
  steps: DeletionStep[]
  /** empty when it can go ahead */
  blockers: DeletionBlocker[]
  /** an admin removes their admin access first */
  admin: boolean
}

/** How fresh this session's sign-in is, for actions the server wants a recent sign-in for. */
export interface SignInCheck {
  signedInAt: number
  google: boolean
  email: string | null
}

/** What moving one account (or a guest) into this one did. */
export interface MergeResult {
  groups: number
  /** groups where both accounts were members: a merge of the two entries is suggested there */
  suggested: number
  /** group entries that got this account */
  linked: number
}

export interface InviteInfo {
  groupId: string
  groupName: string
  emoji: string
  /** unclaimed placeholder members the joiner can claim */
  placeholders: Record<MemberId, string>
  /** a private group: nobody joins from the invite; they ask its creator (vault op requestJoin) */
  vault?: boolean
  /** new people need its creator's OK: they ask (joinApproval callable) instead of joining */
  approveJoins?: boolean
}

export type NewGroup = Omit<Group, 'id' | 'createdAt' | 'updatedAt' | 'inviteCode'>

export type { VaultRequest }

/** A photo's last step before upload: a private group's sealed with its key (shared/vault-crypto.ts sealBytes). */
export type SealFile = (downscaled: Blob) => Promise<Blob>

/** Scalar group fields any member may edit. Membership has its own methods. */
// `archived` / `archivedBy` are personal and change only through setArchived; deletedAt /
// deletedBy only through deleteGroup / restoreGroup.
export type GroupSettings = Partial<
  Omit<
    Group,
    'id' | 'members' | 'memberUids' | 'inviteCode' | 'createdBy' | 'createdAt' | 'updatedAt' | 'archived' | 'archivedBy' | 'deletedAt' | 'deletedBy' | 'vault'
  >
>

/**
 * What a member shares with the other members of one group (stored per group, so it
 * is only readable by co-members and only writable by its owner).
 */
export interface MemberProfile {
  displayName: string
  payment?: PaymentHandles
  /** profile photo (https URL), for co-members' avatars */
  photoURL?: string
  /** their own currency, so a payer can offer to pay them in it (Settle up) */
  currency?: string
  /** Collect in my currency (on unless false, src/lib/collect.ts payeeCollects): Settle up starts out paying them in `currency` */
  collect?: boolean
  /** Their Pro badge shows (src/lib/pro.ts proShown); absent otherwise. Cosmetic, set by their own app (and copied by the server). */
  pro?: boolean
  /** Their Dev badge shows (an admin, src/lib/pro.ts devShown); the rules accept it only from an admin. */
  dev?: boolean
}

/** The shareable part of a private profile (data: URLs are demo-only and never shared). */
export function memberProfileOf(
  p: Pick<UserProfile, 'displayName' | 'payment' | 'photoURL'> & Partial<Pick<UserProfile, 'currency' | 'collectInHome' | 'proAt' | 'proHidden' | 'devHidden'>>,
  /** an admin (admins/{uid}): shares `dev` unless they hid it */
  admin = false,
): MemberProfile {
  // The server writes the same copy when the profile changes (functions/src/profileSync.ts), so the rule is shared.
  return sharedProfileCopy(p, admin) as MemberProfile
}

export interface RepoError {
  /** 'write' = a save the UI already treated as done was rejected; 'read' = a live query failed */
  kind: 'write' | 'read'
  message: string
  error: unknown
}

export interface Repo {
  mode: 'firebase' | 'demo'

  /**
   * Writes resolve as soon as they are applied to the local cache (so the UI never hangs
   * offline). Server rejections arrive later through this subscription. The exceptions are
   * documented per method (joinGroup, submitToInbox, uploads, deleteGroup wait for the server).
   *
   * Every `watch*` method delivers its first value as soon as the cache (or the server) has
   * one, then again on each change; the optional second callback argument says where the
   * data came from (SnapMeta). Callbacks may be invoked with the same array reference as
   * before when only the metadata changed. Screens share listeners through src/data/store.ts,
   * so a watcher is normally opened once per key for the whole session.
   */
  onError(cb: (e: RepoError) => void): Unsub
  /**
   * How many saves this device made that the server hasn't confirmed yet (changes from an earlier
   * visit that are still queued count as one until they're sent). Called at once and on change.
   * Demo mode saves on the device only: always 0.
   */
  watchPendingWrites(cb: (pending: number) => void): Unsub

  onAuth(cb: (u: AuthUser | null) => void): Unsub
  signInWithGoogle(): Promise<void>
  /**
   * Passwordless sign-in: Firebase emails a link to the address (it lands on /signin). Signs in,
   * or makes the account the first time. Firebase only.
   */
  sendSignInLink?(email: string): Promise<void>
  /** Whether this page address is a sign-in link (and not an add-an-email link). */
  isSignInLink?(href: string): boolean
  /**
   * Finish signing in from the link this page was opened with: the email it was sent to,
   * remembered on this phone, or `email` typed in when opened elsewhere. A guest on this phone
   * keeps what they did. `isNew` when it made the account.
   */
  finishSignInLink?(href: string, email?: string): Promise<{ needEmail?: boolean; isNew?: boolean }>
  /** The name people see, the first time (an account made by an email link has none). Firebase only. */
  setDisplayName?(name: string): Promise<void>
  /** Undo an account just made, e.g. when sign-ups are invite-only and this wasn't an invite. */
  deleteNewAccount?(): Promise<void>
  signInDemo?(name: string): Promise<void>
  /**
   * Signs out and wipes this device's offline cache so the next person on the browser can't
   * read the previous user's data. Writes still queued (offline, or not acknowledged within
   * a few seconds) are never thrown away: the cache is then kept and a warning is shown; they
   * sync the next time the same user signs in on this device.
   */
  signOut(): Promise<void>
  /** Add Google sign-in to the current account (same email → one account). Firebase only. */
  linkGoogle?(): Promise<void>
  /**
   * Confirming an email-and-password account's own email: Firebase's verification link to it.
   * Firebase only (demo accounts need no confirming).
   */
  sendVerifyLink?(): Promise<void>
  /**
   * Adding another email: Firebase sends its sign-in link to it (no account change yet). Opening
   * the link in the app finishes it (finishEmailLink). Demo mode adds the email at once.
   */
  sendEmailLink(email: string): Promise<{ added?: boolean }>
  /** Whether this page address is such a link. */
  isEmailLink(href: string): boolean
  /**
   * Finish adding the email from the link this page was opened with (the email it was sent to,
   * remembered on this phone, or `email` typed in when opened elsewhere).
   */
  finishEmailLink(href: string, email?: string): Promise<EmailLinkResult>
  /** Re-reads the signed-in account (e.g. after the verification link was opened); onAuth fires again. */
  refreshUser?(): Promise<void>
  /** Take an added email off the account (never its own email). */
  removeEmail(email: string): Promise<void>
  /** Bring in the account behind the email just proved with a link (EmailLinkResult.otherAccount). */
  mergeAccount(): Promise<MergeResult>
  /** What deleting this account would do to each group, and what stops it. Changes nothing. Needs the server. */
  accountDeletionPlan(): Promise<AccountDeletionPlan>
  /**
   * Delete this account for good, as the plan said, then sign out. The server wants a sign-in from
   * the last 5 minutes (signInCheck, then reauthWithGoogle or a reauth link first). Demo mode
   * wipes everything on this device.
   */
  deleteAccount(): Promise<void>
  /** When this session last signed in (epoch ms), and the ways it can sign in again. Demo mode: just now. */
  signInCheck(): Promise<SignInCheck>
  /** Sign in again with Google, in a popup, as the same account. */
  reauthWithGoogle(): Promise<void>
  /** Email the account a sign-in link that opens Delete my account; opening it is a fresh sign-in. */
  sendReauthLink(): Promise<void>
  /** Whether this page address is such a link (the signed-out screen finishes it as an ordinary sign-in). */
  isReauthLink(href: string): boolean
  /** Sign in again, as the same account, with the link this page was opened with. */
  finishReauthLink(href: string): Promise<void>
  /** The emails added to this account, oldest first. */
  watchAccountEmails(uid: string, cb: Watch<AccountEmail[]>): Unsub

  watchProfile(uid: string, cb: Watch<UserProfile | null>): Unsub
  /**
   * Saves the private profile and copies name + payment handles + photo into every group the
   * user is in. A missing photoURL removes the stored photo. A private group gets its copy only
   * through `sealCopy` (src/data/vault-repo.ts, with the group's key on this phone): without it,
   * or while that group is locked, it gets none, never one in the clear (docs/VAULT.md).
   */
  saveProfile(p: UserProfile, opts?: { sealCopy?: (groupId: string, copy: MemberProfile) => Promise<MemberProfile | null> }): Promise<void>
  /**
   * Writes this person's copy into one group (groups/{gid}/profiles/{uid}) as given. vault-repo
   * seals it for a private group and refuses while that group is locked. Fire-and-forget.
   */
  shareProfile(groupId: string, copy: MemberProfile): Promise<void>
  /**
   * The first time this account held + to talk (users/{uid}.voiceTried = now, merged; nothing is
   * copied into groups): the app stops teaching it on every device. Fire-and-forget.
   */
  markVoiceTried(uid: string): Promise<void>
  /**
   * Stores a profile photo (an already cropped square JPEG) and returns its URL: Storage
   * avatars/{uid}/{random}.jpg in Firebase (needs a connection), a data: URL in demo mode.
   * The caller then saves it with saveProfile.
   */
  uploadAvatar(uid: string, jpeg: Blob): Promise<string>
  /** Own (private) profile only. */
  getProfile(uid: string): Promise<UserProfile | null>
  /** A co-member's shared name + payment handles for one group. */
  getMemberProfile(groupId: string, uid: string): Promise<MemberProfile | null>
  /**
   * Pro (src/lib/pro.ts): Help reached 100%, so the signed-in person's profile gets `proAt` (now)
   * unless it already has one, and their groups get `pro` through saveProfile and the member sync.
   * Fire-and-forget like saveProfile (works offline); does nothing when already earned.
   */
  markPro(uid: string): Promise<void>
  /** Preferences → Show my Pro badge: `hidden` stores proHidden on the profile and takes the badge off every group (proAt stays). */
  setProHidden(uid: string, hidden: boolean): Promise<void>
  /** Preferences → Show my Dev badge (admins): the same for DEV, as devHidden. */
  setDevHidden(uid: string, hidden: boolean): Promise<void>

  /**
   * Private groups (docs/VAULT.md): one step of the vault callable (functions/src/vault.ts) —
   * passkeys, the group's pattern, and its data key once both pass. Demo mode answers on the
   * device (src/data/vault-demo.ts) with no passkey. Waits for the server; throws its message.
   */
  vault<T = unknown>(req: VaultRequest): Promise<T>
  /**
   * Asking to join an ordinary group whose creator turned on "New people need my OK" (the
   * joinApproval callable, functions/src/join.ts): where you stand with its invite, ask, or (its
   * creator) let someone in or decline. Waits for the server; throws its message. Demo mode has
   * only you: `status` answers 'none', and asking or deciding throws DEMO_ASK_REFUSAL.
   */
  joinApproval<T = unknown>(req: JoinApprovalRequest): Promise<T>
  /**
   * An error from this phone for the admin's Logs tab (appErrors; src/lib/app-errors.ts builds
   * it). Fire-and-forget: a report that can't be sent is dropped. Demo mode keeps none.
   */
  reportError(r: AppErrorReport): void

  /** The user's groups, without deleted ones (those are in watchDeletedGroups). */
  watchGroups(uid: string, cb: Watch<Group[]>): Unsub
  /** The user's groups in "Recently deleted" (deletedAt set), newest deletion first. */
  watchDeletedGroups(uid: string, cb: Watch<Group[]>): Unsub
  /** null when the group doesn't exist or the user can't read it (removed, deleted). */
  watchGroup(id: string, cb: Watch<Group | null>): Unsub
  createGroup(g: NewGroup): Promise<string>
  /** Writes only the fields that differ from `base` (the group as the form loaded it). */
  updateGroupSettings(base: Group, patch: GroupSettings): Promise<void>
  /**
   * Archive (`on`) or unarchive the group for the signed-in person only (shared/archive.ts).
   * Fire-and-forget like other settings; archiving and unarchiving someone else is impossible.
   */
  /** A 1:1's invite named after the person already in it (an older invite stored the friend's own name). Fire-and-forget; no-op for other groups and in demo mode. */
  refreshInviteName(group: Group): Promise<void>
  setArchived(group: Group, on: boolean): Promise<void>
  /**
   * Adds a placeholder. When `memberId` is a removed entry (formerMemberMatch), that entry comes
   * back instead, as a placeholder: removedAt and any uid are dropped and `member` is ignored, so
   * their old expenses join up; someone with an account rejoins through the invite.
   */
  addMember(group: Group, memberId: MemberId, member: Member): Promise<void>
  /**
   * A soft remove: the entry stays, marked `removedAt`, so old expenses keep their name and stay
   * editable; their uid leaves memberUids, so they lose access. Callers check the balance is
   * settled first (src/lib/members.ts memberRemoval); lists skip them via activeMembers().
   */
  removeMember(group: Group, memberId: MemberId): Promise<void>
  /**
   * The signed-in user's own member entry: set its name and photo from their profile (no photo
   * removes it). Background sync (src/hooks/auth.tsx); a refusal is logged, not shown.
   */
  updateOwnMember(group: Group, memberId: MemberId, patch: OwnMemberPatch): Promise<void>
  /**
   * Moves the group to "Recently deleted" (deletedAt, deletedBy): out of every list for
   * everyone, restorable by any member for 30 days, then removed for good by the daily purge.
   * Callers check groupDeleteState first; a server refusal arrives through onError like other writes.
   */
  deleteGroup(group: Group): Promise<void>
  /** Brings a deleted group back for everyone. Any member may. */
  restoreGroup(group: Group): Promise<void>
  /**
   * Removes a deleted group for good now, with everything under it (expenses, payments,
   * activity, profiles, receipts). Creator only, after the week others get to restore it (none
   * where nobody else has an account); `asAdmin`: an app admin, any deleted group at once (the
   * adminPurgeGroup callable). Needs the server: rejects with a readable message offline or on failure.
   */
  purgeGroup(id: string, opts?: { asAdmin?: boolean }): Promise<void>

  getInvite(code: string): Promise<InviteInfo | null>
  joinGroup(code: string, memberId: MemberId, member: Member): Promise<string>

  /** Every expense of the group, including trashed ones (deletedAt set). */
  watchExpenses(groupId: string, cb: Watch<Expense[]>): Unsub
  /**
   * Create or edit. Writes an activity entry in the same batch, and keeps the stored trust
   * fields (flags, approvals, trash) whatever the form passed (see prepareExpenseSave).
   * An edit only writes the fields that changed, so a flag or approval that landed on the
   * server after this device last saw the expense survives the save; to find them it asks the
   * server for its copy first (up to 1.5 s). `isNew` (an id just made with uid('e_')) says there is
   * no earlier copy, so a new expense saves at once without that wait.
   */
  saveExpense(e: Expense, opts?: SaveExpenseOpts): Promise<void>
  /** Soft delete: moves the expense to "Recently deleted" (deletedAt/deletedBy). A no-op when already there. */
  deleteExpense(groupId: string, id: string): Promise<void>
  restoreExpense(groupId: string, id: string): Promise<void>
  /** Hard delete (with its comments and receipt). Only the deleter or the group creator may. */
  purgeExpense(groupId: string, id: string): Promise<void>
  /** Add (or replace) the signed-in user's flag on an expense they are part of. */
  flagExpense(group: Group, expense: Expense, reason: string, opts?: { description?: string }): Promise<void>
  /** Remove the signed-in user's own flag. */
  resolveFlag(group: Group, expense: Expense): Promise<void>
  approveExpense(group: Group, expense: Expense, opts?: { description?: string }): Promise<void>
  /**
   * Downscales and uploads a photo in the background, then patches the expense: as the scanned
   * receipt (receiptUrl/receiptPath, replacing any; the default), or with `slot: 'attached'` as one
   * more attached photo (`photos`, up to 4: the rules refuse a fifth). Returns false (and does
   * nothing) when offline. `seal` runs on the downscaled image before it leaves the phone (a
   * private group's: src/data/vault-repo.ts).
   */
  attachReceipt(groupId: string, expenseId: string, file: Blob, opts?: { seal?: SealFile; slot?: 'scan' | 'attached' }): boolean
  /** Removes one attached photo from the expense, and its file. Fire-and-forget like other edits. */
  removePhoto(groupId: string, expenseId: string, photo: ExpensePhoto): Promise<void>
  /** @deprecated blocks on the network; prefer attachReceipt after saving. */
  uploadReceipt(groupId: string, file: Blob): Promise<string>

  /** Every settlement of the group, including trashed ones. */
  watchSettlements(groupId: string, cb: Watch<Settlement[]>): Unsub
  /**
   * Records a payment. Sets needsOk when the group asks for the payee's OK and someone else
   * records it (prepareSettlementSave). With `proof`, the payment screenshot is uploaded first, to
   * settleproofs/{groupId}/{id}.jpg where the server's AI check reads it: that waits for the
   * network and throws offline. Without it, fire-and-forget like every other write.
   */
  saveSettlement(s: Settlement, opts?: { proof?: Blob; seal?: SealFile }): Promise<void>
  /**
   * A stored photo's bytes (a receipt, a payment screenshot), for a private group's, which the
   * phone opens itself (Storage getBytes, which needs the bucket's CORS: docs/VAULT.md). Null when
   * it's gone or can't be read.
   */
  fileBytes(path: string): Promise<Uint8Array | null>
  /**
   * What an <img> shows for a stored photo: its URL; for a private group's, the photo opened on
   * the phone (a blob: URL; null while the group is locked or the photo can't be opened).
   */
  photoUrl(groupId: string, photo: { path?: string; url?: string }): Promise<string | null>
  /** The payee confirms a payment that needs their OK (clearing a flag): it counts from now. */
  confirmPayment(groupId: string, id: string): Promise<void>
  /** The payee says a payment hasn't arrived: it stops counting until they confirm it. */
  flagPayment(groupId: string, id: string, reason?: string): Promise<void>
  /** A payment screenshot's URL (settleproofs/…); null when missing or unreadable. */
  settleProofUrl(s: Pick<Settlement, 'groupId' | 'id' | 'proofPath'>): Promise<string | null>
  /** Soft delete (restorable for 30 days). A no-op when already in the trash. */
  deleteSettlement(groupId: string, id: string): Promise<void>
  restoreSettlement(groupId: string, id: string): Promise<void>
  purgeSettlement(groupId: string, id: string): Promise<void>

  /** groups/{gid}/activity, newest first. */
  watchActivity(groupId: string, cb: Watch<ActivityEntry[]>, max?: number): Unsub
  /** Activity entries about one expense/settlement, newest first. */
  watchHistory(groupId: string, targetId: string, cb: Watch<ActivityEntry[]>): Unsub

  /**
   * Recurring catch-up: write generated occurrences (deterministic ids, so concurrent
   * clients overwrite rather than duplicate) and the template's advanced `recurrence`
   * (only that field is touched) in one atomic write. `opts.description` is what an error names
   * the expense by when its stored one isn't readable (a private group's token; withVault sets it).
   */
  saveRecurringOccurrences(template: Expense, occurrences: Expense[], opts?: { description?: string }): Promise<void>
  /**
   * EMI "Pay off the rest now" (src/lib/emi.ts planPayOff) in one atomic write: the instalments
   * that were due and not yet added (as catch-up writes them, prepareOccurrence), the pay-off as
   * a new expense by the signed-in user (preparePayOff: no OK of its own), and the template's
   * schedule removed as an edit by them (only `recurrence`, `updatedAt` and `updatedBy` change).
   * Like saveExpense it first asks the server for the template (up to 1.5 s), and it throws before
   * writing anything when the plan has already ended there or the rules would refuse the pay-off
   * (payOffRefusal: an instalment edited down so it would overrun the total). The write itself is
   * fire-and-forget; only a refusal nobody could see coming (offline, the template changed since)
   * arrives through onError. `opts.description` as for saveRecurringOccurrences.
   */
  payOffEmi(template: Expense, occurrences: Expense[], payoff: Expense, opts?: { description?: string }): Promise<void>

  /**
   * Bulk import (Splitwise / CSV): writes many expenses and settlements into a group the
   * user is a member of, in ≤450-write batches committed in order. Like other saves it
   * resolves once applied locally; rejections arrive through onError.
   */
  bulkImport(groupId: string, expenses: Expense[], settlements: Settlement[]): Promise<void>

  // ---- Open items (groups/{gid}/openItems, see src/lib/open-items.ts) ----
  /** Every open item of the group, claimed and deleted ones included (openItemState sorts them). */
  watchOpenItems(groupId: string, cb: Watch<OpenItem[]>): Unsub
  /** A private group's waiting requests to join, for its creator (none in demo mode). */
  watchJoinRequests(groupId: string, cb: Watch<JoinRequest[]>): Unsub
  /** Create, or edit one still open (title, date, amount, category, notes, suspects). Fire-and-forget. */
  saveOpenItem(item: OpenItem): Promise<void>
  /** Soft delete (any member). A no-op when already deleted. */
  deleteOpenItem(groupId: string, id: string): Promise<void>
  /** Undo a delete. */
  restoreOpenItem(groupId: string, id: string): Promise<void>

  // ---- Group chat (groups/{gid}/chat, see src/lib/chat.ts) ----
  /**
   * The newest `max` messages, oldest first. Each message says whether it is still only on this
   * device (`pending`), so the list is rebuilt on metadata changes too.
   */
  watchChat(groupId: string, cb: Watch<ChatMessage[]>, max: number): Unsub
  /** Scrolling up: the `max` messages before `before` (createdAt), oldest first. A one-time read. */
  fetchChatBefore(groupId: string, before: number, max: number): Promise<ChatMessage[]>
  /** Sends a message; returns its id. `id` re-sends a deleted one (Undo). Fire-and-forget. */
  postChat(groupId: string, m: Omit<ChatMessage, 'id' | 'pending'>, id?: string): Promise<string>
  /**
   * Make two entries of the group one person (shared/merge-members.ts; the entry with an account
   * stays). Waits for the server. 'pending' when the group needs its creator's OK and someone
   * else asked: the creator gets a chat card, a push and an Inbox item.
   */
  mergeMembers(group: Group, from: MemberId, into: MemberId): Promise<{ status: 'done' | 'pending' }>
  /** The creator answers a merge request; any member acts on a suggestion. Waits for the server. */
  decideMerge(group: Group, requestId: string, approve: boolean): Promise<{ status: 'done' | 'pending' | 'declined' }>
  /** The group's merge suggestions and requests, newest first (open and decided). */
  watchMergeRequests(groupId: string, cb: Watch<MergeRequest[]>): Unsub
  /** Merge requests waiting for this person's OK, across their groups (Inbox → To sort). */
  watchMergeApprovals(uid: string, cb: Watch<MergeRequest[]>): Unsub
  /** The author deletes their own message. */
  deleteChat(groupId: string, id: string): Promise<void>
  /** The author changes their words (and who they tag); sets editedAt. Fire-and-forget. */
  editChat(groupId: string, id: string, edit: { text: string; mentions: string[] }): Promise<void>

  watchComments(groupId: string, expenseId: string, cb: Watch<ExpenseComment[]>): Unsub
  addComment(groupId: string, expenseId: string, c: Omit<ExpenseComment, 'id'>): Promise<void>
  deleteComment(groupId: string, expenseId: string, id: string): Promise<void>

  /**
   * Per-user inbox of transactions captured outside the app (users/{uid}/captures). Captures
   * are written by the server, so an empty cache is reported only once the server has answered
   * (or after a few seconds when it doesn't, with meta.fromCache = true).
   */
  watchCaptures(uid: string, cb: Watch<Capture[]>): Unsub
  saveCapture(uid: string, c: Capture): Promise<void>
  updateCapture(uid: string, id: string, patch: Partial<Omit<Capture, 'id'>>): Promise<void>
  deleteCapture(uid: string, id: string): Promise<void>
  /** Inbox → Recently handled → Clear all: several at once, fire-and-forget (Undo saves them back). */
  deleteCaptures(uid: string, ids: string[]): Promise<void>

  /**
   * users/{uid}/settings/merchants: the categories this user picked by hand per merchant
   * (src/lib/merchants.ts). Owner only; the whole document is replaced on save (entries are
   * evicted, so a merge can't do it). null until it exists.
   */
  watchMerchants(uid: string, cb: Watch<MerchantMemory | null>): Unsub
  /** What this person cleared from Inbox → Updates (users/{uid}/settings/inbox), the same on every device. */
  watchInboxState(uid: string, cb: Watch<InboxState>): Unsub
  /** Fire-and-forget, like other settings. */
  saveInboxState(uid: string, state: InboxState): Promise<void>
  /** Which Help sections this person finished (users/{uid}/settings/help, src/lib/help-progress.ts), the same on every device. */
  watchHelpProgress(uid: string, cb: Watch<HelpProgress>): Unsub
  /** Fire-and-forget, like other settings. */
  saveHelpProgress(uid: string, progress: HelpProgress): Promise<void>
  /**
   * Inbox → Show older: the newest `max` activity entries across the groups created before
   * `before`, newest first. A one-time read (older entries don't change), one small query per group.
   */
  fetchActivityBefore(groupIds: string[], before: number, max: number): Promise<ActivityEntry[]>
  saveMerchants(uid: string, memory: MerchantMemory): Promise<void>
  /**
   * users/{uid}/settings/appearance: theme, accent and animations, so they follow the account to
   * every device (src/lib/appearance-sync.ts parses it). The raw document; null until it exists.
   */
  watchAppearance(uid: string, cb: Watch<unknown>): Unsub
  /** Fire-and-forget; the whole document is replaced. */
  saveAppearance(uid: string, doc: Record<string, unknown>): Promise<void>

  /**
   * Push a settle-up nudge to a member who owes the signed-in user (the `nudge` callable; one
   * per person per group per day, server-enforced; the server writes a `settlement.nudged`
   * activity entry, also when the debtor gets no push: `no_push`, and they see it in the app).
   * `amount` is what the app shows and is only a hint. Demo mode: pretends it was sent (no push
   * exists) and writes the activity entry, so the flow can be tried. Rejects with a readable message.
   */
  nudge(groupId: string, memberId: MemberId, amount?: Cents): Promise<NudgeResult>
  /**
   * One nudge about everything one person owes the signed-in user across several groups (the
   * same callable with `items`, at most 20): one push with the total, a `settlement.nudged`
   * entry in each group where they owe, once per person per day. Same results as `nudge`, with
   * the total as `amount` and `groups` covered.
   */
  nudgeAcross(items: NudgeItem[]): Promise<NudgeResult>

  /** Capture tokens let signed-out automations (iOS Shortcuts) drop transactions into captureInbox. */
  watchCaptureTokens(uid: string, cb: Watch<CaptureToken[]>): Unsub
  /**
   * Optional `groupId` scopes the token to one trip (the webhook then only accepts messages
   * dated inside that group's trip window); `label` is a display name for the key list.
   */
  createCaptureToken(uid: string, opts?: CaptureTokenOpts): Promise<string>
  revokeCaptureToken(token: string): Promise<void>
  /** Signed-out write of one transaction into captureInbox, authorised only by the token. */
  submitToInbox(doc: InboxDoc, id?: string): Promise<void>
  /** Move this user's captureInbox docs into users/{uid}/captures. Returns how many were moved. */
  claimInbox(uid: string): Promise<number>

  // ---- Live table split (tables/{code}, see src/lib/table.ts) ----
  /** Firebase only: guests at a table sign in anonymously (no account needed). */
  signInAnonymously?(): Promise<void>
  /** Creates an open table that expires in 24 hours. Returns its share code (the doc id). */
  createTable(t: NewTable): Promise<string>
  /** null when the table doesn't exist or can no longer be read (expired / closed for non-participants). */
  watchTable(code: string, cb: Watch<LiveTable | null>): Unsub
  /** Add or rename a participant. Guests may only write their own entry (pid = their uid). */
  joinTable(code: string, pid: ParticipantId, p: TableParticipant): Promise<void>
  /** Replace one participant's claims ({itemId: shares}). */
  setTableClaims(code: string, pid: ParticipantId, claims: Record<ItemId, number>): Promise<void>
  /** Host only. `null` entries are removed. */
  updateTable(code: string, patch: TablePatch): Promise<void>
  /** Host only. */
  deleteTable(code: string): Promise<void>

  // ---- Pay me links (payLinks/{code}, see src/lib/paylinks.ts) ----
  /**
   * The payee creates a link (the code is made on this device, so the share sheet opens at once).
   * Like other saves it resolves once applied locally; a refusal arrives through onError.
   */
  createPayLink(code: string, link: NewPayLink): Promise<void>
  /** null when there is no such link. Anyone signed in (anonymous included) may read one by its code. */
  watchPayLink(code: string, cb: Watch<PayLink | null>): Unsub
  /**
   * "I've paid": open → paid (open → claimed for a live table link not locked to one guest: the
   * host confirms it), after uploading the screenshot when one is given (payproofs/{code}/).
   * Waits for the server and rejects with a readable message (expired, offline, not theirs).
   * Firebase: the onPayLinkPaid trigger then records the settlement. Demo: recorded here at once.
   */
  markPayLinkPaid(code: string, claim: PayLinkClaim, proof?: Blob): Promise<void>
  /**
   * The signed-in user's own links that a table guest says are paid and that wait for them
   * (createdBy == uid, status 'claimed'): the Inbox's "Says they've paid" cards and the group card.
   */
  watchClaimedPayLinks(uid: string, cb: Watch<PayLink[]>): Unsub
  /** The payee (a live table's host) confirms a guest's "I've paid" on a link not locked to one guest: claimed → paid, then recorded as usual. */
  confirmPayLinkClaim(code: string): Promise<void>
  /** The payee dismisses that claim: claimed → open, the claim fields cleared, so it can be paid and claimed again. */
  dismissPayLinkClaim(code: string): Promise<void>
  /** The payee withdraws an open link. */
  cancelPayLink(code: string): Promise<void>
  /** A URL for the payment screenshot (the payee and the group's members may read it); null when unavailable. */
  payProofUrl(path: string): Promise<string | null>

  // ---- Shared exchange rates (fxRates/*, written by Cloud Functions; see src/lib/fx.ts) ----
  /** fxRates/{yyyy-mm-dd} or fxRates/latest; null when missing, signed out, or in demo mode. */
  getFxRates(date: string | 'latest'): Promise<FxRatesDoc | null>
  /**
   * Ask the server (refreshFx callable) to fetch and store the latest rates, or those for a
   * past `date`. Throttled server-side. null on failure, when signed out, or in demo mode.
   */
  refreshFx(date?: string): Promise<FxRefreshResult | null>

  // ---- AI (parseReceiptAi callable, Gemini) ----
  /**
   * Read a bill photo (base64, already downscaled) with Gemini. `{ receipt: null }` means it isn't
   * a bill; `{ unavailable: true, reason }` is the server declining (no usable key, quota, Gemini
   * down: see AiUnavailableReason, src/lib/ai.ts words it); null means the call couldn't be made
   * (offline, demo mode, signed out, timed out).
   */
  readReceiptAi(image: string, mimeType: string): Promise<ReceiptAiResult | null>
  /**
   * Read payment-app / bank statement screenshots into transactions (amounts in hundredths).
   * `{ statement: null }`: no transactions found; `{ unavailable: true, reason }`: the server
   * declined (StatementImport words it with unavailableText, without the on-phone line: this path
   * has no fallback); null: the call couldn't be made (offline, signed out, failed or timed out).
   * Demo mode returns a sample.
   */
  readStatementAi(images: Array<{ image: string; mimeType: string }>, today: string): Promise<StatementAiResult | null>
  /**
   * Read a Quick add line ("dinner 1200 with Rahul, I paid") with Gemini (parseReceiptAi,
   * kind 'text'; it shares the bill reader's switch and allowance). People come back as the
   * names given in `members`; src/lib/nl-expense.ts resolves them. `{ expense: null }`: not an
   * expense; `{ unavailable, reason }`: the server declined; null: couldn't be called (offline,
   * demo mode, signed out).
   */
  parseTextAi(text: string, ctx: { members: string[]; currency: string; today: string }): Promise<TextAiResult | null>
  /**
   * Group chat suggestions with AI (shared/chat-ai.ts): which tool a chat line reads like, asked
   * only when the phone's own rules found none and the person turned it on. null offline, signed
   * out, on failure, and in demo mode (no server).
   */
  chatIntentAi(text: string, ctx: { names: string[]; tools: string[]; currency: string }): Promise<ChatAiResult | null>
  /**
   * Quick add with AI (callable quickAddAi): a line the phone's grammar can't handle, read with the
   * caller's groups as context. The answer is validated on the server (shared/quick-ai.ts); it never
   * saves anything. `{ unavailable, reason }`: the flag, the person's switch or every key said no;
   * null: couldn't be called (offline, signed out, failed). Demo mode reads one sentence shape on
   * the phone (src/lib/quick-ai-demo.ts) and answers 'unknown' for the rest.
   */
  quickAddAi(req: QuickAiRequest): Promise<QuickAiResponse | null>
  /**
   * Voice heard by AI (callable transcribeAi), for people who chose AI transcription: a short
   * recording (base64) → the words. `{ unavailable, reason }`: the flag, the person's choice or every
   * key said no; null: couldn't be called (offline, signed out, failed) and always in demo mode,
   * which has no server (the phone's own recognition is the demo's voice).
   */
  transcribeAi(req: TranscribeRequest): Promise<TranscribeResponse | null>
  /**
   * Admins: set / test / remove Split Now's transcription key (aiKey with which 'transcribe'). A
   * free-tier key is refused; Test has the chosen model hear a moment of silence. Throws with a
   * readable message; demo mode throws.
   */
  transcribeKey(action: 'set' | 'test' | 'remove', key?: string): Promise<TranscribeTestResult>
  /**
   * "Suggest with AI" in the icon sheet (callable iconsAi): three emoji and up to three drawn icons
   * (cleaned SVG) for a title. Never called for a private group (the app doesn't offer it there).
   * `{ unavailable, reason }`: the flag, the person's switch or every key said no; null: couldn't be
   * called (offline, signed out, failed). Demo mode answers on the phone from the icon catalogue
   * and two built-in drawings (src/lib/icon-ai-demo.ts).
   */
  iconsAi(req: IconRequest): Promise<IconAiResponse | null>
  /**
   * "Draw a picture" in the icon sheet (callable iconPictureAi): one picture from a paid Gemini image
   * model, on the person's own key (or the shared key where the admin allows it). The app shrinks it
   * to a small icon (src/lib/icon-picture.ts) before saving. null: couldn't be called. Demo mode
   * draws its stand-in drawing as the picture.
   */
  iconPictureAi(req: IconRequest): Promise<IconPictureResponse | null>
  /**
   * The automatic icon's fallback (callable iconPickAi): when the app's own rules find no icon for
   * a title, the AI picks one of `choices` (and a category or group type from the ones listed). It
   * never saves anything. null: couldn't be called. Demo mode picks on the phone from the catalogue
   * search (src/lib/icon-ai-demo.ts).
   */
  iconPickAi(req: IconPickRequest): Promise<IconPickResponse | null>
  /**
   * Save / re-test / remove the user's own Gemini key (aiKey callable), or with which 'app' the
   * in-app project key (admins; overrides Secret Manager's). Throws with a readable message.
   */
  aiKey(action: 'set' | 'test' | 'remove', key?: string, which?: 'own' | 'app'): Promise<AiKeyResult>
  /** Models for the user's own key, or the project key (admins). Throws on failure. */
  /** 'gemma' (admins): the Gemma models the project key can use, newest first */
  /** kind 'pictures': the image models that key can draw with, cheapest first (Draw a picture's picker) */
  aiModels(which: 'own' | 'app' | 'gemma', kind?: 'pictures'): Promise<AiModel[]>
  /**
   * Test pictures (callable pictureTest): one billed picture with exactly `model` ('' = the
   * recommended one), no fallback, on the user's own key or (admins) Split Now's. Google's refusals
   * come back as `{ ok: false }`; throws when it couldn't be asked. Demo mode has no keys and throws.
   */
  pictureTest(which: 'own' | 'app', model: string): Promise<PictureTestResult>
  /** Whether the shared key can be used; null if unknown (offline, demo). */
  aiStatus(): Promise<AiStatusResult | null>
  /** users/{uid}/aiState/status (server-written). */
  watchAiState(userId: string, cb: (s: AiState | null) => void): Unsub
  /** config/ai (raw; resolve with resolveAppAi). */
  watchAppAi(cb: (raw: unknown) => void): Unsub
  /** Admins only (rules). */
  saveAppAi(cfg: AppAiConfig): Promise<void>
  /** stats/ai_{day} (admins only). */
  aiUsage(day: string): Promise<Record<string, number> | null>
}

export type { AiUnavailableReason }
/** The server declined to read with AI; `reason` picks the copy (src/lib/ai.ts unavailableText). */
export interface AiUnavailable {
  unavailable: true
  reason?: AiUnavailableReason
}
export type ReceiptAiResult = { receipt: ParsedReceipt | null; unavailable?: undefined } | AiUnavailable
export type StatementAiResult = { statement: AiStatement | null; unavailable?: undefined } | AiUnavailable
export type ChatAiResult = { intent: ChatAiIntent; unavailable?: undefined } | AiUnavailable
export type TextAiResult = { expense: AiTextExpense | null; unavailable?: undefined } | AiUnavailable

export interface AiModel {
  id: string
  label: string /** a cheap model (minimal thinking); the pickers mark the others as costing more */
  lite?: boolean
  /** an image model's price per picture (US$) and how quick it is, when known (shared/icon-ai.ts PICTURE_MODEL_INFO) */
  usd?: number
  speed?: string
}
export interface AiKeyResult {
  hint: string | null
  models: AiModel[]
  source?: AppKeySource | null
}
/** Where the project key comes from: set in the app by an admin, or Secret Manager. */
export type AppKeySource = 'admin' | 'secret'
export type AppAiStatusValue = 'available' | 'off' | 'not_listed' | 'feature_off'
export interface AiStatusResult {
  admin: boolean
  /**
   * Split Now's transcription key: set up or not (with flags.aiTranscribeShared, anyone may choose
   * AI transcription on it). Admins also get its last 4 characters, billing and model. Missing from
   * servers older than 9.1.
   */
  transcribe?: { configured: boolean; hint?: string | null; billing?: string; model?: string }
  app: {
    images: AppAiStatusValue
    sms: AppAiStatusValue
    /** "Draw a picture" on the shared key (when the admin allows it) */
    pictures?: AppAiStatusValue
    /** the image model it draws with; '' = recommended */
    pictureModel?: string
    model: string
    /** what the shared key runs: Gemini, or Google's free Gemma models (people agree first, aiFreeOk) */
    engine?: 'gemini' | 'gemma'
    /** per-user daily allowance on the shared key */
    perDay?: number
    configured?: boolean
    source?: AppKeySource | null
    hint?: string | null
    /** admins: the stored key is sealed (encrypted) */
    sealed?: boolean
    globalPerDay?: number
  }
}
export interface AiState {
  hint?: string
  lastOkAt?: number
  lastError?: { kind: 'bad_key' | 'quota' | 'model' | 'server' | 'billing' | 'blocked' | 'truncated'; at: number }
}

export interface StatementTxn {
  date: string
  name: string
  /** hundredths of the statement currency */
  amount: number
  direction: 'debit' | 'credit'
  kind: 'payment' | 'self_transfer' | 'refund' | 'other'
  note?: string
}
export interface AiStatement {
  currency?: string
  transactions: StatementTxn[]
}

export interface SaveExpenseOpts {
  /** A new expense: there is no earlier copy to fetch from the server first (saves up to 1.5 s). */
  isNew?: boolean
  /**
   * The open item this new expense claims: written in the same batch, so two people claiming at
   * once can't both win (the rules refuse a claim on an item that is already claimed).
   */
  claim?: string
  /** What an error names the expense by when its stored description isn't readable (a private group's token; withVault sets it). */
  description?: string
}

export interface TablePatch {
  merchant?: string
  extras?: TableExtras
  taxSplit?: TaxSplit
  groupId?: string | null
  status?: TableStatus
  expenseId?: string
  closedGroupId?: string
  items?: Record<ItemId, TableItem | null>
  participants?: Record<ParticipantId, TableParticipant | null>
  claims?: Record<ParticipantId, Record<ItemId, number> | null>
  payLinks?: Record<ParticipantId, string | null>
}

export interface CaptureToken {
  token: string
  uid: string
  createdAt: number
  /** scoped to one trip (see docs/AUTO_CAPTURE.md) */
  groupId?: string
  label?: string
  /** set by the capture webhook on every request it receives with this key */
  lastUsedAt?: number
}

export interface CaptureTokenOpts {
  groupId?: string
  label?: string
}

export function placeholdersOf(g: Pick<Group, 'members'>): Record<MemberId, string> {
  return Object.fromEntries(
    Object.entries(g.members)
      // the invite's claim spots: people not joined yet who are still in the group
      .filter(([, m]) => !m.uid && typeof m.removedAt !== 'number')
      .map(([id, m]) => [id, m.name]),
  )
}

export const byDateDesc = <T extends { date: string; createdAt: number }>(a: T, b: T) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt

/** Settings fields whose value differs from the base group. `undefined` in the result means "clear the field". */
/** Never written as group settings, even if a caller passes them: archiving is personal (setArchived), deleting has its own write. */
const PERSONAL_KEYS = new Set(['archived', 'archivedBy', 'deletedAt', 'deletedBy'])

export function changedSettings(base: Group, patch: GroupSettings): GroupSettings {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(patch)) {
    if (PERSONAL_KEYS.has(k)) continue
    const before = (base as unknown as Record<string, unknown>)[k]
    if (JSON.stringify(before) !== JSON.stringify(v)) out[k] = v
  }
  return out as GroupSettings
}

/** Storage path from a Firebase Storage download URL (…/o/<encoded path>?alt=media…). */
export function storagePathFromUrl(url: string | undefined): string | undefined {
  const m = url?.match(/\/o\/([^?]+)/)
  return m ? decodeURIComponent(m[1]) : undefined
}

/** Simple listener set used by both repos for the error channel. */
export function errorChannel() {
  const listeners = new Set<(e: RepoError) => void>()
  // Errors raised before anyone subscribed (e.g. a failed sign-in redirect at startup) are kept.
  let early: RepoError[] = []
  return {
    on(cb: (e: RepoError) => void): Unsub {
      listeners.add(cb)
      // Replayed a tick later, to whoever is still subscribed: StrictMode mounts, unmounts and
      // remounts the App effect synchronously, and the first subscription is gone by then.
      if (early.length)
        setTimeout(() => {
          if (!listeners.has(cb) || !early.length) return
          const q = early
          early = []
          q.forEach(cb)
        }, 0)
      return () => {
        listeners.delete(cb)
      }
    },
    emit(kind: RepoError['kind'], error: unknown, context: string) {
      console.error(`[repo] ${context}`, error)
      const code = (error as { code?: string })?.code
      const message =
        code === 'permission-denied'
          ? `${context}: you don’t have permission (the change was undone)`
          : `${context}: ${(error as Error)?.message ?? String(error)}`
      const e: RepoError = { kind, message, error }
      if (listeners.size) for (const l of listeners) l(e)
      else early.push(e)
    },
  }
}

/** Build a pending capture from a validated draft. Undefined fields are dropped. */
export function draftToCapture(d: CaptureDraft, id: string, now = Date.now()): Capture {
  return compact({
    id,
    amount: d.amount,
    currency: d.currency,
    merchant: d.merchant,
    date: d.date,
    ts: d.ts,
    source: d.source,
    card: d.card,
    raw: d.raw,
    note: d.note,
    suggestedGroup: d.group,
    status: 'pending' as const,
    createdAt: now,
    updatedAt: now,
  })
}

export const compact = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T

export const byCreatedDesc = <T extends { createdAt: number }>(a: T, b: T) => b.createdAt - a.createdAt

/**
 * Why `uid` can't delete group `g` for good (purgeGroup), or null when they can. Only the
 * creator does (the rules enforce it); everyone else gets a readable reason. Moving a group to
 * Recently deleted has its own rule: src/lib/group-delete.ts.
 */
export function groupPurgeBlocker(g: Pick<Group, 'name' | 'createdBy' | 'members' | 'memberUids' | 'deletedAt'>, uid: string, now = Date.now()): string | null {
  if (!g.memberUids.includes(uid)) return `You’re no longer in “${g.name}”.`
  if (g.createdBy !== uid) {
    const by = labelForUid(g.members, g.createdBy, memberIdOfUid(g.members, uid))
    return `Only ${by ?? 'the person who created it'} can delete “${g.name}”.`
  }
  if (typeof g.deletedAt !== 'number') return `Delete “${g.name}” first; it can be deleted for good from Recently deleted.`
  // The first week in Recently deleted is the others' chance to restore it (firestore.rules agrees);
  // a group where nobody else has an account has no one to wait for.
  if (groupPurgeHeld({ deletedAt: g.deletedAt as number, createdBy: g.createdBy, memberUids: g.memberUids }, now))
    return `“${g.name}” can be deleted for good from ${formatDate(purgeOpensAt(g.deletedAt as number), { day: 'numeric', month: 'short' })}.`
  return null
}

/** Context for building activity entries (src/lib/activity.ts) for a write by `actor` in `group`. */
export function activityCtxFor(group: Pick<Group, 'currency' | 'members'> | undefined, actor: { uid: string; name: string }, _item?: object): ActivityCtx {
  return {
    actorUid: actor.uid,
    // Everyone in the group reads the line, so names follow the group's rule (first names,
    // "Rahul S." when two share one) without anyone's point of view.
    actorName: (labelForUid(group?.members, actor.uid) ?? actor.name).slice(0, 80) || 'Someone',
    // amounts are stored in the group currency (a foreign original is formatted from `original`)
    currency: group?.currency ?? defaultCurrency(),
    memberName: (id) => labelOf(group?.members, id, 'Former member'),
  }
}
