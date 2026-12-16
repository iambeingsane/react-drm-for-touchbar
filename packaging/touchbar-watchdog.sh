#!/bin/bash
# Touch Bar stale-panel watchdog.
#
# The appletbdrm driver can stop transmitting framebuffer updates (the panel
# freezes on an old frame while the renderer is healthy — see
# TROUBLESHOOTING.md issue 10). When that happens the kernel logs
#   appletbdrm 5-6:2.1: [drm] *ERROR* Failed to send message (-110)
# repeatedly. This watchdog tails the kernel log for that signature and, on a
# hit, runs the fix: react-drm-recover (rebind appletbdrm + restart react-drm).
#
# Signatures that trigger recovery (changed 2026-12-10, see
# docs/DIAGNOSTIC-FIXES-2026-12-10.md in the my-t2-fix repo):
#   - "Failed to send message (-110)"   stale panel / iBridge timeout
#   - "Failed to read response"         iBridge link desync
#   - "probe with driver appletbdrm failed"
#   - appletbdrm has no DRM card bound  (silent dead bar, Oct-31 finding)
# Deliberately NOT a trigger:
#   - "Failed to send message (-11)"    kernel vmalloc-DMA refusal in
#     t2bce_core (appletbdrm URB buffer). A rebind does not cure it — the
#     error returns within a second — so recovering on it just churns the
#     renderer every cooldown forever. That bug is upstream (kernel); see
#     research/t2linux/04-touchbar.md section 3.
#
# Recovery policy:
#   - Successful recovery: stamp time, cooldown RECOVER_COOLDOWN (default
#     600s), doubling to 1800s / 3600s when >=3 / >=6 recoveries happened in
#     the last hour (circuit breaker against hammering a wedged iBridge).
#   - Failed recovery (exit != 0): retry after 60s, up to 3 consecutive
#     failures, then back off for 1800s (the Oct-31 gap: a failed recovery
#     used to wait out the full cooldown with the bar silently dead).
#   - An intentional Stop is neither a recovery nor a failure.
#   - Every successful recovery is timestamp-logged to $STATE_DIR/recoveries.log so the
#     rate is visible without reading the journal (metric requested in
#     04-touchbar.md section 7).
#
# Runs as a root systemd service.

set -u

LOG_TAG=touchbar-watchdog
RECOVER_COOLDOWN="${RECOVER_COOLDOWN:-600}"
RETRY_DELAY="${RETRY_DELAY:-60}"
MAX_CONSEC_FAILURES="${MAX_CONSEC_FAILURES:-3}"
FAIL_BACKOFF="${FAIL_BACKOFF:-1800}"
WINDOW="${WINDOW:-120s}"
POLL_INTERVAL="${POLL_INTERVAL:-30}"
STATE_DIR=/run/touchbar-watchdog
STAMP="$STATE_DIR/last-recover"
FAIL_STAMP="$STATE_DIR/last-fail"
FAIL_COUNT_FILE="$STATE_DIR/fail-count"
RECOVERIES_LOG="$STATE_DIR/recoveries.log"
SEEN_BOUND="$STATE_DIR/seen-bound"
# Match the Touch Bar driver, not similarly worded messages from other drivers.
PATTERN='appletbdrm.*(Failed to send message \(-110\)|Failed to read response)|probe with driver appletbdrm failed'

log() { logger -t "$LOG_TAG" "$*"; }

driver_bound() {
    local d
    for d in /sys/class/drm/card*/device/driver; do
        [ -e "$d" ] || continue
        [ "$(basename "$(readlink "$d" 2>/dev/null)")" = appletbdrm ] && return 0
    done
    return 1
}

# Count of successful recoveries in the last hour.
recent_recoveries() {
    local now=$1 count=0 ts
    while read -r ts; do
        case "$ts" in (''|*[!0-9]*) continue ;; esac
        [ $((now - ts)) -lt 3600 ] && count=$((count + 1))
    done < "$RECOVERIES_LOG"
    echo "$count"
}

# Print a fault reason and return 0 if a recoverable fault is present now.
fault_reason() {
    local matches
    matches=$(journalctl -k --since "-${WINDOW}" -g "$PATTERN" --quiet -o cat --no-pager 2>/dev/null | wc -l)
    if [ "$matches" -gt 0 ]; then
        echo "kernel-signature ($matches in ${WINDOW})"
        return 0
    fi
    if ! driver_bound; then
        # Ignore the first moments of boot, before udev has probed the
        # driver: only treat "unbound" as a fault once we have seen the
        # bar bound at least once this boot.
        if [ -f "$SEEN_BOUND" ]; then
            echo "appletbdrm-unbound"
            return 0
        fi
    else
        : > "$SEEN_BOUND"
    fi
    return 1
}

# Successful rebinds can be disruptive. Increase the delay under sustained faults.
cooldown_for_recent() {
    if [ "$1" -ge 6 ]; then
        echo 3600
    elif [ "$1" -ge 3 ]; then
        echo 1800
    else
        echo "$RECOVER_COOLDOWN"
    fi
}

record_recovery() {
    local rc=$1 now=$2 recent=$3 fails=$4
    # The locked helper may discover a user Stop after the check above.
    # Do not count a skipped recovery, even in that race.
    if [ "$rc" -eq 3 ]; then
        log "recovery skipped because the Touch Bar is intentionally stopped"
        return 0
    fi

    echo "$now" > "$STAMP"
    if [ "$rc" -eq 0 ]; then
        echo "$now" >> "$RECOVERIES_LOG"
        echo 0 > "$FAIL_COUNT_FILE"
        log "recovery done (exit 0, recoveries_last_hour=$((recent + 1)))"
    else
        fails=$((fails + 1))
        echo "$fails" > "$FAIL_COUNT_FILE"
        echo "$now" > "$FAIL_STAMP"
        log "recovery FAILED (exit $rc, consecutive_failures=$fails of $MAX_CONSEC_FAILURES); retry in ${RETRY_DELAY}s if below max, else backoff ${FAIL_BACKOFF}s"
    fi
}

main() {
    mkdir -p "$STATE_DIR" || return 1
    touch "$RECOVERIES_LOG" || return 1
    log "watching for stale-panel signatures (cooldown ${RECOVER_COOLDOWN}s, retry ${RETRY_DELAY}s x${MAX_CONSEC_FAILURES}, fail-backoff ${FAIL_BACKOFF}s); -11 vmalloc-DMA errors ignored (kernel bug, rebind does not cure)"

    while true; do
        if [ -e /run/t2-touchbar-stopped ]; then
            sleep "$POLL_INTERVAL"
            continue
        fi
        reason=$(fault_reason || true)
        if [ -n "$reason" ]; then
            now=$(date +%s)
            last=$(cat "$STAMP" 2>/dev/null || echo 0)
            fails=$(cat "$FAIL_COUNT_FILE" 2>/dev/null || echo 0)
            lastfail=$(cat "$FAIL_STAMP" 2>/dev/null || echo 0)
            recent=$(recent_recoveries "$now")

            cooldown=$(cooldown_for_recent "$recent")

            allowed=0
            if [ "$fails" -gt 0 ] && [ "$fails" -lt "$MAX_CONSEC_FAILURES" ]; then
                # Failed recovery: short retry instead of full cooldown.
                [ $((now - lastfail)) -ge "$RETRY_DELAY" ] && allowed=1
            elif [ "$fails" -ge "$MAX_CONSEC_FAILURES" ]; then
                # Repeated failures: long backoff, then reset the counter.
                if [ $((now - lastfail)) -ge "$FAIL_BACKOFF" ]; then
                    echo 0 > "$FAIL_COUNT_FILE"; fails=0; allowed=1
                fi
            elif [ $((now - last)) -ge "$cooldown" ]; then
                allowed=1
            fi

            if [ "$allowed" -eq 1 ]; then
                log "fault detected ($reason) - running react-drm-recover --force-rebind (recoveries_last_hour=$recent, cooldown=${cooldown}s, consecutive_failures=$fails)"
                "${RECOVER:-/usr/local/sbin/react-drm-recover}" --force-rebind --skip-when-stopped >>/var/log/touchbar-watchdog-recover.log 2>&1
                record_recovery "$?" "$(date +%s)" "$recent" "$fails"
            fi
        fi
        sleep "${POLL_INTERVAL}"
    done
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
    main "$@"
fi
