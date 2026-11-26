---
name: northern-delay-repay
description: >-
  Audits Northern Rail e-ticket bookings in email for the last N weeks, checks each leg's actual
  arrival against historical running data, skips anything already claimed, and fills eligible
  Delay Repay claims on Northern's portal up to the final Review screen (never submits). Supports
  self mode and an isolated, ephemeral --guest [--incognito] mode for running on someone else's
  accounts. Trigger with /northern-delay-repay or when asked to check or claim Northern train
  delay compensation.
argument-hint: "[--guest] [--incognito] [weeks]"
---

# Northern Rail Delay Repay

Find Northern journeys in email → work out which legs were ≥15 min late → drop legs already claimed →
fill the claim form up to **Review** and hand over for the human to press Submit.

`SKILL_DIR` = this skill's directory (`~/.claude/skills/northern-delay-repay` in Claude Code).
Other agent harnesses (Antigravity, Codex, raw CDP on port 9222): see `reference/other-harnesses.md`.

## Arguments

Parse `$ARGUMENTS` first.

| Argument | Meaning |
| :--- | :--- |
| `--guest` | Guest mode: isolated throwaway browser for someone else's accounts. |
| `--incognito` | Launch the guest browser incognito. Implies `--guest`. |
| `N` / `last N weeks` | Lookback in weeks. Default 4 (28 days, Northern's online limit). |

## Rules (non-negotiable)

1. **Never click the final "Submit claim".** Stop on Review; the human submits.
2. **Never ask for, accept or store passwords, 2FA codes or bank details in chat.** People type them in the browser.
3. **Never file a duplicate.** Any leg matching an existing claim (Phase 3) is skipped.
4. **Guest mode only:**
   * Drive the guest browser exclusively through `scripts/cdp.mjs --session "$GUEST_DIR"`. Never use Claude in Chrome, Gmail/Drive/Calendar connectors or any other connected tool: they act on the **host's** accounts.
   * Keep guest data (JSON, PDFs, screenshots) inside `$GUEST_DIR`; never in the workspace, scratchpad or memory.
   * If Gmail and the portal show different people, stop and ask. If the account looks like the host's own, say so before filling any claim.
5. Only public journey details (stations, date, time) leave the browser, i.e. to the train-times lookup.

## Working efficiently (tokens and noise)

* Use the bundled extractors; they return compact JSON. Do **not** `text`-dump Gmail, inboxes or whole pages, and only `snapshot` with a filter (e.g. `snapshot <tab> "next"`).
* Write large JSON to a file (`> "$GUEST_DIR/bookings.json"`) and print only the fields you need.
* Address tabs by **id prefix** from `tabs` (e.g. `453E`), not index.
* Look up all legs in **one** `train-times.mjs` call (one request per route). Never loop calls or probe the site with curl: its search rate limit is strict and slow to reset.
* Screenshots only when stuck; `text <tab> 3000` is usually enough to see where a form is.
* Shell state does not persist between Bash calls: repeat the literal `GUEST_DIR` path each time; zsh does not word-split a command stored in a variable.

## Tools

**Self mode:** Claude in Chrome tools on the user's own Chrome (load via ToolSearch). Run an extractor
by passing `(<file contents>)(<json arg>)` to its JavaScript tool in the relevant tab.

**Guest mode:** `node SKILL_DIR/scripts/cdp.mjs --session "$GUEST_DIR" <command>`. It never focuses
or raises the window, so the guest window can stay minimised while you work.

| Command | Use |
| :--- | :--- |
| `tabs` | List tabs: index, **id**, ctx, title, url. |
| `goto <tab> <url>` / `new <url>` | Navigate (hash-only changes return at once) / open a background tab in the guest context. |
| `run <tab> <file.js> [json]` | Run an extractor; prints JSON. |
| `snapshot <tab> <filter>` / `text <tab> [max]` | Find interactive elements (numbered refs) / read page text (default 6000 chars). |
| `click <tab> <ref\|css> [--download]` | Real click. `--download` is **required** to save a file (it waits and prints the path). |
| `fill` / `select` / `press` / `upload` | Form input (`upload <tab> <ref> <pdf>` for the ticket). |
| `window <tab> min\|normal` | Minimise the guest window while working; restore it for the human. |
| `eval` / `shot <tab> "$GUEST_DIR/shots/x.png"` | Escape hatches. |

| Script | Output |
| :--- | :--- |
| `scripts/extract/gmail-northern-bookings.js` (run in Gmail tab, arg `{"after":"YYYY/MM/DD"}`) | Every booking: `txId`, and per leg `dir, date, from, dep, to, arr, changes, interchanges, passengers, ticketType, railcard, pricePerTicket, utns[], pdfs[]`, plus `eticketThread`. |
| `scripts/extract/northern-claim-history.js` (run in portal tab at `/en/claim-history`) | Every existing claim across all statuses and pages: `ref, date, dep, from, to, status, award, appeal`. |
| `scripts/train-times.mjs FROM,TO,YYYY-MM-DD,HH:MM ...` (plain Node, no browser) | One JSON line per leg: `schedArr, actualArr, delayMins, cancelled, eligible`. |

## Runbook

### 1. Browser ready
* **Self:** confirm the user's Chrome has Gmail and `delayrepay.northernrailway.co.uk` signed in.
* **Guest:** `SKILL_DIR/scripts/guest-browser.sh start [--incognito]` → note `GUEST_DIR`. It opens Gmail
  and the portal in an isolated profile (password saving off).
  **Pause:** ask the guest to sign in to both in that window (2FA included) and reply when done, then
  end your turn. Afterwards, `tabs` must show a Gmail title containing an address and the portal's
  "Account Summary". Then `window <tab> min`.

### 2. Bookings (one call)
`after` = today − lookback − 7 days (tickets are often bought days ahead):
```bash
node SKILL_DIR/scripts/cdp.mjs --session "$GUEST_DIR" run <gmail-tab> SKILL_DIR/scripts/extract/gmail-northern-bookings.js '{"after":"2026/10/22"}' > "$GUEST_DIR/bookings.json"
```
Keep legs whose `date` is inside the lookback. Notes:
* `pricePerTicket` is per passenger. Every leg in these bookings is a separate single; a true Return
  ticket shows `ticketType` containing "Return", and its fare is shared by both legs.
* `parseError`, empty `utns` or empty `pdfs` → open that thread (`goto <tab> https://mail.google.com/mail/u/0/#inbox/<thread>`) and read just that email.
* `warn` → over 50 results; narrow `after`.

### 3. Existing claims (one call)
```bash
node SKILL_DIR/scripts/cdp.mjs --session "$GUEST_DIR" goto <portal-tab> https://delayrepay.northernrailway.co.uk/en/claim-history
node SKILL_DIR/scripts/cdp.mjs --session "$GUEST_DIR" run <portal-tab> SKILL_DIR/scripts/extract/northern-claim-history.js
```
A leg is **already claimed** when a claim has the same `date` and `dep` and the same stations
(case-insensitive). Status Approved / Cancelled / In Progress → skip it. Unsuccessful → do not re-file;
mention that it can be appealed from that claim instead. Check `count` matches the total in `range`.

### 4. Delays (one call, no browser)
```bash
node SKILL_DIR/scripts/train-times.mjs "Burnage,Manchester Piccadilly,2026-10-29,08:18" "Manchester Piccadilly,Burnage,2026-10-29,17:36" ...
```
Source: Recent Train Times. It covers the full 28 days; Realtime Trains' free tier only goes back about a
week. The script makes one request per distinct route (all dates at once), so pass every leg in a
single call; the site blocks bursts of searches. `found:false` lists the route's real departures, so
check the booked time. `error: HTTP 429` → do not retry in a loop; wait 15+ minutes and rerun only those
legs. If it stays blocked, legs from the last ~7 days can be read from Realtime Trains service pages in
the browser.

Delay Repay 15 (delay = actual − scheduled arrival at the leg's destination):

| Delay | Single | Return (whole fare) |
| :--- | :---: | :---: |
| 15–29 min | 25% | 12.5% |
| 30–59 min | 50% | 25% |
| 60–119 min | 100% | 50% |
| 120+ min / cancelled | 100% | 100% if the whole journey was affected |

Travel > 28 days ago → **Discretionary** (portal blocks the date; customer relations only).
Present one table: date, leg, ticket, fare, scheduled/actual arrival, delay, status (eligible /
not eligible / already claimed `ref` / discretionary), estimated award. If nothing is eligible, stop here
and go to teardown.

### 5. Fill claims (eligible, unclaimed legs only)
1. **Ticket PDF:** in the e-ticket thread, `snapshot <gmail-tab> "Download attachment"` →
   `click <gmail-tab> <ref> --download` for the leg's `pdfs` entry (one per passenger). Guest files land in
   `$GUEST_DIR/downloads`; self mode uses `~/Downloads`.
2. **Account check:** the portal header email must match the Gmail account from Phase 2 (or the
   guest confirms). Otherwise stop.
3. `goto <portal-tab> https://delayrepay.northernrailway.co.uk/en/make-claim`, then fill in order:
   * **Journey:** date; stations; booked times; delay band (cancelled/abandoned → "120 minutes or more").
     If you get "We couldn't find any journeys", use manual entry. If you get "The interchange station
     you have entered is invalid", use `Number of changes: 0` with overall origin, destination, first
     departure and final arrival.
   * **Ticket:** type, e-ticket, `upload` the PDF, ticket number = the leg's UTN, price = `pricePerTicket`
     (×passengers if the form asks for the total).
   * **Compensation:** self → the user's usual method. Guest → ask which method; they type any bank
     details themselves.
4. Stop on **Review**. Guest mode: `window <tab> normal` so they can see it. Summarise and ask them to
   submit. Repeat for each claim.

### 6. Teardown (guest)
After they confirm claims are submitted or abandoned:
`SKILL_DIR/scripts/guest-browser.sh cleanup "$GUEST_DIR"` (kills only the guest Chrome and deletes its
profile, cookies, JSON and PDFs). Then check that no guest files ended up in `~/Downloads` or the
workspace.
