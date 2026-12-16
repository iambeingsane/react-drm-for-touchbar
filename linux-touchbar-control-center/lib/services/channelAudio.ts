import { execFile, type ExecFileOptions } from 'node:child_process';
import { statSync } from 'node:fs';
import { EXEC_TIMEOUT_MS } from './execQuick';
import { sessionRuntimeDir } from '../utils/sessionRuntime';

export type Side = 'left' | 'right';
export interface AudioSink {
  index: number;
  name: string;
  description: string;
  channel_map: string;
  mute?: boolean;
  owner_module?: number;
  volume: Record<string, { value: number }>;
  properties: Record<string, string>;
}
interface AudioModule { index: number; name: string; argument: string }
interface AudioInput { index: number; sink: number; owner_module?: number }
export interface ChannelState {
  sink: AudioSink;
  output: AudioSink;
  mono: boolean;
  stereo: boolean;
  left: number;
  right: number;
  moduleId?: number;
}
export type AudioCommand = (args: string[]) => Promise<string>;
const MONO_SINK = 'touchbar_mono';
const clamp = (v: number) => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
const channels = (sink: AudioSink) => sink.channel_map.split(',').map(c => c.trim());
const isSide = (name: string, side: Side) => name === side || name.endsWith(`-${side}`);

// Some pactl versions omit module IDs from JSON entirely. The short table
// always supplies them; remap module arguments are a single tab-separated row.
export function parseAudioModules(text: string): AudioModule[] {
  return text.split('\n').flatMap(line => {
    const match = line.match(/^(\d+)\t([^\t]+)\t([^\n]*)/);
    return match ? [{ index: Number(match[1]), name: match[2], argument: match[3].split('\t')[0] }] : [];
  });
}

function sideLevel(sink: AudioSink, side: Side): number {
  const values = channels(sink).filter(c => isSide(c, side)).map(c => sink.volume[c].value / 65536);
  return values.length ? clamp(Math.max(...values)) : 0;
}

/** Ordered per-channel values: never swap L/R or overwrite centre/LFE channels. */
export function channelVolumes(sink: AudioSink, side: Side, value: number): string[] {
  const map = channels(sink);
  if (!map.some(c => isSide(c, 'left')) || !map.some(c => isSide(c, 'right'))) {
    throw new Error('Separate L/R needs a stereo output. Use the Bluetooth stereo profile.');
  }
  return map.map(c => String(isSide(c, side) ? Math.round(clamp(value) * 65536) : sink.volume[c].value));
}

export function sessionAudioOptions(runtimeDir = sessionRuntimeDir(), callerUid = process.getuid?.()): ExecFileOptions {
  // The hardware service runs as root; PulseAudio's native protocol rejects
  // a root client using another user's XDG_RUNTIME_DIR. Run this child with
  // the session owner's credentials, just as a desktop volume control does.
  const owner = callerUid === 0 ? statSync(runtimeDir) : null;
  return {
    ...(owner ? { uid: owner.uid, gid: owner.gid } : {}),
    env: { ...process.env, XDG_RUNTIME_DIR: runtimeDir,
      PULSE_SERVER: process.env.PULSE_SERVER ?? `unix:${runtimeDir}/pulse/native`, LC_ALL: 'C' },
    timeout: EXEC_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024,
  };
}

export function runAudioCommand(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => execFile('pactl', args, {
    ...sessionAudioOptions(), encoding: 'utf8',
  }, (err, stdout) => err ? reject(err) : resolve(stdout.trim())));
}

/** All writes share a queue; fast drags replace pending writes for the same ear. */
export class ChannelAudio {
  private pending: { key: string; run: () => Promise<void>; done: ((error?: unknown) => void)[] }[] = [];
  private writing = false;

  constructor(private command: AudioCommand = runAudioCommand) {}

  writeCombined(run: () => Promise<void>): Promise<void> {
    return this.enqueue('combined', run);
  }

  private enqueue(key: string, run: () => Promise<void>): Promise<void> {
    return new Promise((resolve, reject) => {
      const done = (err?: unknown) => err ? reject(err) : resolve();
      const last = this.pending[this.pending.length - 1];
      if (last?.key === key) { last.run = run; last.done.push(done); }
      else this.pending.push({ key, run, done: [done] });
      void this.drain();
    });
  }

  private async drain() {
    if (this.writing) return;
    this.writing = true;
    try {
      while (this.pending.length) {
        const job = this.pending.shift()!;
        try { await job.run(); job.done.forEach(done => done()); }
        catch (err) { job.done.forEach(done => done(err)); }
      }
    } finally { this.writing = false; }
  }

  private async sinks(): Promise<AudioSink[]> {
    return JSON.parse(await this.command(['-f', 'json', 'list', 'sinks']));
  }

  private async modules(): Promise<AudioModule[]> {
    return parseAudioModules(await this.command(['list', 'short', 'modules']));
  }

  async inspect(): Promise<ChannelState> {
    const [name, sinks, modules] = await Promise.all([
      this.command(['get-default-sink']), this.sinks(),
      this.modules(),
    ]);
    return this.resolveState(name, sinks, modules);
  }

  private resolveState(name: string, sinks: AudioSink[], modules: AudioModule[], fallback?: AudioSink): ChannelState {
    const sink = sinks.find(s => s.name === name);
    if (!sink) throw new Error('Audio output disconnected');
    const module = [...modules].reverse().find(m => m.name === 'module-remap-sink' &&
      (sink.owner_module === undefined || m.index === sink.owner_module) &&
      /(?:^|\s)sink_name=touchbar_mono(?:\s|$)/.test(m.argument));
    const mono = sink.name === MONO_SINK && !!module;
    const masterName = module?.argument.match(/(?:^|\s)master=([^\s]+)/)?.[1];
    const output = mono ? sinks.find(s => s.name === masterName) ?? fallback : sink;
    if (!output) throw new Error('Mono output disconnected; select an audio output');
    return { sink, output, mono, moduleId: mono ? module?.index : undefined,
      stereo: channels(output).some(c => isSide(c, 'left')) && channels(output).some(c => isSide(c, 'right')),
      left: sideLevel(output, 'left'), right: sideLevel(output, 'right') };
  }

  setChannel(outputName: string, side: Side, value: number): Promise<void> {
    return this.enqueue(`${outputName}:${side}`, async () => {
      if (process.env.REACT_DRM_SANDBOX === '1') return;
      const state = await this.inspect();
      if (state.mono || state.output.name !== outputName) throw new Error('Audio output changed; try again');
      const values = channelVolumes(state.output, side, value);
      await this.command(['set-sink-volume', outputName, ...values]);
      if (value > 0) await this.command(['set-sink-mute', outputName, '0']);
    });
  }

  setMono(enabled: boolean): Promise<void> {
    return this.enqueue('mono', async () => {
      if (process.env.REACT_DRM_SANDBOX === '1') return;
      const state = await this.inspect();
      if (enabled === state.mono) return;
      if (enabled) await this.enableMono(state);
      else await this.disableMono(state);
    });
  }

  private async inputs(): Promise<AudioInput[]> {
    return JSON.parse(await this.command(['-f', 'json', 'list', 'sink-inputs']));
  }

  private async enableMono(state: ChannelState) {
    // pactl module arguments have their own parser; accept only literal node names.
    if (!/^[\w.:-]+$/.test(state.output.name)) throw new Error('Unsupported audio output name');
    const sinks = await this.sinks();
    if (sinks.some(s => s.name === MONO_SINK)) {
      const modules = await this.modules();
      const previous = this.resolveState(MONO_SINK, sinks, modules, state.output);
      if (!previous.mono) throw new Error('The mono output name is already in use');
      // A different output was selected while mono was active. Release only
      // our old route, without changing the user's newly selected default.
      const master = modules.find(m => m.index === previous.moduleId)?.argument.match(/(?:^|\s)master=([^\s]+)/)?.[1];
      await this.disableMono(previous, false, sinks.some(s => s.name === master));
    }
    const original = state.sink.name;
    const idText = await this.command(['load-module', 'module-remap-sink', `sink_name=${MONO_SINK}`,
      `master=${state.output.name}`, 'channels=1', 'channel_map=mono', 'remix=yes',
      // WirePlumber must not restore an old gain after our unity-gain write.
      'sink_properties="device.description=TouchBar-Mono state.restore-props=false state.restore-target=false"']);
    if (!/^\d+$/.test(idText)) throw new Error('Could not create mono output');
    const id = Number(idText);
    const moved: number[] = [];
    try {
      // Unity gain preserves the physical output's volume and balance.
      await this.command(['set-sink-volume', MONO_SINK, '100%']);
      if (await this.command(['get-default-sink']) !== original) throw new Error('Audio output changed; try again');
      await this.command(['set-default-sink', MONO_SINK]);
      for (const input of await this.inputs()) {
        if (input.sink !== state.output.index || input.owner_module === id) continue;
        try { await this.command(['move-sink-input', String(input.index), MONO_SINK]); moved.push(input.index); }
        catch (err) {
          if ((await this.inputs()).some(i => i.index === input.index)) throw err;
        }
      }
    } catch (err) {
      if (await this.command(['get-default-sink']) === MONO_SINK) {
        await this.command(['set-default-sink', original]);
      }
      for (const index of moved) {
        await this.command(['move-sink-input', String(index), original]).catch(() => {});
      }
      await this.command(['unload-module', String(id)]);
      throw err;
    }
  }

  private async disableMono(state: ChannelState, changeDefault = true, foldGain = true) {
    // Fold the virtual slider gain into each physical channel before removing
    // it, so switching back to stereo does not jump to the old loudness.
    if (!Number.isInteger(state.moduleId)) throw new Error('Cannot identify the mono routing module');
    const gain = foldGain ? state.sink.volume.mono.value / 65536 : 1;
    const before = channels(state.output).map(c => String(state.output.volume[c].value));
    const after = channels(state.output).map(c => String(Math.round(state.output.volume[c].value * gain)));
    const moved: number[] = [];
    try {
      await this.command(['set-sink-volume', state.output.name, ...after]);
      if (foldGain && state.sink.mute) await this.command(['set-sink-mute', state.output.name, '1']);
      if (changeDefault) await this.command(['set-default-sink', state.output.name]);
      for (const input of await this.inputs()) {
        if (input.sink !== state.sink.index) continue;
        try { await this.command(['move-sink-input', String(input.index), state.output.name]); moved.push(input.index); }
        catch (err) {
          if ((await this.inputs()).some(i => i.index === input.index)) throw err;
        }
      }
      await this.command(['unload-module', String(state.moduleId)]);
    } catch (err) {
      await this.command(['set-sink-volume', state.output.name, ...before]);
      if (foldGain && state.sink.mute) await this.command(['set-sink-mute', state.output.name, state.output.mute ? '1' : '0']);
      if (changeDefault) await this.command(['set-default-sink', state.sink.name]);
      for (const index of moved) {
        await this.command(['move-sink-input', String(index), state.sink.name]).catch(() => {});
      }
      throw err;
    }
  }
}

export const channelAudio = new ChannelAudio();
