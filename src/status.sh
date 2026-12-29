#!/usr/bin/env bash
# status.sh — Monitor pane status, detect idle/done VPs, report progress
# Sourced by the CEO orchestrator

# Colors
RED=$'\033[0;31m'; GREEN=$'\033[0;32m'; YELLOW=$'\033[0;33m'
CYAN=$'\033[0;36m'; DIM=$'\033[2m'; BOLD=$'\033[1m'; NC=$'\033[0m'

# Roles not started yet because a role in their depends_on is not done, one per line. orchestrate.sh sets it.
AGENTSWARM_WAITING="${AGENTSWARM_WAITING:-}"
# The swarm's name, its polls so far and its start time (epoch seconds), for the status file. orchestrate.sh sets them.
AGENTSWARM_NAME="" AGENTSWARM_POLLS=0 AGENTSWARM_STARTED=""

is_waiting() {
  case $'\n'"$AGENTSWARM_WAITING"$'\n' in *$'\n'"$1"$'\n'*) return 0 ;; esac
  return 1
}

# Exit 0 when the pane text on stdin holds the DONE line of role $1, whose prompt is $2: the same rule as isDoneSignal in
# vp.ts. In Python, because grep knows the letters of other alphabets only in a UTF-8 locale.
pane_has_signal() {
  python3 -c "
import os, sys
role, prompt = (os.fsencode(a).decode('utf-8', 'replace') for a in sys.argv[1:])
lines = sys.stdin.buffer.read().decode('utf-8', 'replace').split('\n')
signal = role + ': DONE'
def letters(text): return ''.join(c for c in text if c.isalnum())
# A long prompt is wrapped, so its own signal can stand alone on a line. Such a line has the prompt's words above it.
mark = letters(signal)
parts = letters(prompt).split(mark)
asked = [mark.join(parts[:n])[-40:] for n in range(1, len(parts))]
for i, line in enumerate(lines):
    text = line.strip()
    if text[-1:] in ('.', '!'): text = text[:-1]
    if not text.endswith(signal) or letters(text[:-len(signal)]): continue
    above = letters(''.join(lines[:i]))
    if not any(words and (above.endswith(words) or words.endswith(above)) for words in asked): sys.exit(0)
sys.exit(1)
" "$1" "$2"
}

# Check if a pane has output the DONE signal
# Returns 0 if done, 1 if still running
check_pane_done() {
  local session="$1" pane="$2" role="$3"

  # A role seen done stays done, as in ceo.ts: its line may scroll away before the next poll. Kept in AS_DONE_<pane>.
  local done_var="AS_DONE_${pane}" prompt_var="AS_PROMPT_${pane}"
  if [ -n "${!done_var-}" ]; then return 0; fi

  # Capture last 50 lines from the pane
  local output
  output=$(tmux capture-pane -t "=${session}:0.${pane}" -p -S -50 2>/dev/null || echo "")

  # The signal must be a whole line (after a reply bullet, before a full stop): the pane also shows the
  # prompt, which says 'Say "{Role}: DONE" when finished', and that must not count.
  case "$output" in *"${role}: DONE"*) ;; *) return 1 ;; esac
  if pane_has_signal "$role" "${!prompt_var-}" <<< "$output"; then
    printf -v "$done_var" '%s' 1
    return 0  # Done
  fi
  return 1  # Still running
}

# Check if a pane is idle: its last 30 lines have not changed for more than N seconds.
# tmux keeps no activity time per pane, so each look is kept in AS_SEEN_<pane> (its time in AS_SEEN_AT_<pane>) and
# compared with the next. The runner's loop calls this directly, so the two variables last between polls.
check_pane_idle() {
  local session="$1" pane="$2" idle_timeout="$3"
  local seen="AS_SEEN_${pane}" at="AS_SEEN_AT_${pane}" output now
  output=$(tmux capture-pane -t "=${session}:0.${pane}" -p -S -30 2>/dev/null) || return 1  # Can't determine
  now=$(date +%s)

  if [ -z "${!at-}" ] || [ "${!seen-}" != "$output" ]; then
    printf -v "$seen" '%s' "$output"
    printf -v "$at" '%s' "$now"
    return 1  # New output: active
  fi
  [ $((now - ${!at})) -gt "$idle_timeout" ]  # 0 when idle
}

# Get the last N lines from a pane
get_pane_output() {
  local session="$1" pane="$2" lines="${3:-10}"
  tmux capture-pane -t "=${session}:0.${pane}" -p -S "-${lines}" 2>/dev/null || echo "(no output)"
}

# Check if a pane's process is still alive
check_pane_alive() {
  local session="$1" pane="$2"
  tmux list-panes -t "=${session}:0" -F '#{pane_index} #{pane_pid}' 2>/dev/null | \
    awk -v p="$pane" '$1 == p { print $2 }' | \
    while read -r pid; do
      kill -0 "$pid" 2>/dev/null && return 0
    done
  return 1
}

# Print status dashboard for all VPs
print_status() {
  local session="$1" idle_timeout="$2"
  shift 2
  # Remaining args: "role:pane" pairs
  local vp_specs=("$@")

  echo ""
  echo "${CYAN}${BOLD}agentswarm status${NC} ${DIM}$(date '+%H:%M:%S')${NC}"
  echo "${DIM}$( printf '─%.0s' {1..50} )${NC}"

  local all_done=true
  local done_count=0
  local total=${#vp_specs[@]}

  for spec in "${vp_specs[@]}"; do
    local role="${spec%:*}"  # up to the last colon: a role may hold one itself
    local pane="${spec##*:}"

    local status_icon status_color status_text

    if is_waiting "$role"; then
      status_icon="○"
      status_color="$DIM"
      status_text="PENDING"
      all_done=false
    elif check_pane_done "$session" "$pane" "$role"; then
      status_icon="✓"
      status_color="$GREEN"
      status_text="DONE"
      done_count=$((done_count + 1))
    elif check_pane_idle "$session" "$pane" "$idle_timeout"; then
      status_icon="⏸"
      status_color="$YELLOW"
      status_text="IDLE"
      all_done=false
    else
      status_icon="▶"
      status_color="$CYAN"
      status_text="RUNNING"
      all_done=false
    fi

    printf "  ${status_color}${status_icon}${NC}  %-20s ${status_color}%-8s${NC} ${DIM}pane %s${NC}\n" \
      "$role" "$status_text" "$pane"
  done

  echo ""
  echo "  ${BOLD}Progress: ${done_count}/${total} VPs complete${NC}"

  if $all_done; then
    echo "  ${GREEN}${BOLD}All VPs finished.${NC}"
    return 0
  fi
  return 1
}

# Wait for a specific VP to finish (used for dependency resolution)
wait_for_vp() {
  local session="$1" pane="$2" role="$3" timeout="${4:-600}"
  local start
  start=$(date +%s)

  while true; do
    if check_pane_done "$session" "$pane" "$role"; then
      return 0
    fi

    local elapsed=$(( $(date +%s) - start ))
    if [ "$elapsed" -gt "$timeout" ]; then
      echo "${YELLOW}[agentswarm] Timeout waiting for ${role} (${timeout}s)${NC}" >&2
      return 1
    fi

    sleep 10
  done
}

# True when every role in $2 (one per line) has printed its DONE line in its own pane. The remaining args are the
# swarm's "role:pane" pairs. A role that is not in the swarm is never done.
deps_done() {
  local session="$1" deps="$2" dep spec found
  shift 2
  while IFS= read -r dep; do
    if [ -z "$dep" ]; then continue; fi
    found=false
    for spec in "$@"; do
      if [ "${spec%:*}" = "$dep" ]; then
        found=true
        check_pane_done "$session" "${spec##*:}" "$dep" || return 1
      fi
    done
    $found || return 1
  done <<< "$deps"
  return 0
}

# Make text safe inside a JSON string: control characters become spaces, a quote or a backslash is escaped.
json_text() {
  printf '%s' "$1" | tr '\001-\037\177' ' ' | sed 's/[\\"]/\\&/g'
}

# Write status to a JSON file (for programmatic consumption). `agentswarm status` in ceo.ts reads the same fields.
write_status_json() {
  local session="$1" outfile="$2" idle_timeout="$3"
  shift 3
  local vp_specs=("$@")

  local json='{"timestamp":"'"$(date -u +%Y-%m-%dT%H:%M:%SZ)"'","session":"'"$(json_text "$session")"'","vps":['
  local first=true all_done=true now
  now=$(date +%s)

  for spec in "${vp_specs[@]}"; do
    local role="${spec%:*}"
    local pane="${spec##*:}"
    local status="running"

    if is_waiting "$role"; then
      status="pending"
    elif check_pane_done "$session" "$pane" "$role"; then
      status="done"
    elif check_pane_idle "$session" "$pane" "$idle_timeout"; then
      status="idle"
    fi

    $first || json+=","
    first=false
    [ "$status" = "done" ] || all_done=false
    json+='{"role":"'"$(json_text "$role")"'","pane":'"$pane"',"status":"'"$status"'"}'
  done

  json+='],"swarmName":"'"$(json_text "${AGENTSWARM_NAME:-$session}")"'","pollCount":'"$AGENTSWARM_POLLS"
  json+=',"allDone":'"$all_done"',"elapsedMs":'"$(( (now - ${AGENTSWARM_STARTED:-$now}) * 1000 ))"'}'
  # Written to a temporary file, then renamed, so a reader never sees a half-written file.
  echo "$json" > "$outfile.tmp" && mv -f "$outfile.tmp" "$outfile"
}
