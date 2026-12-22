import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { initialState, makeDevice, makeZone } from './state.js';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

class ImportError extends Error {}

async function getMap(url, key, path) {
  const response = await fetch(new URL(path, url), {
    headers: { Authorization: `Bearer ${key}` },
    redirect: 'manual',
    signal: AbortSignal.timeout(15000),
  }).catch(() => { throw new ImportError(`Could not reach Homey for ${path}`); });
  if (!response.ok) throw new ImportError(`GET ${path} returned HTTP ${response.status}`);
  const data = await response.json().catch(() => null);
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new ImportError(`Invalid response from ${path}`);
  }
  return data;
}

function readZones(source) {
  const zones = {};
  const invalid = new ImportError('Invalid zone hierarchy or zone data');
  let roots = 0;
  for (const [id, zone] of Object.entries(source)) {
    if (!uuid.test(id) || !zone || (zone.id !== undefined && zone.id !== id)) throw invalid;
    const { name, parent } = zone;
    if (parent === null) roots++;
    else if (typeof parent !== 'string' || !Object.hasOwn(source, parent)) throw invalid;
    if (typeof name !== 'string' || !name.trim()) throw invalid;
    const icon = typeof zone.icon === 'string' && /^[a-z0-9_-]+$/i.test(zone.icon) ? zone.icon : undefined;
    zones[id] = makeZone({ id, name, parent, icon });
  }
  if (roots !== 1) throw invalid;

  // API maps can list a child before its parent. Every chain must reach the root.
  const connected = new Set([null]);
  for (let id of Object.keys(zones)) {
    const chain = new Set();
    while (!connected.has(id)) {
      if (chain.has(id)) throw invalid;
      chain.add(id);
      id = zones[id].parent;
    }
    for (const child of chain) connected.add(child);
  }
  return zones;
}

async function main() {
  const { HOMEY_URL, HOMEY_API_KEY: key, OPEN_HOMEY_DATA: dir = './data' } = process.env;
  const url = URL.parse(HOMEY_URL);
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password
      || url.pathname !== '/' || url.search || url.hash) {
    throw new ImportError('Set HOMEY_URL to the HTTP or HTTPS origin of your Homey Pro');
  }
  if (!key?.trim()) throw new ImportError('Set HOMEY_API_KEY to a read-only API key');
  if (!dir || existsSync(dir)) throw new ImportError('OPEN_HOMEY_DATA must be a new directory');

  const state = initialState();
  state.zones = readZones(await getMap(url, key, '/api/manager/zones/zone'));
  const devices = await getMap(url, key, '/api/manager/devices/device');
  let unsupported = 0;
  for (const [id, device] of Object.entries(devices)) {
    if (!uuid.test(id) || !device || (device.id !== undefined && device.id !== id)) continue;
    const { name, zone, capabilitiesObj: values } = device;
    if (typeof name !== 'string' || !name.trim() || typeof zone !== 'string'
        || !Object.hasOwn(state.zones, zone)) continue;

    const capabilities = {};
    const onoff = values?.onoff?.value;
    const dim = values?.dim?.value;
    if (typeof onoff === 'boolean') capabilities.onoff = onoff;
    if (Number.isFinite(dim) && dim >= 0 && dim <= 1) capabilities.dim = dim;
    const listed = Array.isArray(device.capabilities) ? device.capabilities : [];
    const all = new Set([...listed, ...Object.keys(values ?? {})]);
    const accepted = Object.keys(capabilities).length;
    unsupported += all.size - accepted;
    if (accepted) {
      state.devices[id] = makeDevice({ id, name, zone, capabilities });
    }
  }

  // Both operations are exclusive even if another process won the race during the GETs.
  mkdirSync(dir, { mode: 0o700 });
  writeFileSync(join(dir, 'state.json'), JSON.stringify(state), { flag: 'wx', mode: 0o600 });
  const count = Object.keys(state.devices).length;
  console.log(`Imported ${Object.keys(state.zones).length} zones and ${count} virtual devices.`);
  console.log(`Skipped ${Object.keys(devices).length - count} devices and ${unsupported} unsupported or invalid capabilities.`);
  console.log('Offline snapshot only. No live control or sync.');
}

main().catch(error => {
  // Native errors may contain URL credentials, headers, paths or response content.
  console.error(error instanceof ImportError ? error.message : 'Import failed. Check the output directory.');
  process.exitCode = 1;
});
