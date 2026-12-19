#!/usr/bin/env bash
# The real app, on a virtual screen, with a known key: where may the key be, and where must it not?
#   scripts/window-check.sh <navvied program>      (the app must be built with --features test-hooks)
# Needs Xvfb, xdotool, curl, ss, dbus-launch. Linux only: macOS and Windows have no virtual screen to run this on.
set -uo pipefail
HERE=$(cd "$(dirname "$0")/.." && pwd)
APP=${NAVVIED_DESKTOP_APP:-$HERE/target/debug/navvied-desktop}
NAV=$(cd "$(dirname "${1:?usage: window-check.sh <navvied program>}")" && pwd)/$(basename "$1")
[ -x "$APP" ] && [ -x "$NAV" ] || { echo "missing: $APP or $NAV" >&2; exit 2; }
WORK=$(mktemp -d); HOMEDIR=$WORK/home; mkdir -p "$HOMEDIR/.config/navvied"
# The program offers free hosted models by default; this check is about the app, so it must not reach for the network.
echo '{"guestModels":false,"models":{}}' > "$HOMEDIR/.config/navvied/config.json"
fails=0; pids=()
ok()   { echo "ok    $1"; }
fail() { echo "FAIL  $1"; fails=$((fails + 1)); }
check(){ local name=$1; shift; if "$@"; then ok "$name"; else fail "$name"; fi; }
cleanup() { for p in "${pids[@]}"; do kill "$p" 2>/dev/null; done; [ -n "${ENGINE:-}" ] && kill -9 "$ENGINE" 2>/dev/null; rm -rf "$WORK"; }
trap cleanup EXIT

d=90; while [ -e /tmp/.X$d-lock ]; do d=$((d + 1)); done
Xvfb :$d -screen 0 1280x800x24 >"$WORK/xvfb.log" 2>&1 & pids+=($!)
export DISPLAY=:$d; sleep 2
eval "$(dbus-launch --sh-syntax)"; pids+=("$DBUS_SESSION_BUS_PID")

export HOME=$HOMEDIR XDG_CONFIG_HOME=$HOMEDIR/.config XDG_DATA_HOME=$HOMEDIR/.local/share XDG_STATE_HOME=$HOMEDIR/.local/state XDG_CACHE_HOME=$HOMEDIR/.cache
export NAVVIED_BIN=$NAV WEBKIT_DISABLE_DMABUF_RENDERER=1 WEBKIT_DISABLE_COMPOSITING_MODE=1 GDK_BACKEND=x11
"$APP" >"$WORK/app.out" 2>&1 & APP_PID=$!; pids+=("$APP_PID")
ID=$(sed -n 's/.*"identifier": *"\([^"]*\)".*/\1/p' "$HERE/src-tauri/tauri.conf.json")
REGISTRY=$HOMEDIR/.local/state/navvied/engine.json

waitfor() { for _ in $(seq 1 120); do eval "$1" && return 0; sleep 0.25; done; return 1; }
recorded() { sed -n "s/.*\"$1\": *\([0-9]*\).*/\1/p" "$REGISTRY" 2>/dev/null | head -1; }
recorded_key() { sed -n 's/.*"token": *"\([^"]*\)".*/\1/p' "$REGISTRY" 2>/dev/null | head -1; }
is_engine() { [ -n "$1" ] && tr '\0' ' ' < /proc/"$1"/cmdline 2>/dev/null | grep -qF "$(basename "$NAV") engine"; }
parent_of() { awk '{print $4}' /proc/"$1"/stat 2>/dev/null; }

check "the app starts the engine" waitfor 'ENGINE=$(recorded pid); is_engine "$ENGINE"'
is_engine "${ENGINE:-}" || { echo "the engine never started; app output:"; tail -5 "$WORK/app.out"; exit 1; }
check "the engine is a process of its own, not a child of the app" [ "$(parent_of "$ENGINE")" != "$APP_PID" ]
check "the registry is readable by its owner only" [ "$(stat -c %a "$REGISTRY")" = 600 ]
PORT=$(recorded port); KEY=$(recorded_key)
[ -n "$PORT" ] && [ -n "$KEY" ] || { echo "the registry names no port or key"; exit 1; }
sleep 4

# The key reaches curl on standard input, so it is on no command line, not even for a moment.
code() { local key=$1; shift; { [ -n "$key" ] && printf 'header = "Authorization: Bearer %s"\n' "$key"; true; } | curl -s -K - -o /dev/null -w '%{http_code}' "$@"; }
check "no key: refused"                [ "$(code "" "http://127.0.0.1:$PORT/api/info")" = 401 ]
check "a wrong key: refused"           [ "$(code not-the-right-key-at-all "http://127.0.0.1:$PORT/api/info")" = 401 ]
check "the engine's key: accepted"     [ "$(code "$KEY" "http://127.0.0.1:$PORT/api/info")" = 200 ]
check "a foreign Host header: refused" [ "$(code "$KEY" -H 'Host: evil.example' "http://127.0.0.1:$PORT/api/info")" = 403 ]
listens_on_loopback_only() {
  local mine; mine=$(ss -ltnH | awk -v p=":$PORT" '$4 ~ p "$" { print $4 }')
  [ -n "$mine" ] && ! printf '%s\n' "$mine" | grep -qv '^127\.0\.0\.1:'
}
check "the engine listens on the loopback address only" listens_on_loopback_only
connected() { [ "$(ss -tn state established "( sport = :$1 )" | tail -n +2 | wc -l)" -ge 1 ]; }
check "the page is connected with the key (a socket is open to the engine)" waitfor 'connected "$PORT"'

nowhere() {
  local found=0
  grep -rIl --exclude="$(basename "$REGISTRY")" -- "$KEY" "$HOMEDIR" 2>/dev/null | grep -q . && { echo "      in files under the app's home"; found=1; }
  grep -q -- "$KEY" "$WORK/app.out" && { echo "      in the app's own output"; found=1; }
  # The key goes to awk through the environment: a pipeline whose own command line held the key would find itself.
  local hits; hits=$(ps -eo pid,ppid,args | K=$KEY awk 'index($0, ENVIRON["K"]) { gsub(ENVIRON["K"], "<key>"); print substr($0, 1, 170) }')
  [ -n "$hits" ] && { echo "      on a command line:"; printf '%s\n' "$hits" | sed 's/^/        /'; found=1; }
  for w in $(xdotool search --name . 2>/dev/null); do xdotool getwindowname "$w" 2>/dev/null; done | grep -qF -- "$KEY" && { echo "      in a window title"; found=1; }
  grep -qF -- "$KEY" /proc/"$APP_PID"/cmdline && { echo "      in the app's command line"; found=1; }
  return $found
}
check "the key is in no log, setting, storage file but the registry, output, command line or window title" nowhere

# A search that never finds anything proves nothing: plant the key and make sure the search sees it.
echo "$KEY" > "$HOMEDIR/planted.txt"
if nowhere >/dev/null; then fail "the search finds a key that is planted"; else ok "the search finds a key that is planted"; fi
rm -f "$HOMEDIR/planted.txt"

OLD=$ENGINE
kill -9 "$OLD"
check "after a crash the app starts the engine again" waitfor 'N=$(recorded pid); [ -n "$N" ] && [ "$N" != "$OLD" ] && is_engine "$N" && ENGINE=$N'
PORT=$(recorded port); KEY=$(recorded_key)
check "the page is connected to the new engine" waitfor 'connected "$PORT"'
check "the new engine's key is accepted" [ "$(code "$KEY" "http://127.0.0.1:$PORT/api/info")" = 200 ]
sleep 3
check "the key is still nowhere it must not be after the restart" nowhere

kill -9 "$APP_PID"; wait "$APP_PID" 2>/dev/null
sleep 2
check "when the app is closed, the engine keeps running (it is not the app's)" is_engine "$ENGINE"

[ "$fails" = 0 ] && echo "all window checks passed" || echo "$fails window check(s) failed"
exit $((fails > 0))
