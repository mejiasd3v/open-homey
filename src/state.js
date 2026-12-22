import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export function nameOf(value) {
  if (typeof value !== 'string' || !value.trim()) fail(400, 'A nonempty name is required');
  return value.trim();
}

export function makeZone({ id = randomUUID(), name, parent, icon = 'default' }) {
  if (typeof icon !== 'string' || !icon) fail(400, 'Invalid zone icon');
  return {
    id, name: nameOf(name), parent, icon,
    active: false, activeOrigins: [], activeLastUpdated: null,
  };
}

export function initialState() {
  const root = makeZone({ name: 'Home', parent: null, icon: 'home' });
  return {
    version: 1, id: randomBytes(12).toString('hex'), name: 'open-homey',
    zones: { [root.id]: root }, devices: {}, variables: {}, flows: {},
  };
}

const capabilityTypes = {
  onoff: { type: 'boolean', title: 'On or off' },
  dim: { type: 'number', title: 'Brightness', min: 0, max: 1, units: '%' },
};

export function validateValue(id, value) {
  if (!Object.hasOwn(capabilityTypes, id)) fail(400, 'Unknown capability');
  if (id === 'onoff' && typeof value !== 'boolean') fail(400, 'onoff requires a boolean');
  if (id === 'dim' && !(Number.isFinite(value) && value >= 0 && value <= 1)) {
    fail(400, 'dim requires a number between 0 and 1');
  }
}

export function makeDevice({ id = randomUUID(), name, zone, capabilities }) {
  if (!capabilities || typeof capabilities !== 'object' || Array.isArray(capabilities)
      || !Object.keys(capabilities).length) fail(400, 'Specify onoff or dim');
  const capabilitiesObj = {};
  const now = new Date().toISOString();
  for (const [key, value] of Object.entries(capabilities)) {
    validateValue(key, value);
    capabilitiesObj[key] = {
      id: key, ...capabilityTypes[key], value, getable: true, setable: true, lastUpdated: now,
    };
  }
  return {
    id, name: nameOf(name), zone, class: 'dim' in capabilitiesObj ? 'light' : 'socket',
    driverId: 'homey:app:open-homey:virtual', ownerUri: 'homey:app:open-homey',
    data: { id }, capabilities: Object.keys(capabilitiesObj), capabilitiesObj,
    ready: true, available: true, settings: {}, settingsObj: false, flags: [], ui: {}, images: [],
    note: null, icon: null, iconOverride: null, iconObj: null, virtualClass: null,
    energy: null, energyObj: null, uiIndicator: null, unavailableMessage: null,
    warningMessage: null, repair: false, unpair: false, color: null, lastSeenAt: now,
  };
}

// A single server owns this directory. Publish each request's state only after
// all its Flow actions and the on-disk replacement have succeeded.
export function openStore(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, 'state.json');
  let current;
  function commit(next) {
    const temp = path + '.tmp';
    writeFileSync(temp, JSON.stringify(next), { mode: 0o600, flush: true });
    renameSync(temp, path);
    current = next;
  }
  try {
    current = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    commit(initialState());
  }
  if (current?.version !== 1 || !current.id ||
      ['zones', 'devices', 'variables', 'flows'].some(k =>
        !current[k] || typeof current[k] !== 'object' || Array.isArray(current[k]))) {
    throw new Error('Invalid or unsupported state.json');
  }
  return { get state() { return current; }, commit };
}
