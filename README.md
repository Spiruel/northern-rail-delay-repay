# Northern Rail Delay Repay Skill

An automated agentic skill that audits email ticket receipts, cross-references historical train performance records for delays and cancellations, downloads official barcoded e-ticket PDFs, and populates claims directly into Northern Railway's Delay Repay portal up to the final review screen.

Compatible with **Google Antigravity**, **Claude Code**, **Codex**, and modern AI agent harnesses.

```text
/northern-delay-repay [--guest] [--incognito] [weeks]
```

---

## Key Features

- **Automated Email Scanning:** Searches the active email session for Northern Railway booking receipts and companion e-ticket delivery emails.
- **Guest Mode (Isolated Ephemeral Sessions):** Run claims temporarily for someone else using an isolated disposable Chrome profile on port `9223` (optional `--incognito`) with password saving disabled, isolated PDF downloads, manual login pause, and full teardown on completion.
- **Companion E-Ticket Extraction:** Locates and downloads the actual barcoded `.pdf` e-tickets (avoiding the common issue of only grabbing booking confirmations).
- **Historical Punctuality Audit:** Looks up each leg's actual arrival on [Recent Train Times](https://www.recenttraintimes.co.uk) over plain HTTP (no browser). It covers the whole 28-day window, unlike Realtime Trains' free tier, which only goes back about a week.
- **Duplicate-Claim Guard:** Reads the portal's full claim history (Approved, Cancelled, In Progress and Unsuccessful, across every page) and skips any leg that has already been claimed.
- **Token-Efficient Extractors:** Bookings, claim history and train times each come back from one call as compact JSON, instead of the agent reading whole inboxes and pages.
- **Quiet Background Operation:** The guest browser can stay minimised while the agent works; nothing brings it to the front.
- **Statutory 28-Day Enforcement:** Automatically calculates claim validity against Northern's strict 28-day portal window and flags older journeys for discretionary support claims.
- **Form Automation with Safety Guardrails:** Navigates to Northern's Delay Repay portal, verifies the logged-in account, enters journey details using an interchange-safe fallback, uploads matching e-ticket PDFs, confirms payout preferences, and **strictly pauses at the final Review screen** before submission for user authorization.

---

## Agent Harness Compatibility

| Platform | Trigger Command | Browser Tooling | Installation Directory |
| :--- | :--- | :--- | :--- |
| **Google Antigravity (AGY)** | `/northern-delay-repay` | `browser` subagent (CDP / port `9222` self, `9223` guest) | `~/.gemini/config/skills/northern-delay-repay/` |
| **Claude Code** | `/northern-delay-repay` | Claude in Chrome (self) / bundled `scripts/cdp.mjs` CDP driver (guest) | `~/.claude/skills/northern-delay-repay/` |
| **Codex / Generic Agent** | Skill prompt / Natural language | Headless browser / Playwright / CDP | Project `.agents/skills/northern-delay-repay/` |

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

## Installation

### Claude Code

```bash
git clone https://github.com/Spiruel/northern-rail-delay-repay.git ~/.claude/skills/northern-delay-repay
```

Guest mode needs Node.js ≥ 22 (for the dependency-free `scripts/cdp.mjs` driver) and Google Chrome / Chromium.

### Direct Clone or Symlink (Recommended)

Cloning directly (or symlinking your clone) keeps `SKILL.md` and `scripts/guest-browser.sh` together and easy to update:

```bash
git clone https://github.com/Spiruel/northern-rail-delay-repay.git ~/.gemini/config/skills/northern-delay-repay
```

Or if you cloned the repository elsewhere:
```bash
ln -s /path/to/northern-rail-delay-repay ~/.gemini/config/skills/northern-delay-repay
```

### Manual Copy Installation

**Google Antigravity (Global):**
```bash
mkdir -p ~/.gemini/config/skills/northern-delay-repay
cp -r SKILL.md scripts reference ~/.gemini/config/skills/northern-delay-repay/
```

**Google Antigravity (Project-Level):**
```bash
mkdir -p .agents/skills/northern-delay-repay
cp -r SKILL.md scripts reference .agents/skills/northern-delay-repay/
```

**Claude Code:**
```bash
mkdir -p ~/.claude/skills/northern-delay-repay
cp -r SKILL.md scripts reference ~/.claude/skills/northern-delay-repay/
```

---

## Prerequisites

### Self Mode (Default)
1. **Browser with Remote Debugging:**
   Google Chrome running with remote debugging enabled on port `9222`:
   * **macOS:** `open -a "Google Chrome" --args --remote-debugging-port=9222`
   * **Linux:** `google-chrome --remote-debugging-port=9222`
   * **Windows:** `chrome.exe --remote-debugging-port=9222`
   * *(Chrome 136+: Navigate to `chrome://inspect/#remote-debugging` and enable remote debugging, or launch with a non-default `--user-data-dir`).*
2. **Logged-in Sessions:**
   - Active email session in the browser where ticket receipts and e-tickets are received.
   - Active session on Northern's portal: `https://delayrepay.northernrailway.co.uk/`.

### Guest Mode (`--guest`)
- Only Google Chrome / Chromium installed locally. No pre-existing logins needed — `scripts/guest-browser.sh` spawns an isolated temporary browser on port `9223` and prompts the guest to sign in manually.

---

## Usage

In your agent's chat interface:

```text
/northern-delay-repay
```

Specify a lookback timeframe:
```text
/northern-delay-repay last 3 weeks
```
*(Default lookback window is 4 weeks / 28 calendar days to match Northern's statutory cutoff).*

Run temporarily for someone else in Guest Mode:
```text
/northern-delay-repay --guest
```
or:
```text
/northern-delay-repay --guest last 3 weeks
```
or in an incognito guest window (`--incognito` implies `--guest`):
```text
/northern-delay-repay --guest --incognito
```

---

## Running for Someone Else (Guest Mode)

Guest Mode lets a friend or family member use your setup temporarily without signing out of your own accounts or leaving their cookies, logins, or ticket PDFs on your machine.

### Why Disposable `--user-data-dir` Is Recommended Over `--incognito` Alone

- On macOS, passing `--incognito` to an already-open Chrome attaches to your existing process instead of opening a fresh CDP debugging port, and Chrome 136+ blocks remote debugging on your default profile directory.
- In Chrome CDP, incognito windows run in a separate `BrowserContext`, so new tabs opened by automation tools often land in a non-incognito context without login cookies.
- Using a disposable `--user-data-dir` on port `9223` avoids both issues: your primary Chrome on `9222` stays untouched, all guest tabs share the same isolated session, password saving is disabled, and `cleanup` wipes everything afterwards.
- If you still want zero-disk cookies during the session, pass `--incognito` as well (`./scripts/guest-browser.sh start --incognito`) and let the agent reuse the pre-opened incognito tabs.

### Helper Script (`scripts/guest-browser.sh`)

```bash
# 1. Start isolated guest Chrome on CDP port 9223 (opens Gmail + Northern Delay Repay)
./scripts/guest-browser.sh start
# Optional: add --incognito if zero-disk cookies during the run are desired
./scripts/guest-browser.sh start --incognito

# 2. The agent pauses here so the guest can manually sign into Gmail & Northern Rail
#    (including any 2FA), then checks the active session:
./scripts/guest-browser.sh status /tmp/northern-guest-XXXXXX

# 3. After the guest clicks Submit on the Review screen(s), kill Chrome & wipe all data:
./scripts/guest-browser.sh cleanup /tmp/northern-guest-XXXXXX
```

---

## Repository Layout

| Path | Purpose |
| :--- | :--- |
| `SKILL.md` | The runbook the agent follows. |
| `scripts/guest-browser.sh` | Starts, inspects and wipes the isolated guest Chrome. |
| `scripts/cdp.mjs` | Dependency-free CDP driver for the guest browser (Node ≥ 22). |
| `scripts/extract/gmail-northern-bookings.js` | Runs in a Gmail tab and returns bookings with legs, fares, ticket numbers and PDF names as JSON. |
| `scripts/extract/northern-claim-history.js` | Runs on the portal's claim-history page and returns every existing claim as JSON. |
| `scripts/train-times.mjs` | Historical actual arrival times for a batch of legs (rate-limit aware). |
| `reference/other-harnesses.md` | Notes for Antigravity, Codex and raw CDP setups. |

---

## Northern Rail Compensation Tiers (Delay Repay 15)

| Delay Duration | Single Ticket Refund | Return Ticket Refund |
| :--- | :---: | :---: |
| **15 – 29 minutes** | 25% | 12.5% |
| **30 – 59 minutes** | 50% | 25% |
| **60 – 119 minutes** | 100% | 50% |
| **120+ minutes / Cancelled** | 100% | 100% *(if whole journey affected)* |

---

## Security & Privacy Guardrails

- **Zero Credential Storage:** This skill never requests, reads, stores, or transmits passwords, API keys, or payment details.
- **Guest Mode Isolation & Teardown:** Guest sessions use a `chmod 700` temporary directory (`/tmp/northern-guest-XXXXXX`), disable Chrome's password manager (`credentials_enable_service: false`), isolate PDF downloads to `$GUEST_DIR/downloads`, verify the Northern portal account matches the guest before populating claims, and permanently delete the profile, cookies, and downloaded PDFs via `scripts/guest-browser.sh cleanup`.
- **Sanitized Execution:** All personal identifiers (emails, booking IDs, ticket numbers, payment card digits) are read ephemerally in-memory during execution and never persisted to repository history.
- **User-in-the-Loop Confirmation:** The agent is programmatically restricted from submitting the claim; it populates all fields and leaves the final submission to the user.

---

## License

Private / Proprietary. For personal and team use.
