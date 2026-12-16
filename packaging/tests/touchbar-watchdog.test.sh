#!/bin/bash
# Offline: no journal, systemd, sysfs or driver access.
set -euo pipefail
cd "$(dirname "$0")/.."
source ./touchbar-watchdog.sh

state=$(mktemp -d)
trap 'rm -rf -- "$state"' EXIT
STAMP=$state/last-recover
FAIL_STAMP=$state/last-fail
FAIL_COUNT_FILE=$state/fail-count
RECOVERIES_LOG=$state/recoveries.log
RECOVER_COOLDOWN=600
log() { :; }

for expected in 0:600 2:600 3:1800 5:1800 6:3600 9:3600; do
    [[ $(cooldown_for_recent "${expected%:*}") == "${expected#*:}" ]]
done

[[ "appletbdrm 4-2:1.0: [drm] Failed to send message (-110)" =~ $PATTERN ]]
[[ "appletbdrm 4-2:1.0: Failed to read response" =~ $PATTERN ]]
[[ "usb 4-2:1.0: probe with driver appletbdrm failed with error -74" =~ $PATTERN ]]
[[ ! "appletbdrm 4-2:1.0: Failed to send message (-11)" =~ $PATTERN ]]
[[ ! "unrelated 4-2:1.0: Failed to read response" =~ $PATTERN ]]

record_recovery 3 1000 0 0
[[ ! -e "$STAMP" && ! -e "$RECOVERIES_LOG" && ! -e "$FAIL_COUNT_FILE" && ! -e "$FAIL_STAMP" ]]
record_recovery 1 1001 0 0
[[ $(<"$STAMP") == 1001 && $(<"$FAIL_COUNT_FILE") == 1 && $(<"$FAIL_STAMP") == 1001 && ! -e "$RECOVERIES_LOG" ]]
record_recovery 3 1002 0 1
[[ $(<"$STAMP") == 1001 && $(<"$FAIL_COUNT_FILE") == 1 ]]
record_recovery 0 1003 0 1
[[ $(<"$STAMP") == 1003 && $(<"$FAIL_COUNT_FILE") == 0 && $(<"$RECOVERIES_LOG") == 1003 ]]
printf '%s\n' 'Watchdog cooldown, signatures, and recovery accounting passed.'
