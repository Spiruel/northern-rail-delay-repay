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

## Rules

1. **Never click the final "Submit claim".** Stop on Review; the human submits.
2. **Never ask for, accept or store passwords, 2FA codes or bank details in chat.** People type them in the browser.
3. **Never file a duplicate.** Any leg matching an existing claim (Step 3) is skipped. A leg with a
   pending automated offer gets **either** the offer accepted **or** a manual claim, never both.
4. **Guest mode only:**
   * Drive the guest browser exclusively through `scripts/cdp.mjs --session "$GUEST_DIR"`. Never use Claude in Chrome, Gmail/Drive/Calendar connectors or any other connected tool: they act on the **host's** accounts.
   * Keep guest data (JSON, PDFs, screenshots) inside `$GUEST_DIR`; never in the workspace, scratchpad or memory.
   * If Gmail and the portal show different people, stop and ask. A different email for the same name is
     common (portal accounts are separate from the retail account); confirm which portal account to use.
     If the account looks like the host's own, say so before filling any claim.
5. Only public journey details (stations, date, time) leave the browser, i.e. to the train-times lookup.

## Working efficiently (tokens and noise)

* Use the bundled extractors; they return compact JSON. Do **not** `text`-dump Gmail, inboxes or whole pages, and only `snapshot` with a filter (e.g. `snapshot <tab> "next"`).
* Write large JSON to a file (`> "$GUEST_DIR/bookings.json"`) and print only the fields you need.
* Address tabs by **id prefix** from `tabs` (e.g. `453E`), not index.
* Click by label, not ref: `click <tab> "text=Review claim"`. A ref is only valid for the **latest**
  `snapshot` (each snapshot renumbers, and any re-render can shift it); a stale ref once clicked a footer
  link and wiped a filled form. `click` prints what it hit (`button "…"` / `a "…" -> url`): check it.
* Fill portal claims with `northern-claim.mjs` (one command per claim), not step-by-step clicks.
* **Pace the portal.** Northern's firewall returns **403 Forbidden** for the whole IP (~15 min) after
  bursts of page loads, and the portal session is logged out afterwards. `goto` exits 3 on a block page:
  stop, wait 15+ minutes (one background `sleep 900` then one check), then ask the person to log in again.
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
| `snapshot <tab> <filter>` / `text <tab> [max]` | Find interactive elements (numbered refs; filter `a\|b` matches either) / read page text (default 6000 chars). |
| `click <tab> <target> [--download]` | Real click; prints what it hit. `<target>` = `text=<label>` (preferred), ref from the latest snapshot, or CSS. `--download` is **required** to save a file. |
| `fill` / `select` / `press` / `upload` | Form input. `fill` refuses read-only fields (use the picker) and password fields. |
| `window <tab> min\|normal` | Minimise the guest window while working; restore it for the human. |
| `eval` / `shot <tab> "$GUEST_DIR/shots/x.png"` | Escape hatches. |

| Script | Output |
| :--- | :--- |
| `scripts/extract/gmail-northern-bookings.js` (run in Gmail tab, arg `{"after":"YYYY/MM/DD"}`, optional `"before"`) | `account` (Gmail address); every booking: `txId`, and per leg `dir, date, from, dep, to, arr, changes, interchanges, passengers, ticketType, railcard, pricePerTicket, utns[], pdfs[]`, plus `eticketThread`; and `offers[]` (automated Delay Repay offers: `ref, date, from, to, amount, link`). Searches in date windows, so long lookbacks need no chunking; works minimised. |
| `scripts/extract/northern-claim-history.js` (run in portal tab at `/en/claim-history`) | Every existing claim across all statuses and pages: `ref, date, dep, from, to, status, award, appeal`. |
| `scripts/train-times.mjs FROM,TO,YYYY-MM-DD,HH:MM ...` (plain Node, no browser) | One JSON line per leg: `schedArr, actualArr, delayMins, cancelled, eligible`; `outOfRange:true` when older than the source keeps (~6–7 weeks). |
| `scripts/northern-claim.mjs --session "$GUEST_DIR" --tab <portal-tab> --email <portal email> '<leg json>'` | Fills one claim to **Review** and stops. Prints a JSON line per step, then `{"step":"review",…}` (exit 0) or `{"stop":reason}` (exit 2: needs a human decision). |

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
* `parseError`, empty `utns` or empty `pdfs` → open that thread (`goto <tab> https://mail.google.com/mail/u/<N>/#inbox/<thread>`, preserving the active Gmail tab's `/u/<N>/` account index) and read just that email.
* `warn` → a date window had 50+ emails on one day or failed to load; rerun that range with `after`/`before`.
* `offers[]` are Northern's **automated** Delay Repay offers. They are **not** claims until accepted via
  `link` (expires 28 days after the email), and only a portal account registered with the **Gmail
  (retail) address** can accept them. The email has no departure time: match legs on date + stations.
  The offered amount can be lower than the entitlement (e.g. 25% for a cancelled train); the delay can be
  amended before accepting. Ask which route the person wants per leg: accept the offer (needs that portal
  account) or file a manual claim (then they must ignore the offer). Never both.

### 3. Existing claims (one call)
```bash
node SKILL_DIR/scripts/cdp.mjs --session "$GUEST_DIR" goto <portal-tab> https://delayrepay.northernrailway.co.uk/en/claim-history
node SKILL_DIR/scripts/cdp.mjs --session "$GUEST_DIR" run <portal-tab> SKILL_DIR/scripts/extract/northern-claim-history.js
```
A leg is **already claimed** when a claim has the same `date` and `dep` and the same stations
(case-insensitive). Status Approved / Cancelled / In Progress → skip it. Unsuccessful → do not re-file;
mention that it can be appealed from that claim instead. Check `count` matches the total in `range`.
Accepted automated offers appear here as claims; pending ones do not (see `offers[]`).

### 4. Delays (one call, no browser)
```bash
node SKILL_DIR/scripts/train-times.mjs "Burnage,Manchester Piccadilly,2026-10-29,08:18" "Manchester Piccadilly,Burnage,2026-10-29,17:36" ...
```
Source: Recent Train Times (covers the full 28 days, and in practice about 6–7 weeks; Realtime Trains' free tier only goes back about a week). Pass every leg in a single call — the script makes one request per distinct route (all dates at once), and the site blocks bursts of searches.
* `outOfRange` — older than the source keeps (~6–7 weeks). They are discretionary anyway, so only look up legs from the last ~6 weeks unless the person wants the discretionary list checked.
* `found:false` — lists the route's real departures, so check the booked time.
* `error: HTTP 429` — do not retry in a loop; wait 15+ minutes and rerun only those legs.
* **Fallback:** if `recenttraintimes.co.uk` is down (`HTTP 404`/error) or stays blocked, check **On Time Trains** (`https://www.ontimetrains.co.uk/delay-repay/<FROM>/<TO>/All/<HH:00>`) in-browser for per-date minute delays and `Cancelled` status via cell `title` tooltips (use single-direction URLs when paging back with `« Previous Days`, as the two-table view pages each table independently), or read legs from the last ~7 days on Realtime Trains service pages in the browser (never bypass an anti-bot browser check).

Delay Repay 15 (delay = actual − scheduled arrival at the leg's destination):

| Delay | Single | Return (whole fare) |
| :--- | :---: | :---: |
| 15–29 min | 25% | 12.5% |
| 30–59 min | 50% | 25% |
| 60–119 min | 100% | 50% |
| 120+ min / cancelled | 100% | 100% if the whole journey was affected |

Travel > 28 days ago → **Discretionary** (portal blocks the date; customer relations only).
Cancelled trains are estimated at 100% (the form's "120 minutes or more" band), but say Northern may
assess them by actual arrival on the next train instead.
Present one table: date, leg, ticket, fare, scheduled/actual arrival, delay, status (eligible /
not eligible / already claimed `ref` / discretionary), estimated award (note multi-passenger legs have
separate single tickets/PDFs and one claim per passenger). If nothing is eligible, stop here
and go to teardown.

### 5. Fill claims (eligible, unclaimed legs only)
1. **Ticket PDFs (all at once, Gmail only, no portal load):** for each leg, `goto <gmail-tab>
   https://mail.google.com/mail/u/<N>/#inbox/<eticketThread>` (preserving the active Gmail tab's `/u/<N>/`) then
   `click <gmail-tab> '[aria-label="Download attachment <pdf name>"]' --download` (one per passenger; in
   self mode with `--port`, also pass `--downloads "$HOME/Downloads"`).
   Guest files land in `$GUEST_DIR/downloads`; self mode uses `~/Downloads`.
2. **Account check:** the portal header email must match the Gmail account from Step 2, or the
   guest confirms which portal account to use. Otherwise stop.
3. **Compensation:** self → the user's usual method. Guest → ask which method. If the portal already has
   a saved method (e.g. BACS ending 1234), pass `"payout":"saved:1234"`; new bank details are typed by
   the person, so omit `payout` and the script stops at Compensation listing the saved options.
4. **Fill one claim** (guest mode; self mode follows the same steps with Claude in Chrome):
   ```bash
   node SKILL_DIR/scripts/northern-claim.mjs --session "$GUEST_DIR" --tab <portal-tab> --email <portal email> \
     '{"date":"2026-11-16","from":"Burnage","to":"Manchester Piccadilly","dep":"08:18","arr":"08:28","cancelled":true,
       "ticket":"single","pdf":"<GUEST_DIR>/downloads/ManchesterPiccadilly_16_Nov_2026.pdf","utn":"TTC…","price":1.85,"payout":"saved:1234"}'
   ```
   Use `"delayMins":N` instead of `"cancelled":true` for late trains. It checks the logged-in account,
   picks the date with the calendar (the date input is read-only), waits up to 20 s for the booked train
   in the results, chooses the delay band, uploads the PDF, checks the price and ticket number the portal
   reads from the PDF against the booking, selects the payout and stops on **Review**.
   On `{"stop":…}`: logged out → ask them to log in again; train not in results → use "Manually enter
   your journey" by hand (for "The interchange station you have entered is invalid", use `Number of
   changes: 0` with overall origin, destination, first departure and final arrival).
5. Guest mode: `window <tab> normal` so they can see it. Summarise the Review output and ask them to
   submit. **One claim at a time**: fill the next only after they say it is submitted (the form is a
   single tab). Afterwards re-run the claim-history extractor to confirm each new `ref`.

### 6. Teardown (guest)
After they confirm claims are submitted or abandoned:
`SKILL_DIR/scripts/guest-browser.sh cleanup "$GUEST_DIR"` (kills only the guest Chrome and deletes its
profile, cookies, JSON and PDFs). Then check that no guest files ended up in `~/Downloads` or the
workspace.
