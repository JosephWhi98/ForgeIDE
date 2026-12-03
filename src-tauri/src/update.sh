#!/bin/bash
# Swaps the installed Forge.app for the staged one, then starts it again. Run by Forge itself as it quits (update.rs).
# usage: bash -c <this script> forge-update <pid-to-wait-for> <stage-dir containing Forge.app> <path-of-installed-app>
trap '' HUP
PID="$1"; STAGE="$2"; APP="$3"
LOG="${TMPDIR:-/tmp}/forge-update.log"
{
  echo "$(date) swap $APP <- $STAGE (waiting for $PID)"
  for i in $(seq 1 100); do kill -0 "$PID" 2>/dev/null || break; sleep 0.3; done
  OLD="$APP.old.$$"
  if mv "$APP" "$OLD"; then
    if mv "$STAGE/Forge.app" "$APP"; then rm -rf "$OLD"; echo "swapped"; else echo "move failed, rolling back"; mv "$OLD" "$APP"; fi
  else echo "could not move the old app aside"; fi
  xattr -dr com.apple.quarantine "$APP" 2>/dev/null
  D="$(dirname "$STAGE")"; [ "$(basename "$D")" = update ] && rm -rf "$D"
  open "$APP"
} >>"$LOG" 2>&1
