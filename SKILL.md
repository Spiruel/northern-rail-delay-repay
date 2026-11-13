---
name: northern-delay-repay
description: >-
  Audits train ticket receipts in email for Northern Rail journeys in the last X weeks,
  cross-references them against historical delay and cancellation data, downloads the official
  PDF e-tickets, and automatically populates the claims on Northern's Delay Repay portal
  up to the final Review screen. Compatible with Antigravity, Claude Code, and agentic harnesses.
  Trigger with /northern-delay-repay or when asking to check and claim Northern train delay compensation.
---

# Northern Rail Delay Repay Automation Skill

An agent-agnostic workflow for auditing Northern Railway ticket receipts, cross-referencing historical train performance records, downloading barcoded e-ticket PDFs, and populating Northern's Delay Repay portal up to the final review screen.

---

## Agent Harness Compatibility

This skill is designed to run across multiple AI agent environments:

| Harness | Browser Automation Method | Filesystem / Workspace |
| :--- | :--- | :--- |
| **Antigravity (AGY)** | `browser` subagent via CDP (`port 9222`) | Workspace root & `$HOME/Downloads` |
| **Claude Code** | Chrome / Puppeteer MCP or Playwright | Workspace root & `$HOME/Downloads` |
| **Codex / Other Agents** | Headless browser / CDP / Playwright tool | Workspace root & `$HOME/Downloads` |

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

## Northern Rail Scheme Specifications

* **Operating Company:** Northern Trains Limited (National Rail code: `NT`)
* **Delay Repay Scheme:** **Delay Repay 15**
  * **15 to 29 minutes delay:** 25% refund of a single ticket (or 12.5% of a return).
  * **30 to 59 minutes delay:** 50% refund of a single ticket (or 25% of a return).
  * **60 to 119 minutes delay:** 100% refund of a single ticket (or 50% of a return).
  * **120+ minutes delay / Cancelled service:** 100% full refund (single or return if whole journey disrupted).
* **Statutory Claim Deadline:** **28 calendar days** from the date of travel. *(The automated portal strictly disables dates prior to 28 days. Delays older than 28 days must be claimed via customer relations contact forms).*
* **Official Delay Repay Portal:** `https://delayrepay.northernrailway.co.uk/en/`

---

## Execution Runbook

### Phase 1: Environment & Browser Readiness

1. Ensure the user's browser (Google Chrome or Chromium) is running with remote debugging enabled:
   * **macOS:** `open -a "Google Chrome" --args --remote-debugging-port=9222`
   * **Linux:** `google-chrome --remote-debugging-port=9222`
   * **Windows:** `chrome.exe --remote-debugging-port=9222`
   * *(Alternatively, in Chrome navigate to `chrome://inspect/#remote-debugging` and enable the checkbox).*
2. Verify connectivity to `http://127.0.0.1:9222`.

---

### Phase 2: Email Discovery & E-Ticket Extraction

1. **Locate Booking Emails in the User's Active Email Session:**
   * Search queries:
     * `from:Northern "tickets attached"`
     * `from:Northern "Your etickets"`
     * `"booking confirmation" Northern`
   * Default scope: Past 4 weeks (28 calendar days) unless a custom lookback is specified by the user.
2. **Extract Key Journey Data:**
   * Booking / Transaction Reference (e.g. 12-digit order ID)
   * Official Ticket Number / UTN (e.g. 11-character alphanumeric code)
   * Travel Date (`DD/MM/YYYY`)
   * Origin Station & Destination Station
   * Booked Departure & Scheduled Arrival times
   * Ticket Type (Advance Single, Anytime Single, Off-Peak Return, etc.)
   * Fare Paid (£)
3. **Download Companion E-Ticket PDFs (CRITICAL):**
   * Northern generates **two separate emails** for every booking:
     1. An order confirmation / receipt (contains text: *"You'll receive another email with your e-tickets attached"*).
     2. A companion ticket delivery email titled *"Your etickets to [Destination] [Date]"*.
   * The companion email contains the actual barcoded `.pdf` e-tickets (e.g. `[Destination]_[Date].pdf`).
   * Download the PDF attachments directly from the companion email into the user's local downloads or workspace directory.
   * Ensure the file is saved in a location accessible to the agent's file upload tool.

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

1. Navigate to `https://delayrepay.northernrailway.co.uk/en/make-claim`.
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
   * Upload the matching downloaded official e-ticket PDF from disk.
   * Fill in the Ticket Number and Ticket Price (£).
4. **Compensation Step:**
   * Select the user's default saved payment card, bank transfer, or preferred compensation method.
5. **Review Step (Safety Boundary):**
   * **MANDATORY SAFETY RULE:** **Always stop on the final "Review claim details" screen.**
   * Do NOT click the final "Submit claim" button automatically.
   * Present the populated summary to the user and prompt them to perform the final one-click submission in the browser.
