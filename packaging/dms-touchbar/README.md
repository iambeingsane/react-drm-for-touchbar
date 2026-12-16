# Optional Touch Bar tile for DankMaterialShell

This integration is for T2 systems with DankMaterialShell and an existing
**system** `react-drm.service` that already runs
`/usr/local/sbin/react-drm-recover --no-restart` as its `ExecStartPre` hook.
It does not apply to the default **user** service installed by `install.sh`.
The recovery helper and watchdog must be from the same release as the tile.

The **Restart** action stops the renderer before rebinding the driver, then
starts a fresh display session. The **Stop** action blanks the display and
suppresses automatic recovery until you select **Start** or reboot.

On an existing system-service setup:

1. Install [`t2-touchbar-mode`](t2-touchbar-mode) as a root-owned executable
   at `/usr/local/sbin/t2-touchbar-mode`. Install [`40-touchbar-mode.conf`](40-touchbar-mode.conf)
   under `/etc/systemd/system/react-drm.service.d/` and reload the systemd daemon.
2. With `visudo`, allow your desktop user's account to run the helper as root
   for **exactly** its `on` and `off` arguments without a password. Example
   (replace `your-user` with the desktop account, and do not grant a wildcard):

   ```sudoers
   your-user ALL=(root) NOPASSWD: /usr/local/sbin/t2-touchbar-mode on, /usr/local/sbin/t2-touchbar-mode off
   ```

3. Copy [`TouchbarToggle/`](TouchbarToggle/) to
   `~/.config/DankMaterialShell/plugins/TouchbarToggle/`, then enable **Touch Bar**
   in DankMaterialShell's control-center widget settings.

A fully powered-off panel cannot register a wake tap. If you only want dimming
after inactivity, leave this service running and set `DISPLAY.offSecs: 0` in
the Touch Bar Config app.
