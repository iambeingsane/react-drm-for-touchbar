import QtQuick
import QtQuick.Layouts
import Quickshell.Io
import qs.Common
import qs.DCommon.Widgets
import qs.Modules.Plugins
import qs.Services

PluginComponent {
    id: root

    property string serviceState: ""
    property string pendingAction: ""
    readonly property bool isRunning: serviceState === "active"
    readonly property bool busy: pendingAction !== "" || serviceState === "activating" || serviceState === "deactivating"

    ccWidgetIcon: busy ? "sync" : isRunning ? "touch_app" : "do_not_touch"
    ccWidgetPrimaryText: "Touch Bar"
    ccWidgetSecondaryText: {
        if (pendingAction)
            return pendingAction;
        switch (serviceState) {
        case "active": return "Running";
        case "inactive": return "Stopped";
        case "activating": return "Starting…";
        case "deactivating": return "Stopping…";
        case "failed": return "Failed";
        case "": return "Checking…";
        default: return "Unavailable";
        }
    }
    ccWidgetIsActive: isRunning
    onCcWidgetToggled: root.changeMode(!root.isRunning)

    function changeMode(turnOn) {
        if (busy || !serviceState)
            return;
        pendingAction = turnOn ? (isRunning ? "Restarting…" : "Starting…") : "Stopping…";
        action.exec(["/usr/bin/sudo", "-n", "/usr/local/sbin/t2-touchbar-mode", turnOn ? "on" : "off"]);
    }

    Process {
        id: action
        stderr: StdioCollector { id: errors }
        onExited: (exitCode, exitStatus) => {
            root.pendingAction = "";
            if (exitCode !== 0 || exitStatus !== 0)
                ToastService.showError("Touch Bar", errors.text.trim() || "Could not change the Touch Bar service");
            stateQuery.running = true;
        }
    }

    Process {
        id: stateQuery
        command: ["/usr/bin/systemctl", "show", "--value", "--property=ActiveState", "react-drm.service"]
        stdout: StdioCollector { id: stateOutput }
        onExited: exitCode => {
            if (!root.pendingAction)
                root.serviceState = exitCode === 0 ? stateOutput.text.trim() : "unknown";
        }
    }

    Timer {
        interval: 2000
        running: !root.pendingAction
        repeat: true
        triggeredOnStart: true
        onTriggered: stateQuery.running = true
    }

    ccDetailHeight: Theme.listItemHeight * 2
    ccDetailContent: Component {
        ColumnLayout {
            spacing: Theme.spacingS

            StyledText {
                text: root.ccWidgetSecondaryText
                color: Theme.surfaceVariantText
                font.pixelSize: Theme.fontSizeMedium
            }

            RowLayout {
                spacing: Theme.spacingS

                DButton {
                    Layout.fillWidth: true
                    iconName: root.isRunning ? "restart_alt" : "play_arrow"
                    text: root.isRunning ? "Restart" : "Start"
                    enabled: !root.busy && root.serviceState !== ""
                    onClicked: root.changeMode(true)
                }

                DButton {
                    Layout.fillWidth: true
                    iconName: "stop"
                    text: "Stop"
                    variant: "tonal"
                    enabled: !root.busy && root.serviceState !== "" && root.serviceState !== "inactive"
                    onClicked: root.changeMode(false)
                }
            }
        }
    }
}
