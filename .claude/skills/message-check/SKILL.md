---
name: message-check
description: Check the error messages, confirmations and notices a frontend change shows against Designsystemet - first whether a message is needed at all, then which kind (ValidationMessage, ErrorSummary, Alert, system notification) and its wording in bokmål and English. Runs before every push of a change to .tsx, .css or i18n text (the Bash hook blocks the push until it has); also use when asked "trenger dette en melding?", "hvilken feilmelding?" or to review messages in a screen.
---

# Message check

Designsystemet has one answer for each kind of message, and one way to word it. This check reads the messages a change adds or changes, and the places where it should have one, and says what Designsystemet wants instead. It quality-assures; it does not rewrite on its own.

The rules below are built on four pages. Read them when a case is not covered here:

- [Brukerutløste feilmeldinger](https://designsystemet.no/no/patterns/errors), with [Språk](https://designsystemet.no/no/patterns/errors#spr%C3%A5k) and [when to show an error](https://designsystemet.no/no/patterns/errors#design-og-opplevelse)
- [ValidationMessage](https://designsystemet.no/no/components/docs/validation-message/overview)
- [Alert](https://designsystemet.no/no/components/docs/alert/overview)
- [Systemvarsler](https://designsystemet.no/no/patterns/systemnotifications), with [Språk](https://designsystemet.no/no/patterns/systemnotifications#spr%C3%A5k) and [Kode](https://designsystemet.no/no/patterns/systemnotifications#kode)

## When it runs

Before `git push` and `gh pr create`, the Bash hook in `scripts/agent-hook.ts` blocks while the change since `origin/main` touches `.tsx` or `.css` under `apps/*/src` or `packages/*/src`, or an i18n catalogue there (`i18n.ts`, files under `i18n/`, `text.ts` and `*-text.ts`; tests excluded), and this check has not run on that exact change. After the report, and after any fixes, record it:

```sh
node scripts/agent-hook.ts message-check-done
```

The record is a hash of the diff of those files, so a later edit to them asks for the check again; edits elsewhere do not. When the check runs again on the same branch, read only the hunks the last run in this session did not see. In CI, REVIEW.md's Always check list points the review here.

## 1. Find the messages

```sh
git diff "$(git merge-base origin/main HEAD)" -- apps packages ':!*.test.*'
```

Read the hunks in `.tsx`, `.css` and the i18n catalogues named above. A message is anything shown because something happened: an error, a failed call, a confirmation, a notice, an empty or loading state with text. Look for `Alert`, `ValidationMessage`, `ErrorSummary`, `Dialog`, `role="alert"`, `role="status"`, `aria-live`, `aria-invalid`, `error=`, catch blocks and `failed` states that set text, and catalogue keys such as `error`, `failed`, `notSent`, `thanks`, `saved`, `required`, `invalid`.

Also look for the message that is missing: a call that can fail with nothing shown, a form that can be sent with an empty required field and no error, a button disabled to stop sending.

When the change has no message and needs none, say so in one line and record the check.

## 2. Does it need a message?

Decide this first, for each one. The best message is the one the person never needs.

- **Can it be avoided?** A clearer label or `Field.Description`, the rule shown before the field (format, max length under the label), accepting more formats, a sensible order of options. If yes, suggest that instead of, or as well as, the message.
- **Is it the person's own doing, in a form?** Then it is a user error (step 3a).
- **Did the system fail, or does the person need to know something about the service?** Then it is a system message (step 3c), and never the person's fault.
- **Did the person's choice or action succeed, or lead to something they should know?** Then it is a confirmation or an info (step 3b). Ask whether the result already shows it: a list that now has the new row, a toggle that changed, needs no "Lagret". Confirm only what the person cannot see. A pressed button shows the choice, not that it reached the platform, so a send that leaves nothing else on screen gets a confirmation.
- **Is it only there to stand out?** Not a message. Alert is not decoration; use text or `Card`.

## 3. Choose the kind

### 3a. User errors in a form

- One field: `ValidationMessage` with `data-color="danger"`, close to and under the field, wired with `aria-invalid` and `aria-describedby`. Designsystemet's `Field` does this when the `ValidationMessage` is inside it.
- Errors when sending or going on: `ErrorSummary` just above the Send or Next button, listing every error on the step, each linking to its field, in the same words as the field's message. It moves to the top of the form only when the page reloads on Next, or the form lets the person go on with errors.
- A group (at least one must be filled in): the whole group red, the message at the bottom of it.
- Never disable Send or Next to stop a form with errors: show the summary.
- Timing: never while the person types. A wrong format may show when they leave the field. An empty required field shows only when they send or go on.

### 3b. Confirmations and info after the person's choice

- A short result next to the control the person used (a sent rating, a copied link): one line as `ValidationMessage` with `data-color="success"`, or `danger` if it failed, inside a live region that is always in the DOM (`role="status"`), so the change is read out. This holds also when the browser or the platform refused the action, as long as only that action failed and the person can just try again; a failure that stops more than that is 3c. A success may fade; a failure stays until the next try.
- Show it when the action ends. When an action opens an optional form for more (a rating, then reasons and a comment), the confirmation comes after that form is sent or skipped, not while it is open.
- A completed task, or info that follows from a choice and does not stop the person (the name is taken, the choice means a longer wait): `Alert` with `data-color="success"` or `info`, shown after the choice, `role="status"`.
- One `Alert` per page at most. A heading (`Heading` `data-size="xs"`) only when the text is more than one sentence and the heading does not repeat it.
- A closable Alert closes with buttons that say what happens next ("Prøv igjen", "Meld feil"), not a bare cross.

### 3c. System messages

- Part of the service fails, or a call fails and a reload fixes it: a local `Alert` where it failed, `data-color="danger"` when the person cannot go on, `warning` when they can, `role="alert"` when it appears after load. It stays as long as the error does.
- The whole service is affected but usable: a global `Alert` at the top, full width.
- The person must act or decide now (session expiring, data not saved): modal `Dialog`, focus into it on open and back where the person was on close. Never for frequent or minor messages.
- Nothing works, or the page does not exist: an error page that says what is wrong, what the person can try and where to get help.
- Planned maintenance or a new version: `Alert` `info`.
- `role="alert"` interrupts and is for critical messages; `role="status"` and `aria-live="polite"` wait, and are the default. A message shown on page load needs neither.

## 4. Word it

Every message is in both catalogues, bokmål and English, and says the same in both.

- Friendly, short and concrete. "Feltet er ikke fylt ut korrekt" says nothing; say what is wrong and what to do.
- Put the key word from the label first: "Postnummer må ha fire siffer", "Velg minst ett leveringsalternativ". With the field name as a variable, use the indefinite form; written out, the definite ("Postnummeret må ha fire siffer.").
- A system error is ours, not the person's: say what happened, what it means for them, and what they can do ("Prøv å sende den på nytt."). "Beklager" and "dessverre" are fine; "vennligst" is not, and the English says the same without "Please". Give what support needs (where, an error code that matters) and how to reach support when the error is serious.
- A confirmation says what happened ("Tilbakemeldingen er sendt."). A bare "Takk!" is enough only right next to the control it thanks for, such as the thumbs under an answer.
- No em-dashes (AGENTS.md), no humour in errors, no technical words the person did not choose (HTTP status, "request", stack text).
- Colour and icon never carry the meaning alone: the text says whether it is an error, a warning or a success.

## 5. Report

Group by file. Each finding has `file:line` as a link relative to the repository root, what the code shows now, what Designsystemet wants (kind, `data-color`, role, placement, timing, or text in both languages), and the source link from above. Mark each one:

- **Not needed**: the message can go, or the label or description should do the job.
- **Wrong kind**: right need, wrong component, colour, role or placement.
- **Wrong timing**: shown while typing, before sending, or while a form is still open.
- **Wording**: the text breaks a rule in step 4; give the new text in bokmål and English.
- **Missing**: something can fail or succeed unseen.

End with the counts. Write the report in the language the user writes in, briefly. Then record the check (`node scripts/agent-hook.ts message-check-done`) and ask once which findings to fix. A finding the user declines is still recorded; mention it in the pull request.

## 6. Fix, when asked

- Make the change in genki: `packages/ui-blocks`, `packages/ui-assembly`, the app, and the i18n catalogues, never in a vendored copy.
- Keep the tests' roles and names working; update the tests that assert the old text, and add one whose name states the rule when the timing or kind changes ("shows the thanks only after Send or Skip").
- A block's change updates its page in `docs/components` and adds a change note, as AGENTS.md says.
- Run the tests for the files you touched, then `node scripts/agent-hook.ts message-check-done` again.
