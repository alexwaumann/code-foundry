#!/usr/bin/env bash
# gui-drive.sh: run the real Wails GUI for an agent to drive (.claude/skills/drive-app, "The
# real window"). The build is gui/bin/drive/Code Foundry (`make gui-drive`), compiled with
# Wails's `mcp` tag: an HTTP server inside the app that evaluates JS in the window, sends it
# input and controls it (native zoom included), and gui/drive_darwin.go, which gives the window
# real input through AppKit and reaches the pages. The window opens behind the user's and is
# driven with simulated focus until `focus real`. Release builds never carry the tag.
#
#   gui-drive.sh                    start: the GUI and its own daemon on a scratch home
#   gui-drive.sh eval 'JS'          run a function body in the app; `return` the value
#   gui-drive.sh click AT [HOW...]  HOW: right, double, cmd, shift, alt, ctrl
#   gui-drive.sh move AT            the pointer, for a hover
#   gui-drive.sh scroll AT DX DY    the wheel, in CSS pixels
#   gui-drive.sh type TEXT          where the keyboard is, in the app or in a page
#   gui-drive.sh press CHORD...     cmd+shift+k, escape, down, ...; cmd+g*5 holds it for 5 key downs
#   gui-drive.sh pages              the window's pages, and who has the keyboard
#   gui-drive.sh page PAGE eval|click|move|scroll ...   the same in a page
#   gui-drive.sh shot FILE.png      the window's pixels with its pages and title bar
#   gui-drive.sh frames DIR X,Y,W,H SECONDS   the window server's frames of that region (points
#                                   from the content's top left), one PNG each, behind others too
#   gui-drive.sh focus simulated|real   simulated, as it starts, behind the user's windows; real
#                                       brings it to the front. `pages` says which it is
#   gui-drive.sh quit [REASON]      the quit Apple event macOS sends: rlgo (a log out), rest, shut, quia
#   gui-drive.sh call TOOL JSON     one tool of the app's server (tools/list names them)
#
# AT is a point (120,80, in CSS pixels of the app, or of the page), a CSS selector, or
# text=Save. PAGE is an id from `pages` or its start, the page's name, or - for the one on
# screen.
#
# Start stays in the foreground until interrupted or the window is closed, then stops the GUI
# and the daemon it started, by PID. The home is DRIVE_HOME or a new directory under /tmp,
# never ~/.code-foundry. State is in gui/frontend/.playwright/gui-drive.env.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
fe="$root/gui/frontend"
state="$fe/.playwright/gui-drive.env"
app="$root/gui/bin/drive/Code Foundry"

load() {
  if [ ! -s "$state" ]; then
    echo "gui-drive: not running in this checkout (make gui-drive)" >&2
    exit 1
  fi
  # shellcheck disable=SC1090
  . "$state"
}

# rpc TOOL JSON: the tool's text result on stdout; exit 1 when the tool reports an error.
rpc() {
  printf '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"%s","arguments":%s}}' "$1" "$2" |
    curl -s -m 60 -X POST "http://127.0.0.1:$GUI_DRIVE_PORT/mcp" \
      -H "Authorization: Bearer $GUI_DRIVE_TOKEN" -H 'Content-Type: application/json' \
      -H 'Accept: application/json, text/event-stream' -d @- |
    bun -e '
      const r = JSON.parse(await Bun.stdin.text());
      if (r.error) { console.error(r.error.message); process.exit(1); }
      console.log((r.result.content ?? []).map((c) => c.text).join("\n"));
      if (r.result.isError) process.exit(1);'
}

# drive METHOD ARG...: a method of DriveService (gui/drive_darwin.go). Arguments are strings; one
# that starts with "json:" is taken as JSON.
drive() {
  # Caught in the app: an error that leaves js_eval is a stack without its message.
  rpc js_eval "$(bun -e '
    const [method, ...args] = process.argv.slice(1);
    const value = (a) => (a.startsWith("json:") ? JSON.parse(a.slice(5)) : a);
    const call = JSON.stringify(["main.DriveService." + method, ...args.map(value)]);
    // The import is a second runtime beside the one in the app'"'"'s bundle, and takes the place where the
    // host hands events over. The app'"'"'s is put back, or it would hear none from here on.
    const js = `const own = { ...window._wails };
      const { Call } = await import("/wails/runtime.js");
      Object.assign(window._wails, own);
      return Call.ByName(...${call}).then((value) => ({ value: value ?? null }), (e) => ({ error: String(e.message) }));`;
    console.log(JSON.stringify({ js, timeout_ms: 45000 }));' -- "$@")" |
    bun -e '
      const { value, error } = JSON.parse(await Bun.stdin.text());
      if (error !== undefined) { console.error("gui-drive: " + error); process.exit(1); }
      console.log(typeof value === "string" ? value : JSON.stringify(value, null, 2));'
}

# words WORD...: them as one JSON array for drive.
words() { printf 'json:'; bun -e 'console.log(JSON.stringify(process.argv.slice(1)))' -- "$@"; }

# in_page PAGE VERB ARG...: PAGE is "" for the app itself.
in_page() {
  local page="$1" verb="${2:-}"
  shift 2 || true
  case "$verb" in
    eval) drive Eval "$page" "${1:?usage: gui-drive.sh page PAGE eval JS}" ;;
    click) drive Mouse "$page" "${1:?where to click}" "$(words "${@:2}")" ;;
    move) drive Mouse "$page" "${1:?where to move}" "$(words move)" ;;
    scroll) drive Wheel "$page" "${1:?where to scroll}" "json:${2:?DX}" "json:${3:?DY}" ;;
    *)
      echo "gui-drive: page PAGE eval|click|move|scroll" >&2
      exit 2
      ;;
  esac
}

case "${1:-start}" in
  click | move | scroll)
    load
    in_page "" "$@"
    exit
    ;;
  page)
    load
    in_page "${2:?usage: gui-drive.sh page PAGE eval|click|move|scroll ...}" "${@:3}"
    exit
    ;;
  pages)
    load
    drive Window
    exit
    ;;
  focus)
    load
    drive Focus "${2:?usage: gui-drive.sh focus simulated|real}" >/dev/null
    exit
    ;;
  quit)
    load
    drive Quit "${2:-}" >/dev/null
    exit
    ;;
  type)
    load
    drive Type "${2:?usage: gui-drive.sh type TEXT}" >/dev/null
    exit
    ;;
  press)
    load
    drive Press "$(words "${@:2}")" >/dev/null
    exit
    ;;
  call)
    load
    args="${3:-}"
    rpc "${2:?usage: gui-drive.sh call TOOL [JSON]}" "${args:-"{}"}"
    exit
    ;;
  eval)
    load
    rpc js_eval "$(JS="${2:?usage: gui-drive.sh eval JS}" bun -e 'console.log(JSON.stringify({ js: process.env.JS }))')"
    exit
    ;;
  shot)
    load
    out="${2:?usage: gui-drive.sh shot FILE.png}"
    case "$out" in /*) ;; *) out="$PWD/$out" ;; esac
    drive Shot "$out" >/dev/null
    exit
    ;;
  frames)
    load
    dir="${2:?usage: gui-drive.sh frames DIR X,Y,W,H SECONDS}"
    case "$dir" in /*) ;; *) dir="$PWD/$dir" ;; esac
    IFS=, read -r fx fy fw fh <<<"${3:?X,Y,W,H}"
    drive Frames "$dir" "json:$fx" "json:$fy" "json:$fw" "json:$fh" "json:${4:?SECONDS}"
    exit
    ;;
  start) ;;
  *)
    echo "usage: scripts/gui-drive.sh [start | eval JS | click AT | move AT | scroll AT DX DY | type TEXT | press CHORD... | pages | page PAGE VERB ... | shot FILE.png | frames DIR X,Y,W,H SECONDS | focus simulated|real | call TOOL [JSON]]" >&2
    exit 2
    ;;
esac

if [ ! -x "$app" ]; then
  echo "gui-drive: $app is not built (make gui-drive)" >&2
  exit 1
fi
if [ -s "$state" ]; then
  live="$(sed -n 's/^GUI_DRIVE_PORT=//p' "$state")"
  if [ -n "$live" ] && curl -s -o /dev/null "http://127.0.0.1:$live/"; then
    echo "gui-drive: already running in this checkout (gui/frontend/.playwright/gui-drive.env)" >&2
    exit 1
  fi
fi

# DRIVE_HOME, never an inherited CODE_FOUNDRY_HOME: a thread's environment may carry its
# daemon's own home.
home="${DRIVE_HOME:-$(mktemp -d /tmp/cf-gui-drive.XXXXXX)}"
mkdir -p "$home"
if [ "$(cd "$home" && pwd -P)" = "$(cd "$HOME" && pwd -P)/.code-foundry" ]; then
  echo "gui-drive: refusing to run on the real home ($home)" >&2
  exit 1
fi
if [ -s "$home/daemon.port" ] && curl -s -o /dev/null "http://127.0.0.1:$(tr -d '[:space:]' <"$home/daemon.port")/"; then
  echo "gui-drive: a daemon already answers on $home; pick another DRIVE_HOME" >&2
  exit 1
fi

port="$(bun -e 'const s = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } }); console.log(s.port); s.stop(true)')"
token="gui-drive-$(openssl rand -hex 16)"
mkdir -p "$fe/.playwright"

gui_pid=""
cleanup() {
  trap - EXIT INT TERM
  # By PID only. The daemon is the one the GUI started on the scratch home: its lock names it,
  # and it is stopped only while it still is this checkout's binary.
  if [ -n "$gui_pid" ]; then kill "$gui_pid" 2>/dev/null || true; fi
  daemon_pid="$(tr -cd '0-9' <"$home/daemon.lock" 2>/dev/null || true)"
  if [ -n "$daemon_pid" ] && ps -p "$daemon_pid" -o command= 2>/dev/null | grep -qF "$root/bin/code-foundry"; then
    kill "$daemon_pid" 2>/dev/null || true
  fi
  rm -f "$state"
}
trap cleanup EXIT
trap 'cleanup; exit 0' INT TERM

# Inside a thread the environment names that thread's daemon: drop it, so the GUI starts its
# own on the scratch home with this checkout's CLI.
env -u CODE_FOUNDRY_ENDPOINT -u CODE_FOUNDRY_TOKEN -u CODE_FOUNDRY_THREAD -u CODE_FOUNDRY_PAGES \
  CODE_FOUNDRY_HOME="$home" CODE_FOUNDRY_BIN="$root/bin/code-foundry" \
  WAILS_MCP_PORT="$port" WAILS_MCP_TOKEN="$token" WAILS_MCP_HIDE_CURSOR=1 \
  "$app" >"$fe/.playwright/gui-drive.log" 2>&1 &

for _ in $(seq 1 120); do
  curl -s -o /dev/null "http://127.0.0.1:$port/" && break
  sleep 0.25
done
# The GUI starts itself again as its own responsible process (gui/responsible_darwin.go), so
# the process to drive and to stop is the one that listens, not the one started here.
gui_pid="$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null | head -1)"
if [ -z "$gui_pid" ]; then
  echo "gui-drive: the GUI did not come up (gui/frontend/.playwright/gui-drive.log)" >&2
  exit 1
fi

{
  echo "GUI_DRIVE_PORT=$port"
  echo "GUI_DRIVE_TOKEN='$token'"
  echo "GUI_DRIVE_PID=$gui_pid"
  echo "GUI_DRIVE_HOME='$home'"
} >"$state"

echo "gui-drive: the GUI (pid $gui_pid) on home $home, driven on :$port"
echo "gui-drive: scripts/gui-drive.sh eval 'return document.title'"
echo "gui-drive: prefix every bin/code-foundry call with CODE_FOUNDRY_HOME='$home'"

while kill -0 "$gui_pid" 2>/dev/null; do sleep 1; done
