# Insomnia for Linux

Insomnia keeps your MacBook awake for timed sessions, blocking lid-close sleep,
saving power while the lid is closed, and safely stepping down or ending the
session if battery or CPU temperature cross safety thresholds.

It is controlled from the CLI (`insomnia`), the Touch Bar (via the `eye` button),
and runs as a systemd user service with crash recovery.

---

## What it does

1. **Stay-awake sessions:**
   Prevents sleep when the lid is closed by acquiring a user-level inhibitor:
   `systemd-inhibit --what=handle-lid-switch:sleep:idle --mode=block`
   No root privileges are needed to block lid sleep.

2. **Lid-closed power saving:**
   When the lid is closed during an active session, Insomnia automatically:
   - Turns off the display (via `niri msg action power-off-monitors`)
   - Dims the keyboard backlight to 0 (`/sys/class/leds/:white:kbd_backlight/brightness`)
   - Mutes audio output (`wpctl set-mute @DEFAULT_AUDIO_SINK@ 1`)
   - Pauses heavy background/chat apps with `SIGSTOP` (e.g. Slack, Discord, WhatsApp)
   When the lid opens or the session ends, everything is restored to its exact previous state.

3. **Battery & heat safety:**
   - **Battery low-power:** on battery below 40%, switches the CPU to power-saving mode
     (`powersave` governor, `power` EPP) via the narrow root helper `/usr/local/sbin/insomnia-power`.
   - **Battery critical:** below 10%, ends the session and restores lid-close sleep.
   - **CPU hot:** at 90°C, engages power-saving mode.
   - **CPU critical:** at 97°C, ends the session immediately.
   - On AC power, battery rules are ignored, but heat rules always remain active.

4. **Crash recovery & undo journal:**
   Before changing hardware or process state, Insomnia writes the intended undo action
   to an on-disk journal (`$XDG_STATE_HOME/insomnia/journal.json`). If the daemon is
   killed or the system reboots, `insomnia recover` (and the service's `ExecStopPost`)
   replays the journal, restores hardware state, unfreezes apps, and kills orphaned
   inhibitors.

5. **Touch Bar integration:**
   The `eye` button in the right cluster provides:
   - One-tap stay-awake durations: `1h`, `2h`, `4h`, `∞` (forever)
   - Live remaining time countdown and session cancel (`✕ end`)
   - **Bar off mode:** blanks the Touch Bar display to save battery while keeping touch targets responsive.

---

## CLI

```sh
insomnia start <duration>   # start a stay-awake session (e.g. 30m, 2h, 1h30m, 1d, forever)
insomnia add <duration>     # extend an active session
insomnia stop               # stop session; restore sleep and previous state
insomnia status [--json]    # print status (remaining time, battery %, temp, CPU power mode)
insomnia recover [--json]   # undo journaled state, unfreeze apps, kill orphan inhibitors
```

Exit codes:
- `0`: success
- `1`: daemon not reachable or recovery failed
- `2`: invalid arguments or usage error
- `3`: daemon rejected request

---

## Configuration

Configuration is loaded from `~/.config/insomnia/config.json`. If missing, it is created
automatically with the documented defaults:

```json
{
  "lidClosed": {
    "displayOff": true,
    "keyboardLightOff": true,
    "mute": true,
    "freezeApps": [
      "slack",
      "discord",
      "whatsapp"
    ]
  },
  "safety": {
    "lowPowerBelow": 40,
    "endBelow": 10,
    "hotC": 90,
    "criticalC": 97
  },
  "lid": {
    "lockOnClose": true,
    "suspendAfterMin": 5
  }
}
```

- **`lid.lockOnClose`**: boolean (default `true`). Locks the screen via DankMaterialShell (`dms ipc call lock lock`) immediately on lid close. Set to `false` to disable auto-locking.
- **`lid.suspendAfterMin`**: number in minutes (default `5`). When the lid closes without an active Insomnia session, or when an active session ends with the lid closed, suspends the laptop after this delay. Set to `0` to suspend immediately upon lid close. While an active Insomnia session is running, the laptop never suspends on lid close.
- Any missing or invalid key safely falls back to its default without crashing.
- `freezeApps` only freezes processes belonging to your own user; system daemons, root processes,
  and the desktop shell itself are never touched.

---

## What gets restored

- **Display power:** restored to on when lid opens or session ends.
- **Keyboard light:** restored to the brightness level captured before lid close.
- **Audio mute:** unmuted only if it was unmuted before lid close (does not unmute if already muted).
- **Frozen applications:** sent `SIGCONT` in reverse order; PID-reuse protection checks process
  start time to prevent resuming an unrelated process.
- **CPU power mode:** CPU governor and energy-performance-preference (EPP) restored to their
  exact saved values from before power-save was engaged.

---

## Architecture & Privileges

```
insomnia/
  src/daemon.ts         user systemd service (owns socket, session timer, inhibitor)
  src/cli.ts            CLI command interface (~/.local/bin/insomnia)
  src/protocol.ts       JSON lines over $XDG_RUNTIME_DIR/insomnia.sock (mode 0600)
  src/journal.ts        undo journal ($XDG_STATE_HOME/insomnia/journal.json)
  src/lidActions.ts     display/keyboard/mute/freeze logic
  src/rules.ts          battery & temperature hysteresis rules
  src/recover.ts        crash recovery logic
  root/insomnia-power   narrow privileged helper (powersave / restore CPU state)
```

- **User service:** runs under `systemd --user` as your regular user.
- **Root helper:** `/usr/local/sbin/insomnia-power` is the only privileged component,
  invoked via `sudo -n /usr/local/sbin/insomnia-power save|restore`. It is restricted by
  `/etc/sudoers.d/insomnia` to those two subcommands with no arguments.
