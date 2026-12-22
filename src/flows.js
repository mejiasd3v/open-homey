import { randomUUID } from 'node:crypto';
import { fail, nameOf, validateValue } from './state.js';

const manual = 'homey:manager:flow:programmatic_trigger';
const kinds = {
  trigger: ['onoff_true', 'onoff_false'],
  condition: ['on'],
  action: ['on', 'off', 'toggle', 'dim'],
};

function fields(value, ...allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, 'Expected a Flow object');
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) fail(400, 'Unsupported Flow field: ' + key);
  }
}

function card(devices, kind, input) {
  const extra = kind === 'action' ? ['group', 'delay', 'duration'] :
    kind === 'condition' ? ['group', 'inverted'] : [];
  fields(input, 'id', 'args', ...extra);
  const { id, args = {} } = input;
  if (kind === 'trigger' && id === manual) {
    fields(args);
    return { id, args };
  }
  const match = typeof id === 'string' && /^homey:device:([^:]+):([^:]+)$/.exec(id);
  if (!match || !kinds[kind].includes(match[2])) fail(400, 'Unsupported Flow ' + kind);
  const [, deviceId, operation] = match;
  const capability = operation === 'dim' ? 'dim' : 'onoff';
  if (!Object.hasOwn(devices, deviceId) || !devices[deviceId].capabilitiesObj[capability]) {
    fail(400, 'Flow requires a device with ' + capability);
  }
  if (operation === 'dim') {
    fields(args, 'dim');
    validateValue('dim', args.dim);
  } else {
    fields(args);
  }
  if (kind === 'condition') {
    const { group = 'group1', inverted = false } = input;
    if (!['group1', 'group2', 'group3'].includes(group) || typeof inverted !== 'boolean') {
      fail(400, 'Invalid Flow condition group or inversion');
    }
    return { id, args, group, inverted };
  }
  if (kind === 'action') {
    const { group = 'then', delay = null, duration = null } = input;
    if (group !== 'then' && group !== 'else') fail(400, 'Invalid Flow action group');
    if (delay !== null || duration !== null) fail(400, 'Flow timing is unsupported');
    return { id, args, group, delay, duration };
  }
  return { id, args };
}

function makeFlow(devices, body, current) {
  fields(body, 'name', 'enabled', 'folder', 'trigger', 'conditions', 'actions');
  const { id = randomUUID(), name, enabled = true, folder = null, trigger, conditions, actions } =
    { ...current, ...body };
  if (typeof enabled !== 'boolean') fail(400, 'Invalid Flow enabled flag');
  if (folder !== null && (typeof folder !== 'string' || !folder.trim())) fail(400, 'Invalid Flow folder');
  if (!Array.isArray(conditions) || !Array.isArray(actions)) fail(400, 'Expected conditions and actions arrays');
  return {
    id, name: nameOf(name), enabled, folder,
    trigger: card(devices, 'trigger', trigger),
    conditions: conditions.map(item => card(devices, 'condition', item)),
    actions: actions.map(item => card(devices, 'action', item)),
    triggerable: trigger.id === manual,
  };
}

function run(flow, devices, setCapability) {
  const groups = new Map();
  for (const { id, group, inverted } of flow.conditions) {
    const device = devices[id.split(':')[2]];
    const matches = device.capabilitiesObj.onoff.value !== inverted;
    groups.set(group, (groups.get(group) ?? true) && matches);
  }
  const branch = !groups.size || [...groups.values()].some(Boolean) ? 'then' : 'else';

  // Combine power and brightness per device so dimming cannot override an explicit switch.
  const commands = new Map();
  for (const { id, group, args } of flow.actions) {
    if (group !== branch) continue;
    const [, , deviceId, operation] = id.split(':');
    const command = commands.get(deviceId) ?? {};
    if (operation === 'dim') command.dim = args.dim;
    else if (operation === 'toggle') command.onoff = !(command.onoff ?? devices[deviceId].capabilitiesObj.onoff.value);
    else command.onoff = operation === 'on';
    commands.set(deviceId, command);
  }
  for (const [deviceId, { dim, onoff }] of commands) {
    const device = devices[deviceId];
    const coupled = device.capabilitiesObj.onoff && device.capabilitiesOptions?.onoff?.setOnDim !== false;
    if (dim !== undefined && (!coupled || onoff === undefined || onoff === (dim > 0))) {
      setCapability(deviceId, 'dim', dim);
      if (coupled && onoff === undefined) setCapability(deviceId, 'onoff', dim > 0);
    }
    if (onoff !== undefined) setCapability(deviceId, 'onoff', onoff);
  }
}

export function onCapabilityChange({ state, deviceId, capabilityId, value, previous, setCapability }) {
  if (capabilityId !== 'onoff' || typeof value !== 'boolean' || value === previous) return;
  const id = 'homey:device:' + deviceId + ':onoff_' + value;
  for (const flow of Object.values(state.flows)) {
    if (flow.enabled && flow.trigger.id === id) run(flow, state.devices, setCapability);
  }
}

export function flowRequest({ method, parts, body, state, setCapability }) {
  const [type, id, sub] = parts;
  const { flows, devices } = state;
  if (type !== 'flow' || parts.length > 3 || (parts.length === 3 && sub !== 'trigger')) {
    fail(404, 'Unknown Flow endpoint');
  }
  if (id !== undefined && !Object.hasOwn(flows, id)) fail(404, 'Flow not found');
  const current = id === undefined ? undefined : flows[id];
  if (sub === 'trigger') {
    if (method !== 'POST') fail(405, 'Method not supported');
    fields(body ?? {});
    if (!current.enabled || !current.triggerable) fail(409, 'Flow cannot be started manually');
    run(current, devices, setCapability);
    return null;
  }
  if (method === 'GET') return current ?? flows;
  if (method === 'DELETE' && current) {
    delete flows[id];
    return null;
  }
  if ((method === 'POST' && !current) || (method === 'PUT' && current)) {
    const next = makeFlow(devices, body, current);
    flows[next.id] = next;
    return next;
  }
  fail(405, 'Method not supported');
}
