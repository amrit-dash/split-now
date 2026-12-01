# Pending work

What the owner asked for that isn't shipped yet, newest first. Read this at the start of a session;
remove an item when its release merges, and add anything left half-done.

## Next batch

## Batch EMI (branch batch/emi)

Built: the `emi` field and rules (with the `emi` flag), `src/lib/emi.ts` (instalments, progress, pay-off, card text), catch-up for EMI copies, the expense form (Repeat → EMI, Total, Months, the plan line), the EMI card on the expense with Pay off the rest now and Stop, the `EMI 3/12` chip on list rows, a demo phone on EMI in the flat, Help section `emi` with its scene, `e2e/emi.spec.ts`. What's new is written at release.

Open follow-ups:

- [ ] ".00" on whole rupees in the EMI summary (owner's call).
- [ ] A group snapshot that arrives late doesn't rerun catch-up for a plan that waited on it; it heals on the next expenses snapshot.
- [ ] An instalment's tie-break paisa follows the order of the template's split keys, so an unchanged edit can move one paisa between people, and that resets approvals.
- [ ] The "auto-approved within" activity line uses the plain amount for an EMI template edit, not the plan's total.
- [ ] The rules are near the 1000-expression limit on EMI template edits: rerun `tests/firestore.emi-client.test.ts` after any rules change.
- [ ] With several payers, an EMI's amounts can be off by a few paise when the form is reopened.
- [ ] Trashing an instalment, editing the plan, then restoring the instalment gives a mismatch.
- [ ] Restoring a trashed instalment after a pay-off makes the plan add up to more than its total.
- [ ] An instalment edited up can make catch-up add more than the total.
- [ ] In a private group, error toasts for EMI writes show the sealed description.
- [ ] `firebaseRepo.payOffEmi` doesn't unarchive the group for the people in the pay-off, as `localRepo` does (`unarchiveFor`).
- [ ] `scripts/readme-media.mjs` fails on a path with a space.
- [ ] The e2e "EMI 1/12" assertion may race the list.
- [ ] Rules: after a pay-off, a member can put `recurrence` back on the template without a new OK and add the remaining dated instalments (capped by the paid-off remainder). Refuse it when `<tpl>_payoff` exists; mind the expression limit.
- [ ] `src/data/repo.ts` `payOffEmi` comment still says a mismatch refusal arrives through onError; both repos now throw before writing.
- [ ] Inbox approval row title truncates the instalment at 360 px, and TrustPanel's Approve button names the monthly share without "a month".
- [ ] Equal split that's uneven by a paisa falls back to the list form on the split card ("A month: Arjun ₹1,666.6…"); "₹1,666.67 each a month" reads better.

## Left from 9.2.0 – 9.5.0 (check by hand)

- [ ] Scan → Statement with AI off: try real GPay / PhonePe / bank screenshots (the parser is tested on typed text only).
- [ ] The production outage of 22 Oct (every callable 500 before reaching the code, ~21:00–02:40 IST): cause not found; it cleared by itself. Read the Cloud Run logs for that window if it happens again.
- [ ] Multi-group Balances card (someone in several groups) screenshot: the demo has no such person.

## Older

- [ ] Flaky e2e: "receipt photos: the scanned receipt leads the strip…" sometimes sits at the OCR spinner (Tesseract worker, after a fresh `npm ci` / cold Vite cache) and passes on rerun; it fails with or without the latest changes. Make the demo scan deterministic or wait for the worker.
- [ ] Icons, later: lucide feature icons left on less-used screens (admin, merge, chat composer, expense form internals) could move to Fluent when those screens are next touched.

## Voice (shipped in 9.1.0): left to check by hand

- [ ] Hold + on a real Android Chrome and iPhone Safari: recognition starting from the hold (no tap yet on iOS), the level bars while Chrome's recognizer and the meter share the mic, the blip before the first tap, the buzz.
- [ ] `node scripts/voice-probe.mjs` with the new Quick add prompt, and a real recording through `transcribeAi`; Admin → AI → Transcription key Test with a billed and a free-tier key (the billing probe asks an image model for text).

## Ideas, not requested (build only if the owner asks)

- The expense form could show the AI's other icons as pills, as New group and open items do.
- Admin tabs are 28 px wide at 320 px screens (above the 24 px minimum, but tight).
