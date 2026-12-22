import assert from 'node:assert/strict';
import test from 'node:test';
import { flowRequest, onCapabilityChange } from '../src/flows.js';
import { makeDevice } from '../src/state.js';

const manual = { id: 'homey:manager:flow:programmatic_trigger', args: {} };
const on = { id: 'homey:device:lamp:on' };
const off = { id: 'homey:device:lamp:off' };
const dim = { id: 'homey:device:lamp:dim', args: { dim: 0.4 } };
const flow = { name: 'Reading light', trigger: manual, conditions: [], actions: [on] };

function fixture() {
  const devices = {};
  for (const [id, capabilities] of Object.entries({
    lamp: { onoff: false, dim: 0 }, switch: { onoff: true }, fan: { dim: 0 },
  })) devices[id] = makeDevice({ id, name: id, capabilities });
  const state = { flows: {}, devices };
  const writes = [];
  function setCapability(id, key, value) {
    writes.push([id, key, value]);
    devices[id].capabilitiesObj[key].value = value;
  }
  function request(method, parts, body) {
    return flowRequest({ method, parts, body, state, setCapability });
  }
  function change(deviceId, capabilityId, previous, value) {
    devices[deviceId].capabilitiesObj[capabilityId].value = value;
    onCapabilityChange({ state, deviceId, capabilityId, previous, value, setCapability });
  }
  return { request, change, writes, devices };
}

test('classic Flow CRUD returns a map, merges PUT and enforces the route shape', () => {
  const { request } = fixture();
  const created = request('POST', ['flow'], flow);
  const { id } = created;
  assert.deepEqual(Object.keys(created).sort(), [
    'actions', 'conditions', 'enabled', 'folder', 'id', 'name', 'trigger', 'triggerable',
  ]);
  assert.equal(created.enabled, true);
  assert.equal(created.triggerable, true);
  assert.equal(created.folder, null);
  assert.deepEqual(request('GET', ['flow']), { [id]: created });
  const updated = request('PUT', ['flow', id], { name: 'Desk lamp', enabled: false });
  assert.deepEqual(updated, { ...created, name: 'Desk lamp', enabled: false });
  assert.deepEqual(request('GET', ['flow', id]), updated);
  assert.throws(() => request('POST', ['flow', id, 'trigger']), { status: 409 });
  assert.throws(() => request('GET', ['flow', id, 'trigger']), { status: 405 });
  assert.throws(() => request('DELETE', ['flow', id, 'extra']), { status: 404 });
  assert.equal(request('DELETE', ['flow', id]), null);
  assert.deepEqual(request('GET', ['flow']), {});
  assert.throws(() => request('GET', ['flow', id]), { status: 404 });
  assert.throws(() => request('GET', ['flow', '__proto__']), { status: 404 });
  assert.throws(() => request('GET', ['advancedflow']), { status: 404 });
});

test('manual runs AND within groups, OR across groups, and select exactly one branch', () => {
  const { request, writes } = fixture();
  const { id } = request('POST', ['flow'], {
    ...flow,
    conditions: [on, { id: 'homey:device:switch:on' }],
    actions: [on, { ...off, group: 'else' }],
  });
  const trigger = ['flow', id, 'trigger'];
  assert.equal(request('POST', trigger, {}), null);
  assert.deepEqual(writes, [['lamp', 'onoff', false]]);
  request('PUT', ['flow', id], { conditions: [on, { ...on, group: 'group2', inverted: true }] });
  request('POST', trigger);
  assert.deepEqual(writes.at(-1), ['lamp', 'onoff', true]);
  request('PUT', ['flow', id], { actions: [{ id: 'homey:device:lamp:toggle' }] });
  request('POST', trigger);
  assert.deepEqual(writes.at(-1), ['lamp', 'onoff', false]);
});

test('device triggers only match enabled Flows on the corresponding onoff edge', () => {
  const { request, writes, change } = fixture();
  const first = request('POST', ['flow'], flow);
  const updated = request('PUT', ['flow', first.id], { trigger: { id: 'homey:device:switch:onoff_true' } });
  assert.equal(updated.triggerable, false);
  assert.throws(() => request('POST', ['flow', first.id, 'trigger']), { status: 409 });
  request('POST', ['flow'], { ...flow, trigger: { id: 'homey:device:switch:onoff_false' }, actions: [off] });
  change('lamp', 'dim', 0, 0.2);
  change('lamp', 'onoff', false, true);
  change('switch', 'onoff', true, true);
  assert.deepEqual(writes, []);
  change('switch', 'onoff', true, false);
  change('switch', 'onoff', false, true);
  assert.deepEqual(writes, [['lamp', 'onoff', false], ['lamp', 'onoff', true]]);
  request('PUT', ['flow', first.id], { enabled: false });
  change('switch', 'onoff', false, true);
  assert.equal(writes.length, 2);
});

test('dim couples to power only when present and enabled, with explicit power taking precedence', () => {
  const { request, writes, devices } = fixture();
  const { id } = request('POST', ['flow'], { ...flow, actions: [dim, { ...dim, id: 'homey:device:fan:dim' }] });
  const trigger = ['flow', id, 'trigger'];
  request('POST', trigger);
  assert.deepEqual(writes.splice(0), [['lamp', 'dim', 0.4], ['lamp', 'onoff', true], ['fan', 'dim', 0.4]]);
  request('PUT', ['flow', id], { actions: [{ ...dim, args: { dim: 0 } }] });
  request('POST', trigger);
  assert.deepEqual(writes.splice(0), [['lamp', 'dim', 0], ['lamp', 'onoff', false]]);
  request('PUT', ['flow', id], { actions: [off, dim] });
  request('POST', trigger);
  assert.deepEqual(writes.splice(0), [['lamp', 'onoff', false]]);
  devices.lamp.capabilitiesOptions = { onoff: { setOnDim: false } };
  request('PUT', ['flow', id], { actions: [dim] });
  request('POST', trigger);
  assert.deepEqual(writes, [['lamp', 'dim', 0.4]]);
});

test('rejects unsupported cards, arguments and timing before replacing a Flow or writing values', () => {
  const { request, writes } = fixture();
  const created = structuredClone(request('POST', ['flow'], flow));
  const path = ['flow', created.id];
  for (const patch of [
    { trigger: null }, { trigger: on }, { conditions: [off] }, { actions: [manual] },
    { actions: [{ ...dim, args: { dim: 1.1 } }] }, { actions: [{ ...dim, args: { dim: '0.5' } }] },
    { actions: [{ ...on, args: { onoff: false } }] }, { actions: [{ ...on, group: 'later' }] },
    { actions: [on, { ...off, delay: { number: '5', multiplier: 1 } }] },
    { actions: [{ id: 'homey:device:fan:on' }] }, { actions: [{ id: 'homey:device:missing:on' }] },
    { conditions: [{ ...on, inverted: 'false' }] }, { enabled: 'false' }, { cards: {} },
  ]) assert.throws(() => request('PUT', path, patch), { status: 400 });
  assert.throws(() => request('POST', [...path, 'trigger'], { tokens: {} }), { status: 400 });
  assert.deepEqual(request('GET', path), created);
  assert.deepEqual(writes, []);
});
