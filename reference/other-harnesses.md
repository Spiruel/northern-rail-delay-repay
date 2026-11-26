# Running outside Claude Code

The runbook in `SKILL.md` is harness-neutral apart from the browser driver. Use this file only when you are not in Claude Code.

| Harness | Self mode | Guest mode |
| :--- | :--- | :--- |
| **Antigravity (AGY)** | `browser` subagent via CDP on port `9222` | `browser` subagent on the guest `CDP_URL` (port `9223`), or `scripts/cdp.mjs` |
| **Codex / other agents** | Any Playwright/CDP tool on port `9222` | `scripts/cdp.mjs --session "$GUEST_DIR"` (Node ≥ 22, no dependencies) |

The extractors (`scripts/extract/*.js`) are plain `async (arg) => {...}` expressions. Any tool that can evaluate JavaScript in a tab can run them as `(<file contents>)(<json arg>)`. `scripts/train-times.mjs` needs only Node.

## Self mode via remote debugging (port 9222)

Start Chrome with remote debugging:
* macOS: `open -a "Google Chrome" --args --remote-debugging-port=9222`
* Linux: `google-chrome --remote-debugging-port=9222`
* Windows: `chrome.exe --remote-debugging-port=9222`

Chrome 136+ refuses remote debugging on the default profile directory. Either enable it at `chrome://inspect/#remote-debugging`, or launch with a non-default `--user-data-dir`. Check that `http://127.0.0.1:9222/json/version` responds.

## Guest mode without the helper script (e.g. Windows)

1. Create a temporary folder containing `profile/` and `downloads/`.
2. Launch Chrome with `--user-data-dir="<dir>/profile" --remote-debugging-port=9223 --no-first-run --no-default-browser-check --disable-sync --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling`, plus `--incognito` if requested, opening `https://mail.google.com` and `https://delayrepay.northernrailway.co.uk/en/`.
3. Delete the folder afterwards.

## Why a throwaway `--user-data-dir`, with `--incognito` as an add-on

* A separate profile on its own port is a separate Chrome process, so the host's profile, cookies and passwords are never touched.
* A Chrome-launched incognito context can't be addressed by id through CDP. `Target.createTarget` and `Browser.setDownloadBehavior` both fail for it (verified on Chrome 158). Generic tools therefore open tabs in the non-incognito context, which has no logins. `cdp.mjs` works around this: `new` opens tabs from inside an existing incognito tab, and `click --download` uses per-page download routing. With other tools, reuse the pre-opened incognito tabs.
* `Target.activateTarget` and foreground tab creation bring the window to the front. `cdp.mjs` avoids both, and the launch flags above keep a minimised window rendering.
