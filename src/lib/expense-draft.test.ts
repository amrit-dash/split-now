import { beforeEach, describe, expect, it } from 'vitest'
import type { Capture, Expense, Group } from '@/types'
import { descriptionHistory } from './recents'
import { expenseEditPatch } from './trust'
import { rememberMerchant, EMPTY_MEMORY } from './merchants'
import {
  draftIconFields,
  buildRecurrence,
  clearDraft,
  describePayer,
  describeSplit,
  draftKey,
  fromSplitInput,
  draftAutoEmoji,
  draftEmoji,
  hydrateDraft,
  needsAutoPick,
  initialDraft,
  isDirty,
  loadDraft,
  memberLabels,
  nameOf,
  parseDecimal,
  reduce,
  rescaleMinor,
  restoreDraft,
  saveDraft,
  seedSplit,
  selectPaidBy,
  selectSplits,
  setDraftStorage,
  titleCase,
  toExpense,
  toSplitInput,
  validate,
  emiLocked,
  emiSummary,
  emiAddedNow,
  emiReadOnly,
  emiPlanNote,
  splitPreview,
  emiPayersKept,
  emiSeedPayers,
  entryModes,
  emiCurrencyNote,
  emiMonthsPick,
  emiPlanBar,
  repeatSummary,
  REPEAT_LABEL,
  REPEAT_OPTIONS,
  type Draft,
} from './expense-draft'
import { emiUntil } from './emi'

const group: Group = {
  id: 'g1',
  name: 'Goa trip',
  emoji: '🏖️',
  type: 'trip',
  currency: 'INR',
  simplify: true,
  memberUids: ['u_me', 'u_p'],
  members: { me: { name: 'Amrit', uid: 'u_me', color: '#111' }, p: { name: 'Priya', uid: 'u_p', color: '#222' }, r: { name: 'Rahul', color: '#333' } },
  inviteCode: 'ABCD2345',
  createdBy: 'u_me',
  createdAt: 0,
  updatedAt: 0,
}
const order = ['me', 'p', 'r']
const ctx = { group, order, me: 'me', personal: false }
const save = { ...ctx, userUid: 'u_me', now: 1_700_000_000_000, today: '2026-10-08' }
const seed = (extra: Partial<Parameters<typeof initialDraft>[0]> = {}) =>
  initialDraft({ group, order, me: 'me', history: [], last: {}, today: '2026-10-08', ...extra })

const expense = (extra: Partial<Expense> = {}): Expense => ({
  id: 'e1',
  groupId: 'g1',
  description: 'Dinner',
  amount: 120000,
  category: 'food',
  date: '2026-10-01',
  paidBy: { p: 120000 },
  splits: { me: 40000, p: 40000, r: 40000 },
  splitType: 'equal',
  splitInput: { selected: ['me', 'p', 'r'] },
  createdBy: 'u_p',
  createdAt: 100,
  updatedAt: 200,
  ...extra,
})

describe('initialDraft', () => {
  it('starts a blank expense from you, split equally with everyone, dated today', () => {
    const d = seed()
    expect(d).toMatchObject({
      cur: 'INR',
      amount: undefined,
      description: '',
      category: 'other',
      date: '2026-10-08',
      payer: 'me',
      multiPay: false,
      splitType: 'equal',
      repeat: 'never',
      fx: null,
    })
    expect(d.split.selected).toEqual(order)
    expect(d.seededFor).toEqual({ id: 'g1', currency: 'INR' })
  })

  it('repeats what this device used last time in the group', () => {
    const d = seed({ last: { payer: 'p', splitType: 'shares', input: { shares: { me: 2, p: 1 } } }, lastCurrency: 'THB' })
    expect(d.payer).toBe('p')
    expect(d.cur).toBe('THB')
    expect(d.splitType).toBe('shares')
    expect(d.split.shares).toEqual({ me: 2, p: 1 })
  })

  it('seeds an edit from the expense, in its original currency with the locked rate', () => {
    const existing = expense({
      amount: 100000,
      paidBy: { me: 60000, p: 40000 },
      splits: { me: 50000, p: 50000 },
      splitType: 'exact',
      splitInput: { exact: { me: 3000, p: 3000 } },
      original: { currency: 'THB', amount: 6000, rate: 16.6667, rateDate: '2026-10-01', source: 'ecb' },
      notes: 'late',
      recurrence: { freq: 'monthly', nextDate: '2026-11-01', until: '2027-01-01' },
    })
    const d = seed({ existing })
    expect(d.cur).toBe('THB')
    expect(d.amount).toBe(6000)
    expect(d.multiPay).toBe(true)
    expect(d.payers).toEqual({ me: 3600, p: 2400 })
    expect(d.payer).toBe('me')
    expect(d.split.exact).toEqual({ me: 3000, p: 3000 })
    expect(d.fx).toEqual({ rate: 16.6667, date: '2026-10-01', source: 'ecb' })
    expect(d).toMatchObject({
      description: 'Dinner',
      category: 'food',
      catTouched: true,
      picked: true,
      notes: 'late',
      date: '2026-10-01',
      repeat: 'monthly',
      until: '2027-01-01',
    })
  })

  it('"add again" copies the expense but dates it today and does not repeat', () => {
    const d = seed({ again: expense({ recurrence: { freq: 'weekly', nextDate: '2026-10-08' } }) })
    expect(d.date).toBe('2026-10-08')
    expect(d.repeat).toBe('never')
    expect(d.payer).toBe('p')
    expect(d.amount).toBe(120000)
  })

  it('a captured payment is yours to have paid, with its merchant and a guessed category', () => {
    const capture: Capture = {
      id: 'c1',
      amount: 84000,
      currency: 'INR',
      merchant: 'Swiggy',
      date: '2026-10-07',
      source: 'ios-shortcut',
      status: 'pending',
      createdAt: 0,
      updatedAt: 0,
      note: 'lunch',
    }
    const d = seed({ capture, last: { payer: 'p' } })
    expect(d).toMatchObject({ payer: 'me', amount: 84000, description: 'Swiggy', category: 'food', date: '2026-10-07', notes: 'lunch' })
  })

  it('prefers the category this group last used for the same merchant', () => {
    const history = descriptionHistory([expense({ description: 'Swiggy', category: 'groceries' })])
    const capture: Capture = { id: 'c1', amount: 100, merchant: 'swiggy', date: '2026-10-07', source: 'share', status: 'pending', createdAt: 0, updatedAt: 0 }
    expect(seed({ capture, history }).category).toBe('groceries')
  })
})

describe('reduce', () => {
  it('guesses the category while typing until one is chosen by hand', () => {
    let d = reduce(seed(), { type: 'description', value: 'Uber to airport', history: [] })
    expect(d.category).toBe('transport')
    d = reduce(d, { type: 'category', category: 'gifts' })
    d = reduce(d, { type: 'description', value: 'Dinner', history: [] })
    expect(d.category).toBe('gifts')
    expect(d.picked).toBe(false)
  })

  it('switching currency keeps the typed figure in the new currency’s digits', () => {
    let d = reduce(seed(), { type: 'amount', amount: 1250 })
    d = reduce(d, { type: 'multiPay', on: true })
    d = reduce(d, { type: 'splitType', splitType: 'exact', order })
    d = reduce(d, { type: 'currency', cur: 'JPY' })
    expect(d.cur).toBe('JPY')
    expect(d.amount).toBe(13)
    expect(d.payers).toEqual({ me: 13 })
    expect(d.split.exact).toEqual({ me: 4, p: 4, r: 4 })
    d = reduce(d, { type: 'currency', cur: 'USD' })
    expect(d.amount).toBe(1300)
    expect(rescaleMinor(100, 'INR', 'AUD')).toBe(100)
  })

  it('multi-payer starts from the single payer covering the whole amount', () => {
    let d = reduce(seed(), { type: 'amount', amount: 1000 })
    d = reduce(d, { type: 'payer', id: 'p' })
    d = reduce(d, { type: 'multiPay', on: true })
    expect(d.payers).toEqual({ p: 1000 })
    d = reduce(d, { type: 'payerAmount', id: 'me', amount: 400 })
    d = reduce(d, { type: 'payerAmount', id: 'p', amount: undefined })
    expect(d.payers).toEqual({ me: 400 })
    d = reduce(d, { type: 'multiPay', on: false })
    expect(d.multiPay).toBe(false)
    expect(d.payer).toBe('p')
  })

  it('seeds each split type from what is already chosen', () => {
    const base = reduce(seed(), { type: 'amount', amount: 1000 })
    const sel = reduce(base, { type: 'toggleMember', id: 'r' })
    expect(sel.split.selected).toEqual(['me', 'p'])
    expect(reduce(sel, { type: 'splitType', splitType: 'exact', order }).split.exact).toEqual({ me: 500, p: 500 })
    expect(reduce(sel, { type: 'splitType', splitType: 'shares', order }).split.shares).toEqual({ me: 1, p: 1 })
    const pct = reduce(base, { type: 'splitType', splitType: 'percent', order }).split.percent
    expect(pct).toEqual({ me: 33.34, p: 33.33, r: 33.33 })
    const items = reduce(sel, { type: 'splitType', splitType: 'itemized', order }).split.items
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ amount: 1000, members: ['me', 'p'] })
    // Switching back and forth keeps what was typed.
    let d = reduce(base, { type: 'splitType', splitType: 'exact', order })
    d = reduce(d, { type: 'exact', id: 'me', amount: 900 })
    d = reduce(d, { type: 'splitType', splitType: 'equal', order })
    d = reduce(d, { type: 'splitType', splitType: 'exact', order })
    expect(d.split.exact.me).toBe(900)
    expect(seedSplit(fromSplitInput({ selected: [] }, order), 'equal', order, undefined).selected).toEqual(order)
  })

  it('an empty field drops the entry rather than storing 0', () => {
    let d = reduce(seed(), { type: 'percent', id: 'me', value: 12.5 })
    expect(d.split.percent).toEqual({ me: 12.5 })
    d = reduce(d, { type: 'percent', id: 'me', value: undefined })
    expect(d.split.percent).toEqual({})
    d = reduce(d, { type: 'shares', id: 'p', value: 2 })
    d = reduce(d, { type: 'adjust', id: 'p', amount: -500 })
    expect(toSplitInput(d.split, 'shares')).toEqual({ shares: { p: 2 } })
    expect(toSplitInput(d.split, 'adjust')).toEqual({ selected: order, adjust: { p: -500 } })
  })

  it('switching group keeps what was typed and re-seeds payer and split from the new members', () => {
    const other: Group = { ...group, id: 'g2', currency: 'AUD', members: { me: group.members.me, x: { name: 'Xi', color: '#444' } }, memberUids: ['u_me'] }
    let d = reduce(seed({ last: { payer: 'p' } }), { type: 'amount', amount: 1250 })
    d = reduce(d, { type: 'description', value: 'Dinner', history: [] })
    d = reduce(d, { type: 'multiPay', on: true })
    d = reduce(d, { type: 'switchGroup', group: other, order: ['me', 'x'], me: 'me', last: { payer: 'x', splitType: 'equal', input: { selected: ['x'] } } })
    expect(d).toMatchObject({ amount: 1250, description: 'Dinner', cur: 'AUD', payer: 'x', multiPay: false, payers: {}, splitType: 'equal' })
    expect(d.split.selected).toEqual(['x'])
    expect(d.seededFor).toEqual({ id: 'g2', currency: 'AUD' })
    // Same group again: nothing changes.
    expect(reduce(d, { type: 'switchGroup', group: other, order: ['me', 'x'], me: 'me', last: {} })).toBe(d)
  })

  it('a foreign entry currency survives a group switch; the group’s own currency follows the new group', () => {
    const thb = reduce(seed(), { type: 'currency', cur: 'THB' })
    const other: Group = { ...group, id: 'g2', currency: 'AUD' }
    expect(reduce(thb, { type: 'switchGroup', group: other, order, me: 'me', last: {} }).cur).toBe('THB')
    expect(reduce(seed(), { type: 'switchGroup', group: other, order, me: 'me', last: {}, lastCurrency: 'JPY' }).cur).toBe('JPY')
    expect(reduce(seed(), { type: 'switchGroup', group: other, order, me: 'me', last: {} }).cur).toBe('AUD')
  })

  it('a scanned bill fills total, merchant, date and currency from the reader (not the group)', () => {
    const d = reduce(seed(), { type: 'applyReceipt', parsed: { merchant: 'STARBUCKS coffee', total: 145000, date: '2026-10-05', currency: 'THB', items: [] } })
    expect(d).toMatchObject({ cur: 'THB', amount: 145000, description: 'Starbucks Coffee', category: 'food', date: '2026-10-05' })
    // Whole-yen bills: the reader's hundredths become yen.
    const y = reduce(seed(), { type: 'applyReceipt', parsed: { total: 120000, currency: 'JPY', items: [] } })
    expect(y.amount).toBe(1200)
    // An unknown currency code is ignored.
    expect(reduce(seed(), { type: 'applyReceipt', parsed: { total: 100, currency: 'XXX', items: [] } }).cur).toBe('INR')
  })

  it('"assign items myself" turns the scanned lines into an itemised split for everyone', () => {
    const d = reduce(seed(), {
      type: 'assignItems',
      items: [
        { name: 'Beer', amount: 30000 },
        { name: 'Pizza', amount: 45000 },
      ],
      order,
    })
    expect(d.splitType).toBe('itemized')
    expect(d.split.items.map((i) => ({ name: i.name, amount: i.amount, members: i.members }))).toEqual([
      { name: 'Beer', amount: 30000, members: order },
      { name: 'Pizza', amount: 45000, members: order },
    ])
    expect(new Set(d.split.items.map((i) => i.id)).size).toBe(2)
  })

  it('picking a past description repeats its category, payer and split when they still fit', () => {
    const history = descriptionHistory([expense({ paidBy: { p: 120000 }, splitType: 'shares', splitInput: { shares: { me: 2, p: 1, gone: 1 } } })])
    const d = reduce(seed(), { type: 'pickSuggestion', s: history[0], order, personal: false })
    expect(d).toMatchObject({ description: 'Dinner', category: 'food', picked: true, payer: 'p', splitType: 'shares' })
    expect(d.split.shares).toEqual({ me: 2, p: 1 })
    const personal = reduce(seed(), { type: 'pickSuggestion', s: history[0], order, personal: true })
    expect(personal.payer).toBe('me')
    expect(personal.splitType).toBe('equal')
  })
})

describe('selectors and validation', () => {
  it('paid-by follows the mode', () => {
    const d = reduce(seed(), { type: 'amount', amount: 1000 })
    expect(selectPaidBy(d, 'me', false)).toEqual({ me: 1000 })
    expect(selectPaidBy(d, 'me', true)).toEqual({ me: 1000 })
    const m = reduce(reduce(reduce(d, { type: 'multiPay', on: true }), { type: 'payerAmount', id: 'p', amount: 300 }), {
      type: 'payerAmount',
      id: 'me',
      amount: 700,
    })
    expect(selectPaidBy(m, 'me', false)).toEqual({ me: 700, p: 300 })
    expect(selectPaidBy(seed(), 'me', false)).toEqual({})
  })

  it('reports the split error instead of throwing, and nothing without an amount', () => {
    expect(selectSplits(seed(), order, 'me', false)).toEqual({})
    const d = reduce(reduce(seed(), { type: 'amount', amount: 1000 }), { type: 'selected', ids: [] })
    expect(selectSplits(d, order, 'me', false).error).toBe('Select at least one person')
    expect(selectSplits(d, order, 'me', true).splits).toEqual({ me: 1000 })
  })

  it('validate points at each problem field', () => {
    expect(validate(seed(), ctx)).toEqual({ amount: 'Enter an amount', description: 'Add a description' })
    let d = reduce(seed(), { type: 'amount', amount: 1000 })
    d = reduce(d, { type: 'category', category: 'groceries' })
    expect(validate(d, ctx)).toEqual({})
    d = reduce(d, { type: 'multiPay', on: true })
    d = reduce(d, { type: 'payerAmount', id: 'me', amount: 400 })
    expect(validate(d, ctx).payers).toBe('Payers add up to ₹4.00, not ₹10.00')
    d = reduce(d, { type: 'multiPay', on: false })
    d = reduce(d, { type: 'splitType', splitType: 'exact', order })
    d = reduce(d, { type: 'exact', id: 'me', amount: 900 })
    expect(validate(d, ctx).split).toMatch(/add up/)
    d = reduce(d, { type: 'splitType', splitType: 'equal', order })
    d = reduce(d, { type: 'repeat', repeat: 'monthly' })
    d = reduce(d, { type: 'until', until: '2026-01-01' })
    expect(validate(d, ctx).until).toBe('The repeat end date is before the expense date')
    d = reduce(d, { type: 'until', until: '' })
    d = reduce(d, { type: 'currency', cur: 'THB' })
    expect(validate(d, ctx).fx).toBe('Enter the THB → INR exchange rate')
    d = reduce(d, { type: 'fx', fx: { rate: 0.0000001, date: '2026-10-08', source: 'manual' } })
    expect(validate(d, ctx).fx).toBe('That’s less than the smallest INR amount')
  })
})

describe('the expense icon', () => {
  it('a chosen icon is kept on save; choosing none goes back to automatic', () => {
    let d = reduce(seed(), { type: 'amount', amount: 1200 })
    d = reduce(d, { type: 'icon', icon: '🦄' })
    expect(toExpense(d, save).expense.icon).toBe('🦄')
    d = reduce(d, { type: 'icon' })
    expect('icon' in d).toBe(false)
    expect(toExpense(d, save).expense.icon).toBeUndefined()
    // only one emoji counts
    expect('icon' in reduce(d, { type: 'icon', icon: 'pizza' })).toBe(false)
  })
  it('a drawn icon is cleaned, kept on save, dropped by any other pick and in a private group', () => {
    const svg = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" fill="#f59e0b"/></svg>'
    let d = reduce(seed(), { type: 'amount', amount: 1200 })
    d = reduce(d, { type: 'iconSvg', svg })
    expect(d.iconSvg).toContain('xmlns')
    expect(toExpense(d, save).expense.iconSvg).toBe(d.iconSvg)
    expect(toExpense(d, { ...save, group: { ...save.group, vault: true } }).expense.iconSvg).toBeUndefined()
    expect(reduce(d, { type: 'iconSvg', svg: '<svg><script/></svg>' }).iconSvg).toBe(d.iconSvg)
    expect('iconSvg' in reduce(d, { type: 'icon', icon: '🍕' })).toBe(false)
    expect('iconSvg' in reduce(d, { type: 'icon' })).toBe(false)
    expect('iconSvg' in hydrateDraft({ iconSvg: '<svg><text>x</text></svg>' }, seed(), order, 'me')).toBe(false)
  })
  it('a picture replaces a drawn icon and the other way round; never in a private group', () => {
    const svg = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" fill="#f59e0b"/></svg>'
    const pic = 'data:image/webp;base64,AAAA'
    let d = reduce(seed(), { type: 'amount', amount: 1200 })
    d = reduce(d, { type: 'iconSvg', svg })
    d = reduce(d, { type: 'iconImage', image: pic })
    expect(d.iconImage).toBe(pic)
    expect('iconSvg' in d).toBe(false)
    expect(toExpense(d, save).expense.iconImage).toBe(pic)
    expect(toExpense(d, { ...save, group: { ...save.group, vault: true } }).expense.iconImage).toBeUndefined()
    expect(reduce(d, { type: 'iconImage', image: 'https://x.test/a.png' }).iconImage).toBe(pic)
    expect('iconImage' in reduce(d, { type: 'iconSvg', svg })).toBe(false)
    expect('iconImage' in reduce(d, { type: 'icon' })).toBe(false)
    expect('iconImage' in hydrateDraft({ iconImage: 'nope' }, seed(), order, 'me')).toBe(false)
  })
  it('an edit starts from the stored icon, a stored draft loses a bad one', () => {
    expect(seed({ existing: expense({ icon: '🍕' }) }).icon).toBe('🍕')
    expect('icon' in seed({ existing: expense({ icon: 'v1:sealed' }) })).toBe(false)
    const base = seed()
    expect('icon' in hydrateDraft({ icon: 'nope' }, base, order, 'me')).toBe(false)
    expect(hydrateDraft({ icon: '🍕' }, base, order, 'me').icon).toBe('🍕')
  })
  it('the automatic icon’s AI pick: for this description only, saved marked as automatic', () => {
    let d = reduce(seed(), { type: 'amount', amount: 1200 })
    d = reduce(d, { type: 'description', value: 'Toit', history: [] })
    // an answer for a title typed over is ignored
    expect(reduce(d, { type: 'autoPick', title: 'Thal', icon: '🍽️' })).toBe(d)
    d = reduce(d, { type: 'autoPick', title: 'Toit', icon: '🍽️', category: 'food' })
    expect(d.autoIcon).toBe('🍽️')
    expect(d.category).toBe('food')
    expect(needsAutoPick(d)).toBe(false)
    expect(draftEmoji(d)).toBe('🍽️')
    expect(draftAutoEmoji(d)).toBe('🍽️')
    const e = toExpense(d, save).expense
    expect([e.icon, e.iconAuto]).toEqual(['🍽️', true])
    // a chosen icon wins and isn't automatic
    const chosen = toExpense(reduce(d, { type: 'icon', icon: '🦄' }), save).expense
    expect([chosen.icon, chosen.iconAuto]).toEqual(['🦄', undefined])
    // typing drops the pick
    expect('autoIcon' in reduce(d, { type: 'description', value: 'Toit 2', history: [] })).toBe(false)
    // an edit of an automatic pick starts on Automatic
    const again = seed({ existing: expense({ icon: '🍽️', iconAuto: true }) })
    expect([again.icon, again.autoIcon]).toEqual([undefined, '🍽️'])
  })
  it('the icon as stored for Save as open item: chosen, or the AI’s pick marked, and no drawing in a private group', () => {
    const svg = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" fill="#f59e0b"/></svg>'
    expect(draftIconFields({ icon: '🐝', autoIcon: '🇱🇰' }, false)).toEqual({ icon: '🐝' })
    expect(draftIconFields({ autoIcon: '🇱🇰' }, false)).toEqual({ icon: '🇱🇰', iconAuto: true })
    expect(draftIconFields({ icon: 'x', iconSvg: svg, iconImage: 'data:image/webp;base64,AAAA' }, false)).toMatchObject({
      iconImage: 'data:image/webp;base64,AAAA',
    })
    expect(draftIconFields({ iconSvg: svg }, false).iconSvg).toContain('<svg')
    expect(draftIconFields({ icon: '🐝', iconSvg: svg, iconImage: 'data:image/webp;base64,AAAA' }, true)).toEqual({ icon: '🐝' })
  })
  it('a prefill’s icon (a claimed open item’s) is where the form starts, each piece checked again', () => {
    const svg = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" fill="#f59e0b"/></svg>'
    const pic = 'data:image/webp;base64,AAAA'
    const quick = { text: 'Bees', description: 'Bees', currency: 'INR', payer: 'me' }
    const chosen = seed({ quick: { ...quick, icon: '🐝', iconSvg: svg, iconImage: pic } })
    expect([chosen.icon, chosen.autoIcon, chosen.iconImage]).toEqual(['🐝', undefined, pic])
    expect(chosen.iconSvg).toContain('<svg')
    const auto = seed({ quick: { ...quick, icon: '🇱🇰', iconAuto: true } })
    expect([auto.icon, auto.autoIcon]).toEqual([undefined, '🇱🇰'])
    const bad = seed({ quick: { ...quick, icon: 'not an emoji', iconSvg: '<svg><script/></svg>', iconImage: 'https://x.test/a.png' } })
    expect(['icon' in bad, 'iconSvg' in bad, 'iconImage' in bad]).toEqual([false, false, false])
    // saved in a private group, the drawing goes and the emoji stays
    expect(toExpense(reduce(chosen, { type: 'amount', amount: 100 }), { ...save, group: { ...save.group, vault: true } }).expense).toMatchObject({ icon: '🐝' })
  })
  it('the AI’s category only while the category is still the app’s Other', () => {
    let d = reduce(seed(), { type: 'description', value: 'Toit', history: [] })
    d = reduce(d, { type: 'category', category: 'travel' })
    expect(reduce(d, { type: 'autoPick', title: 'Toit', icon: '🍽️', category: 'food' }).category).toBe('travel')
    expect(reduce(d, { type: 'autoPick', title: 'Toit', category: 'nope' as never }).category).toBe('travel')
  })
  it('asks only when nothing is chosen and the app’s own rules find nothing', () => {
    const d = seed()
    expect(needsAutoPick({ ...d, description: '' })).toBe(false)
    expect(needsAutoPick({ ...d, description: 'Pizza', category: 'food' })).toBe(false)
    expect(needsAutoPick({ ...d, description: 'Qwzx', category: 'other' })).toBe(true)
    expect(needsAutoPick({ ...d, description: 'Qwzx', category: 'other', icon: '🦄' })).toBe(false)
    expect(needsAutoPick({ ...d, description: 'Qwzx', category: 'other', iconSvg: '<svg/>' })).toBe(false)
  })
})

describe('toExpense', () => {
  it('builds a plain equal expense and remembers the choice for next time', () => {
    let d = reduce(seed(), { type: 'amount', amount: 1200 })
    d = reduce(d, { type: 'description', value: 'Cab', history: [] })
    const { expense: e, remember } = toExpense(d, save)
    expect(e).toMatchObject({
      groupId: 'g1',
      description: 'Cab',
      amount: 1200,
      category: 'transport',
      date: '2026-10-08',
      paidBy: { me: 1200 },
      splits: { me: 400, p: 400, r: 400 },
      splitType: 'equal',
      splitInput: { selected: order },
      createdBy: 'u_me',
      createdAt: save.now,
      updatedAt: save.now,
    })
    expect(e.id).toMatch(/^e_/)
    expect(e.notes).toBeUndefined()
    expect(e.recurrence).toBeUndefined()
    expect(remember).toEqual({ payer: 'me', splitType: 'equal', input: { selected: order } })
  })

  it('every split type ends up balanced', () => {
    const base = reduce(reduce(seed(), { type: 'amount', amount: 100000 }), { type: 'description', value: 'Dinner', history: [] })
    const cases: Array<[Draft, Record<string, number>]> = [
      [reduce(reduce(base, { type: 'splitType', splitType: 'exact', order }), { type: 'exact', id: 'me', amount: 50000 }), { me: 50000, p: 33333, r: 33333 }],
      [
        reduce(reduce(reduce(base, { type: 'splitType', splitType: 'percent', order }), { type: 'percent', id: 'me', value: 50 }), {
          type: 'percent',
          id: 'p',
          value: 50,
        }),
        { me: 50000, p: 50000 },
      ],
      [reduce(reduce(base, { type: 'splitType', splitType: 'shares', order }), { type: 'shares', id: 'me', value: 2 }), { me: 50000, p: 25000, r: 25000 }],
      [reduce(reduce(base, { type: 'splitType', splitType: 'adjust', order }), { type: 'adjust', id: 'me', amount: 10000 }), { me: 40000, p: 30000, r: 30000 }],
    ]
    // Exact needs every share to add up; fix the last case's numbers.
    cases[0][0] = reduce(reduce(cases[0][0], { type: 'exact', id: 'p', amount: 30000 }), { type: 'exact', id: 'r', amount: 20000 })
    cases[0][1] = { me: 50000, p: 30000, r: 20000 }
    cases[1][0] = reduce(cases[1][0], { type: 'percent', id: 'r', value: undefined })
    for (const [d, splits] of cases) {
      expect(validate(d, ctx)).toEqual({})
      const { expense: e } = toExpense(d, save)
      expect(e.splits).toEqual(splits)
      expect(Object.values(e.splits).reduce((a, b) => a + b, 0)).toBe(100000)
      expect(e.splitType).toBe(d.splitType)
    }
    const items = reduce(
      reduce(base, {
        type: 'assignItems',
        items: [
          { name: 'Beer', amount: 60000 },
          { name: 'Pizza', amount: 30000 },
        ],
        order,
      }),
      { type: 'items', items: [] },
    )
    const withItems = reduce(items, {
      type: 'assignItems',
      items: [
        { name: 'Beer', amount: 60000 },
        { name: 'Pizza', amount: 30000 },
      ],
      order,
    })
    const only = { ...withItems, split: { ...withItems.split, items: withItems.split.items.map((it, i) => (i === 0 ? { ...it, members: ['me'] } : it)) } }
    const { expense: e } = toExpense(only, save)
    // Beer 600 to me, pizza 300 split three ways, ₹100 tax shared in proportion.
    expect(e.splits).toEqual({ me: 77778, p: 11111, r: 11111 })
    expect(e.splitInput.items?.[0]).toEqual({ name: 'Beer', amount: 60000, members: ['me'] })
    expect(e.splitInput.items?.[0]).not.toHaveProperty('id')
  })

  it('converts a foreign-currency draft once and keeps the typed amount in `original`', () => {
    let d = reduce(seed(), { type: 'currency', cur: 'THB' })
    d = reduce(d, { type: 'amount', amount: 100000 })
    d = reduce(d, { type: 'description', value: 'Pad thai', history: [] })
    d = reduce(d, { type: 'fx', fx: { rate: 2.5, date: '2026-10-07', source: 'ecb' } })
    const { expense: e } = toExpense(d, save)
    expect(e.amount).toBe(250000)
    expect(e.paidBy).toEqual({ me: 250000 })
    expect(Object.values(e.splits).reduce((a, b) => a + b, 0)).toBe(250000)
    expect(e.original).toEqual({ currency: 'THB', amount: 100000, rate: 2.5, rateDate: '2026-10-07', source: 'ecb' })
    expect(() => toExpense(reduce(d, { type: 'fx', fx: null }), save)).toThrow(/exchange rate/)
  })

  it('edit mode keeps identity, receipt, import origin and the schedule', () => {
    const existing = expense({
      receiptUrl: 'https://x/r.jpg',
      receiptPath: 'receipts/g1/e1.jpg',
      importedFrom: 'splitwise',
      recurrence: { freq: 'monthly', nextDate: '2026-11-01' },
    })
    const d = reduce(seed({ existing }), { type: 'notes', notes: ' fixed ' })
    const { expense: e } = toExpense(d, { ...save, existing })
    expect(e).toMatchObject({
      id: 'e1',
      createdBy: 'u_p',
      createdAt: 100,
      updatedAt: save.now,
      notes: 'fixed',
      receiptUrl: 'https://x/r.jpg',
      receiptPath: 'receipts/g1/e1.jpg',
      importedFrom: 'splitwise',
    })
    expect(e.recurrence).toEqual({ freq: 'monthly', nextDate: '2026-11-01', until: undefined })
  })

  it('an occurrence of a repeating expense never becomes a template itself', () => {
    const existing = expense({ recurringFrom: 't1' })
    const d = reduce(seed({ existing }), { type: 'repeat', repeat: 'weekly' })
    const { expense: e } = toExpense(d, { ...save, existing })
    expect(e.recurrence).toBeUndefined()
    expect(e.recurringFrom).toBe('t1')
  })

  it('personal wallets always charge you alone', () => {
    const personal: Group = { ...group, type: 'personal', members: { me: group.members.me } }
    const d = reduce(reduce(seed({ group: personal, order: ['me'] }), { type: 'amount', amount: 500 }), { type: 'description', value: 'Coffee', history: [] })
    const { expense: e } = toExpense(d, { ...save, group: personal, order: ['me'], personal: true })
    expect(e).toMatchObject({ paidBy: { me: 500 }, splits: { me: 500 }, splitType: 'equal', splitInput: { selected: ['me'] } })
  })
})

describe('buildRecurrence', () => {
  it('a new template starts right after its date', () => {
    expect(buildRecurrence('monthly', '2026-01-31', '', undefined, '2026-10-08')).toEqual({ freq: 'monthly', nextDate: '2026-02-28', until: undefined })
    expect(buildRecurrence('never', '2026-01-31', '')).toBeUndefined()
  })
  it('an unchanged schedule keeps its nextDate; a changed one resumes after today', () => {
    const existing = expense({ date: '2026-01-31', recurrence: { freq: 'monthly', nextDate: '2026-11-30' } })
    expect(buildRecurrence('monthly', '2026-01-31', '2027-01-01', existing, '2026-10-08')).toEqual({
      freq: 'monthly',
      nextDate: '2026-11-30',
      until: '2027-01-01',
    })
    expect(buildRecurrence('weekly', '2026-01-31', '', existing, '2026-10-08')).toEqual({ freq: 'weekly', nextDate: '2026-10-10', until: undefined })
  })
})

describe('summaries', () => {
  it('says who paid', () => {
    let d = seed()
    expect(describePayer(d, group, 'me', false)).toBe('You paid')
    expect(describePayer(reduce(d, { type: 'payer', id: 'p' }), group, 'me', false)).toBe('Priya paid')
    d = reduce(reduce(d, { type: 'amount', amount: 1000 }), { type: 'multiPay', on: true })
    expect(describePayer(d, group, 'me', false)).toBe('You paid')
    d = reduce(d, { type: 'payerAmount', id: 'p', amount: 1 })
    expect(describePayer(d, group, 'me', false)).toBe('You and Priya paid')
    d = reduce(d, { type: 'payerAmount', id: 'r', amount: 1 })
    expect(describePayer(d, group, 'me', false)).toBe('You, Priya and Rahul paid')
    expect(describePayer(reduce(d, { type: 'payerAmount', id: 'p', amount: undefined }), group, 'me', false)).toBe('You and Rahul paid')
    expect(describePayer(reduce(seed(), { type: 'multiPay', on: true }), group, 'me', false)).toBe('Nobody yet')
  })
  it('describes the split', () => {
    const d = seed()
    expect(describeSplit(d, order, group, 'me')).toBe('Split equally · 3 people')
    expect(describeSplit(reduce(d, { type: 'selected', ids: ['p'] }), order, group, 'me')).toBe('Only Priya')
    expect(describeSplit(reduce(d, { type: 'selected', ids: ['p', 'me'] }), order, group, 'me')).toBe('Split equally · 2 of 3')
    expect(describeSplit(reduce(d, { type: 'splitType', splitType: 'percent', order }), order, group, 'me')).toBe('By percentage')
    expect(describeSplit(reduce(d, { type: 'assignItems', items: [{ name: 'a', amount: 1 }], order }), order, group, 'me')).toBe('Split by items · 1 item')
  })
})

describe('member labels', () => {
  const members = {
    me: { name: 'Amrit Singh', color: '#111' },
    a: { name: 'Rahul Sharma', color: '#222' },
    b: { name: 'Rahul Kumar', color: '#333' },
    c: { name: 'Priya Nair', color: '#444' },
  }
  it('uses first names in a shared group, with an initial when two share one', () => {
    expect(memberLabels({ type: 'trip', members }, 'me')).toEqual({ me: 'You', a: 'Rahul S.', b: 'Rahul K.', c: 'Priya' })
    expect(nameOf({ type: 'home', members }, 'me', 'c')).toBe('Priya')
    expect(nameOf({ type: 'home', members }, 'me', 'gone')).toBe('Former member')
  })
  it('first names in a 1:1 too (owner decision, Oct 2026)', () => {
    expect(memberLabels({ type: 'direct', members: { me: members.me, c: members.c } }, 'me')).toEqual({ me: 'You', c: 'Priya' })
    expect(nameOf({ type: 'personal', members: { me: members.me } }, 'me', 'me')).toBe('You')
  })
  it('follows a change of viewer on the same members map', () => {
    expect(memberLabels({ type: 'trip', members }, 'me').me).toBe('You')
    expect(memberLabels({ type: 'trip', members }, 'c')).toMatchObject({ me: 'Amrit', c: 'You' })
  })
})

describe('drafts on this device', () => {
  const mem = () => {
    const m = new Map<string, string>()
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }
  }
  beforeEach(() => setDraftStorage(mem()))

  it('keys one draft per route', () => {
    expect(draftKey()).toBe('splitit-expense-draft:new')
    expect(draftKey('e1')).toBe('splitit-expense-draft:edit:e1')
  })

  it('only user changes count as dirty', () => {
    const a = seed()
    expect(isDirty(a, a)).toBe(false)
    expect(isDirty(a, { ...a, picked: true, catTouched: true, seededFor: { id: 'x', currency: 'INR' } })).toBe(false)
    expect(isDirty(a, reduce(a, { type: 'amount', amount: 1 }))).toBe(true)
    expect(isDirty(a, reduce(a, { type: 'category', category: 'food' }))).toBe(true)
  })

  it('stores, loads and clears a draft, ignoring junk', () => {
    const d = reduce(seed(), { type: 'amount', amount: 1 })
    saveDraft(draftKey(), { groupId: 'g1', draft: d, capture: 'c1' }, 5)
    expect(loadDraft(draftKey())).toEqual({ v: 1, at: 5, groupId: 'g1', capture: 'c1', draft: d })
    clearDraft(draftKey())
    expect(loadDraft(draftKey())).toBeNull()
    saveDraft(draftKey(), { groupId: 'g1', draft: d, receipt: 'splitit-expense-draft:new#r1' }, 6)
    expect(loadDraft(draftKey())?.receipt).toBe('splitit-expense-draft:new#r1')
    setDraftStorage({ getItem: () => JSON.stringify({ v: 1, at: 1, groupId: 'g1', draft: d, receipt: 7 }), setItem: () => {}, removeItem: () => {} })
    expect(loadDraft(draftKey())).toEqual({ v: 1, at: 1, groupId: 'g1', draft: d })
    setDraftStorage({ getItem: () => '{"v":2}', setItem: () => {}, removeItem: () => {} })
    expect(loadDraft(draftKey())).toBeNull()
    setDraftStorage({ getItem: () => 'not json', setItem: () => {}, removeItem: () => {} })
    expect(loadDraft(draftKey())).toBeNull()
    setDraftStorage(undefined)
    saveDraft(draftKey(), { groupId: 'g1', draft: d })
    expect(loadDraft(draftKey())).toBeNull()
  })

  it('hydrating drops members who left and repairs odd values', () => {
    const base = seed()
    let d = reduce(reduce(base, { type: 'amount', amount: 500 }), { type: 'payer', id: 'gone' })
    d = reduce(d, { type: 'exact', id: 'gone', amount: 100 })
    d = reduce(d, { type: 'exact', id: 'p', amount: 400 })
    d = reduce(d, { type: 'selected', ids: ['gone', 'p'] })
    d = reduce(d, { type: 'items', items: [{ id: 'it_1', name: 'x', amount: 1, members: ['gone', 'me'], shares: { gone: 2, me: 1 } }] })
    const h = hydrateDraft(
      { ...d, splitType: 'bogus' as never, repeat: 'daily' as never, category: 'nope' as never, fx: { rate: -1, date: '', source: 'manual' } },
      base,
      order,
      'me',
    )
    expect(h.payer).toBe('me')
    expect(h.split.selected).toEqual(['p'])
    expect(h.split.exact).toEqual({ p: 400 })
    expect(h.split.items[0]).toMatchObject({ name: 'x', amount: 1, members: ['me'], shares: { me: 1 } })
    expect(h.split.items[0].id).toMatch(/^it_/)
    expect(h).toMatchObject({ amount: 500, splitType: 'equal', repeat: 'never', category: 'other', fx: null, seededFor: base.seededFor })
    expect(hydrateDraft({}, base, order, 'me')).toEqual(base)
  })

  it('restoring a draft typed in another group keeps the content and re-seeds payer and split', () => {
    const other: Group = { ...group, id: 'g2', currency: 'AUD', members: { me: group.members.me, x: { name: 'Xi', color: '#444' } }, memberUids: ['u_me'] }
    let d = reduce(seed({ group: other, order: ['me', 'x'] }), { type: 'amount', amount: 1250 })
    d = reduce(d, { type: 'payer', id: 'x' })
    d = reduce(d, { type: 'description', value: 'Cab', history: [] })
    const base = seed({ last: { payer: 'p' } })
    const r = restoreDraft(d, base, { group, order, me: 'me', history: [], last: { payer: 'p' } })
    expect(r).toMatchObject({ amount: 1250, description: 'Cab', cur: 'INR', payer: 'p', seededFor: { id: 'g1', currency: 'INR' } })
    expect(r.split.selected).toEqual(order)
    // Same group: members who left are dropped, nothing else changes.
    const same = restoreDraft(reduce(base, { type: 'amount', amount: 7 }), base, { group, order, me: 'me', history: [], last: {} })
    expect(same).toMatchObject({ amount: 7, payer: 'p' })
  })
})

describe('helpers', () => {
  it('parseDecimal accepts plain non-negative numbers up to the allowed places', () => {
    expect(parseDecimal('12.5')).toBe(12.5)
    expect(parseDecimal('12.')).toBe(12)
    expect(parseDecimal('12,5')).toBe(12.5)
    expect(parseDecimal('2.5', 0)).toBeNaN()
    expect(parseDecimal('1e3')).toBeNaN()
    expect(parseDecimal('-1')).toBeNaN()
    expect(parseDecimal('')).toBeNaN()
    expect(parseDecimal('.')).toBeNaN()
  })
  it('titleCase handles accents and non-Latin letters', () => {
    expect(titleCase('TOIT brewpub')).toBe('Toit Brewpub')
    expect(titleCase('café du nord')).toBe('Café Du Nord')
    expect(titleCase("o'neil's (east)")).toBe("O'neil's (East)")
    expect(titleCase('école élémentaire')).toBe('École Élémentaire')
    expect(titleCase('चाय दुकान')).toBe('चाय दुकान')
  })
})

describe('merchant memory and Quick add', () => {
  const memory = rememberMerchant(EMPTY_MEMORY, 'Blue Tokai', 'food', 5)
  it('a remembered merchant beats the keyword guess while typing, and for a captured payment', () => {
    const typed = reduce(seed(), { type: 'description', value: 'Blue Tokai', history: [], memory })
    expect(typed.category).toBe('food')
    expect(reduce(seed(), { type: 'description', value: 'Blue Tokai', history: [] }).category).toBe('other')
    const capture: Capture = {
      id: 'c1',
      amount: 45000,
      merchant: 'BLUE TOKAI 4521',
      date: '2026-10-07',
      source: 'sms-ios',
      status: 'pending',
      createdAt: 1,
      updatedAt: 1,
    }
    expect(seed({ capture, memory }).category).toBe('food')
    expect(seed({ capture }).category).toBe('other')
  })
  it('a scanned bill asks the memory about the merchant too', () => {
    const d = reduce(seed(), { type: 'applyReceipt', parsed: { merchant: 'blue tokai', total: 45000, items: [] }, memory })
    expect(d).toMatchObject({ description: 'Blue Tokai', category: 'food', amount: 45000 })
  })
  it('a Quick add line seeds amount, words, payer, people and date; the category comes from the line or the memory', () => {
    const quick = {
      text: 'dinner 1200 with Priya, I paid',
      description: 'Dinner',
      amount: 120000,
      currency: 'INR',
      payer: 'me',
      participants: ['me', 'p'],
      date: '2026-10-07',
    }
    const d = seed({ quick, last: { payer: 'p', splitType: 'shares', input: { shares: { me: 1, p: 2 } } } })
    expect(d).toMatchObject({
      amount: 120000,
      description: 'Dinner',
      category: 'food',
      catTouched: false,
      date: '2026-10-07',
      payer: 'me',
      splitType: 'equal',
      cur: 'INR',
    })
    expect(d.split.selected).toEqual(['me', 'p'])
    const withCat = seed({ quick: { ...quick, category: 'gifts' } })
    expect(withCat).toMatchObject({ category: 'gifts', catTouched: true })
    // a payer or person the group doesn't have is ignored; no people means everyone
    const odd = seed({ quick: { ...quick, payer: 'ghost', participants: ['ghost'] } })
    expect(odd.payer).toBe('me')
    expect(odd.split.selected).toEqual(order)
    // a foreign currency on the line is kept as the entry currency
    expect(seed({ quick: { ...quick, currency: 'USD', amount: 450 } })).toMatchObject({ cur: 'USD', amount: 450 })
  })
  it('exact amounts from a Quick add line open as an exact split, only when they add up and everyone is in the group', () => {
    const quick = { text: 'rent 1000, me 600 Priya 400', description: 'Rent', amount: 100000, currency: 'INR', payer: 'me', exact: { me: 60000, p: 40000 } }
    const d = seed({ quick })
    expect(d.splitType).toBe('exact')
    expect(d.split.selected).toEqual(['me', 'p'])
    expect(d.split.exact).toEqual({ me: 60000, p: 40000 })
    expect(seed({ quick: { ...quick, exact: { me: 60000, p: 30000 } } }).splitType).not.toBe('exact')
    expect(seed({ quick: { ...quick, exact: { me: 60000, ghost: 40000 } } }).splitType).not.toBe('exact')
  })
})

describe('money received', () => {
  it('swaps the roles on save: the receiver is charged it all, the people sharing it are credited', () => {
    let d = reduce(seed(), { type: 'amount', amount: 90000 })
    d = reduce(d, { type: 'description', value: 'Flight refund', history: [] })
    d = reduce(d, { type: 'received', on: true })
    d = reduce(d, { type: 'payer', id: 'p' })
    expect(validate(d, ctx)).toEqual({})
    const { expense: e } = toExpense(d, save)
    expect(e.kind).toBe('received')
    expect(e.splits).toEqual({ p: 90000 })
    expect(e.paidBy).toEqual({ me: 30000, p: 30000, r: 30000 })
    expect(describePayer(d, group, 'me', false)).toBe('Priya received')
  })
  it('edits come back the right way round and stay money received', () => {
    const got = expense({
      kind: 'received',
      amount: 90000,
      paidBy: { me: 45000, r: 45000 },
      splits: { p: 90000 },
      splitType: 'equal',
      splitInput: { selected: ['me', 'r'] },
    })
    const d = seed({ existing: got })
    expect(d.received).toBe(true)
    expect(d.payer).toBe('p')
    expect(d.split.selected).toEqual(['me', 'r'])
    const { expense: e } = toExpense(d, { ...save, existing: got })
    expect(e.kind).toBe('received')
    expect(e.splits).toEqual({ p: 90000 })
    expect(e.paidBy).toEqual({ me: 45000, r: 45000 })
  })
  it('a personal group never records money received', () => {
    const d = reduce(reduce(seed(), { type: 'amount', amount: 5000 }), { type: 'received', on: true })
    const { expense: e } = toExpense({ ...d, description: 'x' }, { ...save, personal: true })
    expect(e.kind).toBeUndefined()
  })
  it('Quick add can start one, and a stored draft keeps the flag only when it is a real true', () => {
    expect(seed({ quick: { text: 'refund 500', description: 'Refund', amount: 50000, currency: 'INR', payer: 'me', received: true } }).received).toBe(true)
    const base = seed()
    expect(hydrateDraft({ received: 'yes' as unknown as boolean }, base, order, 'me').received).toBe(false)
    expect(hydrateDraft({ received: true }, base, order, 'me').received).toBe(true)
  })
})

describe('EMI', () => {
  const two = { ...save, order: ['me', 'p'] }
  const emiDraft = (extra: Partial<Draft> = {}): Draft => ({
    ...seed(),
    description: 'Phone',
    amount: 6000000,
    repeat: 'emi',
    months: '12',
    split: { ...seed().split, selected: ['me', 'p'] },
    ...extra,
  })

  it('keeps EMI out of the Repeat dropdown (it is its own choice at the top)', () => {
    expect(REPEAT_OPTIONS).toEqual(['never', 'weekly', 'fortnightly', 'monthly', 'yearly'])
    expect(REPEAT_LABEL.emi).toBe('EMI')
    expect(seed().months).toBe('')
    expect(reduce(seed(), { type: 'months', months: '6' }).months).toBe('6')
  })

  it('accepts a good plan', () => {
    expect(validate(emiDraft(), { ...two, today: '2026-10-08' })).toEqual({})
  })

  it('rejects months outside 2 to 60', () => {
    for (const months of ['1', '61', '', '2.5', 'x'])
      expect(validate(emiDraft({ months }), { ...two, today: '2026-10-08' }).months).toBe('Between 2 and 60 months')
    expect(validate(emiDraft({ months: '2' }), { ...two, today: '2026-10-08' }).months).toBeUndefined()
    expect(validate(emiDraft({ months: '60' }), { ...two, today: '2026-10-08' }).months).toBeUndefined()
  })

  it('rejects a future start date', () => {
    expect(validate(emiDraft({ date: '2026-10-09' }), { ...two, today: '2026-10-08' }).date).toBe('An EMI starts today or earlier')
    expect(validate(emiDraft({ date: '2026-07-08' }), { ...two, today: '2026-10-08' }).date).toBeUndefined()
  })

  it('rejects total below months', () => {
    expect(validate(emiDraft({ amount: 11 }), { ...two, today: '2026-10-08' }).amount).toBe('Too small to split into that many months')
    expect(validate(emiDraft({ amount: 12 }), { ...two, today: '2026-10-08' }).amount).toBeUndefined()
  })

  it('is in the group currency', () => {
    expect(validate(emiDraft({ cur: 'USD', fx: { rate: 83, date: '2026-10-08', source: 'manual' } }), { ...two, today: '2026-10-08' }).cur).toBe(
      'An EMI is in the group’s currency',
    )
    expect(() => toExpense(emiDraft({ cur: 'USD', fx: { rate: 83, date: '2026-10-08', source: 'manual' } }), two)).toThrow(/group’s currency/)
  })

  it('ignores the repeat end date', () => {
    expect(validate(emiDraft({ until: '2020-01-01' }), { ...two, today: '2026-10-08' }).until).toBeUndefined()
  })

  it('saves instalment 1 of the total, with the plan and its end', () => {
    const { expense: e } = toExpense(emiDraft(), two)
    expect(e.amount).toBe(500000)
    expect(Object.values(e.splits).reduce((a, b) => a + b, 0)).toBe(500000)
    expect(e.splits).toEqual({ me: 250000, p: 250000 })
    expect(e.paidBy).toEqual({ me: 500000 })
    expect(e.emi).toEqual({ total: 6000000, months: 12, n: 1 })
    expect(e.recurrence).toEqual({ freq: 'monthly', nextDate: '2026-11-08', until: emiUntil('2026-10-08', 12) })
    expect(e.original).toBeUndefined()
    expect(e.splitInput).toEqual({ selected: ['me', 'p'] })
  })

  it('keeps an exact split in total units and gives the first instalment the extra paise', () => {
    const d = emiDraft({ amount: 6000004, splitType: 'exact', split: { ...seed().split, exact: { me: 4000004, p: 2000000 } } })
    const { expense: e } = toExpense(d, two)
    expect(e.amount).toBe(500001)
    expect(Object.values(e.splits).reduce((a, b) => a + b, 0)).toBe(500001)
    expect(e.splitInput).toEqual({ exact: { me: 4000004, p: 2000000 } })
    expect(e.amount * 12).toBeLessThanOrEqual(6000004 + 12)
  })

  it('seeds the form from the template with the total and months', () => {
    const { expense: e } = toExpense(emiDraft({ payer: 'p', multiPay: false }), two)
    const d = seed({ existing: e })
    expect(d).toMatchObject({ amount: 6000000, repeat: 'emi', months: '12', payer: 'p', until: '' })
    expect(validate(d, { ...two, today: '2026-10-08' })).toEqual({})
  })

  it('seeds several payers in total units', () => {
    const d = emiDraft({ multiPay: true, payers: { me: 4000000, p: 2000000 } })
    const { expense: e } = toExpense(d, two)
    expect(e.paidBy).toEqual({ me: 333333, p: 166667 })
    const back = seed({ existing: e })
    expect(back.multiPay).toBe(true)
    // Scaled back up from the instalment, so close to what was typed and always adding up to the total.
    expect(Object.values(back.payers).reduce((a, b) => (a ?? 0) + (b ?? 0), 0)).toBe(6000000)
    expect(validate(back, { ...two, today: '2026-10-08' })).toEqual({})
  })

  it('reopens several payers exactly as typed towards the total (stored in the split input)', () => {
    const { expense: e } = toExpense(emiDraft({ multiPay: true, payers: { me: 4000000, p: 2000000 } }), two)
    expect(e.paidBy).toEqual({ me: 333333, p: 166667 })
    expect(e.splitInput).toEqual({ selected: ['me', 'p'], payers: { me: 4000000, p: 2000000 } })
    const back = seed({ existing: e })
    expect(back.payers).toEqual({ me: 4000000, p: 2000000 })
    // Saved again untouched: the same document, payers and all.
    const { expense: again } = toExpense(back, { ...two, existing: e })
    expect(again.paidBy).toEqual(e.paidBy)
    expect(again.splitInput).toEqual(e.splitInput)
    // Changed to one payer: the plan's payers go.
    const { expense: one } = toExpense({ ...back, multiPay: false, payers: {}, payer: 'p' }, { ...two, existing: e })
    expect(one.paidBy).toEqual({ p: 500000 })
    expect(one.splitInput.payers).toBeUndefined()
    // The edit writes the input as one field, so the payers change with it.
    expect(expenseEditPatch(e, one).set.splitInput).toEqual({ selected: ['me', 'p'] })
  })

  it('falls back to scaling instalment 1’s payers when the stored ones no longer fit', () => {
    const { expense: e } = toExpense(emiDraft({ multiPay: true, payers: { me: 4000000, p: 2000000 } }), two)
    // An older plan without them, or ones that don't add up to the total or name other people.
    const stale: Array<Record<string, number> | undefined> = [undefined, { me: 4000000, p: 1999999 }, { me: 4000000, r: 2000000 }]
    for (const payers of stale) expect(emiSeedPayers({ ...e, splitInput: { ...e.splitInput, payers } })).toEqual({ me: 3999996, p: 2000004 })
    // A single payer is never stored: there's nothing to round.
    expect(toExpense(emiDraft(), two).expense.splitInput.payers).toBeUndefined()
    // Not an EMI: never stored.
    expect(toExpense(emiDraft({ repeat: 'never', multiPay: true, payers: { me: 4000000, p: 2000000 } }), two).expense.splitInput.payers).toBeUndefined()
  })

  it('keeps several payers exactly as stored when they weren’t touched', () => {
    const { expense: e } = toExpense(emiDraft({ multiPay: true, payers: { me: 4000000, p: 1000000, r: 1000000 } }), save)
    const back = seed({ existing: e })
    expect(emiPayersKept(e, back.payers as Record<string, number>, e.amount)).toBe(true)
    const { expense: again } = toExpense({ ...back, description: 'New phone' }, { ...save, existing: e })
    expect(again.paidBy).toBe(e.paidBy)
    // Touched (a payer's amount changed): worked out from what the form says.
    const moved = { ...back.payers, me: (back.payers.me ?? 0) + 100, p: (back.payers.p ?? 0) - 100 }
    expect(emiPayersKept(e, moved as Record<string, number>, e.amount)).toBe(false)
    const { expense: edited } = toExpense({ ...back, payers: moved }, { ...save, existing: e })
    expect(edited.paidBy).not.toBe(e.paidBy)
    expect(Object.values(edited.paidBy).reduce((a, b) => a + b, 0)).toBe(e.amount)
    // A different instalment 1 (the total changed): never the stored payers.
    expect(emiPayersKept(e, back.payers as Record<string, number>, e.amount + 1)).toBe(false)
    expect(emiPayersKept(undefined, back.payers as Record<string, number>, e.amount)).toBe(false)
  })

  it('keeps the schedule on an edit that leaves the date alone', () => {
    const { expense: e } = toExpense(emiDraft(), two)
    const existing = { ...e, recurrence: { ...e.recurrence!, nextDate: '2026-11-08' } }
    const { expense: again } = toExpense({ ...seed({ existing }), description: 'New phone' }, { ...two, existing })
    expect(again.recurrence).toEqual(existing.recurrence)
    expect(again.emi).toEqual(e.emi)
    expect(again.id).toBe(e.id)
  })

  it('restarts a moved plan from its new date while only instalment 1 exists', () => {
    const { expense: e } = toExpense(emiDraft(), two)
    const { expense: moved } = toExpense({ ...seed({ existing: e }), date: '2026-08-08', months: '6' }, { ...two, existing: e, all: [e] })
    expect(moved.recurrence).toEqual({ freq: 'monthly', nextDate: '2026-09-08', until: emiUntil('2026-08-08', 6) })
    expect(moved.emi).toEqual({ total: 6000000, months: 6, n: 1 })
    expect(moved.amount).toBe(1000000)
  })

  it('locks the plan once a second instalment exists', () => {
    const { expense: e } = toExpense(emiDraft(), two)
    const copy = { ...e, id: `${e.id}_2026-11-08`, recurringFrom: e.id, date: '2026-11-08', emi: { ...e.emi!, n: 2 } }
    expect(emiLocked(e, [e])).toBe(false)
    expect(emiLocked(e, [e, copy])).toBe(true)
    expect(emiLocked(e, [e, { ...copy, deletedAt: 1 }])).toBe(false)
    expect(emiLocked(copy, [e, copy])).toBe(false)
    expect(emiLocked(undefined, [])).toBe(false)
    const d = { ...seed({ existing: e }), amount: 9000000, months: '24', date: '2026-09-01', description: 'Laptop' }
    const { expense: kept } = toExpense(d, { ...two, existing: e, all: [e, copy] })
    expect(kept).toMatchObject({ description: 'Laptop', date: e.date, amount: 500000, emi: e.emi, recurrence: e.recurrence })
  })

  it('carries the plan through an edit of one instalment', () => {
    const { expense: e } = toExpense(emiDraft(), two)
    const copy: Expense = { ...e, id: `${e.id}_2026-11-08`, recurringFrom: e.id, recurrence: undefined, date: '2026-11-08', emi: { ...e.emi!, n: 2 } }
    const d = seed({ existing: copy })
    expect(d).toMatchObject({ repeat: 'never', amount: 500000 })
    const { expense: out } = toExpense({ ...d, notes: 'late' }, { ...two, existing: copy })
    expect(out).toMatchObject({ emi: copy.emi, recurringFrom: e.id, amount: 500000 })
    expect(out.recurrence).toBeUndefined()
  })

  it('does not restart a plan that was stopped', () => {
    const { expense: e } = toExpense(emiDraft(), two)
    const stopped = { ...e, recurrence: undefined }
    const d = seed({ existing: stopped })
    expect(d.repeat).toBe('emi')
    const { expense: out } = toExpense({ ...d, notes: 'x' }, { ...two, existing: stopped })
    expect(out.recurrence).toBeUndefined()
    expect(out.emi).toEqual(e.emi)
  })

  it('refuses turning a running plan into another repeat', () => {
    const { expense: e } = toExpense(emiDraft(), two)
    const copy = { ...e, id: `${e.id}_2026-11-08`, recurringFrom: e.id, date: '2026-11-08', emi: { ...e.emi!, n: 2 } }
    const all = [e, copy]
    for (const repeat of ['monthly', 'never'] as const) {
      const d = { ...seed({ existing: e }), repeat }
      expect(validate(d, { ...two, existing: e, all }).repeat).toBe('An EMI can’t change to another repeat. Stop it instead')
      expect(() => toExpense(d, { ...two, existing: e, all })).toThrow(/Stop it instead/)
    }
    expect(validate(seed({ existing: e }), { ...two, existing: e, all })).toEqual({})
  })

  it('lets a plan with only instalment 1 become a normal expense of the amount typed', () => {
    const { expense: e } = toExpense(emiDraft(), two)
    const monthly = toExpense({ ...seed({ existing: e }), repeat: 'monthly' }, { ...two, existing: e, all: [e] }).expense
    expect(monthly.emi).toBeUndefined()
    expect(monthly.amount).toBe(6000000)
    expect(Object.values(monthly.splits).reduce((a, b) => a + b, 0)).toBe(6000000)
    expect(monthly.paidBy).toEqual({ me: 6000000 })
    expect(monthly.recurrence?.freq).toBe('monthly')
    const once = toExpense({ ...seed({ existing: e }), repeat: 'never', amount: 250000 }, { ...two, existing: e, all: [e] }).expense
    expect(once).toMatchObject({ amount: 250000, paidBy: { me: 250000 }, recurrence: undefined, emi: undefined })
    expect(validate({ ...seed({ existing: e }), repeat: 'never' }, { ...two, existing: e, all: [e] })).toEqual({})
  })

  it('refuses turning a repeat that already has copies into an EMI', () => {
    const rent = expense({
      amount: 1000000,
      paidBy: { me: 1000000 },
      splits: { me: 500000, p: 500000 },
      splitInput: { selected: ['me', 'p'] },
      recurrence: { freq: 'monthly', nextDate: '2026-11-01' },
    })
    const copy = { ...rent, id: 'e1_2026-10-01', recurringFrom: rent.id, recurrence: undefined }
    const d = { ...seed({ existing: rent }), repeat: 'emi' as const, months: '12', date: '2026-10-01' }
    const msg = 'This repeat already has copies. Add the EMI as a new expense'
    expect(validate(d, { ...two, existing: rent, all: [rent, copy] }).repeat).toBe(msg)
    expect(() => toExpense(d, { ...two, existing: rent, all: [rent, copy] })).toThrow(/new expense/)
    expect(validate(d, { ...two, existing: rent, all: [rent, { ...copy, deletedAt: 1 }] }).repeat).toBeUndefined()
    expect(toExpense(d, { ...two, existing: rent, all: [rent] }).expense.emi).toEqual({ total: 1000000, months: 12, n: 1 })
  })

  it('treats an edited template as having copies when the expenses are not given', () => {
    const { expense: e } = toExpense(emiDraft(), two)
    expect(emiLocked(e)).toBe(true)
    expect(validate({ ...seed({ existing: e }), repeat: 'monthly' }, { ...two, existing: e }).repeat).toMatch(/Stop it instead/)
    const rent = expense({ recurrence: { freq: 'monthly', nextDate: '2026-11-01' } })
    expect(validate({ ...seed({ existing: rent }), repeat: 'emi', months: '12' }, { ...two, existing: rent }).repeat).toMatch(/new expense/)
    // A one-off expense has no copies to worry about.
    expect(validate({ ...emiDraft(), date: '2026-10-01' }, { ...two, existing: expense({ paidBy: { me: 120000 } }) }).repeat).toBeUndefined()
  })

  it('builds a locked plan on its stored total and judges only what can change', () => {
    const d0 = emiDraft({ splitType: 'exact', split: { ...seed().split, exact: { me: 4000000, p: 2000000 } } })
    const { expense: e } = toExpense(d0, two)
    const copy = { ...e, id: `${e.id}_2026-11-08`, recurringFrom: e.id, date: '2026-11-08', emi: { ...e.emi!, n: 2 } }
    const ctx2 = { ...two, existing: e, all: [e, copy] }
    // The draft somehow says another total, months and a future date: none of it is an error or saved.
    const d = { ...seed({ existing: e }), amount: 7, months: '99', date: '2030-01-01' }
    expect(validate(d, ctx2)).toEqual({})
    const { expense: out } = toExpense(d, ctx2)
    expect(out.splitInput).toEqual({ exact: { me: 4000000, p: 2000000 } })
    expect(out).toMatchObject({ amount: 500000, date: e.date, emi: e.emi, recurrence: e.recurrence })
    expect(Object.values(out.splits).reduce((a, b) => a + b, 0)).toBe(500000)
  })

  it('restores months from a stored draft', () => {
    const base = seed()
    expect(hydrateDraft({ repeat: 'emi', months: '12' }, base, order, 'me')).toMatchObject({ repeat: 'emi', months: '12' })
    expect(hydrateDraft({ repeat: 'emi', months: 12 as unknown as string }, base, order, 'me').months).toBe('')
  })

  it('sums up the plan', () => {
    expect(emiSummary(emiDraft({ date: '2026-11-05' }), 'INR')).toBe('₹5,000 a month · 12 instalments · last on 5 Oct 2027')
    expect(emiSummary(emiDraft({ amount: 6000004, date: '2026-11-05' }), 'INR')).toBe(
      '₹5,000 a month · 12 instalments · last on 5 Oct 2027 · first 4 are ₹5,000.01',
    )
    expect(emiSummary(emiDraft({ amount: 2000000, months: '12', date: '2026-11-05' }), 'INR')).toBe(
      '₹1,666.66 a month · 12 instalments · last on 5 Oct 2027 · first 8 are ₹1,666.67',
    )
    expect(emiSummary(emiDraft({ months: '1' }), 'INR')).toBeUndefined()
    expect(emiSummary(emiDraft({ amount: undefined }), 'INR')).toBeUndefined()
    expect(emiSummary(emiDraft({ repeat: 'monthly' }), 'INR')).toBeUndefined()
  })

  it('offers EMI at the top only where it can be one', () => {
    const plain = { repeat: 'never' as const, received: false }
    const values = (m: ReturnType<typeof entryModes>) => m?.choices.map((c) => c.value)
    expect(values(entryModes({ emiOn: true, received: true, draft: plain }))).toEqual(['expense', 'emi', 'received'])
    expect(values(entryModes({ emiOn: true, received: false, draft: plain }))).toEqual(['expense', 'emi'])
    expect(values(entryModes({ emiOn: false, received: true, draft: plain }))).toEqual(['expense', 'received'])
    // one choice: no control at all
    expect(entryModes({ emiOn: false, received: false, draft: plain })).toBeUndefined()
    expect(entryModes({ emiOn: true, received: true, draft: plain })).toMatchObject({ mode: 'expense', label: 'What is it' })
    expect(entryModes({ emiOn: true, received: true, draft: { repeat: 'emi', received: false } })?.mode).toBe('emi')
    expect(entryModes({ emiOn: true, received: true, draft: { repeat: 'never', received: true } })?.mode).toBe('received')
    // Switched off by an admin: an expense that already is an EMI keeps the choice.
    const tpl = expense({ emi: { total: 240000, months: 2, n: 1 }, recurrence: { freq: 'monthly', nextDate: '2026-11-01', until: '2026-11-01' } })
    expect(values(entryModes({ emiOn: false, received: false, draft: plain, existing: tpl, all: [tpl] }))).toEqual(['expense', 'emi'])
    // A repeat with copies (or one whose copies aren't known yet) can't become an EMI.
    const rep = expense({ recurrence: { freq: 'monthly', nextDate: '2026-12-01' } })
    const copy = expense({ id: 'e1_2026-11-01', recurringFrom: 'e1', date: '2026-11-01' })
    expect(entryModes({ emiOn: true, received: false, draft: plain, existing: rep, all: [rep, copy] })).toBeUndefined()
    expect(entryModes({ emiOn: true, received: false, draft: plain, existing: rep })).toBeUndefined()
    expect(values(entryModes({ emiOn: true, received: false, draft: plain, existing: rep, all: [rep] }))).toEqual(['expense', 'emi'])
    // never on an instalment copy
    expect(entryModes({ emiOn: true, received: true, draft: plain, existing: copy, all: [rep, copy] })).toBeUndefined()
    // A draft already on EMI keeps showing it.
    expect(values(entryModes({ emiOn: false, received: false, draft: { repeat: 'emi', received: false } }))).toEqual(['expense', 'emi'])
  })

  it('a saved money received entry stays one: no other choice is offered', () => {
    const got = expense({ kind: 'received' })
    expect(entryModes({ emiOn: true, received: true, draft: { repeat: 'never', received: true }, existing: got, all: [got] })).toBeUndefined()
  })

  it('no EMI on a captured payment or an open item being claimed', () => {
    const plain = { repeat: 'never' as const, received: false }
    expect(entryModes({ emiOn: true, received: false, noEmi: true, draft: plain })).toBeUndefined()
    const values = entryModes({ emiOn: true, received: true, noEmi: true, draft: plain })?.choices.map((c) => c.value)
    expect(values).toEqual(['expense', 'received'])
  })

  it('says up front that an EMI is in the group’s currency', () => {
    expect(emiCurrencyNote({ repeat: 'emi', cur: 'USD' }, 'INR')).toBe('An EMI is in the group’s currency')
    expect(emiCurrencyNote({ repeat: 'emi', cur: 'INR' }, 'INR')).toBeUndefined()
    expect(emiCurrencyNote({ repeat: 'never', cur: 'USD' }, 'INR')).toBeUndefined()
  })

  it('a fixed plan shows EMI picked with the other choices disabled', () => {
    const tpl = expense({ emi: { total: 240000, months: 2, n: 1 }, recurrence: { freq: 'monthly', nextDate: '2026-11-01', until: '2026-11-01' } })
    const copy = expense({ id: 'e1_2026-11-01', recurringFrom: 'e1', date: '2026-11-01', emi: { total: 240000, months: 2, n: 2 } })
    const draft = { repeat: 'emi' as const, received: false }
    const locked = entryModes({ emiOn: true, received: false, draft, existing: tpl, all: [tpl, copy] })
    expect(locked).toMatchObject({ mode: 'emi', label: 'What is it. This EMI plan is fixed' })
    expect(locked?.choices).toEqual([
      { value: 'expense', label: 'Money spent', disabled: true },
      { value: 'emi', label: 'EMI', disabled: false },
    ])
    // stopped: fixed too
    const stopped = { ...tpl, recurrence: undefined }
    expect(entryModes({ emiOn: true, received: false, draft, existing: stopped, all: [stopped] })?.choices[0].disabled).toBe(true)
    // still open (only instalment 1): it can switch
    expect(entryModes({ emiOn: true, received: false, draft, existing: tpl, all: [tpl] })?.choices.every((c) => !c.disabled)).toBe(true)
  })

  it('switches mode: EMI starts at 12 months and turns money received off; leaving EMI repeats never', () => {
    const d = reduce(reduce(seed(), { type: 'received', on: true }), { type: 'mode', mode: 'emi' })
    expect(d).toMatchObject({ received: false, repeat: 'emi', months: '12' })
    expect(reduce({ ...seed(), months: '6' }, { type: 'mode', mode: 'emi' }).months).toBe('6')
    expect(reduce(d, { type: 'mode', mode: 'expense' })).toMatchObject({ received: false, repeat: 'never' })
    expect(reduce(d, { type: 'mode', mode: 'received' })).toMatchObject({ received: true, repeat: 'never' })
    // an ordinary repeat survives a switch between spent and received
    const monthly = reduce(seed(), { type: 'repeat', repeat: 'monthly' })
    expect(reduce(monthly, { type: 'mode', mode: 'received' })).toMatchObject({ received: true, repeat: 'monthly' })
    expect(reduce(monthly, { type: 'mode', mode: 'expense' }).repeat).toBe('monthly')
  })

  it('picks the Months chip, or Other for anything else', () => {
    expect(emiMonthsPick('12', false)).toBe(12)
    expect(emiMonthsPick('3', false)).toBe(3)
    expect(emiMonthsPick('24', false)).toBe(24)
    expect(emiMonthsPick('18', false)).toBe('other')
    expect(emiMonthsPick('', false)).toBe('other')
    // Other tapped: Other stays picked even while the number matches a chip
    expect(emiMonthsPick('12', true)).toBe('other')
  })

  it('draws the plan bar: a segment a month, the ones added now filled', () => {
    // today's plan: instalment 1
    expect(emiPlanBar(emiDraft({ date: '2026-10-08' }), undefined, [], '2026-10-08')).toEqual({ months: 12, filled: 1, segments: 12 })
    // back-dated two months: instalments 1 to 3 are added now
    expect(emiPlanBar(emiDraft({ date: '2026-08-08' }), undefined, [], '2026-10-08')).toEqual({ months: 12, filled: 3, segments: 12 })
    // past 24 months: one continuous bar
    expect(emiPlanBar(emiDraft({ months: '36', date: '2026-10-08' }), undefined, [], '2026-10-08')).toEqual({ months: 36, filled: 1, segments: null })
    // a saved plan shows what's been added
    const tpl = expense({ date: '2026-08-08', emi: { total: 6000000, months: 12, n: 1 }, recurrence: { freq: 'monthly', nextDate: '2026-10-08' } })
    const c2 = expense({ id: 'e1_2026-09-08', recurringFrom: 'e1', date: '2026-09-08', emi: { total: 6000000, months: 12, n: 2 } })
    expect(emiPlanBar(emiDraft({ date: '2026-08-08' }), tpl, [tpl, c2], '2026-10-08')?.filled).toBe(2)
    expect(emiPlanBar(emiDraft({ months: '1' }))).toBeUndefined()
    expect(emiPlanBar(emiDraft({ repeat: 'monthly' }))).toBeUndefined()
  })

  it('drops EMI when it turns into money received', () => {
    expect(reduce(emiDraft(), { type: 'received', on: true })).toMatchObject({ received: true, repeat: 'never' })
    expect(reduce(seed({}), { type: 'received', on: true }).repeat).toBe('never')
    const monthly = reduce(seed(), { type: 'repeat', repeat: 'monthly' })
    expect(reduce(monthly, { type: 'received', on: true }).repeat).toBe('monthly')
  })

  it('shows a plan read-only once it is fixed, stopped or finished', () => {
    const running = expense({ emi: { total: 240000, months: 2, n: 1 }, recurrence: { freq: 'monthly', nextDate: '2026-11-01', until: '2026-11-01' } })
    const copy = expense({ id: 'e1_2026-11-01', recurringFrom: 'e1', date: '2026-11-01', emi: { total: 240000, months: 2, n: 2 } })
    expect(emiReadOnly(running, [running])).toBe(false)
    expect(emiReadOnly(running, [running, copy])).toBe(true)
    expect(emiReadOnly(running)).toBe(true)
    expect(emiReadOnly({ ...running, recurrence: undefined }, [running])).toBe(true)
    expect(emiReadOnly(copy, [running, copy])).toBe(false)
    expect(emiReadOnly(expense(), [])).toBe(false)
    expect(emiReadOnly(undefined, [])).toBe(false)
  })

  it('previews the split per month under EMI, from instalment 1', () => {
    const name = (id: string) => ({ me: 'You', p: 'Priya', r: 'Rahul' })[id] ?? id
    const ord = ['me', 'p']
    // ₹60,000 over 12 months: instalment 1 is ₹5,000, ₹2,500 each
    expect(splitPreview(emiDraft(), { me: 3000000, p: 3000000 }, ord, name)).toBe('₹2,500 each a month')
    expect(splitPreview(emiDraft(), { me: 4000000, p: 2000000 }, ord, name)).toBe('A month: You ₹3,333.33 · Priya ₹1,666.67')
    // the first instalments carry the odd paise: instalment 1 of ₹60,000.04 is ₹5,000.01
    // split equally but uneven by that paisa: still one amount each, the larger share
    expect(splitPreview(emiDraft({ amount: 6000004 }), { me: 3000002, p: 3000002 }, ord, name)).toBe('₹2,500.01 each a month')
    // ₹60,000 over 12 months between three: ₹1,666.67, ₹1,666.67 and ₹1,666.66
    expect(splitPreview(emiDraft(), { me: 2000000, p: 2000000, r: 2000000 }, ['me', 'p', 'r'], name)).toBe('₹1,666.67 each a month')
    // an exact split a paisa apart is still a list: the person chose those amounts
    expect(splitPreview(emiDraft({ amount: 6000004, splitType: 'exact' }), { me: 3000002, p: 3000002 }, ord, name)).toBe(
      'A month: You ₹2,500.01 · Priya ₹2,500',
    )
    // not an EMI: an equal split that's uneven by a paisa still lists the shares
    expect(splitPreview(emiDraft({ repeat: 'never', amount: 100 }), { me: 34, p: 33, r: 33 }, ['me', 'p', 'r'], name)).toBe(
      'You ₹0.34 · Priya ₹0.33 · Rahul ₹0.33',
    )
    // not an EMI, or the months aren't set yet: the share of the amount
    expect(splitPreview(emiDraft({ repeat: 'monthly' }), { me: 3000000, p: 3000000 }, ord, name)).toBe('₹30,000.00 each')
    expect(splitPreview(emiDraft({ months: '' }), { me: 3000000, p: 3000000 }, ord, name)).toBe('₹30,000.00 each')
    expect(splitPreview(emiDraft({ repeat: 'never' }), { me: 1, p: 2, r: 3 }, ['me', 'p', 'r'], name)).toBe('You ₹0.01 · Priya ₹0.02 · Rahul ₹0.03')
    expect(splitPreview(emiDraft({ repeat: 'never' }), { me: 1, p: 2, r: 3, x: 4 }, ['me', 'p', 'r', 'x'], name)).toBe(
      'You ₹0.01 · Priya ₹0.02 · Rahul ₹0.03 · +1',
    )
    expect(splitPreview(emiDraft(), undefined, ord, name)).toBeUndefined()
  })

  it('says how to change a fixed plan only while it still repeats', () => {
    const running = expense({
      emi: { total: 240000, months: 3, n: 1 },
      amount: 80000,
      recurrence: { freq: 'monthly', nextDate: '2026-11-01', until: '2026-12-01' },
    })
    const copy = expense({ id: 'e1_2026-11-01', recurringFrom: 'e1', date: '2026-11-01', amount: 80000, emi: { total: 240000, months: 3, n: 2 } })
    expect(emiPlanNote(running, [running, copy])).toBe('To change the plan, pay off the rest or stop it')
    expect(emiPlanNote({ ...running, recurrence: undefined }, [running, copy])).toBe('This EMI has ended')
    // ran its course (a phone with old data may still see the schedule)
    const last = expense({ id: 'e1_2026-12-01', recurringFrom: 'e1', date: '2026-12-01', amount: 80000, emi: { total: 240000, months: 3, n: 3 } })
    expect(emiPlanNote(running, [running, copy, last])).toBe('This EMI has ended')
    const payoff = expense({ id: 'e1_payoff', recurringFrom: 'e1', amount: 80000, emi: { total: 240000, months: 3, n: 3, payoff: true } })
    expect(emiPlanNote(running, [running, copy, payoff])).toBe('This EMI has ended')
    expect(emiPlanNote(undefined, [])).toBeUndefined()
  })

  it('counts the instalments a back-dated plan adds at once', () => {
    expect(emiAddedNow(emiDraft({ date: '2026-08-08' }), undefined, '2026-10-08')).toBe(3)
    expect(emiAddedNow(emiDraft({ date: '2026-08-09' }), undefined, '2026-10-08')).toBe(2)
    expect(emiAddedNow(emiDraft({ date: '2026-10-08' }), undefined, '2026-10-08')).toBe(0)
    expect(emiAddedNow(emiDraft({ date: '2026-10-09' }), undefined, '2026-10-08')).toBe(0)
    // Never more than the plan's months.
    expect(emiAddedNow(emiDraft({ date: '2024-01-01', months: '3' }), undefined, '2026-10-08')).toBe(3)
    expect(emiAddedNow(emiDraft({ date: '2026-08-08', months: '' }), undefined, '2026-10-08')).toBe(0)
    expect(emiAddedNow(emiDraft({ date: '2026-08-08', repeat: 'monthly' }), undefined, '2026-10-08')).toBe(0)
    // Editing a plan that keeps its start date keeps its schedule; a new date starts it over.
    const tpl = expense({ date: '2026-08-08', emi: { total: 6000000, months: 12, n: 1 } })
    expect(emiAddedNow(emiDraft({ date: '2026-08-08' }), tpl, '2026-10-08')).toBe(0)
    expect(emiAddedNow(emiDraft({ date: '2026-07-08' }), tpl, '2026-10-08')).toBe(4)
  })

  it('sums up Repeat when More is folded', () => {
    expect(repeatSummary({ repeat: 'emi', months: '12' }, false)).toBe('EMI · 12 months')
    expect(repeatSummary({ repeat: 'emi', months: '' }, false)).toBe('EMI')
    expect(repeatSummary({ repeat: 'monthly', months: '' }, false)).toBe('Repeats monthly')
    expect(repeatSummary({ repeat: 'never', months: '' }, false)).toBe('Doesn’t repeat')
    expect(repeatSummary({ repeat: 'emi', months: '12' }, true)).toBe('')
  })
})
