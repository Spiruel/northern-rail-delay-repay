#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT_PATH="${SCRIPT_DIR}/$(basename "${BASH_SOURCE[0]}")"

usage() {
  cat <<'EOF'
Usage:
  guest-browser.sh start [--port PORT] [--incognito]
  guest-browser.sh status <GUEST_DIR>
  guest-browser.sh cleanup <GUEST_DIR>
  guest-browser.sh -h | --help

Subcommands:
  start      Launch an isolated ephemeral Chrome instance with remote debugging.
             Defaults: --port 9223, disposable profile (without --incognito).
  status     Inspect an active guest session (PID, CDP readiness, downloads).
  cleanup    Terminate the guest Chrome PID and delete <GUEST_DIR> permanently.

Environment:
  CHROME_BIN Override auto-detected Chrome/Chromium executable path.
EOF
}

detect_chrome() {
  if [[ -n "${CHROME_BIN:-}" ]]; then
    if [[ -x "$CHROME_BIN" ]]; then
      printf '%s\n' "$CHROME_BIN"
      return 0
    fi
    echo "Error: CHROME_BIN is set to '$CHROME_BIN' but is not executable." >&2
    return 1
  fi

  local candidates=(
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    "/Applications/Chromium.app/Contents/MacOS/Chromium"
  )
  local c
  for c in "${candidates[@]}"; do
    if [[ -x "$c" ]]; then
      printf '%s\n' "$c"
      return 0
    fi
  done

  local bins=(google-chrome google-chrome-stable chromium chromium-browser)
  local b resolved
  for b in "${bins[@]}"; do
    if resolved="$(command -v "$b" 2>/dev/null)"; then
      printf '%s\n' "$resolved"
      return 0
    fi
  done

  echo "Error: Could not find Google Chrome or Chromium. Set CHROME_BIN=/path/to/chrome." >&2
  return 1
}

cdp_responds() {
  local port="$1"
  if command -v curl >/dev/null 2>&1; then
    curl -fsS --max-time 1 "http://127.0.0.1:${port}/json/version" >/dev/null 2>&1
    return $?
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:${port}/json/version', timeout=1)" >/dev/null 2>&1
    return $?
  fi
  return 1
}

port_in_use() {
  local port="$1"
  if cdp_responds "$port"; then
    return 0
  fi
  if command -v lsof >/dev/null 2>&1; then
    if lsof -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
      return 0
    fi
  fi
  return 1
}

write_preferences_json() {
  local prefs_file="$1"
  local downloads_dir="$2"

  if command -v python3 >/dev/null 2>&1; then
    python3 - "$prefs_file" "$downloads_dir" <<'PY'
import json
import sys

prefs_file, downloads_dir = sys.argv[1], sys.argv[2]
data = {
    "download": {
        "default_directory": downloads_dir,
        "prompt_for_download": False,
    },
    "savefile": {
        "default_directory": downloads_dir,
    },
    "credentials_enable_service": False,
    "profile": {
        "password_manager_enabled": False,
    },
}
with open(prefs_file, "w", encoding="utf-8") as f:
    json.dump(data, f, indent=2)
    f.write("\n")
PY
  elif command -v jq >/dev/null 2>&1; then
    jq -n --arg dl "$downloads_dir" '{
      download: { default_directory: $dl, prompt_for_download: false },
      savefile: { default_directory: $dl },
      credentials_enable_service: false,
      profile: { password_manager_enabled: false }
    }' >"$prefs_file"
  else
    local escaped_dl
    escaped_dl="${downloads_dir//\\/\\\\}"
    escaped_dl="${escaped_dl//\"/\\\"}"
    printf '{\n  "download": {\n    "default_directory": "%s",\n    "prompt_for_download": false\n  },\n  "savefile": {\n    "default_directory": "%s"\n  },\n  "credentials_enable_service": false,\n  "profile": {\n    "password_manager_enabled": false\n  }\n}\n' \
      "$escaped_dl" "$escaped_dl" >"$prefs_file"
  fi
}

cmd_start() {
  local port="9223"
  local incognito=0

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --port)
        if [[ $# -lt 2 ]]; then
          echo "Error: --port requires a value." >&2
          exit 1
        fi
        port="$2"
        shift 2
        ;;
      --incognito)
        incognito=1
        shift
        ;;
      -h|--help)
        usage
        exit 0
        ;;
      *)
        echo "Error: Unknown option '$1' for start." >&2
        usage >&2
        exit 1
        ;;
    esac
  done

  if [[ ! "$port" =~ ^[0-9]+$ ]] || (( port < 1 || port > 65535 )); then
    echo "Error: Invalid port '$port'." >&2
    exit 1
  fi

  local chrome_bin
  chrome_bin="$(detect_chrome)"

  if port_in_use "$port"; then
    echo "Error: Port $port is already in use. Pass --port <free-port> to pick another port." >&2
    exit 1
  fi

  local tmp_base="${TMPDIR:-/tmp}"
  tmp_base="${tmp_base%/}"
  local guest_dir
  guest_dir="$(mktemp -d "${tmp_base}/northern-guest-XXXXXX")"
  chmod 700 "$guest_dir"

  local profile_dir="${guest_dir}/profile"
  local downloads_dir="${guest_dir}/downloads"
  mkdir -p "${profile_dir}/Default" "$downloads_dir"

  write_preferences_json "${profile_dir}/Default/Preferences" "$downloads_dir"

  local -a chrome_args=(
    "--user-data-dir=${profile_dir}"
    "--remote-debugging-port=${port}"
    "--no-first-run"
    "--no-default-browser-check"
    "--disable-sync"
    # Keep pages rendering and timers running while the guest window is minimised or covered,
    # so the agent can work without the window being brought to the front.
    "--disable-backgrounding-occluded-windows"
    "--disable-renderer-backgrounding"
    "--disable-background-timer-throttling"
  )
  if (( incognito == 1 )); then
    chrome_args+=("--incognito")
  fi
  chrome_args+=(
    "https://mail.google.com"
    "https://delayrepay.northernrailway.co.uk/en/"
  )

  nohup "$chrome_bin" "${chrome_args[@]}" >"${guest_dir}/chrome.log" 2>&1 &
  local pid=$!
  printf '%s\n' "$pid" >"${guest_dir}/chrome.pid"

  local incognito_bool="false"
  if (( incognito == 1 )); then
    incognito_bool="true"
  fi

  {
    printf 'GUEST_DIR=%q\n' "$guest_dir"
    printf 'DOWNLOADS_DIR=%q\n' "$downloads_dir"
    printf 'PORT=%q\n' "$port"
    printf 'INCOGNITO=%q\n' "$incognito_bool"
    printf 'PID=%q\n' "$pid"
  } >"${guest_dir}/session.env"

  local ready=0
  local i
  for (( i = 0; i < 20; i++ )); do
    if cdp_responds "$port"; then
      ready=1
      break
    fi
    if ! kill -0 "$pid" 2>/dev/null; then
      break
    fi
    sleep 0.5
  done

  if (( ready == 0 )); then
    echo "Warning: Chrome CDP at http://127.0.0.1:${port} did not respond within 10s. Check ${guest_dir}/chrome.log" >&2
  fi

  printf 'GUEST_DIR=%s\n' "$guest_dir"
  printf 'DOWNLOADS_DIR=%s\n' "$downloads_dir"
  printf 'CDP_URL=http://127.0.0.1:%s\n' "$port"
  printf 'INCOGNITO=%s\n' "$incognito_bool"
  printf 'PID=%s\n' "$pid"
  printf 'DRIVER_CMD="node %s/cdp.mjs --session %s"\n' "$SCRIPT_DIR" "$guest_dir"
  printf 'CLEANUP_CMD="%s cleanup %s"\n' "$SCRIPT_PATH" "$guest_dir"
}

cmd_status() {
  if [[ $# -lt 1 ]]; then
    echo "Error: status requires <GUEST_DIR>." >&2
    exit 1
  fi
  if [[ "$1" == "-h" || "$1" == "--help" ]]; then
    usage
    exit 0
  fi

  local guest_dir="${1%/}"
  local env_file="${guest_dir}/session.env"
  if [[ ! -f "$env_file" ]]; then
    echo "Error: Missing session metadata at '$env_file'." >&2
    exit 1
  fi

  # shellcheck disable=SC1090
  source "$env_file"

  local pid_alive="stopped"
  if [[ -n "${PID:-}" ]] && kill -0 "$PID" 2>/dev/null; then
    pid_alive="running"
  fi

  local cdp_state="unreachable"
  if [[ -n "${PORT:-}" ]] && cdp_responds "$PORT"; then
    cdp_state="ready"
  fi

  printf 'GUEST_DIR=%s\n' "$GUEST_DIR"
  printf 'PORT=%s\n' "$PORT"
  printf 'INCOGNITO=%s\n' "$INCOGNITO"
  printf 'PID=%s (%s)\n' "$PID" "$pid_alive"
  printf 'CDP=%s (http://127.0.0.1:%s)\n' "$cdp_state" "$PORT"
  printf 'DOWNLOADS_DIR=%s\n' "$DOWNLOADS_DIR"
  if [[ -d "$DOWNLOADS_DIR" ]]; then
    local files
    files="$(ls -A "$DOWNLOADS_DIR" 2>/dev/null || true)"
    if [[ -n "$files" ]]; then
      printf 'DOWNLOADED_FILES:\n'
      ls -la "$DOWNLOADS_DIR"
    else
      printf 'DOWNLOADED_FILES: (none)\n'
    fi
  fi
}

cmd_cleanup() {
  if [[ $# -lt 1 ]]; then
    echo "Error: cleanup requires <GUEST_DIR>." >&2
    exit 1
  fi
  if [[ "$1" == "-h" || "$1" == "--help" ]]; then
    usage
    exit 0
  fi

  local raw_dir="$1"
  local guest_dir="${raw_dir%/}"
  if [[ -z "$guest_dir" || ! -d "$guest_dir" ]]; then
    echo "Error: Guest directory '$raw_dir' does not exist." >&2
    exit 1
  fi

  local base
  base="$(basename "$guest_dir")"
  if [[ "$base" != northern-guest-* ]]; then
    echo "Error: Refusing to delete '$guest_dir' because its basename ('$base') does not match 'northern-guest-*'." >&2
    exit 1
  fi

  local pid_file="${guest_dir}/chrome.pid"
  if [[ -f "$pid_file" ]]; then
    local pid
    pid="$(tr -d '[:space:]' <"$pid_file")"
    if [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null; then
      kill -TERM "$pid" 2>/dev/null || true
      local i
      for (( i = 0; i < 10; i++ )); do
        if ! kill -0 "$pid" 2>/dev/null; then
          break
        fi
        sleep 0.5
      done
      if kill -0 "$pid" 2>/dev/null; then
        kill -KILL "$pid" 2>/dev/null || true
      fi
    fi
  fi

  rm -rf "$guest_dir"
  printf 'Cleaned up guest session %s (terminated browser PID and deleted profile, cookies, and downloaded PDFs).\n' "$guest_dir"
}

main() {
  if [[ $# -lt 1 ]]; then
    usage >&2
    exit 1
  fi

  local subcmd="$1"
  shift
  case "$subcmd" in
    start)
      cmd_start "$@"
      ;;
    status)
      cmd_status "$@"
      ;;
    cleanup)
      cmd_cleanup "$@"
      ;;
    -h|--help)
      usage
      ;;
    *)
      echo "Error: Unknown subcommand '$subcmd'." >&2
      usage >&2
      exit 1
      ;;
  esac
}

main "$@"
