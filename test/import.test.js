import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { openStore } from '../src/state.js';

const cli = fileURLToPath(new URL('../src/import.js', import.meta.url));
const root = '11111111-1111-4111-8111-111111111111';
const room = '22222222-2222-4222-8222-222222222222';
const light = '33333333-3333-4333-8333-333333333333';
const socket = '44444444-4444-4444-8444-444444444444';
const sensor = '55555555-5555-4555-8555-555555555555';
const dimmer = '66666666-6666-4666-8666-666666666666';
const zonesPath = '/api/manager/zones/zone';
const devicesPath = '/api/manager/devices/device';
const zones = {
  [room]: { id: room, name: 'Kitchen', parent: root, icon: 'https://private-data', activeOrigins: ['private-data'] },
  [root]: { id: root, name: 'Home', parent: null, icon: 'home' },
};

async function fixture(t, respond) {
  const cwd = mkdtempSync(join(tmpdir(), 'open-homey-import-'));
  const requests = [];
  const server = createServer((req, res) => {
    requests.push([req.method, req.url, req.headers.authorization]);
    respond(req.url, res);
  });
  t.after(() => {
    server.close();
    rmSync(cwd, { force: true, recursive: true });
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  function run(env) {
    return promisify(execFile)(process.execPath, [cli], {
      cwd, env: { HOMEY_URL: origin, HOMEY_API_KEY: 'test-key', ...env },
    });
  }
  return { run, cwd, origin, requests };
}

test('reads two authenticated maps and saves only representable virtual device values', async t => {
  const devices = {
    [light]: {
      id: light, name: 'Lamp', zone: room, driverId: 'private-data',
      settings: { password: 'private-data' }, data: { address: 'private-data' },
      capabilities: ['onoff', 'dim', 'measure_power'],
      capabilitiesObj: {
        onoff: { value: false }, dim: { value: 0, title: 'private-data' },
        measure_power: { value: 42, units: 'private-data' },
      },
    },
    [socket]: { name: 'Plug', zone: root, capabilitiesObj: { onoff: { value: true }, dim: { value: 1.1 } } },
    [sensor]: { name: 'Sensor', zone: room, capabilitiesObj: { onoff: { value: 'false' }, dim: { value: null } } },
    [dimmer]: { name: 'Dimmer', zone: room, capabilitiesObj: { dim: { value: 1 } } },
    badId: { name: 'Unknown', zone: room, capabilitiesObj: { dim: { value: 1 } } },
  };
  const { run, cwd, requests } = await fixture(t, (path, res) => {
    res.end(JSON.stringify(path === zonesPath ? zones : devices));
  });
  const { stdout, stderr } = await run();
  assert.deepEqual(requests, [['GET', zonesPath, 'Bearer test-key'], ['GET', devicesPath, 'Bearer test-key']]);
  assert.match(stdout, /2 zones and 3 virtual devices/);
  assert.match(stdout, /Skipped 2 devices and 4 unsupported/);
  assert.match(stdout, /No live control or sync/);
  assert.equal(stderr, '');
  const dir = join(cwd, 'data');
  const raw = readFileSync(join(dir, 'state.json'), 'utf8');
  assert.doesNotMatch(raw + stdout, /test-key|private-data|127\.0\.0\.1|measure_power/);
  const { state } = openStore(dir);
  assert.deepEqual(Object.keys(state.zones).sort(), [root, room]);
  assert.equal(state.zones[room].parent, root);
  assert.equal(state.zones[room].name, 'Kitchen');
  assert.deepEqual(Object.keys(state.devices).sort(), [light, socket, dimmer]);
  const lamp = state.devices[light];
  assert.equal(lamp.name, 'Lamp');
  assert.equal(lamp.zone, room);
  assert.equal(lamp.capabilitiesObj.onoff.value, false);
  assert.equal(lamp.capabilitiesObj.dim.value, 0);
  assert.deepEqual(state.devices[socket].capabilities, ['onoff']);
  assert.deepEqual(state.devices[dimmer].capabilities, ['dim']);
  assert.equal(state.devices[dimmer].capabilitiesObj.dim.value, 1);
  assert.deepEqual(lamp.settings, {});
  assert.deepEqual(state.flows, {});
  assert.deepEqual(state.variables, {});
});

test('requires explicit credentials and a new directory before contacting Homey', async t => {
  const { run, cwd, requests, origin } = await fixture(t, (_, res) => res.end());
  await assert.rejects(run({ HOMEY_URL: '' }), /HOMEY_URL/);
  await assert.rejects(run({ HOMEY_API_KEY: '' }), /HOMEY_API_KEY/);
  await assert.rejects(run({ HOMEY_URL: origin + '/?key=test-key' }), /HOMEY_URL/);
  const dir = join(cwd, 'existing');
  mkdirSync(dir);
  await assert.rejects(run({ OPEN_HOMEY_DATA: dir }), /new directory/);
  const file = join(dir, 'state.json');
  writeFileSync(file, 'original');
  await assert.rejects(run({ OPEN_HOMEY_DATA: dir }), /new directory/);
  assert.equal(readFileSync(file, 'utf8'), 'original');
  assert.deepEqual(requests, []);
});

test('preserves a concurrent writer’s state created during the import', async t => {
  const { run, cwd } = await fixture(t, (path, res) => {
    if (path === zonesPath) return res.end(JSON.stringify(zones));
    mkdirSync(join(cwd, 'snapshot'));
    writeFileSync(join(cwd, 'snapshot', 'state.json'), 'original');
    res.end('{}');
  });
  await assert.rejects(run({ OPEN_HOMEY_DATA: 'snapshot' }), /output directory/);
  assert.equal(readFileSync(join(cwd, 'snapshot', 'state.json'), 'utf8'), 'original');
});

test('rejects redirects, HTTP errors and malformed data without leaking details or writing state', async t => {
  let reply;
  const { run, cwd, requests } = await fixture(t, (path, res) => {
    if (path === zonesPath) res.end(JSON.stringify(zones));
    else reply(res);
  });
  for (const [status, body] of [[302, 'private-data'], [403, 'test-key'], [200, 'private-data'], [200, '[]']]) {
    reply = res => res.writeHead(status, 'private-data', { Location: '/private-data' }).end(body);
    await assert.rejects(run(), error => {
      assert.match(error.stderr, status === 200 ? /Invalid response/ : new RegExp(`HTTP ${status}`));
      assert.doesNotMatch(error.stdout + error.stderr, /test-key|private-data/);
      return true;
    });
    assert.equal(existsSync(join(cwd, 'data')), false);
  }
  assert.equal(requests.length, 8);
});

test('rejects a disconnected cycle in the zone hierarchy', async t => {
  const { run, cwd } = await fixture(t, (_, res) => res.end(JSON.stringify({
    ...zones, [room]: { name: 'Loop', parent: room },
  })));
  await assert.rejects(run(), /Invalid zone hierarchy/);
  assert.equal(existsSync(join(cwd, 'data')), false);
});
