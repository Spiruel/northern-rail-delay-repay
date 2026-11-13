# Northern Rail Delay Repay Skill

An automated agentic skill that audits email ticket receipts, cross-references historical train performance records for delays and cancellations, downloads official barcoded e-ticket PDFs, and populates claims directly into Northern Railway's Delay Repay portal up to the final review screen.

Compatible with **Google Antigravity**, **Claude Code**, **Codex**, and modern AI agent harnesses.

```text
/northern-delay-repay [weeks]
```

---

## Key Features

- **Automated Email Scanning:** Searches the user's active email session for Northern Railway booking receipts and companion e-ticket delivery emails.
- **Companion E-Ticket Extraction:** Locates and downloads the actual barcoded `.pdf` e-tickets (avoiding the common issue of only grabbing booking confirmations).
- **Historical Punctuality Audit:** Cross-references booked journeys with historical train performance databases (Realtime Trains / Darwin) to detect cancellations and delays of 15+ minutes.
- **Statutory 28-Day Enforcement:** Automatically calculates claim validity against Northern's strict 28-day portal window and flags older journeys for discretionary support claims.
- **Form Automation with Safety Guardrails:** Navigates to Northern's Delay Repay portal, enters journey details using an interchange-safe fallback, uploads matching e-ticket PDFs, selects saved payout methods, and **strictly pauses at the final Review screen** before submission for user authorization.

---

## Agent Harness Compatibility

| Platform | Trigger Command | Browser Tooling | Installation Directory |
| :--- | :--- | :--- | :--- |
| **Google Antigravity (AGY)** | `/northern-delay-repay` | `browser` subagent (CDP / port 9222) | `~/.gemini/config/skills/northern-delay-repay/SKILL.md` |
| **Claude Code** | `/northern-delay-repay` | Puppeteer / Chrome MCP / Playwright | `~/.claude/skills/northern-delay-repay/SKILL.md` |
| **Codex / Generic Agent** | Skill prompt / Natural language | Headless browser / Playwright / CDP | Project `.agents/skills/northern-delay-repay/SKILL.md` |

---

## Workflow Architecture

```mermaid
flowchart TD
    A["Trigger: /northern-delay-repay [weeks]"] --> B["Phase 1: Environment & Browser Connection"]
    B --> C["Phase 2: Email Discovery & E-Ticket PDF Download"]
    C --> D["Phase 3: Historical Punctuality & Delay Audit"]
    D --> E{"Delay >= 15 min or Cancelled?"}
    E -- No --> F["Mark Ineligible (<15 min)"]
    E -- Yes --> G{"Within Statutory 28-Day Window?"}
    G -- No --> H["Itemise as Discretionary Support Claim"]
    G -- Yes --> I["Phase 4: Populate Delay Repay Portal"]
    I --> J["Upload E-Ticket PDF & Set Payout"]
    J --> K["STOP at Review Screen for User Authorization"]
```

---

## Installation

### For Google Antigravity (AGY)

**Global Installation:**
```bash
mkdir -p ~/.gemini/config/skills/northern-delay-repay
cp SKILL.md ~/.gemini/config/skills/northern-delay-repay/
```

**Project-Level Installation:**
```bash
mkdir -p .agents/skills/northern-delay-repay
cp SKILL.md .agents/skills/northern-delay-repay/
```

### For Claude Code

```bash
mkdir -p ~/.claude/skills/northern-delay-repay
cp SKILL.md ~/.claude/skills/northern-delay-repay/
```

### Direct Clone into Skills Directory

You can also clone this repository directly into any agent's skills folder:
```bash
git clone https://github.com/Spiruel/northern-rail-delay-repay.git ~/.gemini/config/skills/northern-delay-repay
```

---

## Prerequisites

1. **Browser with Remote Debugging:**
   Google Chrome running with remote debugging enabled on port `9222`:
   * **macOS:** `open -a "Google Chrome" --args --remote-debugging-port=9222`
   * **Linux:** `google-chrome --remote-debugging-port=9222`
   * **Windows:** `chrome.exe --remote-debugging-port=9222`
   * *(Alternatively, navigate to `chrome://inspect/#remote-debugging` in Chrome and check the remote debugging box).*
2. **Logged-in Sessions:**
   - Active email session in the browser where ticket receipts and e-tickets are received.
   - Active session on Northern's portal: `https://delayrepay.northernrailway.co.uk/`.

---

## Usage

In your agent's chat interface:

```text
/northern-delay-repay
```

Or specify a lookback timeframe:
```text
/northern-delay-repay last 3 weeks
```
*(Default lookback window is 4 weeks / 28 calendar days to match Northern's statutory cutoff).*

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
- **Sanitized Execution:** All personal identifiers (emails, booking IDs, ticket numbers, payment card digits) are read ephemerally in-memory during execution and never persisted to repository history.
- **User-in-the-Loop Confirmation:** The agent is programmatically restricted from submitting the claim; it populates all fields and leaves the final submission to the user.

---

## License

Private / Proprietary. For personal and team use.
