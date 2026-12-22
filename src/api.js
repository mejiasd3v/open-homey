import { randomUUID } from 'node:crypto';
import { fail, makeDevice, makeZone, nameOf, validateValue } from './state.js';
import { flowRequest, onCapabilityChange } from './flows.js';

function get(map, id) {
  if (typeof id !== 'string' || !Object.hasOwn(map, id)) fail(404, 'Item not found');
  return map[id];
}

function fields(body, ...allowed) {
  if (Object.keys(body).some(k => !allowed.includes(k))) fail(400, 'Unsupported field');
}

function zone(state, body, current) {
  fields(body, 'name', 'parent', 'icon');
  const next = makeZone({ ...current, ...body });
  if (current?.parent === null) {
    if (next.parent !== null) fail(409, 'Cannot move the root zone');
  } else {
    let ancestor = get(state.zones, next.parent);
    while (ancestor) {
      if (ancestor.id === next.id) fail(409, 'Zone cycle');
      ancestor = ancestor.parent === null ? null : get(state.zones, ancestor.parent);
    }
  }
  return next;
}

function variable(body, current) {
  if (current) fields(body, 'name', 'value');
  else fields(body, 'name', 'type', 'value');
  const { id = randomUUID(), name, type, value } = { ...current, ...body };
  if (!['boolean', 'string', 'number'].includes(type) || typeof value !== type ||
      (type === 'number' && !Number.isFinite(value))) fail(400, 'Invalid variable type or value');
  return { id, name: nameOf(name), type, value };
}

function remove(state, manager, item) {
  if (manager === 'zones' && (item.parent === null ||
      Object.values(state.zones).some(z => z.parent === item.id) ||
      Object.values(state.devices).some(d => d.zone === item.id))) {
    fail(409, 'Cannot delete the root or a nonempty zone');
  }
  if (manager === 'devices') {
    for (const flow of Object.values(state.flows)) {
      if ([flow.trigger, ...flow.conditions, ...flow.actions]
        .some(card => card.id.startsWith('homey:device:' + item.id + ':'))) {
        fail(409, 'Device in use by a Flow');
      }
    }
  }
}

function resource({ state, method, manager, parts, body, setCapability }) {
  const [type, id, sub, capability] = parts;
  const collection = {
    'zones/zone': state.zones, 'devices/device': state.devices, 'logic/variable': state.variables,
  }[manager + '/' + type];
  if (!collection) fail(404, 'Unknown endpoint');
  const item = id === undefined ? undefined : get(collection, id);
  if (manager === 'devices' && parts.length === 4 && sub === 'capability') {
    const cap = get(item.capabilitiesObj, capability);
    if (method === 'GET') return cap.value;
    if (method === 'PUT') {
      fields(body, 'value', 'opts', 'transactionId');
      if (body.opts !== undefined && (!body.opts || typeof body.opts !== 'object' ||
          Array.isArray(body.opts) || Object.keys(body.opts).length)) fail(400, 'Unsupported options');
      if ('transactionId' in body && typeof body.transactionId !== 'string') fail(400, 'Invalid transaction ID');
      setCapability(id, capability, body.value, body.transactionId);
      return null;
    }
  }
  if (parts.length > 2) fail(404, 'Unknown endpoint');
  if (method === 'GET') return item ?? collection;
  if (item && method === 'DELETE') {
    remove(state, manager, item);
    delete collection[id];
    return null;
  }
  if ((item && method === 'PUT') || (!item && method === 'POST' && manager !== 'devices')) {
    if (manager === 'devices') {
      fields(body, 'name', 'zone', 'note');
      if ('name' in body) item.name = nameOf(body.name);
      if ('zone' in body) item.zone = get(state.zones, body.zone).id;
      if ('note' in body) {
        if (typeof body.note !== 'string') fail(400, 'Invalid note');
        item.note = body.note;
      }
      return item;
    }
    const next = manager === 'zones' ? zone(state, body, item) : variable(body, item);
    collection[next.id] = next;
    return next;
  }
  fail(405, 'Method not supported');
}

function route(ctx) {
  const { state, method, manager, parts, body } = ctx;
  if (manager === 'system') {
    if (!parts.length && method === 'GET') {
      return { id: state.id, name: state.name, platform: 'local', platformVersion: 2, model: 'open-homey' };
    }
    if (parts.length === 1 && parts[0] === 'name') {
      if (method === 'GET') return state.name;
      if (method === 'PUT') {
        fields(body, 'name');
        state.name = nameOf(body.name);
        return state.name;
      }
    }
    fail(404, 'Unknown system endpoint');
  }
  if (manager === 'flow') return flowRequest(ctx);
  if (ctx.virtual) {
    fields(body, 'name', 'zone', 'capabilities');
    const device = makeDevice({ ...body, zone: get(state.zones, body.zone).id });
    state.devices[device.id] = device;
    return device;
  }
  return resource(ctx);
}

export function request(store, method, path, body, publish) {
  const virtual = path === '/api/open-homey/device' && method === 'POST';
  if (!virtual && !path.startsWith('/api/manager/')) fail(404, 'Unknown endpoint');
  const [manager, ...parts] = virtual ? ['devices', 'device'] :
    path.slice('/api/manager/'.length).split('/').map(decodeURIComponent);
  const state = method === 'GET' ? store.state : structuredClone(store.state);
  const events = [];
  const changes = [];
  function setCapability(deviceId, capabilityId, value, transactionId = randomUUID()) {
    const device = get(state.devices, deviceId);
    const cap = get(device.capabilitiesObj, capabilityId);
    validateValue(capabilityId, value);
    if (cap.value === value) return;
    if (changes.length >= 128) fail(409, 'Flow cycle or too many changes');
    changes.push({ deviceId, capabilityId, value, previous: cap.value });
    const transactionTime = Date.now();
    cap.value = value;
    device.lastSeenAt = cap.lastUpdated = new Date(transactionTime).toISOString();
    const update = { capabilityId, value, transactionId, transactionTime };
    events.push(['homey:device:' + deviceId, 'capability', update]);
    events.push(['homey:manager:devices', 'capability.update', { deviceId, ...update }]);
  }
  const result = route({ state, method, manager, parts, body, setCapability, virtual });
  if (method === 'GET') return result;

  // New changes append to the queue. Complete the cascade before notifying clients.
  for (const change of changes) onCapabilityChange({ state, ...change, setCapability });
  if (parts.length <= 2 && manager !== 'system') {
    const action = { POST: 'create', PUT: 'update', DELETE: 'delete' }[method];
    events.push(['homey:manager:' + manager, parts[0] + '.' + action, result ?? { id: parts[1] }]);
  }
  store.commit(state);
  for (const event of events) publish(...event);
  return result;
}
