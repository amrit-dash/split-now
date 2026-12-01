import { profileCopyTargets } from '@/lib/memberSync'
import { EMPTY_HELP_PROGRESS, parseHelpProgress } from '@/lib/help-progress'
import { OPEN_ITEM_EDIT_FIELDS } from '@/lib/open-items'
import { withProAwarded } from '@/lib/pro'
import { deleteApp, initializeApp, type FirebaseOptions } from 'firebase/app'
import {
  EmailAuthProvider,
  GoogleAuthProvider,
  connectAuthEmulator,
  getAdditionalUserInfo,
  getAuth,
  getRedirectResult,
  onAuthStateChanged,
  inMemoryPersistence,
  initializeAuth,
  isSignInWithEmailLink,
  sendEmailVerification,
  sendSignInLinkToEmail,
  signInWithCredential,
  signInWithEmailLink,
  linkWithCredential,
  linkWithPopup,
  linkWithRedirect,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  signInAnonymously,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  updateProfile,
  type User,
  type UserCredential,
} from 'firebase/auth'
import {
  FieldPath,
  arrayRemove,
  arrayUnion,
  clearIndexedDbPersistence,
  addDoc,
  collection,
  collectionGroup,
  connectFirestoreEmulator,
  deleteField,
  doc,
  getDoc,
  getDocFromCache,
  getDocs,
  getDocsFromCache,
  initializeFirestore,
  limit,
  onSnapshot,
  orderBy,
  persistentLocalCache,
  persistentMultipleTabManager,
  query,
  setDoc,
  terminate,
  updateDoc,
  waitForPendingWrites,
  where,
  or,
  writeBatch,
  type DocumentReference,
  type FirestoreError,
  type Query,
  type QuerySnapshot,
  type WriteBatch,
} from 'firebase/firestore'
import type { VaultRequest } from '@/lib/vault-api'
import type { JoinApprovalRequest } from '@/lib/join-approval'
import type { FirebaseStorage } from 'firebase/storage'
import type {
  ExpensePhoto,
  ActivityEntry,
  Capture,
  ChatMessage,
  Expense,
  ExpenseComment,
  Group,
  Member,
  MemberId,
  MergeRequest,
  OpenItem,
  Settlement,
  UserProfile,
  JoinRequest,
} from '@/types'
import { inviteCode, todayISO, uid } from '@/lib/id'
import { defaultCurrency } from '@/lib/locale'
import { isRemoved } from '@/lib/members'
import { inboxToDraft, newCaptureToken, type InboxDoc } from '@/lib/capture'
import { accountEmailsOf } from '@/lib/account'
import { downscale } from '@/lib/image'
import { TABLE_TTL_MS, type LiveTable } from '@/lib/table'
import { CLAIM_FIELDS, claimStatus, markPaidPatch, sortClaims, type PayLink } from '@/lib/paylinks'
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
import { CAPTURES_SHOWN_DAYS } from '@/lib/capture'
import { EMPTY_INBOX_STATE, parseInboxState } from '@/lib/inbox'
import {
  editAutoApprovedFor,
  expenseEditPatch,
  prepareExpenseSave,
  prepareImportedSettlement,
  prepareOccurrence,
  preparePayOff,
  prepareSettlementSave,
} from '@/lib/trust'
import { emiRestoreRefusal, payOffRefusal } from '@/lib/emi'
import {
  activityCtxFor,
  byCreatedDesc,
  byDateDesc,
  changedSettings,
  compact,
  draftToCapture,
  errorChannel,
  groupPurgeBlocker,
  placeholdersOf,
  storagePathFromUrl,
  memberProfileOf,
  type AuthUser,
  type CaptureToken,
  type EmailLinkResult,
  type InviteInfo,
  type MemberProfile,
  type MergeResult,
  type Repo,
  type SnapMeta,
  type TablePatch,
  type Watch,
} from './repo'
import type { Functions } from 'firebase/functions'
import type { ParsedReceipt } from '@/lib/ocr-parse'
import type { AccountDeletionPlan, SignInCheck } from './repo'
import type { AiKeyResult, AiModel, AiState, AiStatement, AiStatusResult, AiUnavailableReason } from './repo'
import { parseMemory } from '@/lib/merchants'
import type { AiTextExpense } from '@/lib/nl-expense'
import type { QuickAiRequest, QuickAiResponse } from '../../shared/quick-ai'
import type { TranscribeRequest, TranscribeResponse, TranscribeTestResult } from '../../shared/transcribe'
import type { IconAiResponse, IconPickRequest, IconPickResponse, IconPictureResponse, IconRequest, PictureTestResult } from '../../shared/icon-ai'
import { archiveWrite } from '../../shared/archive'
import { personalView } from './personalView'
import { inviteNameFor } from '../../shared/names'
import type { ChatAiIntent } from '../../shared/chat-ai'
import type { NudgeItem, NudgeResult } from '@/lib/nudge'
import { errText } from '@/lib/errors'
import type { FxRatesDoc, FxRefreshResult } from '@/lib/fx'
import { initAppCheck } from '@/lib/appcheck'
import { disablePush } from '@/lib/push'
import { getAppConfig } from '@/lib/flags'

/** sessionStorage: a guest's ID token while they sign in with Google by redirect (installed app), so their things move over after. */
const GUEST_TOKEN = 'splitit-guest-token'
/** localStorage: the email a sign-in link was just sent to (Profile → Add another email), to finish it when the link opens. */
const PENDING_EMAIL = 'splitit-pending-email'
/** localStorage: the email a sign-in link was just sent to, to finish signing in when the link opens. */
const SIGNIN_EMAIL = 'splitit-signin-email'

/** Firestore allows 500 writes per batch; leave headroom. */
const BATCH_LIMIT = 450
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const online = () => typeof navigator === 'undefined' || navigator.onLine !== false
/** `p`, or `fallback` when it hasn't settled within `ms` (the promise keeps running). */
const within = <T>(p: Promise<T>, ms: number, fallback: T) => Promise.race([p, sleep(ms).then(() => fallback)])

const metaOf = (s: { metadata: { fromCache: boolean; hasPendingWrites: boolean } }): SnapMeta => ({
  fromCache: s.metadata.fromCache,
  hasPendingWrites: s.metadata.hasPendingWrites,
})
/** What a watcher reports when its query failed (access lost, deleted): a fallback value. */
const FAILED: SnapMeta = { fromCache: true, hasPendingWrites: false, error: true }
/** How long a captures listener waits for the server before showing the cached (maybe empty) list. */
const CAPTURES_WAIT_MS = 5000
/** How long an edit waits for the server's copy of the document before using the cached one. */
const PREV_WAIT_MS = 1500

/** A Google account photo URL without its size suffix (Google rotates =s96-c style suffixes). */
const photoKey = (url: string | undefined) => url?.replace(/=s\d+(-c)?$/, '')

export function createFirebaseRepo(config: FirebaseOptions, useEmulators: boolean): Repo {
  const app = initializeApp(config)
  initAppCheck(app, useEmulators)
  const auth = getAuth(app)
  const db = initializeFirestore(app, {
    ignoreUndefinedProperties: true,
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
  })
  if (useEmulators) {
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true })
    connectFirestoreEmulator(db, '127.0.0.1', 8080)
  }
  // Storage is loaded the first time a photo is uploaded or deleted; most sessions never need it.
  let storageMod: Promise<{ storage: FirebaseStorage; sdk: typeof import('firebase/storage') }> | undefined
  const lazyStorage = () =>
    (storageMod ??= import('firebase/storage').then((sdk) => {
      const storage = sdk.getStorage(app)
      // Give up on a receipt upload after a minute instead of retrying for 10 minutes.
      storage.maxUploadRetryTime = 60_000
      if (useEmulators) sdk.connectStorageEmulator(storage, '127.0.0.1', 9199)
      return { storage, sdk }
    }))

  const errors = errorChannel()
  let functions: Functions | undefined
  let functionsEmulated = false

  // Surface failures from a Google sign-in redirect (installed iOS PWAs use redirect).
  getRedirectResult(auth)
    .then((r) => {
      // A guest who signed in with Google by redirect (installed app): their things move over now.
      const guestToken = sessionStorage.getItem(GUEST_TOKEN)
      sessionStorage.removeItem(GUEST_TOKEN)
      if (r?.user && !r.user.isAnonymous && guestToken) void adoptGuest(guestToken)
    })
    .catch((e) => errors.emit('read', e, 'Google sign-in failed'))

  const groupRef = (id: string) => doc(db, 'groups', id)
  // `archived` on a Group is personal: derived here for the signed-in person (shared/archive.ts),
  // never written back (changedSettings skips it; setArchived changes `archivedBy`). So is a 1:1's
  // name and `peer`: the other person (shared/names.ts), whatever the group was called.
  const asGroup = (id: string, data: unknown): Group => {
    const g = { ...(data as Group), id }
    return personalView(g, auth.currentUser?.uid)
  }
  const inviteRef = (code: string) => doc(db, 'invites', code)
  const tableRef = (code: string) => doc(db, 'tables', code)
  const payLinkRef = (code: string) => doc(db, 'payLinks', code)
  const commentsCol = (groupId: string, expenseId: string) => collection(db, 'groups', groupId, 'expenses', expenseId, 'comments')
  const captureRef = (userId: string, id: string) => doc(db, 'users', userId, 'captures', id)
  const memberProfileRef = (groupId: string, userId: string) => doc(db, 'groups', groupId, 'profiles', userId)
  const activityCol = (groupId: string) => collection(db, 'groups', groupId, 'activity')
  const expenseRef = (groupId: string, id: string) => doc(db, 'groups', groupId, 'expenses', id)
  const settlementRef = (groupId: string, id: string) => doc(db, 'groups', groupId, 'settlements', id)
  const openItemRef = (groupId: string, id: string) => doc(db, 'groups', groupId, 'openItems', id)
  const chatCol = (groupId: string) => collection(db, 'groups', groupId, 'chat')
  const chatOf = (d: { id: string; data: () => unknown; metadata: { hasPendingWrites: boolean } }): ChatMessage => {
    const m = { ...(d.data() as ChatMessage), id: d.id }
    return d.metadata.hasPendingWrites ? { ...m, pending: true } : m
  }
  // A 1:1's invite is named after the person already in it (shared/names.ts inviteNameFor), not the friend it's for.
  // A private group's invite (readable by anyone with the link) names nothing of it: no name, emoji or people (docs/VAULT.md).
  // One whose new people need its creator's OK lists none of its people either: nobody picks a name there, its creator does.
  const inviteDoc = (g: Group): InviteInfo =>
    g.vault
      ? { groupId: g.id, groupName: inviteNameFor(g), emoji: '🔒', placeholders: {}, vault: true }
      : {
          groupId: g.id,
          groupName: inviteNameFor(g),
          emoji: g.emoji,
          placeholders: g.approveJoins ? {} : placeholdersOf(g),
          ...(g.approveJoins ? { approveJoins: true } : {}),
        }

  /**
   * Commit without waiting for the server. Firestore applies the batch to the local cache
   * synchronously, so listeners update immediately and the UI can move on even offline.
   * Server rejections are reported through onError.
   */
  // Saves the server hasn't confirmed yet (the "Saving…" / offline note and the warning on closing
  // the tab). A commit's promise settles when the server answers, or fails on a refusal.
  let pending = 0
  const pendingSubs = new Set<(n: number) => void>()
  const track = <T>(p: Promise<T>): Promise<T> => {
    pending++
    for (const s of pendingSubs) s(pending)
    const done = () => {
      pending--
      for (const s of pendingSubs) s(pending)
    }
    p.then(done, done)
    return p
  }
  // Changes queued on an earlier visit (closed while offline) are resent on start; count them until they land.
  track(waitForPendingWrites(db)).catch(() => {})
  const fire = (batch: WriteBatch, context: string) => {
    track(batch.commit()).catch((e) => errors.emit('write', e, context))
  }
  const listenError = (context: string, fallback: () => void) => (e: FirestoreError) => {
    fallback()
    // Losing access to a single group (removed / deleted) is shown by the screen, not a toast.
    if (e.code !== 'permission-denied') errors.emit('read', e, context)
  }
  /**
   * A list listener that also reports sync state (includeMetadataChanges), reusing the previous
   * array when only metadata changed so screens don't re-render or recompute for nothing.
   */
  function watchList<T>(q: Query, map: (s: QuerySnapshot) => T[], cb: Watch<T[]>, context: string) {
    let last: T[] | undefined
    return onSnapshot(
      q,
      { includeMetadataChanges: true },
      (s) => {
        if (!last || s.docChanges().length) last = map(s)
        cb(last, metaOf(s))
      },
      listenError(context, () => cb([], FAILED)),
    )
  }
  const deleteFileLater = (path: string | undefined) => {
    if (path && online())
      lazyStorage()
        .then(({ storage, sdk }) => sdk.deleteObject(sdk.ref(storage, path)))
        .catch((e) => console.warn('Receipt cleanup failed', e))
  }
  /** The receipt image an expense owns: only a path under this group's folder may ever be deleted. */
  const receiptOf = (groupId: string, e: Pick<Expense, 'receiptPath' | 'receiptUrl'> | undefined) => {
    const p = e ? (e.receiptPath ?? storagePathFromUrl(e.receiptUrl)) : undefined
    return p?.startsWith(`receipts/${groupId}/`) ? p : undefined
  }
  /** Every image an expense owns (the scanned receipt and the attached photos), the same way. */
  const photosOf = (groupId: string, e: Pick<Expense, 'receiptPath' | 'receiptUrl' | 'photos'> | undefined): string[] => {
    const attached = (Array.isArray(e?.photos) ? e.photos : []).map((p) => p?.path).filter((p): p is string => !!p?.startsWith(`receipts/${groupId}/`))
    const scan = receiptOf(groupId, e)
    return scan ? [scan, ...attached] : attached
  }

  // Whether the signed-in person is an admin (admins/{uid}, which its owner may read: the rules'
  // isAdmin()), asked once per account and session. Decides the Dev badge (src/lib/pro.ts), which
  // the rules accept only from an admin; not known (offline, no cache) counts as no.
  let adminCheck: { uid: string; p: Promise<boolean> } | null = null
  const amAdmin = (userId: string): Promise<boolean> => {
    if (adminCheck?.uid !== userId) {
      const r = doc(db, 'admins', userId)
      adminCheck = {
        uid: userId,
        p: getDoc(r).then(
          (s) => s.exists(),
          () =>
            getDocFromCache(r).then(
              (s) => s.exists(),
              () => false,
            ),
        ),
      }
    }
    return adminCheck.p
  }

  /** The signed-in user's shareable profile, from cache (the auth provider keeps it warm). */
  async function myMemberProfile(): Promise<MemberProfile | null> {
    const u = auth.currentUser
    if (!u) return null
    try {
      const s = await getDocFromCache(doc(db, 'users', u.uid))
      if (s.exists()) {
        return memberProfileOf(s.data() as UserProfile, await amAdmin(u.uid))
      }
    } catch {
      /* not cached */
    }
    return { displayName: u.displayName || u.email?.split('@')[0] || 'You', payment: {} }
  }

  /** The signed-in user's own entries carry their (shareable) profile photo. */
  const withOwnPhoto = (members: Record<MemberId, Member>, mine: MemberProfile | null): Record<MemberId, Member> => {
    const u = auth.currentUser?.uid
    if (!u || !mine?.photoURL) return members
    return Object.fromEntries(Object.entries(members).map(([id, m]) => [id, m.uid === u && !m.photoURL ? { ...m, photoURL: mine.photoURL } : m]))
  }

  /** A document as this device last saw it (screens only act on what they've loaded). */
  async function cached<T>(r: DocumentReference): Promise<T | undefined> {
    try {
      const s = await getDocFromCache(r)
      return s.exists() ? { ...(s.data() as T), id: s.id } : undefined
    } catch {
      return undefined
    }
  }
  const cachedGroup = (id: string) => cached<Group>(groupRef(id))
  /** The server's copy when it answers quickly, else what this device has (an edit's "before"). */
  async function latest<T>(r: DocumentReference): Promise<T | undefined> {
    if (!online()) return cached<T>(r)
    const fromServer = getDoc(r).then(
      (s) => ({ v: s.exists() ? { ...(s.data() as T), id: s.id } : undefined }),
      () => null,
    )
    const got = await within(fromServer, PREV_WAIT_MS, null)
    return got ? got.v : cached<T>(r)
  }

  /** Builds the activity context for the signed-in user in a group (from cache). */
  async function actCtx(groupId: string, item?: object, g?: Group) {
    const group = g ?? (await cachedGroup(groupId))
    const name = (await myMemberProfile())?.displayName ?? 'Someone'
    return activityCtxFor(group, { uid: me(), name }, item)
  }
  /** Adds an activity entry to a batch (create-only; rules check actorUid). */
  const log = (batch: WriteBatch, groupId: string, a: NewActivity | null) => {
    if (a) batch.set(doc(activityCol(groupId)), compact(a))
  }
  const me = () => auth.currentUser?.uid ?? ''

  /** The photo of the user's Google sign-in, if they have one. */
  const googlePhoto = (u: Pick<User, 'photoURL' | 'providerData'>) =>
    u.providerData?.find((p) => p.providerId === 'google.com')?.photoURL ?? (u.providerData?.length ? undefined : u.photoURL) ?? undefined

  async function ensureProfile(u: {
    uid: string
    displayName: string | null
    email: string | null
    photoURL: string | null
    providerData?: User['providerData']
  }) {
    const r = doc(db, 'users', u.uid)
    // Cache first: this runs on every app open, and the profile listener keeps the copy fresh.
    const snap = await getDocFromCache(r)
      .then((c) => (c.exists() ? c : getDoc(r)))
      .catch(() => getDoc(r))
    const google = googlePhoto({ photoURL: u.photoURL, providerData: u.providerData ?? [] })
    // Maintenance refuses non-admin writes: don't fail a new account's profile with an error
    // toast; the next app open after maintenance creates it (this runs on every open).
    if (!snap.exists() && getAppConfig().maintenance) return
    if (!snap.exists()) {
      const batch = writeBatch(db)
      batch.set(r, {
        // currentUser, not u: a sign-up's updateProfile may have set the name while getDoc ran.
        uid: u.uid,
        displayName: (auth.currentUser?.uid === u.uid ? auth.currentUser.displayName : null) || u.displayName || u.email?.split('@')[0] || 'You',
        email: u.email ?? undefined,
        photoURL: google,
        photoSource: google ? 'google' : undefined,
        currency: defaultCurrency(),
        payment: {},
      } satisfies UserProfile)
      fire(batch, 'Creating your profile')
      return
    }
    // Later Google sign-ins refresh the Google photo, unless the user uploaded or removed one.
    const p = snap.data() as UserProfile
    if (google && p.photoSource !== 'upload' && p.photoSource !== 'none' && photoKey(p.photoURL) !== photoKey(google)) {
      await repo.saveProfile({ ...p, photoURL: google, photoSource: 'google' })
    }
  }

  async function uniqueCode(refFor: (code: string) => DocumentReference): Promise<string> {
    // 8 chars from a 31-symbol alphabet makes collisions vanishingly rare; when online we also
    // check (briefly) that the code is free. Offline we skip the check rather than block.
    for (let i = 0; i < 3; i++) {
      const code = inviteCode()
      if (!online()) return code
      try {
        const taken = await Promise.race([getDoc(refFor(code)).then((s) => s.exists()), sleep(1500).then(() => false)])
        if (!taken) return code
      } catch {
        return code
      }
    }
    return inviteCode()
  }

  const authSubs = new Set<(u: AuthUser | null) => void>()
  /** The app's view of a Firebase user (and, for a full account, its profile and waiting invites). */
  function authUserOf(u: User | null): AuthUser | null {
    if (!u) return null
    // Anonymous guests (live table split) get no profile and no access to groups.
    if (u.isAnonymous) return { uid: u.uid, displayName: 'Guest', isAnonymous: true }
    ensureProfile(u).catch(console.error)
    // Groups that added this (verified) email before the account existed are attached now; once
    // a session, in the background (the group simply appears when it lands).
    if (u.emailVerified && u.email && linkedFor !== u.uid) {
      linkedFor = u.uid
      void callable<Record<string, never>, { linked: number }>('linkMyInvites', 20_000)
        .then((fn) => fn({}))
        .catch((e) => console.warn('Linking invites failed', e))
    }
    return {
      uid: u.uid,
      displayName: u.displayName ?? u.email ?? 'You',
      email: u.email ?? undefined,
      emailVerified: u.emailVerified,
      // Signed in with an email link and never asked: the app asks once what people call them.
      needsName: !u.displayName?.trim(),
      photoURL: u.photoURL ?? undefined,
      googlePhotoURL: googlePhoto(u),
      providers: u.providerData.map((p) => p.providerId),
    }
  }
  /** Re-reads the account (verified by a code or a link, or a guest became a full account) and tells onAuth. */
  async function refreshUser() {
    const u = auth.currentUser
    if (!u) return
    await u.reload()
    await u.getIdToken(true)
    const next = authUserOf(auth.currentUser)
    for (const cb of authSubs) cb(next)
  }
  /** A guest's account became a full one in place: tell the app, and give the group spots their locked Pay me links point to. */
  async function afterGuestUpgrade() {
    await refreshUser()
    void callable<Record<string, never>, { linked: number }>('claimGuestLinks', 30_000)
      .then((fn) => fn({}))
      .catch((e) => console.warn('Claiming guest links failed', e))
  }
  /** A guest signed in to an existing account: the guest's things move to it (the token proves it was this phone). */
  async function adoptGuest(guestToken: string) {
    try {
      const fn = await callable<{ guestToken: string }, MergeResult>('adoptGuest', 120_000)
      await fn({ guestToken })
    } catch (e) {
      console.warn('Moving the guest’s things failed', e)
    }
  }

  let linkedFor = ''
  const repo: Repo = {
    mode: 'firebase',
    onError: errors.on,
    watchPendingWrites(cb) {
      pendingSubs.add(cb)
      cb(pending)
      return () => {
        pendingSubs.delete(cb)
      }
    },

    onAuth(cb) {
      authSubs.add(cb)
      const off = onAuthStateChanged(auth, (u) => cb(authUserOf(u)))
      return () => {
        authSubs.delete(cb)
        off()
      }
    },
    async signInWithGoogle() {
      const provider = new GoogleAuthProvider()
      // Always Google's account chooser: otherwise, after signing out, Google signs straight back
      // in to the account this browser used last, and there is no way to pick another one.
      provider.setCustomParameters({ prompt: 'select_account' })
      // Popups are unreliable in installed iOS PWAs; use redirect there (result handled at startup).
      const standalone = window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone
      const guest = auth.currentUser?.isAnonymous ? auth.currentUser : null
      if (!guest) {
        if (standalone) await signInWithRedirect(auth, provider)
        else await signInWithPopup(auth, provider)
        return
      }
      // A guest (live table, Pay me link) keeps everything: the guest account becomes this Google
      // account; if that Google account already exists, the guest's things move to it.
      if (standalone) {
        sessionStorage.setItem(GUEST_TOKEN, await guest.getIdToken())
        await signInWithRedirect(auth, provider)
        return
      }
      try {
        await linkWithPopup(guest, provider)
        await afterGuestUpgrade()
      } catch (e) {
        const cred = GoogleAuthProvider.credentialFromError(e as Parameters<typeof GoogleAuthProvider.credentialFromError>[0])
        // That Google account (or its email) already has a Split Now account: sign in to it instead.
        const code = (e as { code?: string }).code
        if ((code !== 'auth/credential-already-in-use' && code !== 'auth/email-already-in-use') || !cred) throw e
        const guestToken = await guest.getIdToken()
        await signInWithCredential(auth, cred)
        await adoptGuest(guestToken)
      }
    },
    async linkGoogle() {
      const u = auth.currentUser
      if (!u) throw new Error('Not signed in')
      const provider = new GoogleAuthProvider()
      if (u.email) provider.setCustomParameters({ login_hint: u.email })
      const standalone = window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone
      if (standalone) await linkWithRedirect(u, provider)
      else await linkWithPopup(u, provider)
      await u.reload()
    },
    async sendSignInLink(email) {
      // Firebase's passwordless sign-in link (Authentication → Sign-in method → Email/Password →
      // Email link must be on). It lands on /signin, where the Login screen finishes it.
      await sendSignInLinkToEmail(auth, email, { url: `${location.origin}/signin`, handleCodeInApp: true })
      try {
        localStorage.setItem(SIGNIN_EMAIL, email)
      } catch {
        /* storage unavailable: the link page asks for the email */
      }
    },
    async finishSignInLink(href, typed) {
      let email = typed?.trim().toLowerCase()
      try {
        email ||= localStorage.getItem(SIGNIN_EMAIL) ?? undefined
      } catch {
        /* storage unavailable */
      }
      if (!email) return { needEmail: true }
      const guest = auth.currentUser?.isAnonymous ? auth.currentUser : null
      let cred: UserCredential
      if (guest) {
        // A guest keeps what they did: the guest account becomes this one when the address is new;
        // when it already has an account, the guest's things move to it.
        try {
          cred = await linkWithCredential(guest, EmailAuthProvider.credentialWithLink(email, href))
          await afterGuestUpgrade()
        } catch (e) {
          const code = (e as { code?: string }).code
          if (code !== 'auth/credential-already-in-use' && code !== 'auth/email-already-in-use') throw e
          const guestToken = await guest.getIdToken()
          cred = await signInWithEmailLink(auth, email, href)
          await adoptGuest(guestToken)
        }
      } else cred = await signInWithEmailLink(auth, email, href)
      try {
        localStorage.removeItem(SIGNIN_EMAIL)
      } catch {
        /* storage unavailable */
      }
      return { isNew: getAdditionalUserInfo(cred)?.isNewUser === true }
    },
    async setDisplayName(name) {
      const u = auth.currentUser
      if (!u) throw new Error('Not signed in')
      await updateProfile(u, { displayName: name })
      await ensureProfile({ ...u, displayName: name })
      const batch = writeBatch(db)
      batch.set(doc(db, 'users', u.uid), { uid: u.uid, displayName: name }, { merge: true })
      fire(batch, 'Saving your name')
      await refreshUser()
    },
    async deleteNewAccount() {
      await auth.currentUser?.delete()
    },
    async signInAnonymously() {
      await signInAnonymously(auth)
    },
    async sendEmailLink(email) {
      // Firebase's own sign-in link (Authentication → Sign-in method → Email link must be on).
      await sendSignInLinkToEmail(auth, email, { url: `${location.origin}/email-link`, handleCodeInApp: true })
      try {
        localStorage.setItem(PENDING_EMAIL, email)
      } catch {
        /* storage unavailable: the link page asks for the email */
      }
      return {}
    },
    isEmailLink: (href) => isSignInWithEmailLink(auth, href),
    isSignInLink: (href) => isSignInWithEmailLink(auth, href) && ['/signin', '/settings/delete-account'].includes(new URL(href).pathname),
    async finishEmailLink(href, typed) {
      let email = typed?.trim().toLowerCase()
      try {
        email ||= localStorage.getItem(PENDING_EMAIL) ?? undefined
      } catch {
        /* storage unavailable */
      }
      if (!email) return { needEmail: true }
      // The link signs in to that email's account: done in a separate, in-memory Firebase session,
      // so the person stays signed in as themselves here; its ID token is the proof for claimEmail.
      const side = initializeApp(config, `email-link-${Date.now()}`)
      const sideAuth = initializeAuth(side, { persistence: inMemoryPersistence })
      if (useEmulators) connectAuthEmulator(sideAuth, 'http://127.0.0.1:9099', { disableWarnings: true })
      try {
        const cred = await signInWithEmailLink(sideAuth, email, href)
        const token = await cred.user.getIdToken()
        const fn = await callable<{ token: string }, EmailLinkResult>('claimEmail', 120_000)
        const r = (await fn({ token })).data
        try {
          localStorage.removeItem(PENDING_EMAIL)
        } catch {
          /* storage unavailable */
        }
        return r
      } finally {
        await signOut(sideAuth).catch(() => undefined)
        await deleteApp(side).catch(() => undefined)
      }
    },
    async sendVerifyLink() {
      const u = auth.currentUser
      if (!u) throw new Error('Not signed in')
      // Back to the app after the link; the open screen notices on its own (refreshUser on focus).
      await sendEmailVerification(u, { url: location.origin })
    },
    refreshUser,
    async removeEmail(email) {
      const fn = await callable<{ email: string }, { removed: boolean }>('removeEmail', 20_000)
      await fn({ email })
    },
    async mergeAccount() {
      const fn = await callable<Record<string, never>, MergeResult>('mergeAccount', 300_000)
      return (await fn({})).data
    },
    async accountDeletionPlan() {
      if (!online()) throw new Error('You’re offline. Connect to the internet to delete your account.')
      const fn = await callable<Record<string, never>, AccountDeletionPlan>('deleteAccount', 60_000)
      return (await fn({})).data
    },
    async deleteAccount() {
      if (!auth.currentUser) throw new Error('Not signed in')
      if (!online()) throw new Error('You’re offline. Connect to the internet to delete your account.')
      const fn = await callable<{ confirm: true }, { deleted: boolean }>('deleteAccount', 300_000)
      await fn({ confirm: true })
      await repo.signOut()
    },
    async signInCheck(): Promise<SignInCheck> {
      const u = auth.currentUser
      if (!u) throw new Error('Not signed in')
      return {
        signedInAt: Date.parse((await u.getIdTokenResult()).authTime),
        google: u.providerData.some((p) => p.providerId === 'google.com'),
        email: u.email,
      }
    },
    async reauthWithGoogle() {
      const u = auth.currentUser
      if (!u) throw new Error('Not signed in')
      const provider = new GoogleAuthProvider()
      if (u.email) provider.setCustomParameters({ login_hint: u.email })
      await reauthenticateWithPopup(u, provider)
      await u.getIdToken(true)
    },
    async sendReauthLink() {
      const email = auth.currentUser?.email
      if (!email) throw new Error('This account has no email to send a link to')
      // Opened on this phone it signs in again in place; opened in another browser (an installed
      // iPhone app's links open in Safari) it is an ordinary sign-in there, back on this screen.
      await sendSignInLinkToEmail(auth, email, { url: `${location.origin}/settings/delete-account`, handleCodeInApp: true })
      try {
        localStorage.setItem(SIGNIN_EMAIL, email)
      } catch {
        /* storage unavailable: a signed-out browser asks for the email */
      }
    },
    isReauthLink: (href) => isSignInWithEmailLink(auth, href) && new URL(href).pathname === '/settings/delete-account',
    async finishReauthLink(href) {
      const u = auth.currentUser
      if (!u?.email) throw new Error('Not signed in')
      // A link for another account is refused here (auth/user-mismatch), never a switch of account.
      await reauthenticateWithCredential(u, EmailAuthProvider.credentialWithLink(u.email, href))
      await u.getIdToken(true)
    },
    watchAccountEmails(id, cb) {
      return onSnapshot(
        doc(db, 'users', id, 'account', 'emails'),
        (s) => cb(accountEmailsOf(s.data()), metaOf(s)),
        listenError('Loading your emails', () => cb([], FAILED)),
      )
    },
    async signOut() {
      // Give queued writes a moment to reach the server, then wipe this device's cache so the
      // next person on this browser can't read the previous user's data.
      // Unregister this browser from push first (queued delete, flushed just below).
      await Promise.race([disablePush(me()), sleep(2000)])
      // Queued writes live in that cache: wiping it would lose them for good. So the cache is
      // only cleared once the server has acknowledged everything; otherwise it stays (the
      // writes sync when this user signs in here again) and the user is told.
      const synced =
        online() &&
        (await within(
          waitForPendingWrites(db).then(
            () => true,
            () => false,
          ),
          5000,
          false,
        ))
      await signOut(auth)
      if (synced) {
        try {
          await terminate(db)
          await clearIndexedDbPersistence(db)
        } catch (e) {
          console.warn('Could not clear offline cache (another tab may be open)', e)
        }
      } else {
        errors.emit('write', new Error('pending writes'), 'Some changes haven’t synced yet, so this device keeps its offline copy until you sign in again')
        await sleep(2500)
      }
      location.reload()
    },

    watchProfile(id, cb) {
      return onSnapshot(
        doc(db, 'users', id),
        (s) => cb(s.exists() ? (s.data() as UserProfile) : null, metaOf(s)),
        listenError('Loading your profile', () => cb(null, FAILED)),
      )
    },
    async markVoiceTried(uid) {
      // Only the one field, merged: saveProfile would copy the profile into every group for nothing.
      await updateDoc(doc(db, 'users', uid), { voiceTried: Date.now() }).catch((e) => console.warn('voiceTried not saved', e))
    },
    async saveProfile(p, opts) {
      const shared = memberProfileOf(p, await amAdmin(p.uid))
      // An uploaded photo that is being replaced or removed is deleted from Storage.
      let oldUpload: string | undefined
      try {
        const prev = await getDocFromCache(doc(db, 'users', p.uid))
        const old = prev.exists() ? (prev.data() as UserProfile) : undefined
        if (old?.photoSource === 'upload' && old.photoURL && old.photoURL !== p.photoURL) oldUpload = storagePathFromUrl(old.photoURL)
      } catch {
        /* not cached */
      }
      // merge: true would keep a removed photo, so clear the fields explicitly.
      const own = { ...p, photoURL: p.photoURL ?? deleteField(), photoSource: p.photoSource ?? (p.photoURL ? undefined : deleteField()) }
      // The profile is its own write, so it saves whatever the groups say. Then a copy of the shared
      // part goes to each group still in use, one write per group: in one batch with the profile, a
      // group that refused (Recently deleted, or the rules' limit of 20 documents read per batch on
      // someone in many groups) undid the whole save, and the photo change silently didn't happen.
      fire(writeBatch(db).set(doc(db, 'users', p.uid), own, { merge: true }), 'Saving your profile')
      // The server's list when it answers (the cache resolves empty, not failing, for a query
      // this device has never run, e.g. Profile opened before Groups on a fresh install).
      const q = query(collection(db, 'groups'), where('memberUids', 'array-contains', p.uid))
      const live = (s: { docs: Array<{ id: string; data: () => { deletedAt?: unknown; vault?: unknown } }> }) =>
        profileCopyTargets(s.docs.map((d) => ({ id: d.id, data: d.data() })))
      const fromCache = () =>
        getDocsFromCache(q)
          .then(live)
          .catch(() => [] as ReturnType<typeof profileCopyTargets>)
      const targets = online() ? ((await within(getDocs(q).then(live).catch(fromCache), 3000, null)) ?? (await fromCache())) : await fromCache()
      for (const g of targets) {
        // A private group: sealed on this phone with its key, else nothing (it catches up once opened).
        const copy = g.vault ? await (opts?.sealCopy?.(g.id, shared) ?? null) : shared
        if (!copy) continue
        // Background: one group refusing is that group's business, not a failed save.
        track(setDoc(memberProfileRef(g.id, p.uid), copy)).catch((e) => console.warn('Could not share your profile with', g.id, e))
      }
      if (oldUpload?.startsWith(`avatars/${p.uid}/`)) deleteFileLater(oldUpload)
    },
    async uploadAvatar(userId, jpeg) {
      if (!online()) throw new Error('You’re offline. Connect to change your photo.')
      const { storage, sdk } = await lazyStorage()
      const r = sdk.ref(storage, `avatars/${userId}/${uid()}.jpg`)
      await sdk.uploadBytes(r, jpeg, { contentType: 'image/jpeg', cacheControl: 'public, max-age=31536000' })
      return sdk.getDownloadURL(r)
    },
    async getProfile(id) {
      const s = await getDoc(doc(db, 'users', id))
      return s.exists() ? (s.data() as UserProfile) : null
    },
    async shareProfile(groupId, copy) {
      const u = auth.currentUser?.uid
      if (!u) return
      track(setDoc(memberProfileRef(groupId, u), copy)).catch((e) => console.warn('Could not share your profile with', groupId, e))
    },
    async getMemberProfile(groupId, userId) {
      const s = await getDoc(memberProfileRef(groupId, userId))
      return s.exists() ? (s.data() as MemberProfile) : null
    },
    async markPro(userId) {
      // The profile as this device has it (the auth provider keeps it warm), else the server's.
      const p = await getDocFromCache(doc(db, 'users', userId))
        .then((s) => (s.exists() ? (s.data() as UserProfile) : null))
        .catch(() => repo.getProfile(userId).catch(() => null))
      const next = p && withProAwarded(p, Date.now())
      // saveProfile shares it with every group; the member sync (hooks/auth.tsx) marks the entries.
      if (next) await repo.saveProfile(next)
    },
    async setProHidden(userId, hidden) {
      const p = await getDocFromCache(doc(db, 'users', userId))
        .then((s) => (s.exists() ? (s.data() as UserProfile) : null))
        .catch(() => repo.getProfile(userId).catch(() => null))
      if (p && (p.proHidden === true) !== hidden) await repo.saveProfile({ ...p, proHidden: hidden })
    },
    async setDevHidden(userId, hidden) {
      const p = await getDocFromCache(doc(db, 'users', userId))
        .then((s) => (s.exists() ? (s.data() as UserProfile) : null))
        .catch(() => repo.getProfile(userId).catch(() => null))
      if (p && (p.devHidden === true) !== hidden) await repo.saveProfile({ ...p, devHidden: hidden })
    },

    watchGroups(userId, cb) {
      const q = query(collection(db, 'groups'), where('memberUids', 'array-contains', userId))
      let last: Group[] | undefined
      return onSnapshot(
        q,
        { includeMetadataChanges: true },
        (s) => {
          // Deleted groups (Recently deleted) are left out here; watchDeletedGroups lists them.
          if (!last || s.docChanges().length)
            last = s.docs
              .map((d) => asGroup(d.id, d.data()))
              .filter((g) => typeof g.deletedAt !== 'number')
              .sort((a, b) => b.updatedAt - a.updatedAt)
          cb(last, metaOf(s))
        },
        (e) => {
          cb([], FAILED)
          errors.emit('read', e, 'Loading your groups')
        },
      )
    },
    watchDeletedGroups(userId, cb) {
      // memberUids + deletedAt: a composite index (firestore.indexes.json), so only deleted groups are read.
      const q = query(collection(db, 'groups'), where('memberUids', 'array-contains', userId), where('deletedAt', '>', 0), orderBy('deletedAt', 'desc'))
      return onSnapshot(
        q,
        (s) =>
          cb(
            s.docs.map((d) => asGroup(d.id, d.data())),
            metaOf(s),
          ),
        (e) => {
          cb([], FAILED)
          errors.emit('read', e, 'Loading recently deleted groups')
        },
      )
    },
    watchGroup(id, cb) {
      return onSnapshot(
        groupRef(id),
        (s) => cb(s.exists() ? asGroup(s.id, s.data()) : null, metaOf(s)),
        listenError('Loading group', () => cb(null, FAILED)),
      )
    },
    async createGroup(g) {
      const id = uid('g_')
      const now = Date.now()
      // No server check that the code is free: 31^8 codes make a clash practically impossible, the
      // rules refuse one (an invite can't move to another group), and the check cost up to 1.5 s
      // on every New group before anything happened.
      const code = inviteCode()
      // A private group starts with no photo link and no profile copy in the clear: its key comes
      // after this write, and the phone shares both sealed once it has it (docs/VAULT.md).
      const me = g.vault ? null : await myMemberProfile()
      const full: Group = { ...g, members: withOwnPhoto(g.members, me), id, inviteCode: code, createdAt: now, updatedAt: now }
      const batch = writeBatch(db)
      batch.set(groupRef(id), full)
      if (g.type !== 'personal') batch.set(inviteRef(code), inviteDoc(full))
      if (me && auth.currentUser) batch.set(memberProfileRef(id, auth.currentUser.uid), me)
      fire(batch, 'Creating group')
      return id
    },
    async updateGroupSettings(base, patch) {
      const changed = changedSettings(base, patch)
      if (!Object.keys(changed).length) return
      const data: Record<string, unknown> = { updatedAt: Date.now() }
      for (const [k, v] of Object.entries(changed)) data[k] = v === undefined ? deleteField() : v
      const batch = writeBatch(db)
      batch.update(groupRef(base.id), data)
      if (base.type !== 'personal' && 'approveJoins' in changed) {
        // The whole invite, in the same batch as the group: it asks instead of joining exactly while the
        // rules refuse a join (isJoining), old links included, and it lists people only while they may pick one.
        batch.set(inviteRef(base.inviteCode), inviteDoc({ ...base, ...changed } as Group))
      } else if (base.type !== 'personal' && ('name' in changed || 'emoji' in changed)) {
        batch.set(
          inviteRef(base.inviteCode),
          {
            groupId: base.id,
            groupName: inviteNameFor({ ...base, name: changed.name ?? base.name }),
            emoji: base.vault ? '🔒' : (changed.emoji ?? base.emoji),
          },
          { merge: true },
        )
      }
      // Any member may change these, so the change is logged for everyone (a wallet has nobody to tell).
      if (base.type !== 'personal') log(batch, base.id, groupSettingsActivity(base, { ...base, ...changed }, await actCtx(base.id, undefined, base)))
      fire(batch, 'Saving group')
    },
    async refreshInviteName(group) {
      if (group.type !== 'direct' || !group.inviteCode) return
      // 1:1 invites made before Oct 2026 stored the friend's own name: name them after you.
      const batch = writeBatch(db)
      batch.set(inviteRef(group.inviteCode), { groupId: group.id, groupName: inviteNameFor(group) }, { merge: true })
      fire(batch, 'Updating the invite')
    },
    async setArchived(group, on) {
      const me = auth.currentUser?.uid
      if (!me) return
      // Decide from the stored document: `group.archived` is the derived, per-person value, so it
      // can't tell an old group-wide archive from your own (the cache answers offline).
      const snap = await getDoc(groupRef(group.id)).catch(() => null)
      const raw = (snap?.exists() ? snap.data() : { memberUids: group.memberUids, archivedBy: group.archivedBy }) as Pick<
        Group,
        'archived' | 'archivedBy' | 'memberUids'
      >
      const w = archiveWrite(raw, me, on)
      if (!w) return
      // One uid at a time with array union / remove, so two people archiving at once don't
      // overwrite each other; the rules allow touching only your own uid (or, unarchiving a
      // group archived the old way, swapping the flag for everyone else's uids).
      const data =
        'add' in w
          ? { archivedBy: arrayUnion(w.add) }
          : 'remove' in w
            ? { archivedBy: arrayRemove(w.remove) }
            : { archivedBy: w.convert.archivedBy, archived: deleteField() }
      const batch = writeBatch(db)
      batch.update(groupRef(group.id), data)
      fire(batch, on ? 'Archiving group' : 'Restoring group')
    },
    async addMember(group, memberId, member) {
      const batch = writeBatch(db)
      const former = group.members[memberId]
      if (isRemoved(former)) {
        // Back in: their old entry returns as a placeholder (the rules allow dropping only removedAt
        // and uid), so their history joins up; with an account they rejoin through the invite.
        batch.update(groupRef(group.id), {
          [`members.${memberId}.removedAt`]: deleteField(),
          [`members.${memberId}.uid`]: deleteField(),
          memberOpId: memberId,
          updatedAt: Date.now(),
        })
        if (group.type !== 'personal' && !group.approveJoins)
          batch.set(inviteRef(group.inviteCode), { groupId: group.id, placeholders: { [memberId]: former.name } }, { merge: true })
        log(batch, group.id, memberActivity('added', memberId, former.name, await actCtx(group.id, undefined, group)))
        fire(batch, `Adding ${former.name}`)
        return
      }
      batch.update(groupRef(group.id), {
        [`members.${memberId}`]: member,
        ...(member.uid ? { memberUids: arrayUnion(member.uid) } : {}),
        memberOpId: memberId,
        updatedAt: Date.now(),
      })
      if (!member.uid && group.type !== 'personal' && !group.approveJoins) {
        batch.set(inviteRef(group.inviteCode), { groupId: group.id, placeholders: { [memberId]: member.name } }, { merge: true })
      }
      log(batch, group.id, memberActivity('added', memberId, member.name, await actCtx(group.id, undefined, group)))
      fire(batch, `Adding ${member.name}`)
    },
    async updateOwnMember(group, memberId, patch) {
      const m = group.members[memberId]
      if (!m || m.uid !== me()) return
      const batch = writeBatch(db)
      // Not touching updatedAt: a profile change shouldn't reorder everyone's group list.
      batch.update(groupRef(group.id), {
        [`members.${memberId}.name`]: patch.name,
        [`members.${memberId}.photoURL`]: patch.photoURL ?? deleteField(),
        [`members.${memberId}.pro`]: patch.pro === true ? true : deleteField(),
        [`members.${memberId}.dev`]: patch.dev === true ? true : deleteField(),
        memberOpId: memberId,
      })
      // Background sync: a refusal (e.g. rules not deployed yet) is not the user's problem.
      batch.commit().catch((e) => console.warn('Could not update your member entry in', group.id, e))
    },
    async removeMember(group, memberId) {
      const m = group.members[memberId]
      const ctx = await actCtx(group.id, undefined, group)
      const batch = writeBatch(db)
      // Rules check membership as it was before the batch, so leaving can still log.
      if (m) log(batch, group.id, memberActivity('removed', memberId, m.name, ctx, m.uid === me()))
      // A soft remove: the entry stays (marked removedAt) so old expenses keep their name and stay
      // editable; their uid leaves memberUids, which is what takes their access away.
      batch.update(groupRef(group.id), {
        [`members.${memberId}.removedAt`]: Date.now(),
        ...(m?.uid ? { memberUids: arrayRemove(m.uid) } : {}),
        memberOpId: memberId,
        updatedAt: Date.now(),
      })
      // Only placeholders are listed on the invite; a joined member leaving has nothing to remove.
      if (!m?.uid && group.type !== 'personal') {
        batch.set(inviteRef(group.inviteCode), { groupId: group.id, placeholders: { [memberId]: deleteField() } }, { merge: true })
      }
      if (m?.uid) batch.delete(memberProfileRef(group.id, m.uid))
      fire(batch, `Removing ${m?.name ?? 'member'}`)
    },
    async deleteGroup(group) {
      const me = auth.currentUser?.uid
      if (!me) return
      // A plain write (works offline, like other edits): the group goes to Recently deleted for
      // everyone. The rules allow it for the creator, or any member once the creator has left.
      const batch = writeBatch(db)
      batch.update(groupRef(group.id), { deletedAt: Date.now(), deletedBy: me })
      fire(batch, 'Deleting group')
    },
    async restoreGroup(group) {
      const batch = writeBatch(db)
      batch.update(groupRef(group.id), { deletedAt: deleteField(), deletedBy: deleteField() })
      fire(batch, 'Restoring group')
    },
    async purgeGroup(id, opts) {
      // Needs the server: it lists every sub-collection first, and a half-applied offline delete
      // would come back (rolled back) later with no explanation. onGroupDeleted (Cloud Functions)
      // sweeps up anything left behind (activity beyond one batch, a receipt that timed out).
      if (!online()) throw new Error('You’re offline. Connect to the internet to delete a group.')
      // An app admin: the server deletes it (the rules give admins nothing in others' groups).
      if (opts?.asAdmin) {
        try {
          await (await callable<{ groupId: string }, { ok: true }>('adminPurgeGroup', 30_000))({ groupId: id })
          return
        } catch (e) {
          throw new Error(`Couldn’t delete it: ${errText(e)}`)
        }
      }
      const s = await getDoc(groupRef(id))
      if (!s.exists()) return // already gone
      const g = { ...(s.data() as Group), id }
      const blocker = groupPurgeBlocker(g, me())
      if (blocker) throw new Error(blocker)
      const failed = (e: unknown): never => {
        const denied = (e as { code?: string })?.code === 'permission-denied'
        throw new Error(denied ? `Couldn’t delete “${g.name}”: you don’t have permission.` : `Couldn’t delete “${g.name}”: ${errText(e)}`)
      }
      // Waits for the server's answer, so a refusal reaches the caller. On a connection too slow
      // to answer in time it carries on (writes are sent in order) and a late refusal is a toast.
      const ack = (p: Promise<void>) => {
        let waited = false
        p.catch((e) => {
          if (waited) errors.emit('write', e, 'Deleting group')
        })
        return Promise.race([
          p,
          sleep(20_000).then(() => {
            waited = true
          }),
        ])
      }
      const [expenses, settlements, profiles, activity, openItems, chat] = await Promise.all(
        ['expenses', 'settlements', 'profiles', 'activity', 'openItems', 'chat'].map((sub) => getDocs(collection(db, 'groups', id, sub))),
      ).catch(failed)
      const receipts: string[] = []
      for (const d of expenses.docs) {
        const e = d.data() as Expense
        const p = e.receiptPath ?? storagePathFromUrl(e.receiptUrl)
        if (p) receipts.push(p)
        for (const a of Array.isArray(e.photos) ? e.photos : []) if (a?.path) receipts.push(a.path)
      }
      // Comment threads, a few expenses at a time (one at a time took minutes for a big import).
      const commentRefs: DocumentReference[] = []
      const queue = [...expenses.docs]
      await Promise.all(
        Array.from({ length: 16 }, async () => {
          for (let d = queue.shift(); d; d = queue.shift()) {
            ;(await getDocs(commentsCol(id, d.id)).catch(() => null))?.forEach((c) => {
              commentRefs.push(c.ref)
            })
          }
        }),
      )
      const invite = g.type !== 'personal' && g.inviteCode ? await getDoc(inviteRef(g.inviteCode)).catch(() => null) : null
      // Receipts first (storage rules check membership, which ends with the group). Best effort.
      if (receipts.length) {
        await Promise.race([
          lazyStorage().then(({ storage, sdk }) => Promise.allSettled(receipts.map((p) => sdk.deleteObject(sdk.ref(storage, p))))),
          sleep(5000),
        ])
      }
      // Sub-collection docs (comments after their expenses) in ≤450-write batches, all confirmed by
      // the server before the last batch removes the group: they need the membership checks.
      const refs = [...expenses.docs, ...settlements.docs, ...profiles.docs, ...openItems.docs, ...chat.docs].map((d) => d.ref).concat(commentRefs)
      const batches: Promise<void>[] = []
      for (let i = 0; i < refs.length; i += BATCH_LIMIT) {
        const batch = writeBatch(db)
        for (const r of refs.slice(i, i + BATCH_LIMIT)) batch.delete(r)
        batches.push(batch.commit())
      }
      await ack(Promise.all(batches).then(() => undefined)).catch(failed)
      // The activity log is append-only: rules let the creator delete it only in the batch
      // that deletes the group itself. (Entries beyond one batch are left orphaned and unreadable.)
      const last = writeBatch(db)
      for (const d of activity.docs.slice(0, BATCH_LIMIT - 2)) last.delete(d.ref)
      // Only an invite that exists: deleting a missing one is refused, and would fail the batch.
      if (invite?.exists() && invite.data().groupId === id) last.delete(invite.ref)
      last.delete(groupRef(id))
      await ack(last.commit()).catch(failed)
    },

    async getInvite(code) {
      const s = await getDoc(inviteRef(code.toUpperCase()))
      if (!s.exists()) return null
      const d = s.data() as InviteInfo
      return { ...d, placeholders: d.placeholders ?? {} }
    },
    async joinGroup(code, memberId, member) {
      const c = code.toUpperCase()
      const invite = await repo.getInvite(c)
      if (!invite) throw new Error('Invite not found')
      // Tapping an invite link twice: the rules refuse a second join, so don't try one.
      const known = await cachedGroup(invite.groupId)
      if (member.uid && known?.memberUids.includes(member.uid)) return invite.groupId
      // Nobody joins a private group from its invite (the rules refuse it); never send a copy in the clear there anyway.
      const me = invite.vault ? null : await myMemberProfile()
      const batch = writeBatch(db)
      // Non-members cannot read the group, so this is a blind update validated by security rules.
      batch.update(groupRef(invite.groupId), {
        memberUids: arrayUnion(member.uid),
        [`members.${memberId}`]: withOwnPhoto({ [memberId]: member }, me)[memberId],
        joinCode: c,
        joinMemberId: memberId,
        updatedAt: Date.now(),
      })
      batch.set(inviteRef(c), { groupId: invite.groupId, placeholders: { [memberId]: deleteField() } }, { merge: true })
      if (me && member.uid) batch.set(memberProfileRef(invite.groupId, member.uid), me)
      // The local cache can't show a group we can't read yet, so wait for the server — but not forever.
      const commit = batch.commit()
      const result = await Promise.race([commit.then(() => 'ok' as const), sleep(8000).then(() => 'slow' as const)])
      if (result === 'slow') commit.catch((e) => errors.emit('write', e, 'Joining group'))
      return invite.groupId
    },

    watchExpenses(groupId, cb) {
      return watchList(
        collection(db, 'groups', groupId, 'expenses'),
        (s) => s.docs.map((d) => ({ ...(d.data() as Expense), id: d.id, groupId })).sort(byDateDesc),
        cb,
        'Loading expenses',
      )
    },
    async saveExpense(e, opts) {
      const r = expenseRef(e.groupId, e.id)
      // An edit starts from the newest copy we can get, so the activity entry's "before" is right
      // and only what really changed is written (a full set would wipe a flag or approval that
      // landed on the server after this device's copy). A new expense has no copy anywhere: asking
      // the server would only add up to 1.5 s to every Add expense (and to each row of Add all).
      const [prev, group] = await Promise.all([opts?.isNew ? undefined : latest<Expense>(r), cachedGroup(e.groupId)])
      const next = prepareExpenseSave(prev, { ...e, receiptPath: e.receiptPath ?? storagePathFromUrl(e.receiptUrl) }, group, me())
      // An amount change within the group's edit auto-approve keeps everyone's approvals (and says so in the activity).
      const autoApproved = !!prev && !!group && editAutoApprovedFor(prev, next, group)
      const batch = writeBatch(db)
      if (!prev) batch.set(r, next)
      else {
        const patch = expenseEditPatch(prev, next, { keepApprovals: autoApproved })
        // Always name the editor, even when this device's copy already shows them: someone else may
        // have edited since, and the rules refuse an edit that doesn't name the person making it.
        const data: Record<string, unknown> = { ...patch.set, updatedAt: next.updatedAt, updatedBy: me() }
        for (const k of patch.unset) data[k] = deleteField()
        // The rules only let an edit remove approvals (never add or change), which is all this does.
        if (patch.approvals !== undefined) data.approvals = patch.approvals ?? deleteField()
        batch.update(r, data)
      }
      batch.update(groupRef(e.groupId), { updatedAt: Date.now() })
      // Claiming an open item: in the same batch, so a claim someone else got in first fails the whole save.
      if (opts?.claim && !prev) {
        const now = Date.now()
        batch.update(openItemRef(e.groupId, opts.claim), { status: 'claimed', expenseId: e.id, claimedBy: me(), claimedAt: now, updatedAt: now })
      }
      log(
        batch,
        e.groupId,
        expenseSaveActivity(prev, next, await actCtx(e.groupId, next, group), { autoApprovedWithin: autoApproved ? group?.editAutoApprove : undefined }),
      )
      fire(batch, `Saving “${opts?.description ?? e.description}”`)
    },
    async deleteExpense(groupId, id) {
      const r = expenseRef(groupId, id)
      const e = await cached<Expense>(r)
      // Already in the trash: a second delete would make the caller its deleter (who may purge it).
      if (e?.deletedAt) return
      const batch = writeBatch(db)
      batch.update(r, { deletedAt: Date.now(), deletedBy: me() })
      batch.update(groupRef(groupId), { updatedAt: Date.now() })
      if (e) log(batch, groupId, expenseEventActivity('deleted', e, await actCtx(groupId, e)))
      fire(batch, 'Deleting expense')
    },
    async restoreExpense(groupId, id) {
      const r = expenseRef(groupId, id)
      const e = await cached<Expense>(r)
      // An EMI instalment from a plan that changed or was paid off since would make the plan add up wrong.
      if (e?.emi && e.recurringFrom) {
        // The plan as this device has it: the template and every part of it (copies and pay-off).
        const from = e.recurringFrom
        const parts = await getDocsFromCache(query(collection(db, 'groups', groupId, 'expenses'), where('recurringFrom', '==', from)))
          .then((s) => s.docs.map((d) => ({ ...(d.data() as Expense), id: d.id, groupId })))
          .catch(() => [] as Expense[])
        const template = await cached<Expense>(expenseRef(groupId, from))
        const why = emiRestoreRefusal(e, template ? [template, ...parts] : parts)
        if (why) throw new Error(why)
      }
      const batch = writeBatch(db)
      batch.update(r, { deletedAt: deleteField(), deletedBy: deleteField() })
      batch.update(groupRef(groupId), { updatedAt: Date.now() })
      if (e) log(batch, groupId, expenseEventActivity('restored', e, await actCtx(groupId, e)))
      fire(batch, 'Restoring expense')
    },
    async purgeExpense(groupId, id) {
      const r = expenseRef(groupId, id)
      const e = await cached<Expense>(r)
      const files = photosOf(groupId, e)
      // Comments go in the same batch (rules allow deleting others' comments once the parent is gone).
      const comments = await Promise.race([
        getDocsFromCache(commentsCol(groupId, id))
          .then((s) => s.docs.map((d) => d.ref))
          .catch(() => [] as DocumentReference[]),
        sleep(2000).then(() => [] as DocumentReference[]),
      ])
      if (online() && !comments.length) {
        const fromServer = await Promise.race([
          getDocs(commentsCol(groupId, id))
            .then((s) => s.docs.map((d) => d.ref))
            .catch(() => [] as DocumentReference[]),
          sleep(4000).then(() => [] as DocumentReference[]),
        ])
        comments.push(...fromServer)
      }
      const batch = writeBatch(db)
      for (const c of comments.slice(0, BATCH_LIMIT - 3)) batch.delete(c)
      batch.delete(r)
      batch.update(groupRef(groupId), { updatedAt: Date.now() })
      if (e) log(batch, groupId, expenseEventActivity('purged', e, await actCtx(groupId, e)))
      fire(batch, 'Deleting expense')
      // Any overflow (or comments we couldn't list) can still be removed afterwards: the expense is gone.
      for (let i = BATCH_LIMIT - 3; i < comments.length; i += BATCH_LIMIT) {
        const b = writeBatch(db)
        for (const c of comments.slice(i, i + BATCH_LIMIT)) b.delete(c)
        fire(b, 'Deleting comments')
      }
      for (const f of files) deleteFileLater(f)
    },
    async flagExpense(group, e, reason, opts) {
      const memberId = Object.entries(group.members).find(([, m]) => m.uid === me())?.[0]
      if (!memberId) throw new Error('You are not a member of this group')
      const text = reason.trim().slice(0, 500) || 'Something looks wrong'
      const batch = writeBatch(db)
      // Only our own key in the map changes (rules: diff().affectedKeys() == [uid]).
      batch.update(expenseRef(group.id, e.id), new FieldPath('dispute', me()), { byUid: me(), memberId, reason: text, at: Date.now() })
      log(batch, group.id, disputeActivity('disputed', e, await actCtx(group.id, e, group), text))
      fire(batch, `Flagging “${opts?.description ?? e.description}”`)
    },
    async resolveFlag(group, e) {
      const batch = writeBatch(db)
      batch.update(expenseRef(group.id, e.id), new FieldPath('dispute', me()), deleteField())
      log(batch, group.id, disputeActivity('resolved', e, await actCtx(group.id, e, group)))
      fire(batch, 'Resolving flag')
    },
    async approveExpense(group, e, opts) {
      const batch = writeBatch(db)
      batch.update(expenseRef(group.id, e.id), new FieldPath('approvals', me()), true)
      log(batch, group.id, disputeActivity('approved', e, await actCtx(group.id, e, group)))
      fire(batch, `Approving “${opts?.description ?? e.description}”`)
    },
    attachReceipt(groupId, expenseId, file, opts) {
      if (!online()) return false
      const r = doc(db, 'groups', groupId, 'expenses', expenseId)
      const attached = opts?.slot === 'attached'
      ;(async () => {
        const [small, { storage, sdk }] = await Promise.all([downscale(file, 1600, 0.8), lazyStorage()])
        const blob = opts?.seal ? await opts.seal(small) : small
        const path = `receipts/${groupId}/${expenseId}-${attached ? 'a' : 's'}${uid()}.jpg`
        const fileRef = sdk.ref(storage, path)
        await sdk.uploadBytes(fileRef, blob, { contentType: 'image/jpeg' })
        const url = await sdk.getDownloadURL(fileRef)
        const batch = writeBatch(db)
        // Adding a photo later is an edit: it names its editor (the rules check it) and its time.
        if (attached) {
          batch.update(r, { photos: arrayUnion({ url, path, at: Date.now() } satisfies ExpensePhoto), updatedBy: uid(), updatedAt: Date.now() })
          fire(batch, 'Attaching photo')
          return
        }
        // The scanned receipt being replaced, if this expense owns one (never another expense's or the template's).
        const old = receiptOf(groupId, await cached<Expense>(r))
        batch.update(r, { receiptUrl: url, receiptPath: path, updatedBy: uid(), updatedAt: Date.now() })
        fire(batch, 'Attaching receipt')
        if (old && old !== path) deleteFileLater(old)
      })().catch((e) =>
        errors.emit(
          'write',
          e,
          attached ? 'Photo upload failed (the expense was saved without it)' : 'Receipt upload failed (the expense was saved without it)',
        ),
      )
      return true
    },
    async removePhoto(groupId, expenseId, photo) {
      const r = expenseRef(groupId, expenseId)
      const e = await cached<Expense>(r)
      // The stored entry itself (arrayRemove matches whole values), found by its path or URL.
      const stored = (e?.photos ?? []).find((p) => (photo.path ? p.path === photo.path : p.url === photo.url))
      if (!stored) return
      const batch = writeBatch(db)
      batch.update(r, { photos: arrayRemove(stored), updatedBy: uid(), updatedAt: Date.now() })
      fire(batch, 'Removing photo')
      if (stored.path?.startsWith(`receipts/${groupId}/`)) deleteFileLater(stored.path)
    },
    async uploadReceipt(groupId, file) {
      const [blob, { storage, sdk }] = await Promise.all([downscale(file, 1600, 0.8), lazyStorage()])
      const r = sdk.ref(storage, `receipts/${groupId}/${uid()}.jpg`)
      await sdk.uploadBytes(r, blob, { contentType: 'image/jpeg' })
      return sdk.getDownloadURL(r)
    },

    watchSettlements(groupId, cb) {
      return watchList(
        collection(db, 'groups', groupId, 'settlements'),
        (s) => s.docs.map((d) => ({ ...(d.data() as Settlement), id: d.id, groupId })).sort(byDateDesc),
        cb,
        'Loading payments',
      )
    },
    async saveSettlement(input, opts) {
      const r = settlementRef(input.groupId, input.id)
      const [prev, g] = await Promise.all([cached<Settlement>(r), cachedGroup(input.groupId)])
      const g2 = g ?? (await latest<Group>(groupRef(input.groupId)))
      let st = g2 ? prepareSettlementSave(input, g2, me()) : input
      if (opts?.proof) {
        // Before the payment exists, so the server's check finds the screenshot when it runs.
        if (!online()) throw new Error('You’re offline. Connect to attach the screenshot, or record the payment without it.')
        const [small, { storage, sdk }] = await Promise.all([downscale(opts.proof, 1600, 0.85), lazyStorage()])
        const blob = opts.seal ? await opts.seal(small) : small
        const proofPath = `settleproofs/${st.groupId}/${st.id}.jpg`
        await sdk.uploadBytes(sdk.ref(storage, proofPath), blob, { contentType: 'image/jpeg' })
        st = { ...st, proofPath }
      }
      const batch = writeBatch(db)
      batch.set(r, st)
      batch.update(groupRef(st.groupId), { updatedAt: Date.now() })
      if (!prev) log(batch, st.groupId, settlementActivity('created', st, await actCtx(st.groupId)))
      fire(batch, 'Recording payment')
    },
    async confirmPayment(groupId, id) {
      const r = settlementRef(groupId, id)
      const s = await cached<Settlement>(r)
      const batch = writeBatch(db)
      batch.update(r, { ok: { by: me(), at: Date.now(), via: 'payee' }, flag: deleteField() })
      batch.update(groupRef(groupId), { updatedAt: Date.now() })
      if (s) log(batch, groupId, settlementActivity('approved', s, await actCtx(groupId)))
      fire(batch, 'Confirming the payment')
    },
    async flagPayment(groupId, id, reason) {
      const r = settlementRef(groupId, id)
      const s = await cached<Settlement>(r)
      const text = reason?.trim().slice(0, 500)
      const batch = writeBatch(db)
      batch.update(r, { flag: { by: me(), at: Date.now(), ...(text ? { reason: text } : {}) }, ok: deleteField() })
      batch.update(groupRef(groupId), { updatedAt: Date.now() })
      if (s) log(batch, groupId, settlementActivity('flagged', s, await actCtx(groupId), text))
      fire(batch, 'Flagging the payment')
    },
    async photoUrl(_groupId, photo) {
      return photo.url ?? null
    },
    async fileBytes(path) {
      try {
        const { storage, sdk } = await lazyStorage()
        return new Uint8Array(await sdk.getBytes(sdk.ref(storage, path)))
      } catch (e) {
        console.warn('Photo unavailable', e)
        return null
      }
    },
    async settleProofUrl(s) {
      if (!s.proofPath?.startsWith(`settleproofs/${s.groupId}/`)) return null
      try {
        const { storage, sdk } = await lazyStorage()
        return await sdk.getDownloadURL(sdk.ref(storage, s.proofPath))
      } catch (e) {
        console.warn('Payment screenshot unavailable', e)
        return null
      }
    },
    async deleteSettlement(groupId, id) {
      const r = settlementRef(groupId, id)
      const s = await cached<Settlement>(r)
      if (s?.deletedAt) return
      const batch = writeBatch(db)
      batch.update(r, { deletedAt: Date.now(), deletedBy: me() })
      batch.update(groupRef(groupId), { updatedAt: Date.now() })
      if (s) log(batch, groupId, settlementActivity('deleted', s, await actCtx(groupId)))
      fire(batch, 'Deleting payment')
    },
    async restoreSettlement(groupId, id) {
      const r = settlementRef(groupId, id)
      const s = await cached<Settlement>(r)
      const batch = writeBatch(db)
      batch.update(r, { deletedAt: deleteField(), deletedBy: deleteField() })
      batch.update(groupRef(groupId), { updatedAt: Date.now() })
      if (s) log(batch, groupId, settlementActivity('restored', s, await actCtx(groupId)))
      fire(batch, 'Restoring payment')
    },
    async purgeSettlement(groupId, id) {
      const r = settlementRef(groupId, id)
      const s = await cached<Settlement>(r)
      const batch = writeBatch(db)
      batch.delete(r)
      batch.update(groupRef(groupId), { updatedAt: Date.now() })
      if (s) log(batch, groupId, settlementActivity('purged', s, await actCtx(groupId)))
      fire(batch, 'Deleting payment')
      // Its screenshot goes too (best effort; the group's deletion sweeps any left behind).
      if (s?.proofPath?.startsWith(`settleproofs/${groupId}/`))
        lazyStorage()
          .then(({ storage, sdk }) => sdk.deleteObject(sdk.ref(storage, s.proofPath as string)))
          .catch((e) => console.warn('Payment screenshot not deleted', e))
    },

    watchActivity(groupId, cb, max = 50) {
      const entries = (s: QuerySnapshot) => s.docs.map((d) => ({ ...(d.data() as ActivityEntry), id: d.id, groupId }))
      return watchList(query(activityCol(groupId), orderBy('createdAt', 'desc'), limit(max)), entries, cb, 'Loading activity')
    },
    watchHistory(groupId, targetId, cb) {
      // Equality-only query: served by the automatic single-field index.
      const entries = (s: QuerySnapshot) => s.docs.map((d) => ({ ...(d.data() as ActivityEntry), id: d.id, groupId })).sort(byCreatedDesc)
      return watchList(query(activityCol(groupId), where('targetId', '==', targetId)), entries, cb, 'Loading history')
    },

    async saveRecurringOccurrences(template, occurrences, opts) {
      const group = (await cachedGroup(template.groupId)) ?? {}
      const batch = writeBatch(db)
      for (const o of occurrences) batch.set(doc(db, 'groups', o.groupId, 'expenses', o.id), prepareOccurrence(o, group))
      // update (not set) so a concurrent edit to the template isn't clobbered, and so the
      // whole batch fails if the template was deleted meanwhile.
      batch.update(doc(db, 'groups', template.groupId, 'expenses', template.id), { recurrence: template.recurrence ?? deleteField() })
      if (occurrences.length) batch.update(groupRef(template.groupId), { updatedAt: Date.now() })
      fire(batch, `Adding recurring “${opts?.description ?? template.description}”`)
    },

    async payOffEmi(template, occurrences, payoff, opts) {
      const r = expenseRef(template.groupId, template.id)
      const [stored, group] = await Promise.all([latest<Expense>(r), cachedGroup(template.groupId)])
      // Refused before anything is written: the batch is fire-and-forget, so a pay-off the rules
      // turn down (an instalment edited down) would otherwise show as done first.
      const why = payOffRefusal(stored, payoff)
      if (why) throw new Error(why)
      const batch = writeBatch(db)
      for (const o of occurrences) batch.set(expenseRef(o.groupId, o.id), prepareOccurrence(o, group ?? {}))
      const next = preparePayOff(payoff, me())
      batch.set(expenseRef(next.groupId, next.id), next)
      // An edit by whoever taps it (the rules want the editor named); amount, date and plan stay.
      batch.update(r, { recurrence: deleteField(), updatedAt: Date.now(), updatedBy: me() })
      batch.update(groupRef(template.groupId), { updatedAt: Date.now() })
      log(batch, template.groupId, expenseSaveActivity(undefined, next, await actCtx(template.groupId, next, group)))
      // Bringing the group back for the people in the pay-off (localRepo's unarchiveFor) is the
      // onExpenseCreated trigger's job here, as for every new expense: the client never writes it.
      fire(batch, `Paying off “${opts?.description ?? template.description}”`)
    },

    async bulkImport(groupId, expenses, settlements) {
      const group = await cachedGroup(groupId)
      const writes: Array<[DocumentReference, object]> = [
        // New rows: no trust fields; requiresApproval when the group asks for it (as for any create).
        ...expenses.map((e) => [expenseRef(groupId, e.id), prepareOccurrence({ ...e, groupId }, group ?? {})] as [DocumentReference, object]),
        // An import skips the payee's OK only for the group's creator (the rules check the same).
        ...settlements.map((st) => {
          const row = prepareImportedSettlement({ ...st, groupId })
          return [settlementRef(groupId, st.id), group ? prepareSettlementSave(row, group, me()) : row] as [DocumentReference, object]
        }),
      ]
      // One summary activity entry for the whole import, in the first batch.
      const entry = importActivity(
        groupId,
        expenses.length,
        settlements.length,
        expenses[0]?.importedFrom ?? settlements[0]?.importedFrom,
        await actCtx(groupId, undefined, group),
      )
      writes.unshift([doc(activityCol(groupId)), compact(entry)])
      // One slot per batch for the group's updatedAt bump. Batches go out in order, so they
      // follow any createGroup/addMember batch fired just before (rules need the group first).
      const size = BATCH_LIMIT - 1
      for (let i = 0; i < writes.length; i += size) {
        const batch = writeBatch(db)
        for (const [r, data] of writes.slice(i, i + size)) batch.set(r, data)
        batch.update(groupRef(groupId), { updatedAt: Date.now() })
        fire(batch, `Importing (${Math.min(i + size, writes.length)} of ${writes.length})`)
      }
    },

    watchJoinRequests(groupId, cb) {
      return watchList(
        query(collection(db, 'groups', groupId, 'joinRequests'), where('status', '==', 'pending')),
        (s) => s.docs.map((d) => ({ ...(d.data() as JoinRequest), uid: d.id, groupId })).sort((a, b) => a.createdAt - b.createdAt),
        cb,
        'Loading requests to join',
      )
    },
    watchOpenItems(groupId, cb) {
      return watchList(
        collection(db, 'groups', groupId, 'openItems'),
        (s) => s.docs.map((d) => ({ ...(d.data() as OpenItem), id: d.id, groupId })),
        cb,
        'Loading open items',
      )
    },
    async saveOpenItem(item) {
      const { id, ...data } = item
      const r = openItemRef(item.groupId, id)
      const prev = await cached<OpenItem>(r)
      const batch = writeBatch(db)
      if (!prev) batch.set(r, compact(data))
      else {
        // An edit writes only the item's own fields; status, claim and trash have their own writes.
        const patch: Record<string, unknown> = { updatedAt: Date.now() }
        for (const k of OPEN_ITEM_EDIT_FIELDS) {
          if (JSON.stringify(prev[k]) !== JSON.stringify(item[k])) patch[k] = item[k] === undefined ? deleteField() : item[k]
        }
        batch.update(r, patch)
      }
      fire(batch, `Saving “${item.title}”`)
    },
    async deleteOpenItem(groupId, id) {
      const r = openItemRef(groupId, id)
      const prev = await cached<OpenItem>(r)
      if (prev?.deletedAt) return
      const batch = writeBatch(db)
      batch.update(r, { deletedAt: Date.now(), deletedBy: me(), updatedAt: Date.now() })
      fire(batch, 'Deleting open item')
    },
    async restoreOpenItem(groupId, id) {
      const batch = writeBatch(db)
      batch.update(openItemRef(groupId, id), { deletedAt: deleteField(), deletedBy: deleteField(), updatedAt: Date.now() })
      fire(batch, 'Restoring open item')
    },

    watchChat(groupId, cb, max) {
      // Not watchList: a message's own pending flag changes without a document change, so the
      // list is rebuilt on metadata changes as well (at most `max` small documents).
      return onSnapshot(
        query(chatCol(groupId), orderBy('createdAt', 'desc'), limit(max)),
        { includeMetadataChanges: true },
        (s) => cb(s.docs.map(chatOf).reverse(), metaOf(s)),
        listenError('Loading chat', () => cb([], FAILED)),
      )
    },
    async fetchChatBefore(groupId, before, max) {
      const s = await getDocs(query(chatCol(groupId), where('createdAt', '<', before), orderBy('createdAt', 'desc'), limit(max)))
      return s.docs.map(chatOf).reverse()
    },
    async postChat(groupId, m, id) {
      const r = id ? doc(chatCol(groupId), id) : doc(chatCol(groupId))
      const batch = writeBatch(db)
      batch.set(r, compact(m))
      fire(batch, 'Sending message')
      return r.id
    },
    async mergeMembers(group, from, into) {
      const fn = await callable<{ groupId: string; from: string; into: string }, { status: 'done' | 'pending' }>('mergeMembers', 300_000)
      return (await fn({ groupId: group.id, from, into })).data
    },
    async decideMerge(group, requestId, approve) {
      const fn = await callable<{ groupId: string; requestId: string; approve: boolean }, { status: 'done' | 'pending' | 'declined' }>('decideMerge', 300_000)
      return (await fn({ groupId: group.id, requestId, approve })).data
    },
    watchMergeRequests(groupId, cb) {
      return watchList(
        query(collection(db, 'groups', groupId, 'mergeRequests'), orderBy('createdAt', 'desc'), limit(50)),
        (s) => s.docs.map((d) => ({ ...(d.data() as Omit<MergeRequest, 'id' | 'groupId'>), id: d.id, groupId })),
        cb,
        'Loading merges',
      )
    },
    watchMergeApprovals(userId, cb) {
      const q = query(collectionGroup(db, 'mergeRequests'), where('approverUid', '==', userId), where('status', '==', 'pending'))
      return watchList(
        q,
        (s) =>
          s.docs
            .map((d) => ({ ...(d.data() as Omit<MergeRequest, 'id' | 'groupId'>), id: d.id, groupId: d.ref.parent.parent?.id ?? '' }))
            .sort((a, b) => b.createdAt - a.createdAt),
        cb,
        'Loading merges to OK',
      )
    },
    async deleteChat(groupId, id) {
      const batch = writeBatch(db)
      batch.delete(doc(chatCol(groupId), id))
      fire(batch, 'Deleting message')
    },
    async editChat(groupId, id, { text, mentions }) {
      const batch = writeBatch(db)
      batch.update(doc(chatCol(groupId), id), { text, mentions: mentions.length ? mentions : deleteField(), editedAt: Date.now() })
      fire(batch, 'Editing message')
    },

    watchComments(groupId, expenseId, cb) {
      return watchList(
        commentsCol(groupId, expenseId),
        (s) => s.docs.map((d) => ({ ...(d.data() as ExpenseComment), id: d.id })).sort((a, b) => a.createdAt - b.createdAt),
        cb,
        'Loading comments',
      )
    },
    async addComment(groupId, expenseId, c) {
      const batch = writeBatch(db)
      batch.set(doc(commentsCol(groupId, expenseId)), c)
      fire(batch, 'Posting comment')
    },
    async deleteComment(groupId, expenseId, id) {
      const batch = writeBatch(db)
      batch.delete(doc(commentsCol(groupId, expenseId), id))
      fire(batch, 'Deleting comment')
    },

    watchCaptures(userId, cb) {
      let last: Capture[] | undefined
      let held: { list: Capture[]; meta: SnapMeta } | undefined
      let waited = false
      // Captures are written by the server (SMS webhook), so an empty local cache says nothing:
      // keep the screen loading until the server answers, unless the device is offline. But
      // "online" can mean a captive portal or a blocked backend, so after a few seconds the
      // cached list (maybe empty, flagged fromCache) is shown and the listener keeps waiting.
      const timer = setTimeout(() => {
        waited = true
        if (held) cb(held.list, held.meta)
        else if (!last) cb([], { fromCache: true, hasPendingWrites: false })
      }, CAPTURES_WAIT_MS)
      // Waiting ones, and handled ones from the last CAPTURES_SHOWN_DAYS (the daily cleanup removes
      // older handled ones anyway, functions/src/cleanup.ts): the list no longer grows forever.
      const recent = Date.now() - CAPTURES_SHOWN_DAYS * 86_400_000
      const unsub = onSnapshot(
        query(collection(db, 'users', userId, 'captures'), or(where('status', '==', 'pending'), where('updatedAt', '>=', recent))),
        { includeMetadataChanges: true },
        (s) => {
          if (!last || s.docChanges().length) last = s.docs.map((d) => ({ ...(d.data() as Capture), id: d.id })).sort(byCreatedDesc)
          const meta = metaOf(s)
          if (s.empty && meta.fromCache && online() && !waited) {
            held = { list: last, meta }
            return
          }
          held = undefined
          cb(last, meta)
        },
        (e) => {
          cb([], FAILED)
          errors.emit('read', e, 'Loading captured transactions')
        },
      )
      return () => {
        clearTimeout(timer)
        unsub()
      }
    },
    async saveCapture(userId, c) {
      const batch = writeBatch(db)
      batch.set(captureRef(userId, c.id), c)
      fire(batch, 'Saving capture')
    },
    async updateCapture(userId, id, patch) {
      const data = Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, v === undefined ? deleteField() : v]))
      const batch = writeBatch(db)
      batch.update(captureRef(userId, id), { ...data, updatedAt: Date.now() })
      fire(batch, 'Updating capture')
    },
    async deleteCapture(userId, id) {
      const batch = writeBatch(db)
      batch.delete(captureRef(userId, id))
      fire(batch, 'Deleting capture')
    },
    async deleteCaptures(userId, ids) {
      for (let i = 0; i < ids.length; i += BATCH_LIMIT) {
        const batch = writeBatch(db)
        for (const id of ids.slice(i, i + BATCH_LIMIT)) batch.delete(captureRef(userId, id))
        fire(batch, 'Clearing handled payments')
      }
    },

    watchMerchants(userId, cb) {
      return onSnapshot(
        doc(db, 'users', userId, 'settings', 'merchants'),
        (s) => cb(s.exists() ? parseMemory(s.data()) : null, metaOf(s)),
        listenError('Loading your categories', () => cb(null, FAILED)),
      )
    },
    watchInboxState(userId, cb) {
      return onSnapshot(
        doc(db, 'users', userId, 'settings', 'inbox'),
        (s) => cb(parseInboxState(s.data()), metaOf(s)),
        listenError('Loading your inbox', () => cb(EMPTY_INBOX_STATE, FAILED)),
      )
    },
    async saveInboxState(userId, state) {
      const batch = writeBatch(db)
      batch.set(doc(db, 'users', userId, 'settings', 'inbox'), { clearedAt: state.clearedAt, hidden: state.hidden, updatedAt: Date.now() })
      fire(batch, 'Clearing updates')
    },
    watchHelpProgress(userId, cb) {
      return onSnapshot(
        doc(db, 'users', userId, 'settings', 'help'),
        (s) => cb(parseHelpProgress(s.data()), metaOf(s)),
        listenError('Loading your Help progress', () => cb(EMPTY_HELP_PROGRESS, FAILED)),
      )
    },
    async saveHelpProgress(userId, p) {
      const batch = writeBatch(db)
      batch.set(doc(db, 'users', userId, 'settings', 'help'), { done: p.done, updatedAt: Date.now() })
      fire(batch, 'Saving your Help progress')
    },
    async fetchActivityBefore(groupIds, before, max) {
      const pages = await Promise.all(
        groupIds.map((id) =>
          getDocs(query(activityCol(id), where('createdAt', '<', before), orderBy('createdAt', 'desc'), limit(max)))
            .then((s) => s.docs.map((d) => ({ ...(d.data() as ActivityEntry), id: d.id, groupId: id })))
            .catch(() => [] as ActivityEntry[]),
        ),
      )
      return pages
        .flat()
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, max)
    },
    async saveMerchants(userId, memory) {
      // A full replace: entries evicted from the memory must leave the document too.
      const batch = writeBatch(db)
      batch.set(doc(db, 'users', userId, 'settings', 'merchants'), { categories: memory.categories, touched: memory.touched, updatedAt: Date.now() })
      fire(batch, 'Remembering the category')
    },
    watchAppearance(userId, cb) {
      return onSnapshot(
        doc(db, 'users', userId, 'settings', 'appearance'),
        (s) => cb(s.exists() ? s.data() : null, metaOf(s)),
        listenError('Loading your appearance settings', () => cb(null, FAILED)),
      )
    },
    async saveAppearance(userId, data) {
      const batch = writeBatch(db)
      batch.set(doc(db, 'users', userId, 'settings', 'appearance'), data)
      fire(batch, 'Saving your appearance settings')
    },
    nudge(groupId, memberId, amount) {
      return callNudge(amount ? { groupId, memberId, amount } : { groupId, memberId })
    },
    nudgeAcross(items) {
      return callNudge({ items })
    },

    watchCaptureTokens(userId, cb) {
      const q = query(collection(db, 'captureTokens'), where('uid', '==', userId))
      return watchList(q, (s) => s.docs.map((d) => ({ ...(d.data() as CaptureToken), token: d.id })).sort(byCreatedDesc), cb, 'Loading capture tokens')
    },
    async createCaptureToken(userId, opts = {}) {
      const token = newCaptureToken()
      const batch = writeBatch(db)
      batch.set(
        doc(db, 'captureTokens', token),
        compact({ uid: userId, createdAt: Date.now(), groupId: opts.groupId || undefined, label: opts.label?.slice(0, 60) || undefined }),
      )
      fire(batch, 'Creating capture link')
      return token
    },
    async revokeCaptureToken(token) {
      const batch = writeBatch(db)
      batch.delete(doc(db, 'captureTokens', token))
      fire(batch, 'Revoking capture link')
    },
    async submitToInbox(entry, id) {
      // Works signed out: the rules only check that the token exists and belongs to entry.uid.
      // Awaited on purpose — the guest page has no local view of the inbox, so it needs the ack.
      await setDoc(id ? doc(db, 'captureInbox', id) : doc(collection(db, 'captureInbox')), compact(entry))
    },
    async claimInbox(userId) {
      // Needs the server (the inbox is written by other devices); a no-op offline.
      if (!online()) return 0
      const s = await getDocs(query(collection(db, 'captureInbox'), where('uid', '==', userId)))
      let moved = 0
      for (const d of s.docs) {
        const draft = inboxToDraft(d.data() as InboxDoc, todayISO())
        const batch = writeBatch(db)
        // Same id as the inbox doc, so a retry after a partial failure can't duplicate.
        if (draft) {
          batch.set(captureRef(userId, d.id), draftToCapture(draft, d.id))
          moved++
        } else console.warn('Dropping unreadable capture', d.id, d.data())
        batch.delete(d.ref)
        fire(batch, 'Syncing captured transactions')
      }
      return moved
    },
    async createTable(t) {
      const code = await uniqueCode(tableRef)
      const now = Date.now()
      const full: LiveTable = { ...t, code, claims: {}, status: 'open', createdAt: now, expiresAt: now + TABLE_TTL_MS }
      const batch = writeBatch(db)
      batch.set(tableRef(code), compact(full))
      fire(batch, 'Starting the table')
      return code
    },
    watchTable(code, cb) {
      return onSnapshot(
        tableRef(code),
        (s) => cb(s.exists() ? { ...(s.data() as LiveTable), code: s.id, claims: (s.data() as LiveTable).claims ?? {} } : null, metaOf(s)),
        // Closed or expired tables stop being readable for guests: show "not found", no toast.
        listenError('Loading the table', () => cb(null, FAILED)),
      )
    },
    async joinTable(code, pid, p) {
      const batch = writeBatch(db)
      batch.update(tableRef(code), { [`participants.${pid}`]: compact(p) })
      fire(batch, 'Joining the table')
    },
    async setTableClaims(code, pid, claims) {
      const batch = writeBatch(db)
      batch.update(tableRef(code), { [`claims.${pid}`]: claims })
      fire(batch, 'Saving your items')
    },
    async updateTable(code, patch) {
      const batch = writeBatch(db)
      batch.update(tableRef(code), tablePatchFields(patch, deleteField))
      fire(batch, 'Updating the table')
    },
    async deleteTable(code) {
      const batch = writeBatch(db)
      batch.delete(tableRef(code))
      fire(batch, 'Deleting the table')
    },

    async createPayLink(code, link) {
      const batch = writeBatch(db)
      batch.set(payLinkRef(code), { ...compact(link), status: 'open' })
      fire(batch, 'Creating the Pay me link')
    },
    watchPayLink(code, cb) {
      return onSnapshot(
        payLinkRef(code),
        (s) => cb(s.exists() ? { ...(s.data() as Omit<PayLink, 'code'>), code: s.id } : null, metaOf(s)),
        listenError('Loading the Pay me link', () => cb(null, FAILED)),
      )
    },
    async markPayLinkPaid(code, claim, proof) {
      if (!online()) throw new Error('You’re offline. Connect, then tap “I’ve paid” again.')
      const me = auth.currentUser?.uid
      if (!me) throw new Error('Open the link again to continue')
      let proofPath = claim.proofPath
      if (proof) {
        const [blob, { storage, sdk }] = await Promise.all([downscale(proof, 1600, 0.8), lazyStorage()])
        proofPath = `payproofs/${code}/${uid('p')}.jpg`
        await sdk.uploadBytes(sdk.ref(storage, proofPath), blob, { contentType: 'image/jpeg' })
      }
      // Paid straight away, or "claimed" for a table link the host confirms (shared/paylinks.ts).
      const snap = await getDoc(payLinkRef(code))
      if (!snap.exists()) throw new Error('This Pay me link doesn’t exist')
      const status = claimStatus(snap.data() as PayLink, claim)
      // Waits for the server: the payer should only see "Marked paid" once it really is.
      await updateDoc(payLinkRef(code), markPaidPatch(code, { ...claim, proofPath }, me, Date.now(), status))
    },
    watchClaimedPayLinks(userId, cb) {
      // Two equality filters: served by merging the single-field indexes, no composite index needed.
      const q = query(collection(db, 'payLinks'), where('createdBy', '==', userId), where('status', '==', 'claimed'))
      return watchList(q, (s) => sortClaims(s.docs.map((d) => ({ ...(d.data() as Omit<PayLink, 'code'>), code: d.id }))), cb, 'Loading payments to confirm')
    },
    async confirmPayLinkClaim(code) {
      const batch = writeBatch(db)
      batch.update(payLinkRef(code), { status: 'paid' })
      fire(batch, 'Confirming the payment')
    },
    async dismissPayLinkClaim(code) {
      const batch = writeBatch(db)
      batch.update(payLinkRef(code), { status: 'open', ...Object.fromEntries(CLAIM_FIELDS.map((k) => [k, deleteField()])) })
      fire(batch, 'Dismissing the payment')
    },
    async cancelPayLink(code) {
      const batch = writeBatch(db)
      batch.update(payLinkRef(code), { status: 'cancelled', cancelledAt: Date.now() })
      fire(batch, 'Cancelling the Pay me link')
    },
    async payProofUrl(path) {
      try {
        const { storage, sdk } = await lazyStorage()
        return await sdk.getDownloadURL(sdk.ref(storage, path))
      } catch (e) {
        console.warn('Payment screenshot unavailable', e)
        return null
      }
    },

    async getFxRates(date) {
      if (!auth.currentUser) return null
      try {
        const s = await getDoc(doc(db, 'fxRates', date))
        const d = s.data() as FxRatesDoc | undefined
        return d && typeof d.date === 'string' && d.rates && typeof d.fetchedAt === 'number' ? d : null
      } catch (e) {
        console.warn('Shared rates unavailable', e)
        return null
      }
    },
    async refreshFx(date) {
      if (!auth.currentUser || !online()) return null
      try {
        const call = await callable<{ date?: string }, FxRefreshResult>('refreshFx', 15_000)
        return (await call(date ? { date } : {})).data ?? null
      } catch (e) {
        console.warn('refreshFx failed', e)
        return null
      }
    },
    async readReceiptAi(image, mimeType) {
      if (!auth.currentUser || auth.currentUser.isAnonymous || !online()) return null
      try {
        const call = await callable<
          { kind: 'receipt'; image: string; mimeType: string },
          { receipt?: ParsedReceipt | null; unavailable?: true; reason?: AiUnavailableReason }
        >('parseReceiptAi', 125_000)
        const d = (await call({ kind: 'receipt', image, mimeType })).data
        if (!d) return null
        return d.unavailable ? { unavailable: true, reason: d.reason } : { receipt: d.receipt ?? null }
      } catch (e) {
        console.warn('AI receipt reading failed', e)
        return null
      }
    },
    async readStatementAi(images, today) {
      if (!auth.currentUser || auth.currentUser.isAnonymous || !online()) return null
      try {
        const call = await callable<
          { kind: 'statement'; images: typeof images; today: string },
          { statement?: AiStatement | null; unavailable?: true; reason?: AiUnavailableReason }
        >('parseReceiptAi', 180_000)
        const d = (await call({ kind: 'statement', images, today })).data
        if (!d) return null
        return d.unavailable ? { unavailable: true, reason: d.reason } : { statement: d.statement ?? null }
      } catch (e) {
        console.warn('AI statement reading failed', e)
        return null
      }
    },
    async quickAddAi(req) {
      if (!auth.currentUser || auth.currentUser.isAnonymous || !online()) return null
      try {
        const call = await callable<QuickAiRequest, QuickAiResponse>('quickAddAi', 60_000)
        return (await call(req)).data ?? null
      } catch (e) {
        console.warn('Quick add with AI failed', e)
        return null
      }
    },
    async transcribeAi(req) {
      if (!auth.currentUser || auth.currentUser.isAnonymous || !online()) return null
      try {
        const call = await callable<TranscribeRequest, TranscribeResponse>('transcribeAi', 45_000)
        return (await call(req)).data ?? null
      } catch (e) {
        console.warn('AI transcription failed', e)
        return null
      }
    },
    async transcribeKey(action, key) {
      const call = await callable<{ action: string; key?: string; which: 'transcribe' }, TranscribeTestResult>('aiKey', 45_000)
      return (await call(key ? { action, key, which: 'transcribe' } : { action, which: 'transcribe' })).data
    },
    async iconsAi(req) {
      if (!auth.currentUser || auth.currentUser.isAnonymous || !online()) return null
      try {
        const call = await callable<IconRequest, IconAiResponse>('iconsAi', 125_000)
        return (await call(req)).data ?? null
      } catch (e) {
        console.warn('Icons with AI failed', e)
        return null
      }
    },
    async iconPictureAi(req) {
      if (!auth.currentUser || auth.currentUser.isAnonymous || !online()) return null
      try {
        const call = await callable<IconRequest, IconPictureResponse>('iconPictureAi', 95_000)
        return (await call(req)).data ?? null
      } catch (e) {
        console.warn('Draw a picture failed', e)
        return null
      }
    },
    async iconPickAi(req) {
      if (!auth.currentUser || auth.currentUser.isAnonymous || !online()) return null
      try {
        const call = await callable<IconPickRequest, IconPickResponse>('iconPickAi', 60_000)
        return (await call(req)).data ?? null
      } catch (e) {
        console.warn('Automatic icon with AI failed', e)
        return null
      }
    },
    async parseTextAi(text, ctx) {
      if (!auth.currentUser || auth.currentUser.isAnonymous || !online()) return null
      try {
        const call = await callable<
          { kind: 'text'; text: string; members: string[]; currency: string; today: string },
          { expense?: AiTextExpense | null; unavailable?: true; reason?: AiUnavailableReason }
        >('parseReceiptAi', 60_000)
        const d = (await call({ kind: 'text', text, ...ctx })).data
        if (!d) return null
        return d.unavailable ? { unavailable: true, reason: d.reason } : { expense: d.expense ?? null }
      } catch (e) {
        console.warn('AI text reading failed', e)
        return null
      }
    },
    async chatIntentAi(text, ctx) {
      if (!auth.currentUser || auth.currentUser.isAnonymous || !online()) return null
      try {
        const call = await callable<
          { kind: 'chat'; text: string; names: string[]; tools: string[]; currency: string },
          { intent?: ChatAiIntent; unavailable?: true; reason?: AiUnavailableReason }
        >('parseReceiptAi', 45_000)
        const d = (await call({ kind: 'chat', text, ...ctx })).data
        if (!d) return null
        return d.unavailable ? { unavailable: true, reason: d.reason } : d.intent ? { intent: d.intent } : null
      } catch (e) {
        console.warn('AI chat suggestion failed', e)
        return null
      }
    },
    async aiKey(action, key, which = 'own') {
      const call = await callable<{ action: string; key?: string; which: string }, AiKeyResult>('aiKey', 30_000)
      return (await call(key ? { action, key, which } : { action, which })).data
    },
    async aiModels(which, kind) {
      const call = await callable<{ which: string; kind?: string }, { models: AiModel[] }>('aiModels', 30_000)
      return (await call({ which, ...(kind ? { kind } : {}) })).data.models
    },
    async pictureTest(which, model) {
      const call = await callable<{ which: string; model: string }, PictureTestResult>('pictureTest', 95_000)
      return (await call({ which, model })).data
    },
    async aiStatus() {
      try {
        const call = await callable<Record<string, never>, AiStatusResult>('aiStatus', 15_000)
        return (await call({})).data
      } catch (e) {
        console.warn('aiStatus failed', e)
        return null
      }
    },
    watchAiState(userId, cb) {
      return onSnapshot(
        doc(db, 'users', userId, 'aiState', 'status'),
        (s) => cb((s.data() as AiState | undefined) ?? null),
        () => cb(null),
      )
    },
    watchAppAi(cb) {
      return onSnapshot(
        doc(db, 'config', 'ai'),
        (s) => cb(s.data() ?? null),
        () => cb(null),
      )
    },
    async saveAppAi(cfg) {
      await setDoc(doc(db, 'config', 'ai'), { ...cfg, updatedAt: Date.now(), updatedBy: auth.currentUser?.uid ?? '' })
    },
    async aiUsage(day) {
      const s = await getDoc(doc(db, 'stats', `ai_${day}`))
      return (s.data() as Record<string, number> | undefined) ?? null
    },
    reportError(r) {
      // Not through fire(): a refused report must never turn into another error toast (or report).
      if (!auth.currentUser || auth.currentUser.isAnonymous) return
      void addDoc(collection(db, 'appErrors'), r).catch(() => {})
    },
    async vault<T>(req: VaultRequest) {
      if (!online()) throw new Error('You’re offline. Connect to the internet to open a private group.')
      // Refusals keep their details (tries left, locked until): src/lib/vault-api.ts vaultRefusal.
      // Converting a group rewrites every document in it on the server: give it the function's whole time.
      const fn = await callable<VaultRequest, T>('vault', req.op === 'convert' ? 300_000 : 30_000)
      return (await fn(req)).data
    },
    async joinApproval<T>(req: JoinApprovalRequest) {
      if (!online()) throw new Error('You’re offline. Connect to the internet and try again.')
      const fn = await callable<JoinApprovalRequest, T>('joinApproval', 20_000)
      return (await fn(req)).data
    },
  }

  /** linkMyInvites runs once per signed-in account per session. */
  /** Loaded on first use; most sessions never call a function. */
  async function callable<I, O>(name: string, timeout: number) {
    const { connectFunctionsEmulator, getFunctions, httpsCallable } = await import('firebase/functions')
    functions ??= getFunctions(app, 'asia-south1')
    if (useEmulators && !functionsEmulated) {
      connectFunctionsEmulator(functions, '127.0.0.1', 5001)
      functionsEmulated = true
    }
    return httpsCallable<I, O>(functions, name, { timeout })
  }

  /** The `nudge` callable, one group (`{ groupId, memberId, amount? }`) or several (`{ items }`). */
  async function callNudge(data: { groupId: string; memberId: string; amount?: number } | { items: NudgeItem[] }): Promise<NudgeResult> {
    if (!online()) return { sent: false, reason: 'unavailable' }
    try {
      const call = await callable<typeof data, NudgeResult>('nudge', 20_000)
      return (await call(data)).data
    } catch (e) {
      const code = (e as { code?: string }).code ?? ''
      // The callable's own refusals read fine as they are; anything else is a plain failure.
      if (/invalid-argument|permission-denied|not-found|unauthenticated/.test(code)) throw new Error(errText(e))
      console.warn('nudge failed', e)
      return { sent: false, reason: 'unavailable' }
    }
  }
  return repo
}

/** Field-path update for a TablePatch (`null` entries and a null groupId are deleted). */
function tablePatchFields(patch: TablePatch, del: () => unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const k of ['merchant', 'extras', 'taxSplit', 'status', 'expenseId', 'closedGroupId'] as const) if (patch[k] !== undefined) out[k] = patch[k]
  if (patch.groupId !== undefined) out.groupId = patch.groupId ?? del()
  for (const k of ['items', 'participants', 'claims', 'payLinks'] as const) {
    for (const [id, v] of Object.entries(patch[k] ?? {})) out[`${k}.${id}`] = v === null ? del() : k === 'participants' ? compact(v as object) : v
  }
  return out
}
