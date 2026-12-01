# Running outside Claude Code

The runbook in `SKILL.md` is harness-neutral apart from the browser driver. Use this file only when you are not in Claude Code.

| Harness | Self mode | Guest mode |
| :--- | :--- | :--- |
| **Antigravity (AGY)** | `browser` subagent via CDP on port `9222` | `browser` subagent on the guest `CDP_URL` (port `9223`), or `scripts/cdp.mjs` |
| **Codex / other agents** | Any Playwright/CDP tool on port `9222` | `scripts/cdp.mjs --session "$GUEST_DIR"` (Node ≥ 22, no dependencies) |

The extractors (`scripts/extract/*.js`) are plain `async (arg) => {...}` expressions. Any tool that can evaluate JavaScript in a tab can run them as `(<file contents>)(<json arg>)`. `scripts/train-times.mjs` needs only Node.

`scripts/northern-claim.mjs` drives the portal through `cdp.mjs`, so it works in any harness that can run Node: pass `--session "$GUEST_DIR"` in guest mode, or `--port 9222` in self mode once Chrome exposes remote debugging (below). With `--port 9222` it acts on the user's own logged-in Chrome, so use it only in self mode.

## Self mode via remote debugging (port 9222)

Start Chrome with remote debugging:
* macOS: `open -a "Google Chrome" --args --remote-debugging-port=9222`
* Linux: `google-chrome --remote-debugging-port=9222`
* Windows: `chrome.exe --remote-debugging-port=9222`

Chrome 136+ refuses remote debugging on the default profile directory. Either enable it at `chrome://inspect/#remote-debugging`, or launch with a non-default `--user-data-dir`. Check that `http://127.0.0.1:9222/json/version` responds.

When using `chrome://inspect/#remote-debugging` on the default profile, Chrome listens on port `9222` via `DevToolsActivePort` (so `/json/version` returns `404` and every direct WebSocket connection prompts for "Allow"). Start the included relay once (`node scripts/cdp-relay.mjs`, listens on `127.0.0.1:9229`), click **Allow** once in Chrome, then pass `--port 9229` to `cdp.mjs` and `northern-claim.mjs` (plus `--downloads "$HOME/Downloads"` when using `click ... --download`).

## Guest mode without the helper script (e.g. Windows)

1. Create a temporary folder containing `profile/` and `downloads/`.
2. Launch Chrome with `--user-data-dir="<dir>/profile" --remote-debugging-port=9223 --no-first-run --no-default-browser-check --disable-sync --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling`, plus `--incognito` if requested, opening `https://mail.google.com` and `https://delayrepay.northernrailway.co.uk/en/`.
3. Delete the folder afterwards.

## Why a throwaway `--user-data-dir`, with `--incognito` as an add-on

* A separate profile on its own port is a separate Chrome process, so the host's profile, cookies and passwords are never touched.
* A Chrome-launched incognito context can't be addressed by id through CDP. `Target.createTarget` and `Browser.setDownloadBehavior` both fail for it (verified on Chrome 158). Generic tools therefore open tabs in the non-incognito context, which has no logins. `cdp.mjs` works around this: `new` opens tabs from inside an existing incognito tab, and `click --download` uses per-page download routing. With other tools, reuse the pre-opened incognito tabs.
* `Target.activateTarget` and foreground tab creation bring the window to the front. `cdp.mjs` avoids both, and the launch flags above keep a minimised window rendering.
