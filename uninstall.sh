#!/usr/bin/env bash
#
# Removes the system integration installed by react-drm.
# Project files, dependencies and user group memberships are left unchanged.
#
# Author: André Eikmeyer (dev@deqrocks)
# Date: 2026-06-14
#
# This script is provided without warranty. Use it at your own risk.
# The author and project contributors are not responsible for data loss,
# hardware damage, system failure, or any other consequences of its use.

set -Eeuo pipefail
shopt -s nullglob

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
SERVICE_FILE="$HOME/.config/systemd/user/react-drm.service"
UDEV_RULE="/etc/udev/rules.d/99-react-drm.rules"
LEGACY_UDEV_RULE="/etc/udev/rules.d/99-react-drm-uinput.rules"
UINPUT_MODULES_LOAD_FILE="/etc/modules-load.d/react-drm-uinput.conf"
CONFIG_GUI_LAUNCHER="$HOME/.local/share/applications/react-drm-config-gui.desktop"
TBC_SERVICE_FILE="$HOME/.config/systemd/user/touchbar-control.service"
TBC_LAUNCHER="$HOME/.local/share/applications/touchbar-control.desktop"
INSOMNIA_SERVICE_FILE="$HOME/.config/systemd/user/insomnia.service"
INSOMNIA_CLI_LINK="$HOME/.local/bin/insomnia"

GUI_MODE=0

json_escape() {
  local s=$1
  s=${s//\\/\\\\}
  s=${s//\"/\\\"}
  s=${s//$'\n'/\\n}
  s=${s//$'\t'/\\t}
  printf '%s' "$s"
}

gui_phase() {
  [[ $GUI_MODE -eq 1 ]] || return 0
  printf '{"type":"phase","name":"%s","status":"%s"}\n' "$1" "$2"
}

gui_ask() {
  printf '{"type":"question","kind":"%s"}\n' "$1"
  local line
  IFS= read -r line || fail "no answer received from the GUI"
  GUI_ANSWER=$(printf '%s' "$line" | sed -n 's/.*"answer" *: *"\([^"]*\)".*/\1/p')
}

privileged() {
  if [[ $GUI_MODE -eq 1 ]]; then pkexec "$@"; else sudo "$@"; fi
}

info(){
  if [[ $GUI_MODE -eq 1 ]]; then
    printf '{"type":"log","phase":"uninstall","level":"info","text":"%s"}\n' "$(json_escape "$*")"
  else
    printf '[uninstall] %s\n' "$*"
  fi
}
fail(){
  if [[ $GUI_MODE -eq 1 ]]; then
    printf '{"type":"error","phase":"uninstall","message":"%s"}\n' "$(json_escape "$1")"
  else
    printf '[uninstall] error: %s\n' "$1" >&2
  fi
  exit 1
}
on_error_trap() {
  local line=$1 cmd=$2
  if [[ $GUI_MODE -eq 1 ]]; then
    printf '{"type":"error","phase":"uninstall","message":"%s"}\n' "$(json_escape "line $line: $cmd")"
  else
    printf '[uninstall] fatal: line %s: %s\n' "$line" "$cmd" >&2
  fi
  exit 1
}
trap 'on_error_trap "$LINENO" "$BASH_COMMAND"' ERR

confirm_uninstall() {
  local answer cmd
  [[ $EUID -ne 0 ]] || fail "run this script as your regular user, not as root"
  for cmd in systemctl udevadm; do
    command -v "$cmd" >/dev/null 2>&1 || fail "required command is missing: $cmd"
  done
  systemctl --user show-environment >/dev/null ||
    fail "unable to connect to the systemd user manager"
  if [[ $GUI_MODE -eq 1 ]]; then
    # install-gui's Confirm screen already showed this disclosure and got
    # consent before spawning this process; nothing more to ask here.
    command -v pkexec >/dev/null 2>&1 || fail "pkexec is required for the graphical uninstaller"
    return
  fi
  command -v sudo >/dev/null 2>&1 || fail "required command is missing: sudo"
  cat <<'EOF'
This removes the react-drm user service and udev rules and restores the
firmware Touch Bar interface. It also removes the touchbar-control editor
service and launchers, the Insomnia stay-awake service and CLI, and the
Touch Bar recovery services if installed.

Project files, npm dependencies, system packages and video/input group
memberships are not removed.
EOF
  printf '\nType UNINSTALL to continue, or anything else to cancel: '
  IFS= read -r answer || fail "uninstallation cancelled"
  [[ "$answer" == UNINSTALL ]] || fail "uninstallation cancelled"
  sudo -v || fail "unable to acquire administrative privileges"
}

control_center_running() {
  local proc cwd cmdline
  for proc in /proc/[0-9]*; do
    cwd=$(readlink "$proc/cwd" 2>/dev/null) || continue
    [[ "${cwd##*/}" == linux-touchbar-control-center ]] || continue
    cmdline=$(tr '\0' ' ' <"$proc/cmdline" 2>/dev/null) || continue
    [[ "$cmdline" == *index.tsx* ]] && return 0
  done
  return 1
}

remove_service() {
  if [[ -e "$SERVICE_FILE" ]] ||
    systemctl --user is-active --quiet react-drm.service ||
    systemctl --user is-enabled --quiet react-drm.service; then
    info "Stopping and disabling react-drm.service"
    systemctl --user disable --now react-drm.service
  fi
  systemctl --user is-active --quiet react-drm.service &&
    fail "react-drm.service did not stop"
  control_center_running &&
    fail "a manually started react-drm control center is still running"

  info "Restoring the firmware Touch Bar interface"
  [[ -x "$SCRIPT_DIR/system/react-drm-tb-detach" ]] ||
    fail "system/react-drm-tb-detach is missing or not executable"
  "$SCRIPT_DIR/system/react-drm-tb-detach" ||
    fail "unable to restore the firmware Touch Bar interface"

  rm -f "$SERVICE_FILE"
  systemctl --user daemon-reload
}

remove_udev_rules() {
  info "Removing react-drm udev rules"
  privileged rm -f "$UDEV_RULE" "$LEGACY_UDEV_RULE"
  privileged rm -f "$UINPUT_MODULES_LOAD_FILE"
  privileged udevadm control --reload
  privileged udevadm trigger --action=add --subsystem-match=usb --subsystem-match=backlight
  privileged udevadm trigger --action=add --subsystem-match=misc --sysname-match=uinput
}

remove_touchbar_control() {
  if [[ -e "$TBC_SERVICE_FILE" ]]; then
    info "Removing the touchbar-control user service"
    systemctl --user disable --now touchbar-control.service 2>/dev/null || true
    rm -f "$TBC_SERVICE_FILE"
    systemctl --user daemon-reload
  fi
  [[ -e "$TBC_LAUNCHER" ]] && { info "Removing the touchbar-control launcher"; rm -f "$TBC_LAUNCHER"; }
  return 0
}

remove_insomnia() {
  if [[ -e "$INSOMNIA_SERVICE_FILE" ]] ||
    systemctl --user is-active --quiet insomnia.service 2>/dev/null ||
    systemctl --user is-enabled --quiet insomnia.service 2>/dev/null; then
    info "Stopping and disabling insomnia.service"
    systemctl --user disable --now insomnia.service 2>/dev/null || true
  fi

  info "Running insomnia crash/state recovery"
  if [[ -f "$SCRIPT_DIR/insomnia/dist/recover.js" ]]; then
    node "$SCRIPT_DIR/insomnia/dist/recover.js" 2>/dev/null || true
  elif [[ -x "$INSOMNIA_CLI_LINK" ]]; then
    "$INSOMNIA_CLI_LINK" recover 2>/dev/null || true
  fi

  rm -f "$INSOMNIA_SERVICE_FILE"
  rm -f "$INSOMNIA_CLI_LINK"
  systemctl --user daemon-reload
  return 0
}

# Only present after ./install.sh install --with-recovery.
remove_recovery_hooks() {
  [[ -e /etc/systemd/system/touchbar-recover.service || -e /usr/local/sbin/react-drm-recover || -e /usr/local/sbin/insomnia-power ]] || return 0
  info "Removing the Touch Bar recovery services"
  privileged "$SCRIPT_DIR/packaging/install-recovery.sh" --remove
}

remove_config_gui_launcher() {
  [[ -e "$CONFIG_GUI_LAUNCHER" ]] || return 0
  info "Removing config editor launcher"
  rm -f "$CONFIG_GUI_LAUNCHER"
}

launch_wizard() {
  [[ $EUID -ne 0 ]] || fail "run this script as your regular user, not as root"
  [[ -x "$SCRIPT_DIR/node_modules/.bin/electron" && -f "$SCRIPT_DIR/install-gui/dist/main/main.js" ]] ||
    fail "the graphical installer isn't built yet; run './install.sh wizard' once first, or use the terminal flow: ./uninstall.sh"
  info "Launching the graphical uninstaller"
  REACT_DRM_REPO_DIR="$SCRIPT_DIR" exec "$SCRIPT_DIR/node_modules/.bin/electron" "$SCRIPT_DIR/install-gui" --mode=uninstall
}

main() {
  case "${1:-uninstall}" in
    uninstall)
      [[ "${2:-}" == --gui ]] && GUI_MODE=1
      gui_phase uninstall start
      confirm_uninstall
      remove_insomnia
      remove_touchbar_control
      remove_service
      remove_udev_rules
      remove_recovery_hooks
      remove_config_gui_launcher
      info "Uninstallation completed successfully"
      gui_phase uninstall done
      [[ $GUI_MODE -eq 1 ]] && printf '{"type":"done"}\n'
      ;;
    wizard) launch_wizard ;;
    *) printf 'usage: %s [uninstall|wizard]\n' "${0##*/}" >&2; return 2 ;;
  esac
}

main "$@"
