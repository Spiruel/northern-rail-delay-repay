# Northern Rail Delay Repay

An agent skill that scans Gmail for Northern Railway e-ticket bookings, checks actual arrival times against historical running data, skips legs already claimed, downloads matching e-ticket PDFs, and fills eligible Delay Repay claims on Northern's portal up to the final Review screen.

```text
/northern-delay-repay [--guest] [--incognito] [weeks]
```

## What it does

1. Connects to your logged-in Chrome (self mode) or launches an isolated temporary Chrome for someone else (`--guest`).
2. Scans Gmail for Northern booking confirmations, e-ticket PDFs, and automated Delay Repay offer emails (returned as compact JSON).
3. Reads the full claim history on Northern's portal across all statuses and pages so already-claimed legs are skipped.
4. Looks up actual arrival times on [Recent Train Times](https://www.recenttraintimes.co.uk) over HTTP (covers the full 28-day window; falls back to On Time Trains or Realtime Trains if unavailable) and flags journeys older than 28 days as discretionary.
5. Downloads matching barcoded e-ticket PDFs and fills each eligible claim via `scripts/northern-claim.mjs`, stopping on the **Review** screen for you to submit.
6. In guest mode, kills the temporary browser and wipes its profile, cookies, and downloaded PDFs.

## Installation

| Harness | Browser tooling | Install path |
| :--- | :--- | :--- |
| **Claude Code** | Claude in Chrome (self) / `scripts/cdp.mjs` (guest) | `~/.claude/skills/northern-delay-repay` |
| **Google Antigravity** | `browser` subagent via CDP (`9222` self, `9223` guest) | `~/.gemini/config/skills/northern-delay-repay` |
| **Codex / other agents** | Playwright or CDP (`scripts/cdp.mjs`) | `.agents/skills/northern-delay-repay` |

Clone into your harness's skills directory (or symlink an existing clone):

```bash
# Claude Code
git clone https://github.com/Spiruel/northern-rail-delay-repay.git ~/.claude/skills/northern-delay-repay

# Google Antigravity
git clone https://github.com/Spiruel/northern-rail-delay-repay.git ~/.gemini/config/skills/northern-delay-repay
```

Requires Google Chrome / Chromium, plus Node.js >= 22 for `scripts/cdp.mjs`, `scripts/northern-claim.mjs`, and `scripts/train-times.mjs` (no npm dependencies).

## Prerequisites

### Self mode (default)

1. Chrome with remote debugging on port `9222`:
   - macOS: `open -a "Google Chrome" --args --remote-debugging-port=9222`
   - Linux: `google-chrome --remote-debugging-port=9222`
   - Windows: `chrome.exe --remote-debugging-port=9222`
   - Chrome 136+: enable `chrome://inspect/#remote-debugging`, start `node scripts/cdp-relay.mjs`, and pass `--port 9229` so Chrome only prompts once (or launch with a non-default `--user-data-dir`).
2. Signed-in sessions for Gmail and `https://delayrepay.northernrailway.co.uk/`.

### Guest mode (`--guest`)

Only Chrome / Chromium installed locally. `scripts/guest-browser.sh` opens an isolated browser on port `9223` and pauses for the guest to sign in manually.

## Usage

```text
/northern-delay-repay                       # last 4 weeks / 28 days (default)
/northern-delay-repay last 3 weeks          # custom lookback
/northern-delay-repay --guest               # isolated browser for someone else
/northern-delay-repay --guest last 3 weeks
/northern-delay-repay --guest --incognito   # --incognito implies --guest
```

## Guest mode

Guest mode lets someone else run claims on your machine without touching your logins or leaving their cookies or ticket PDFs behind. The guest window can stay minimised while the scripts work.

### Why a disposable `--user-data-dir` instead of `--incognito` alone

- On macOS, launching Chrome with `--incognito` attaches to an existing Chrome process instead of opening a fresh debugging port, and Chrome 136+ blocks remote debugging on the default profile directory.
- Incognito runs in a separate CDP `BrowserContext`, so generic automation tools often open new tabs outside incognito without login cookies.
- A throwaway `--user-data-dir` on port `9223` keeps your primary browser untouched, shares one isolated session across guest tabs, disables password saving, and is deleted by `cleanup`. Add `--incognito` if you also want zero-disk cookies during the run.

### Helper script

```bash
# Start isolated guest Chrome on port 9223 (add --incognito if desired)
./scripts/guest-browser.sh start

# Check status after the guest signs into Gmail and Northern's portal
./scripts/guest-browser.sh status /tmp/northern-guest-XXXXXX

# Kill guest Chrome and delete its profile, cookies, and downloaded PDFs
./scripts/guest-browser.sh cleanup /tmp/northern-guest-XXXXXX
```

## Repository layout

| Path | Purpose |
| :--- | :--- |
| `SKILL.md` | Agent runbook. |
| `scripts/guest-browser.sh` | Starts, inspects, and wipes the isolated guest Chrome. |
| `scripts/cdp.mjs` | Dependency-free CDP driver for Chrome (Node >= 22). |
| `scripts/cdp-relay.mjs` | Local CDP relay for Chrome 136+ `DevToolsActivePort` (one-time approval). |
| `scripts/northern-claim.mjs` | Fills one Delay Repay claim up to the Review screen and stops. |
| `scripts/extract/gmail-northern-bookings.js` | Runs in a Gmail tab and returns bookings, legs, fares, ticket numbers, PDF names, and automated offers as JSON. |
| `scripts/extract/northern-claim-history.js` | Runs on the portal's claim-history page and returns every existing claim as JSON. |
| `scripts/train-times.mjs` | Fetches historical actual arrival times for a batch of legs over HTTP. |
| `reference/other-harnesses.md` | Setup notes for Antigravity, Codex, and raw CDP. |

## Compensation tiers (Delay Repay 15)

| Delay | Single | Return (whole fare) |
| :--- | :---: | :---: |
| 15–29 min | 25% | 12.5% |
| 30–59 min | 50% | 25% |
| 60–119 min | 100% | 50% |
| 120+ min / cancelled | 100% | 100% (if whole journey affected) |

## Safety and privacy

- **Never submits claims:** `scripts/northern-claim.mjs` stops on the Review screen for manual confirmation.
- **No credentials in chat:** Logins, 2FA codes, and bank details are entered directly in the browser.
- **Guest isolation and cleanup:** Guest sessions use a `chmod 700` temp directory (`/tmp/northern-guest-XXXXXX`), disable Chrome's password manager (`credentials_enable_service: false`), isolate downloads to `$GUEST_DIR/downloads`, verify the portal account before filling, and delete everything via `scripts/guest-browser.sh cleanup`.
- **Minimal external traffic:** Only public journey details (stations, date, scheduled time) leave the browser to look up train times.

## License

Private / Proprietary. For personal and team use.
