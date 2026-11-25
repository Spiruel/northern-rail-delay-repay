---
name: northern-delay-repay
description: >-
  Audits train ticket receipts in email for Northern Rail journeys in the last X weeks,
  cross-references them against historical delay and cancellation data, downloads the official
  PDF e-tickets, and automatically populates the claims on Northern's Delay Repay portal
  up to the final Review screen. Supports self mode and an isolated ephemeral --guest mode
  for running temporarily on behalf of someone else. Compatible with Antigravity, Claude Code,
  and agentic harnesses. Trigger with /northern-delay-repay or when asking to check and claim
  Northern train delay compensation.
---

# Northern Rail Delay Repay Automation Skill

An agent-agnostic workflow for auditing Northern Railway ticket receipts, cross-referencing historical train performance records, downloading barcoded e-ticket PDFs, and populating Northern's Delay Repay portal up to the final review screen. Supports both your own browser session (**Self Mode**) and an isolated ephemeral browser session (**Guest Mode**) for running claims temporarily on behalf of someone else.

---

## Agent Harness Compatibility

This skill is designed to run across multiple AI agent environments:

| Harness | Browser Automation Method | Filesystem / Workspace |
| :--- | :--- | :--- |
| **Antigravity (AGY)** | `browser` subagent via CDP (`port 9222` self / `port 9223` guest) | Workspace root & `$HOME/Downloads` (`$GUEST_DIR/downloads` in guest mode) |
| **Claude Code** | Chrome / Puppeteer MCP or Playwright (`port 9222` self / `port 9223` guest) | Workspace root & `$HOME/Downloads` (`$GUEST_DIR/downloads` in guest mode) |
| **Codex / Other Agents** | Headless browser / CDP / Playwright tool | Workspace root & `$HOME/Downloads` (`$GUEST_DIR/downloads` in guest mode) |

---

## Workflow Architecture

```mermaid
flowchart TD
    A["Trigger: /northern-delay-repay [--guest] [weeks]"] --> M{"Session Mode?"}
    M -- "Self (default)" --> B1["Phase 1: Connect Host Chrome (port 9222)"]
    M -- "Guest (--guest)" --> B2["Phase 1: Launch Ephemeral Chrome (port 9223)"]
    B2 --> B3["Pause: Guest Signs into Gmail & Northern Portal"]
    B1 --> C["Phase 2: Email Discovery & E-Ticket PDF Download"]
    B3 --> C
    C --> D["Phase 3: Historical Punctuality & Delay Audit"]
    D --> E{"Delay >= 15 min or Cancelled?"}
    E -- No --> F["Mark Ineligible (<15 min)"]
    E -- Yes --> G{"Within Statutory 28-Day Window?"}
    G -- No --> H["Itemise as Discretionary Support Claim"]
    G -- Yes --> I["Phase 4: Account Check & Populate Portal"]
    I --> J["Upload E-Ticket PDF & Confirm Payout"]
    J --> K["STOP at Review Screen for User Authorization"]
    K --> L{"Guest Mode?"}
    L -- No --> Z["Done"]
    L -- Yes --> P5["Phase 5: Kill Guest Chrome PID & Wipe Temp Dir"]
```

---

## Northern Rail Scheme Specifications

* **Operating Company:** Northern Trains Limited (National Rail code: `NT`)
* **Delay Repay Scheme:** **Delay Repay 15**
  * **15 to 29 minutes delay:** 25% refund of a single ticket (or 12.5% of a return).
  * **30 to 59 minutes delay:** 50% refund of a single ticket (or 25% of a return).
  * **60 to 119 minutes delay:** 100% refund of a single ticket (or 50% of a return).
  * **120+ minutes delay / Cancelled service:** 100% full refund (single or return if whole journey affected).
* **Statutory Claim Deadline:** **28 calendar days** from the date of travel. *(The automated portal strictly disables dates prior to 28 days. Delays older than 28 days must be claimed via customer relations contact forms).*
* **Official Delay Repay Portal:** `https://delayrepay.northernrailway.co.uk/en/`

---

## Session Modes (`self` vs `guest`)

| Mode | Trigger Examples | CDP Port | Profile & Downloads |
| :--- | :--- | :---: | :--- |
| **`self` (default)** | `/northern-delay-repay [weeks]` | `9222` | User's active browser session & `$HOME/Downloads` |
| **`guest`** | `/northern-delay-repay --guest [weeks]`, *"run for someone else"*, *"for a friend"*, *"guest mode"* | `9223` | Ephemeral `/tmp/northern-guest-XXXXXX/{profile,downloads}`, password manager disabled, wiped on completion |

### Why Disposable `--user-data-dir` Is Recommended Over `--incognito` Alone

1. **No host-profile interference:** Launching Chrome with a fresh `--user-data-dir` on port `9223` runs a completely separate browser process, so your own Chrome profile, cookies, and passwords on port `9222` are never touched (and Chrome 136+ blocks remote debugging on the default profile directory anyway).
2. **Consistent CDP tab sessions:** In Chrome, incognito windows live in a separate `BrowserContext`. Many CDP/Playwright tools open new tabs in the default non-incognito context, which loses the guest's Gmail/Northern login cookies. A disposable `--user-data-dir` isolates everything from your personal Chrome while letting all tabs share the guest's session reliably until `rm -rf "$GUEST_DIR"` deletes it.
3. **Optional `--incognito` flag:** If the user specifically asks for incognito (for zero-disk cookie storage even during the run), pass `--incognito` to `scripts/guest-browser.sh start --incognito`. **CRITICAL when `--incognito` is active:** Always navigate and work inside the existing pre-opened incognito window/tabs rather than creating new default-context tabs via CDP.

---

## Execution Runbook

### Phase 1: Environment & Browser Readiness

#### Self Mode (Default)
1. Ensure the user's browser (Google Chrome or Chromium) is running with remote debugging enabled on port `9222`:
   * **macOS:** `open -a "Google Chrome" --args --remote-debugging-port=9222`
   * **Linux:** `google-chrome --remote-debugging-port=9222`
   * **Windows:** `chrome.exe --remote-debugging-port=9222`
   * *(Chrome 136+: Navigate to `chrome://inspect/#remote-debugging` and enable the remote debugging checkbox, or pass a non-default `--user-data-dir`).*
2. Verify connectivity to `http://127.0.0.1:9222`.

#### Guest Mode (`--guest`)
1. Launch an isolated ephemeral Chrome session using the bundled helper script (relative to this skill directory):
   * **Standard isolated profile (recommended):**
     ```bash
     ./scripts/guest-browser.sh start
     ```
   * **With `--incognito` (if explicitly requested):**
     ```bash
     ./scripts/guest-browser.sh start --incognito
     ```
   * Capture the printed `GUEST_DIR`, `DOWNLOADS_DIR`, `CDP_URL` (`http://127.0.0.1:9223`), and `PID`.
   * *Manual fallback (if the script cannot be run, e.g. Windows):* Create a temporary folder with `profile` and `downloads` subdirectories, launch Chrome with `--user-data-dir="<GUEST_DIR>/profile" --remote-debugging-port=9223 --no-first-run --no-default-browser-check --disable-sync` (plus `--incognito` if requested) pointing to `https://mail.google.com` and `https://delayrepay.northernrailway.co.uk/en/`.
2. Connect browser automation **strictly** to `CDP_URL` (`http://127.0.0.1:9223`). **Never** fall back to port `9222` in guest mode.
3. **Guest Login Gate (MANDATORY PAUSE):**
   * The launcher pre-opens `https://mail.google.com` and `https://delayrepay.northernrailway.co.uk/en/`.
   * **Stop and ask the guest** to sign into both their Gmail account and their Northern Delay Repay account directly inside the guest Chrome window (completing any 2FA prompts manually), and tell you when they are logged in.
   * **Never** ask for, accept, or store passwords or 2FA codes in chat.

---

### Phase 2: Email Discovery & E-Ticket Extraction

1. **Identify & Record Active Email Address:**
   * Inspect the Gmail header/account menu and note the logged-in email address (used in Phase 4 to verify the Delay Repay portal account belongs to the same person).
2. **Locate Booking Emails in the Active Email Session:**
   * Search queries:
     * `from:Northern "tickets attached"`
     * `from:Northern "Your etickets"`
     * `"booking confirmation" Northern`
   * Default scope: Past 4 weeks (28 calendar days) unless a custom lookback is specified by the user.
3. **Extract Key Journey Data:**
   * Booking / Transaction Reference (e.g. 12-digit order ID)
   * Official Ticket Number / UTN (e.g. 11-character alphanumeric code)
   * Travel Date (`DD/MM/YYYY`)
   * Origin Station & Destination Station
   * Booked Departure & Scheduled Arrival times
   * Ticket Type (Advance Single, Anytime Single, Off-Peak Return, etc.)
   * Fare Paid (£)
4. **Download Companion E-Ticket PDFs (CRITICAL):**
   * Northern generates **two separate emails** for every booking:
     1. An order confirmation / receipt (contains text: *"You'll receive another email with your e-tickets attached"*).
     2. A companion ticket delivery email titled *"Your etickets to [Destination] [Date]"*.
   * The companion email contains the actual barcoded `.pdf` e-tickets (e.g. `[Destination]_[Date].pdf`).
   * **Download Path Isolation:**
     * In **Self Mode**, download the PDF attachments into `$HOME/Downloads` or the workspace directory.
     * In **Guest Mode**, `guest-browser.sh` pre-configures Chrome to save directly into `$DOWNLOADS_DIR` (`$GUEST_DIR/downloads`). Verify downloaded PDFs land inside `$DOWNLOADS_DIR` (never `$HOME/Downloads` or the workspace root) and remain accessible for upload in Phase 4.

---

### Phase 3: Historical Punctuality & Delay Audit

1. **Cross-reference Against Historical Running Data:**
   * Query historical train tracking services (such as Realtime Trains, Recent Train Times, or Darwin / National Rail inquiry archives) for each booked service on that specific date.
   * Determine the actual arrival time at the destination station or cancellation status.
2. **Compute Delay Duration:**
   * `Delay Minutes = Actual Arrival Time - Scheduled Arrival Time`.
   * If the train was cancelled or line blocked: Mark as **Cancelled (100% refund)**.
   * If `Delay Minutes >= 15`: Calculate compensation tier according to Delay Repay 15 rules.
   * If `Delay Minutes < 15`: Mark as ineligible.
3. **Check Statutory 28-Day Eligibility:**
   * Compare `(Current Date - Travel Date)`.
   * If `<= 28 days`: Mark as **Ready for automated portal submission**.
   * If `> 28 days`: Mark as **Discretionary** (explain that the online portal disables the date, but customer support can review manually).
4. **Present Findings:** Output a structured markdown table showing all analyzed journeys, delays, and compensation amounts before proceeding to portal submission.

---

### Phase 4: Automated Portal Population

For each eligible claim within the 28-day window:

0. **Account Verification (`guest` mode CRITICAL):**
   * Before filling any claim, inspect the logged-in user name/email shown on `delayrepay.northernrailway.co.uk`.
   * Confirm it belongs to the guest (matches the Gmail address recorded in Phase 2 or is explicitly confirmed by the guest).
   * If the portal is not logged into the guest's account or appears to be the host's account, **abort immediately** and ask the guest to sign into the right account in the guest browser.
1. Navigate to `https://delayrepay.northernrailway.co.uk/en/make-claim`. *(If `--incognito` is enabled, reuse the existing Northern tab rather than opening a new default-context tab).*
2. **Journey Step:**
   * Select the travel date from the calendar.
   * Enter Origin and Destination stations.
   * **Handling Timetable Exceptions & Connections (CRITICAL):**
     * When services are cancelled at short notice, Northern's automated timetable search may return *"We couldn't find any journeys between [times]"*.
     * Use manual journey entry.
     * **Workaround for Interchange Errors:** To avoid the *"The interchange station you have entered is invalid"* error on multi-leg journeys, select **`Number of changes: 0`** and enter the overall departure and destination stations with the initial departure time and final arrival time.
   * Select the delay duration (choose `120 minutes or more` if the train was cancelled or journey abandoned).
3. **Ticket Step:**
   * Select ticket type (Single / Return, E-ticket/M-ticket).
   * Upload the matching downloaded official e-ticket PDF from disk (`$DOWNLOADS_DIR` in guest mode).
   * Fill in the Ticket Number and Ticket Price (£).
4. **Compensation Step:**
   * **Self Mode:** Select the user's default saved payment card, bank transfer, or preferred compensation method.
   * **Guest Mode:** Do **not** assume a saved payment card exists. Inspect the available payout options on the page and ask the guest which method they want (or pause for them to enter their bank/payout details directly in the browser) before advancing to Review.
5. **Review Step (Safety Boundary):**
   * **MANDATORY SAFETY RULE:** **Always stop on the final "Review claim details" screen.**
   * Do NOT click the final "Submit claim" button automatically.
   * Present the populated summary to the user/guest and prompt them to perform the final one-click submission in the browser.

---

### Phase 5: Ephemeral Teardown & Cleanup (`guest` mode only)

1. Wait until the guest confirms they have submitted (or cancelled) all reviewed claims in the guest Chrome window.
2. Run the cleanup script to terminate only the guest browser process and wipe its temporary directory:
   ```bash
   ./scripts/guest-browser.sh cleanup "$GUEST_DIR"
   ```
3. Verify no stray guest PDFs, screenshots, or tickets were accidentally saved in `$HOME/Downloads` or the workspace root; remove any stray guest files if found and confirm clean teardown to the user.
