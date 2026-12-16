import React from 'react';
import { GlassButton, GlassButtonGroup } from '@/components/GlassButton';
import { Box } from 'react-drm';
import type { LayerConfig } from '@/lib/routes/loadRoutes';

export const layerConfig: LayerConfig = { animation: 'fade' };
import { MdUndo, MdRedo, MdSearch, MdKeyboardCommandKey } from 'react-icons/md';
import {
  VscDebugStart, VscDebugStop, VscDebugStepOver, VscDebugStepInto, VscDebugStepOut, VscGear,
} from 'react-icons/vsc';
import { useActiveWindow } from '@/lib/hooks/useActiveWindow';
import { useVsCodeKeys } from '@/lib/hooks/useVsCodeKeys';
import { resolveLeftGroup, leftButtonId } from '../leftOrder';
import { useLayout } from '@/lib/utils/layoutStore';
import { LEFT_BUILT_IN } from '@/lib/utils/layoutSchema';
import { SELECTED_THEME } from '@/lib/theme';

const DIM = SELECTED_THEME.textPrimary;
const GROUP_GAP = 12;
const BTN_W = 100;
const ICON_SZ = 30;

export default function VsCodePanel({ width, height }: { width: number; height: number }) {
  const { class: windowClass } = useActiveWindow();
  const layout = useLayout();
  const {
    run, stop, stepOver, stepInto, stepOut, undo, redo, find, commandPalette, settings,
  } = useVsCodeKeys(windowClass);

  // Config-driven order per group (LEFT_LAYOUT.vscode, live via useLayout).
  // Buttons keep their group — the layout orders them within it; hiding is
  // BAR_LAYOUT.hidden (`vscode.<id>`).
  const { run: RUN_BUILT_IN, edit: EDIT_BUILT_IN, commands: CMD_BUILT_IN } = LEFT_BUILT_IN.vscode;

  const ICON: Record<string, React.ReactNode> = {
    run:            <VscDebugStart style={{ width: ICON_SZ, height: ICON_SZ }} fill={DIM} stroke="none" />,
    stop:           <VscDebugStop style={{ width: ICON_SZ, height: ICON_SZ }} fill={DIM} stroke="none" />,
    stepOver:       <VscDebugStepOver style={{ width: ICON_SZ, height: ICON_SZ }} fill={DIM} stroke="none" />,
    stepInto:       <VscDebugStepInto style={{ width: ICON_SZ, height: ICON_SZ }} fill={DIM} stroke="none" />,
    stepOut:        <VscDebugStepOut style={{ width: ICON_SZ, height: ICON_SZ }} fill={DIM} stroke="none" />,
    undo:           <MdUndo style={{ width: ICON_SZ, height: ICON_SZ }} fill={DIM} stroke="none" />,
    redo:           <MdRedo style={{ width: ICON_SZ, height: ICON_SZ }} fill={DIM} stroke="none" />,
    find:           <MdSearch style={{ width: ICON_SZ, height: ICON_SZ }} fill={DIM} stroke="none" />,
    commandPalette: <MdKeyboardCommandKey style={{ width: ICON_SZ, height: ICON_SZ }} fill={DIM} stroke="none" />,
    settings:       <VscGear style={{ width: ICON_SZ, height: ICON_SZ }} fill={DIM} stroke="none" />,
  };

  const ON_CLICK: Record<string, () => void> = {
    run, stop, stepOver, stepInto, stepOut,
    undo, redo, find, commandPalette, settings,
  };

  function Group({ group, builtIn }: { group: keyof typeof LEFT_BUILT_IN.vscode; builtIn: readonly string[] }) {
    const order = resolveLeftGroup(layout, 'vscode', group, builtIn);
    if (order.length === 0) return null;
    return (
      <GlassButtonGroup style={{ gap: 2, flexShrink: 1 }}>
        {order.map(id => (
          <GlassButton
            key={id}
            id={leftButtonId('vscode', id)}
            width={BTN_W - 2}
            style={{ flexShrink: 1 }}
            onClick={ON_CLICK[id]}
          >
            {ICON[id]}
          </GlassButton>
        ))}
      </GlassButtonGroup>
    );
  }

  return (
    <Box style={{ flex: 1, flexDirection: 'row', gap: GROUP_GAP  }}>
      <Group group="run" builtIn={RUN_BUILT_IN} />
      <Group group="edit" builtIn={EDIT_BUILT_IN} />
      <Group group="commands" builtIn={CMD_BUILT_IN} />
    </Box>
  );
}
