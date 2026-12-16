const net = require('net');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const dbus = require('dbus-next');

const currentUid = process.getuid ? process.getuid() : -1;
const currentGid = process.getgid ? process.getgid() : -1;

console.log(`=== SPIKE SESSION BUS ===`);
console.log(`Current process: uid=${currentUid}, gid=${currentGid}`);

// Determine bus path and target user
const busPath = process.env.DBUS_SESSION_BUS_ADDRESS
  ? process.env.DBUS_SESSION_BUS_ADDRESS.replace(/^unix:path=/, '').split(',')[0]
  : '/run/user/1000/bus';

console.log(`Target bus path: ${busPath}`);

if (!fs.existsSync(busPath)) {
  console.error(`Bus socket ${busPath} does not exist!`);
  process.exit(1);
}

const stat = fs.statSync(busPath);
const targetUid = stat.uid;
const targetGid = stat.gid;
console.log(`Bus socket owner: uid=${targetUid}, gid=${targetGid}`);

function rawAuthTest(label, payload) {
  return new Promise((resolve) => {
    const s = net.createConnection(busPath);
    let received = '';
    let settled = false;

    const finish = (result) => {
      if (!settled) {
        settled = true;
        s.destroy();
        resolve(result);
      }
    };

    s.setTimeout(2000, () => {
      finish({ success: false, note: 'timeout' });
    });

    s.on('connect', () => {
      s.write('\0' + payload + '\r\n');
    });

    s.on('data', (d) => {
      received += d.toString('ascii');
      if (received.includes('\r\n')) {
        finish({ success: received.startsWith('OK'), reply: received.trim() });
      }
    });

    s.on('error', (err) => {
      finish({ success: false, error: `${err.code} ${err.message}` });
    });

    s.on('close', () => {
      finish({ success: false, note: `closed: ${received.trim() || 'no data'}` });
    });
  });
}

function hexlify(val) {
  return Buffer.from(val.toString(), 'ascii').toString('hex');
}

async function testApproach1() {
  console.log(`\n--- Approach 1: Direct connection to ${busPath} ---`);

  const r0 = await rawAuthTest('AUTH EXTERNAL (empty)', 'AUTH EXTERNAL');
  console.log('1A: AUTH EXTERNAL (empty):', JSON.stringify(r0));

  const r1 = await rawAuthTest('AUTH EXTERNAL 30 (uid 0)', `AUTH EXTERNAL ${hexlify(0)}`);
  console.log('1B: AUTH EXTERNAL 30 (uid 0):', JSON.stringify(r1));

  const r2 = await rawAuthTest(`AUTH EXTERNAL (target uid ${targetUid})`, `AUTH EXTERNAL ${hexlify(targetUid)}`);
  console.log(`1C: AUTH EXTERNAL (target uid ${targetUid}):`, JSON.stringify(r2));

  console.log('1D: dbus-next sessionBus direct (monkey-patching getuid to targetUid):');
  const origGetUid = process.getuid;
  process.getuid = () => targetUid;
  try {
    const bus = dbus.sessionBus({ busAddress: `unix:path=${busPath}` });
    let busError = null;
    bus.on('error', (e) => { busError = e; });

    await new Promise((resolve) => setTimeout(resolve, 300));
    if (busError) {
      console.log('  dbus-next connect failed:', busError.message || busError);
    } else {
      const obj = await bus.getProxyObject('org.freedesktop.DBus', '/org/freedesktop/DBus');
      const iface = obj.getInterface('org.freedesktop.DBus');
      const id = await iface.GetId();
      console.log('  dbus-next direct SUCCESS, Id:', id);
      bus.disconnect();
    }
  } catch (err) {
    console.log('  dbus-next direct error:', err.message || err);
  } finally {
    process.getuid = origGetUid;
  }
}

async function testApproach2XdgProxy() {
  console.log(`\n--- Approach 2A: xdg-dbus-proxy running as target user (${targetUid}) ---`);
  const proxySock = `/run/user/${targetUid}/touchbar-test-xdg-proxy-${Date.now()}.sock`;

  const spawnOpts = { stdio: ['ignore', 'pipe', 'pipe'] };
  if (currentUid === 0) {
    spawnOpts.uid = targetUid;
    spawnOpts.gid = targetGid;
  }

  let proxy;
  try {
    proxy = spawn('xdg-dbus-proxy', [`unix:path=${busPath}`, proxySock], spawnOpts);
  } catch (err) {
    console.log('  Failed to spawn xdg-dbus-proxy:', err.message);
    return;
  }

  let proxyStderr = '';
  proxy.stderr.on('data', (d) => { proxyStderr += d.toString(); });
  proxy.on('error', (err) => console.log('  proxy process error:', err.message));

  // Wait for socket
  let ready = false;
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 50));
    if (fs.existsSync(proxySock)) { ready = true; break; }
  }

  if (!ready) {
    console.log('  Proxy socket was not created. stderr:', proxyStderr);
    try { proxy.kill(); } catch {}
    return;
  }

  console.log('  Proxy socket created at', proxySock);

  const origGetUid = process.getuid;
  process.getuid = () => targetUid;
  try {
    const bus = dbus.sessionBus({ busAddress: `unix:path=${proxySock}` });
    let busError = null;
    bus.on('error', (e) => { busError = e; });

    await new Promise((resolve) => setTimeout(resolve, 300));
    if (busError) {
      console.log('  dbus-next via xdg-dbus-proxy failed:', busError.message || busError);
    } else {
      const obj = await bus.getProxyObject('org.freedesktop.DBus', '/org/freedesktop/DBus');
      const iface = obj.getInterface('org.freedesktop.DBus');
      const id = await iface.GetId();
      console.log('  dbus-next via xdg-dbus-proxy SUCCESS, Id:', id);
      const names = await iface.ListNames();
      console.log('  ListNames count:', names.length);
      bus.disconnect();
    }
  } catch (err) {
    console.log('  dbus-next via xdg-dbus-proxy error:', err.message || err);
  } finally {
    process.getuid = origGetUid;
    try { proxy.kill('SIGTERM'); } catch {}
    try { fs.unlinkSync(proxySock); } catch {}
  }
}

async function testApproach2NodeBridge() {
  console.log(`\n--- Approach 2B: Tiny Node forwarder running as target user (${targetUid}) ---`);
  const bridgeSock = `/run/user/${targetUid}/touchbar-test-node-bridge-${Date.now()}.sock`;

  const forwarderCode = `
    const net = require('net');
    const fs = require('fs');
    const server = net.createServer((client) => {
      const upstream = net.createConnection('${busPath}');
      client.pipe(upstream);
      upstream.pipe(client);
      client.on('error', () => upstream.destroy());
      upstream.on('error', () => client.destroy());
    });
    server.listen('${bridgeSock}', () => {
      process.stdout.write('READY\\n');
    });
    process.on('SIGTERM', () => {
      server.close();
      try { fs.unlinkSync('${bridgeSock}'); } catch {}
      process.exit(0);
    });
  `;

  const spawnOpts = { stdio: ['ignore', 'pipe', 'pipe'] };
  if (currentUid === 0) {
    spawnOpts.uid = targetUid;
    spawnOpts.gid = targetGid;
  }

  let bridge;
  try {
    bridge = spawn(process.execPath, ['-e', forwarderCode], spawnOpts);
  } catch (err) {
    console.log('  Failed to spawn Node bridge:', err.message);
    return;
  }

  let bridgeStderr = '';
  bridge.stderr.on('data', (d) => { bridgeStderr += d.toString(); });
  bridge.on('error', (err) => console.log('  bridge process error:', err.message));

  let ready = false;
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 50));
    if (fs.existsSync(bridgeSock)) { ready = true; break; }
  }

  if (!ready) {
    console.log('  Bridge socket was not created. stderr:', bridgeStderr);
    try { bridge.kill(); } catch {}
    return;
  }

  console.log('  Node bridge socket created at', bridgeSock);

  const origGetUid = process.getuid;
  process.getuid = () => targetUid;
  try {
    const bus = dbus.sessionBus({ busAddress: `unix:path=${bridgeSock}` });
    let busError = null;
    bus.on('error', (e) => { busError = e; });

    await new Promise((resolve) => setTimeout(resolve, 300));
    if (busError) {
      console.log('  dbus-next via Node bridge failed:', busError.message || busError);
    } else {
      const obj = await bus.getProxyObject('org.freedesktop.DBus', '/org/freedesktop/DBus');
      const iface = obj.getInterface('org.freedesktop.DBus');
      const id = await iface.GetId();
      console.log('  dbus-next via Node bridge SUCCESS, Id:', id);
      const names = await iface.ListNames();
      console.log('  ListNames count:', names.length);
      bus.disconnect();
    }
  } catch (err) {
    console.log('  dbus-next via Node bridge error:', err.message || err);
  } finally {
    process.getuid = origGetUid;
    try { bridge.kill('SIGTERM'); } catch {}
    try { fs.unlinkSync(bridgeSock); } catch {}
  }
}

(async () => {
  await testApproach1();
  await testApproach2XdgProxy();
  await testApproach2NodeBridge();
  console.log('\n=== SPIKE COMPLETE ===');
})();
