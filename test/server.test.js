import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Manager } from 'socket.io-client';
import { createHomey } from '../src/server.js';

async function start(t, dir = mkdtempSync(join(tmpdir(), 'open-homey-'))) {
  const token = randomUUID();
  const app = createHomey({ dir, token });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const url = 'http://127.0.0.1:' + app.server.address().port;
  async function call(path, method = 'GET', body, status = 200) {
    const response = await fetch(url + '/api/' + path, {
      method, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, status, path + ' ' + JSON.stringify(data));
    return data;
  }
  async function add(name, capabilities = { onoff: false }) {
    const zone = Object.values(await call('manager/zones/zone')).find(z => z.parent === null).id;
    return call('open-homey/device', 'POST', { name, capabilities, zone });
  }
  return { ...app, dir, url, token, call, add };
}

const zones = 'manager/zones/zone';
const devices = 'manager/devices/device';
const flow = 'manager/flow/flow';
const logic = 'manager/logic/variable';
const cap = id => devices + '/' + id + '/capability/onoff';
const card = (device, action) => ({ id: 'homey:device:' + device.id + ':' + action, args: {} });

test('public ping, protected data, input validation and static asset boundary', async t => {
  const { url, token, call, dir } = await start(t);
  const ping = await fetch(url + '/api/manager/system/ping');
  assert.equal(await ping.json(), true);
  assert.equal(ping.headers.get('x-homey-id'), (await call('manager/system/')).id);
  assert.equal((await fetch(url + '/api/' + zones)).status, 401);
  assert.equal((await fetch(url + '/data/state.json')).status, 401);
  assert.match(await (await fetch(url + '/')).text(), /open-homey/);
  assert.throws(() => createHomey({ dir, token: '' }), /OPEN_HOMEY_TOKEN/);
  const invalid = await fetch(url + '/api/' + zones, {
    method: 'POST', headers: { authorization: 'Bearer ' + token }, body: '{',
  });
  assert.equal(invalid.status, 400);
  await call(zones, 'POST', { name: 'a'.repeat(65536) }, 413);
  await call(zones + '/__proto__', 'GET', undefined, 404);
  await call(devices + '/%zz', 'GET', undefined, 400);
  assert.equal(readFileSync(join(dir, 'state.json'), 'utf8').includes(token), false);
});

test('zone integrity, device values, typed variables and restart', async t => {
  const { call, add, dir, close } = await start(t);
  const [home] = Object.values(await call(zones));
  const room = await call(zones, 'POST', { parent: home.id, name: 'Study', icon: 'office' });
  const child = await call(zones, 'POST', { parent: room.id, name: 'Desk', icon: 'office' });
  await call(zones + '/' + room.id, 'PUT', { parent: child.id }, 409);
  await call(zones + '/' + home.id, 'DELETE', undefined, 409);
  const light = await add('Lamp', { onoff: true, dim: 0.3 });
  const device = devices + '/' + light.id;
  await call(device, 'PUT', { zone: child.id, name: 'Reading light' });
  await call(zones + '/' + child.id, 'DELETE', undefined, 409);
  await call(device + '/capability/dim', 'PUT', { value: 1.1 }, 400);
  await call(cap(light.id), 'PUT', { value: 'false' }, 400);
  await call(cap(light.id), 'PUT', { value: false });
  const v = await call(logic, 'POST', { name: 'Target', type: 'number', value: 3 });
  await call(logic + '/' + v.id, 'PUT', { value: true }, 400);
  await call(logic + '/' + v.id, 'PUT', { value: 0 });
  await close();
  const restarted = await start(t, dir);
  assert.equal((await restarted.call(device)).zone, child.id);
  assert.equal(await restarted.call(cap(light.id)), false);
  assert.equal(await restarted.call(device + '/capability/dim'), 0.3);
  assert.equal((await restarted.call(logic))[v.id].value, 0);
  await restarted.call(device, 'DELETE');
  await restarted.call(zones + '/' + child.id, 'DELETE');
  await restarted.call(logic + '/' + v.id, 'DELETE');
});

test('cascade runs once per changed value and cycles roll back the entire command', async t => {
  const { call, add, dir } = await start(t);
  const a = await add('Switch');
  const b = await add('Lamp');
  const rule = (name, trigger, action) => call(flow, 'POST', {
    name, trigger, conditions: [], actions: [{ ...action, group: 'then' }],
  });
  await rule('Toggle lamp', card(a, 'onoff_true'), card(b, 'toggle'));
  await call(cap(a.id), 'PUT', { value: true });
  await call(cap(a.id), 'PUT', { value: true });
  assert.equal(await call(cap(b.id)), true);
  await call(devices + '/' + b.id, 'DELETE', undefined, 409);
  await rule('Back on', card(a, 'onoff_false'), card(a, 'on'));
  await rule('Back off', card(a, 'onoff_true'), card(a, 'off'));
  const saved = readFileSync(join(dir, 'state.json'));
  await call(cap(a.id), 'PUT', { value: false }, 409);
  assert.equal(await call(cap(a.id)), true);
  assert.equal(await call(cap(b.id)), true);
  assert.deepEqual(readFileSync(join(dir, 'state.json')), saved);
});

test('Socket.IO requires handshake, then publishes committed values with transaction IDs',
  { timeout: 5000 }, async t => {
    const { call, add, url, token, dir } = await start(t);
    const device = await add('Light');
    const uri = 'homey:device:' + device.id;
    const homeyId = (await call('manager/system/')).id;
    const manager = new Manager(url, { transports: ['websocket'], reconnection: false });
    const root = manager.socket('/');
    const api = manager.socket('/api', { autoConnect: false });
    t.after(() => { api.disconnect(); root.disconnect(); });
    function send(socket, event, data) {
      return new Promise((resolve, reject) => {
        socket.emit(event, data, (err, result) => err ? reject(err) : resolve(result));
      });
    }
    const denied = once(api, 'connect_error');
    api.connect();
    assert.match((await denied)[0].message, /Unauthorized/);
    await assert.rejects(send(root, 'handshakeClient', { homeyId, token: 'bad' }));
    const auth = await send(root, 'handshakeClient', { homeyId, token });
    assert.equal(auth.namespace, '/api');
    api.connect();
    await once(api, 'connect');
    assert.equal(await send(api, 'subscribe', uri), true);
    const updates = [];
    api.on(uri, (event, update) => updates.push([event, update]));
    // Prevent the next state replacement and check that no event escapes.
    mkdirSync(join(dir, 'state.json.tmp'));
    await call(cap(device.id), 'PUT', { value: true, transactionId: 'failed' }, 500);
    assert.equal(await call(cap(device.id)), false);
    rmSync(join(dir, 'state.json.tmp'), { recursive: true });
    const received = once(api, uri);
    await call(cap(device.id), 'PUT', { value: true, transactionId: 'desk' });
    const [event, data] = await received;
    assert.equal(event, 'capability');
    assert.equal(data.transactionId, 'desk');
    assert.equal(data.value, true);
    assert.equal(updates.length, 1);
    assert.equal(await send(api, 'unsubscribe', uri), true);
  });
