# EMI: a big purchase paid in monthly instalments

Owner's request, 1 Dec 2026. Branch `batch/emi`, from `main` at 9.9.0.

## Why

Someone buys something for the group on EMI (a phone, a fridge, a sofa) and pays it off monthly. Today they would
have to add a monthly repeat and work out the monthly amount by hand, and nothing tells the group how far along it
is. The owner wants to type the **total** and the **number of months** once, and have the app add each month's
instalment automatically, split across the group the usual way.

**Only what has come due is owed.** The group owes the instalments added so far, never the whole total up front.

## Goals

- In Repeat on the expense form, a new choice, **EMI**. Picking it turns the amount into **Total** and adds **Months**.
- The app splits the total into equal monthly instalments that add up to the total exactly, to the paisa.
- Each month's instalment is added automatically on the same day of the month as the first, and is split like the first.
- Each instalment says where it is: "EMI 3 of 12".
- The first instalment shows progress ("3 of 12 added · ₹45,000 left") and has **Pay off the rest now**, which adds
  what's left as one last instalment and ends the EMI.
- An EMI that started earlier can be put in by back-dating the first instalment. The months already due are added at once.
- Works in demo mode, offline and in private (vault) groups, like repeats do today.

## Non-goals

- No interest maths. The total is what you will actually pay, interest and fees included (the form says so).
- No separate "day of month" picker. The date of the first instalment sets the day (owner: fine either way; we keep it simple).
- No server-side schedule. Instalments come in the way repeats do: when anyone in the group opens it.
- No Quick add / voice support for EMI in this batch.
- No foreign-currency EMI (see Decisions).

## Anti-goals (failure even if it "works")

- The whole total showing up in balances on day one.
- Instalments that don't add up to the total, or shares within an instalment that don't add up to it.
- Duplicate instalments when two phones catch up at once.
- A future-dated EMI that charges everyone today.

## Approaches considered

- **A. Build on Repeat (picked by the owner).** An EMI is a monthly repeat with an end date, plus an `emi` field. The
  existing catch-up (`src/lib/recurrence.ts`, run from `src/hooks/data.ts` `catchUpRecurring`) creates due instalments
  with deterministic ids, so it already works offline, in demo mode, in vault groups and without duplicates.
- B. Create all instalments up front with future dates. Rejected: balances (`shared/balances-core.ts`), Insights,
  exports and the functions all count every saved expense as owed now; all would need date awareness, and the list
  would fill with things that haven't happened.
- C. A scheduled Cloud Function adds each instalment. Rejected: not in demo mode (which e2e runs on), duplicates the
  client catch-up, and changing it needs a deploy.

## How it works today (what this builds on)

- A repeating expense is a *template* carrying `recurrence: { freq, nextDate, until? }`. The template is itself the
  first occurrence. `planCatchUp` makes copies (`makeOccurrence`: id `<templateId>_<date>`, `recurringFrom` set,
  receipt/photos dropped) for every due date ≤ today, capped at 120, and advances `nextDate`; past `until` it clears
  `recurrence`.
- Dates are computed from the template's own date with month-end clamping (31 Jan → 28 Feb → 31 Mar).
- The form's Repeat and Ends live in the folded **More** card (`src/features/expense-form/MoreCard.tsx`); the draft
  state is `src/lib/expense-draft.ts` (`repeat`, `until`, `buildRecurrence`, `toExpense`).
- `ExpenseDetail` shows "Repeats monthly · Next on … · ends …" with **Stop repeating** on a template, and Manage /
  View original on a copy. `GroupDetail` list rows show a frequency chip on templates and a repeat icon on copies.
- Rules: an occurrence create must have id `recurringFrom + '_' + date` and the template's `createdBy`; anyone may
  advance a template's `recurrence` alone without becoming its editor.
- `src/lib/fx.ts` `reallocate(parts, total)` spreads a total over people proportionally with largest remainder.

## Design

### Data

New optional field on an expense: `emi: { total: Cents; months: int; n: int; payoff?: true }`.

- `total` (minor units, > 0) and `months` (2 to 60, see Decisions) are the plan; `n` is this instalment's number,
  1-based. The template is `n: 1`. A copy made by catch-up keeps `total` and `months` and gets its own `n`.
- The template also keeps `recurrence: { freq: 'monthly', nextDate, until }`, with `until` = the date of instalment
  `months` (`nthOccurrence(date, 'monthly', months - 1)`). Catch-up then ends the series by itself.
- `emi` lives outside `recurrence` on purpose: catch-up and Stop clear `recurrence`, and the label and progress must survive.
- Amounts are integer minor units, in the group's currency.

### Instalment amounts

`base = floor(total / months)`, `r = total mod months`; instalment k gets `base + 1` for k ≤ r, else `base`. The sum is
`total` exactly. New pure function, e.g. `emiInstalment(total, months, k)` in `src/lib/emi.ts` with tests.

The template's `amount` is instalment 1. When the form saves, it builds paid-by and shares for the **total** as usual,
then scales them to instalment 1 with `reallocate`. When catch-up makes instalment k and its amount differs from the
template's, the copy's `paidBy` and `splits` are scaled the same way.

`splitInput` (what the form shows on edit for exact, adjust and items) stays in **total** units on the template, since
the form edits the plan. Anything that displays it for the template as a single expense (ExpenseDetail's item list)
scales it to the instalment first, with the same helper. On copies it is scaled to the copy's amount so a single instalment can be edited on its own
without the form rejecting it (builder: a small `scaleSplitInput` helper; percent and shares need no change).

### Form

- Repeat's options become Never, Weekly, Fortnightly, Monthly, **EMI**, Yearly.
- With EMI picked:
  - the amount label reads **Total**, with a short hint below "What you'll pay in all, interest and fees included";
  - **Ends** is replaced by **Months** (a numeric field, `inputMode="numeric"`, 2–60);
  - a line under them: "₹5,000 a month · 12 instalments · last on 5 Nov 2027" (the paise note only when it matters:
    "first 4 are ₹5,000.01");
  - the date field cannot be after today (error: "An EMI starts today or earlier"). Back-dating is allowed and the hint
    says how many instalments will be added at once: "3 instalments will be added now".
  - the currency picker is fixed to the group's currency (picking EMI with another currency selected shows a plain
    error asking to switch back).
- Because Repeat sits in the folded More card and the amount is at the top, picking EMI scrolls nothing; the amount
  label changing is enough. If More is folded, its summary reads "EMI · 12 months".
- Editing the template: total and months can change only while instalment 1 is the only one added. After that they are
  shown read-only with a line "To change the plan, pay off the rest or stop it". Description, category, notes, who paid
  and the split can still change; changes apply to instalments added from then on, as repeats behave today.

### Labels and progress

- Description stays as typed ("iPhone 17"), so search and edits are clean. The instalment label is added at display:
  list rows show an "EMI 3/12" chip in place of the Monthly chip / repeat icon; the expense screen title row shows
  "EMI 3 of 12".
- Template's expense screen, replacing the Repeats card:
  "EMI · ₹5,000 a month" / "3 of 12 added · ₹45,000 left · next on 5 Feb" with **Pay off the rest now** and **Stop**.
- Progress is computed from the group's expenses: instalments of this plan (the template plus copies with
  `recurringFrom` = its id) that are not in the trash. `left = total − sum of their amounts`. Deleting an instalment
  therefore raises "left", which is the honest number.

### Pay off the rest now

- Confirm sheet (`useConfirm`): "Add the last ₹45,000 today and end this EMI?".
- Writes one new expense: amount = left, dated today, split like the template (scaled with `reallocate`),
  `recurringFrom` = template id, `emi: { total, months, n: <next n>, payoff: true }`, and clears the template's
  `recurrence`. Label: "EMI paid off". It is an ordinary create by the person tapping (their `createdBy`), not a
  catch-up copy, so it goes through the normal expense rules (which must accept the `_payoff` id with `recurringFrom`).
- If a regular instalment is due and not yet added, the pay-off works that out itself (`planCatchUp` on the template)
  and writes those instalments in the same batch first; it can't wait on the fire-and-forget catch-up. Left is
  computed after them, so nothing is counted twice.
- The pay-off's id is fixed, `<templateId>_payoff`, so two people tapping at once write one document.
- Hidden when left ≤ 0 or the EMI has ended.

### Stop

Same as Stop repeating today: clears `recurrence`; what's been added stays. The card then reads "Stopped · 3 of 12 added".

### A phone with old data must not overrun the total

A phone that last synced before a pay-off or Stop still sees `recurrence` on the template and would add the next
instalment and write `recurrence` back (catch-up batch-updates the template). Guards, all three:
- Rules: a catch-up copy (`isOccurrence`) is refused when the template has no `recurrence` now, or when the copy's
  `emi.n > emi.months`. The recurrence-only update (`editorRecorded` exception) may change `recurrence` but not add
  it back to a template that has none. (This also closes the same hole for Stop repeating on ordinary repeats.)
- Client: catch-up skips an EMI template when a `_payoff` instalment exists or left ≤ 0.
- Rules tests for each.

### Approval (owner, 1 Dec 2026: judge the total)

In a group that asks for an OK above a threshold, an EMI is judged on its **total**, not the instalment:
- The template (instalment 1) gets `needsOk` when `emi.total` is above the threshold (`src/lib/trust.ts`,
  `shared/payment-ok`, and the rules' `approvalFlagOk` gain an EMI case that uses `emi.total`).
- While the template is waiting for its OK (or is Flagged), catch-up adds nothing; once approved, missed instalments
  are added at once on the next catch-up.
- Instalments and the pay-off never need their own OK (the rules' occurrence and pay-off paths don't require it);
  they inherit the approved plan.
- Editing the plan's total or months on an approved template resets its approval like any money edit today.
- Rules tests: template above threshold must carry `needsOk`; a copy of an unapproved template is refused.

### Rules, flag, server

- `firestore.rules`: validate `emi` when present (map, keys exactly `total, months, n` plus optional `payoff == true`,
  ints in range, `n <= months + 1`). Add rules tests. A line in `docs/PLAN.md` §4.2.
- Feature switch `emi` (`src/lib/flags.ts` `FLAG_NAMES` and `firestore.rules` `validFlags`). Off hides the EMI choice;
  existing EMIs keep catching up and showing their labels (never strand people).
- Vault groups: `emi` is amounts, which are never sealed (docs/VAULT.md); note it there.
- Functions: catch-up copies are already skipped for pushes (`recurringFrom`). The pay-off expense also has
  `recurringFrom`, so it is skipped too; the builder should check that is the wanted behaviour (my call: yes, quiet,
  the same as each instalment).

### Simple or Advanced

Simple (owner agreed: Repeat already shows in Simple and EMI is a Repeat choice). Row in `docs/SIMPLE_MODE.md`.

### Demo mode

Works through the existing `localRepo` save and catch-up paths. Seed one EMI in a demo group (a phone, 12 months,
started 3 months ago) so e2e and Help screenshots have one.

### Notes and Help

- `CHANGELOG.md` line under Unreleased.
- Help: a new section `emi` ("Pay for something in EMIs") with steps (pick EMI, enter total and months, see the
  instalments arrive, pay off the rest), `mark`s and a scene in `src/lib/help-scenes.ts`; shown in Simple and Advanced.
- `src/lib/whats-new.ts` at release time.

### Tests

- Unit: `emiInstalment` sums, rounding spread, `until` for 31st-of-month starts; catch-up for an EMI (amounts per
  copy, splits sum, ends after `months`); back-dated EMI adds the right count at once; `progress` with a trashed
  instalment; pay-off amount; draft reducer (EMI switches the amount label, validation of months/future date/currency);
  `scaleSplitInput`.
- Rules: valid and invalid `emi` maps; catch-up copy with `emi` accepted.
- e2e: add an EMI in demo mode, see "EMI 1/12", pay off the rest, see it end.

## Decisions I made (owner can override)

- Months allowed: 2 to 60.
- Odd paise go on the first instalments.
- Future start dates are not allowed; back-dated ones catch up at once.
- EMI is in the group's currency only.
- Total and months lock once a second instalment exists.
- The description isn't changed; "EMI 3 of 12" is a label.
- Pay-off and instalments send no push, like repeat copies today.
- Approval is judged on the total (owner's call).

## Left to the builder

- Exact component split for the EMI fields inside MoreCard vs the amount card.
- Where `emi.ts` helpers end vs `recurrence.ts` changes (keep `recurrence.ts` generic; `makeOccurrence` gets an
  optional amount hook or EMI wraps it).
- Help scene choreography and copy polish within the glossary.
