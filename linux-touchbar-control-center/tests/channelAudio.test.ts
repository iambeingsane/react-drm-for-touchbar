import test from 'node:test';
import assert from 'node:assert/strict';
import { ChannelAudio, channelVolumes, sessionAudioOptions, parseAudioModules, type AudioSink } from '../lib/services/channelAudio';
import { statSync } from 'node:fs';

function sink(name = 'headphones', map = 'front-left,front-right'): AudioSink {
  return { index: 10, name, description: name, channel_map: map,
    volume: Object.fromEntries(map.split(',').map((c, i) => [c, { value: 10000 + i * 5000 }])), properties: {} };
}
function fixture() {
  const physical = sink();
  let sinks = [physical];
  let defaultSink = physical.name;
  let modules: { index: number; name: string; argument: string }[] = [];
  let inputs = [{ index: 40, sink: 10, owner_module: 5 }, { index: 41, sink: 999, owner_module: 6 }];
  const calls: string[][] = [];
  let fail: ((args: string[]) => boolean) | null = null;
  const command = async (args: string[]) => {
    calls.push(args);
    if (fail?.(args)) throw new Error('injected failure');
    if (args[0] === 'get-default-sink') return defaultSink;
    if (args[0] === 'list' && args[1] === 'short' && args[2] === 'modules') {
      return modules.map(m => `${m.index}\t${m.name}\t${m.argument}\t`).join('\n');
    }
    if (args[0] === '-f') {
      return JSON.stringify(args[3] === 'sinks' ? sinks : args[3] === 'modules' ? modules : inputs);
    }
    if (args[0] === 'load-module') {
      modules = [{ index: 90, name: 'module-remap-sink', argument: args.slice(2).join(' ') }];
      sinks.push({ ...sink('touchbar_mono', 'mono'), index: 20, owner_module: 90, volume: { mono: { value: 65536 } } });
      inputs.push({ index: 50, sink: 10, owner_module: 90 });
      return '90';
    }
    if (args[0] === 'set-default-sink') defaultSink = args[1];
    if (args[0] === 'move-sink-input') inputs.find(i => i.index === Number(args[1]))!.sink = sinks.find(s => s.name === args[2])!.index;
    if (args[0] === 'set-sink-volume') {
      const s = sinks.find(s => s.name === args[1])!;
      s.channel_map.split(',').forEach((c, i) => {
        s.volume[c].value = args[i + 2].endsWith('%') ? Number.parseFloat(args[i + 2]) / 100 * 65536 : Number(args[i + 2]);
      });
    }
    if (args[0] === 'unload-module') {
      assert.equal(args[1], '90', 'must unload the actual numeric module ID');
      modules = []; sinks = sinks.filter(s => s.name !== 'touchbar_mono');
    }
    return '';
  };
  return { audio: new ChannelAudio(command), physical, calls,
    selectOutput: (name: string) => { defaultSink = name; },
    failWhen: (f: typeof fail) => { fail = f; },
    get sinks() { return sinks; }, get inputs() { return inputs; }, get defaultSink() { return defaultSink; },
  };
}

test('channel writes follow the channel map rather than assuming left comes first', () => {
  assert.deepEqual(channelVolumes(sink('reversed', 'front-right,front-left'), 'left', 0.5), ['10000', '32768']);
});
test('short module table supplies the ID missing from pactl JSON', () => {
  const parsed = parseAudioModules('1\tlibpipewire-module-rt\t{\n nice.level = -11\n}\t\n536870917\tmodule-remap-sink\tsink_name=touchbar_mono master=headphones channels=1 channel_map=mono remix=yes\t\n');
  assert.deepEqual(parsed.find(m => m.name === 'module-remap-sink'), {
    index: 536870917, name: 'module-remap-sink', argument: 'sink_name=touchbar_mono master=headphones channels=1 channel_map=mono remix=yes',
  });
});
test('root service pactl children use the desktop session owner, not root', () => {
  const runtime = process.env.XDG_RUNTIME_DIR || '/tmp';
  const owner = statSync(runtime);
  const options = sessionAudioOptions(runtime, 0);
  assert.equal(options.uid, owner.uid);
  assert.equal(options.gid, owner.gid);
  assert.equal(options.env!.XDG_RUNTIME_DIR, runtime);
  assert.equal(options.env!.PULSE_SERVER, process.env.PULSE_SERVER ?? `unix:${runtime}/pulse/native`);
});
test('desktop user pactl children keep their current credentials', () => {
  assert.equal(sessionAudioOptions('/run/user/1000', 1000).uid, undefined);
});
test('all left channels change, other channels retain exact native values', () => {
  assert.deepEqual(channelVolumes(sink('surround', 'front-left,front-right,rear-left,rear-right,lfe'), 'left', 0),
    ['0', '15000', '0', '25000', '30000']);
});
test('channel levels clamp and mono devices refuse separate controls', () => {
  assert.equal(channelVolumes(sink(), 'right', 5)[1], '65536');
  assert.equal(channelVolumes(sink(), 'right', NaN)[1], '0');
  assert.throws(() => channelVolumes(sink('headset', 'mono'), 'left', 0.5), /stereo/);
});
test('inspect detects stereo and reads each ear independently', async () => {
  const state = await fixture().audio.inspect();
  assert.equal(state.stereo, true);
  assert.equal(state.mono, false);
  assert.equal(state.left, 10000 / 65536);
  assert.equal(state.right, 15000 / 65536);
});
test('rapid alternating ear writes preserve the latest value of the other ear', async () => {
  const f = fixture();
  await Promise.all([f.audio.setChannel('headphones', 'left', 0.2), f.audio.setChannel('headphones', 'right', 0.4),
    f.audio.setChannel('headphones', 'left', 0.3), f.audio.setChannel('headphones', 'left', 0.7)]);
  assert.deepEqual(f.physical.volume, { 'front-left': { value: 45875 }, 'front-right': { value: 26214 } });
});
test('stale drags cannot change a newly selected output', async () => {
  const f = fixture();
  await assert.rejects(f.audio.setChannel('disconnected', 'left', 0.8), /changed/);
  assert.equal(f.calls.some(a => a[0] === 'set-sink-volume'), false);
});
test('true mono uses a one-channel remix sink, moves current apps and leaves unrelated apps alone', async () => {
  const f = fixture();
  await f.audio.setMono(true);
  assert.equal(f.defaultSink, 'touchbar_mono');
  assert.ok(f.calls.find(a => a[0] === 'load-module')!.includes('channels=1'));
  assert.ok(f.calls.find(a => a[0] === 'load-module')!.includes('remix=yes'));
  assert.ok(f.calls.find(a => a[0] === 'load-module')!.some(a => a.includes('state.restore-props=false')),
    'old saved mono volume must not replace the initial unity gain');
  assert.equal(f.inputs.find(i => i.index === 40)!.sink, 20);
  assert.equal(f.inputs.find(i => i.index === 41)!.sink, 999);
  assert.equal(f.inputs.find(i => i.index === 50)!.sink, 10, 'never move the remix loopback into itself');
  assert.equal((await f.audio.inspect()).mono, true);
  await assert.rejects(f.audio.setChannel('headphones', 'left', 0.8), /changed/);
});
test('repeated mono ON is idempotent', async () => {
  const f = fixture();
  await f.audio.setMono(true);
  await f.audio.setMono(true);
  assert.equal(f.calls.filter(a => a[0] === 'load-module').length, 1);
});
test('selecting another output allows the old mono route to be released and recreated', async () => {
  const f = fixture();
  await f.audio.setMono(true);
  f.selectOutput('headphones');
  await f.audio.setMono(true);
  assert.equal(f.defaultSink, 'touchbar_mono');
  assert.equal(f.calls.filter(a => a[0] === 'unload-module').length, 1);
  assert.equal(f.calls.filter(a => a[0] === 'load-module').length, 2);
});
test('combined writes serialize with mono transitions', async () => {
  const f = fixture();
  let finish!: () => void;
  const writing = f.audio.writeCombined(() => new Promise<void>(resolve => { finish = resolve; }));
  const switching = f.audio.setMono(true);
  assert.equal(f.calls.length, 0);
  finish();
  await Promise.all([writing, switching]);
  assert.equal(f.defaultSink, 'touchbar_mono');
});
test('sandbox volume and mono changes do not touch the audio server', async () => {
  const before = process.env.REACT_DRM_SANDBOX;
  process.env.REACT_DRM_SANDBOX = '1';
  try {
    const f = fixture();
    await f.audio.setMono(true);
    await f.audio.setChannel('headphones', 'left', 0.1);
    assert.equal(f.calls.length, 0);
  } finally {
    if (before === undefined) delete process.env.REACT_DRM_SANDBOX;
    else process.env.REACT_DRM_SANDBOX = before;
  }
});
test('turning mono off preserves effective loudness and restores routing', async () => {
  const f = fixture();
  await f.audio.setMono(true);
  f.sinks.find(s => s.name === 'touchbar_mono')!.volume.mono.value = 32768;
  await f.audio.setMono(false);
  assert.equal(f.defaultSink, 'headphones');
  assert.equal(f.inputs.find(i => i.index === 40)!.sink, 10);
  assert.deepEqual(f.physical.volume, { 'front-left': { value: 5000 }, 'front-right': { value: 7500 } });
  assert.equal(f.sinks.some(s => s.name === 'touchbar_mono'), false);
});
test('failed enable rolls back the default, routing and virtual sink', async () => {
  const f = fixture();
  f.failWhen(a => a[0] === 'move-sink-input' && a[2] === 'touchbar_mono');
  await assert.rejects(f.audio.setMono(true), /injected/);
  assert.equal(f.defaultSink, 'headphones');
  assert.equal(f.sinks.some(s => s.name === 'touchbar_mono'), false);
  assert.equal(f.inputs.find(i => i.index === 40)!.sink, 10);
});
test('failed disable restores mono and original physical gain', async () => {
  const f = fixture();
  await f.audio.setMono(true);
  f.sinks.find(s => s.name === 'touchbar_mono')!.volume.mono.value = 32768;
  f.failWhen(a => a[0] === 'unload-module');
  await assert.rejects(f.audio.setMono(false), /injected/);
  assert.equal(f.defaultSink, 'touchbar_mono');
  assert.equal(f.physical.volume['front-left'].value, 10000);
  assert.equal(f.inputs.find(i => i.index === 40)!.sink, 20);
});
