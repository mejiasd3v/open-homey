const byId = id => document.getElementById(id);
const devicesPath = '/api/manager/devices/device';
const flowsPath = '/api/manager/flow/flow';
let session;

function element(tag, text = '', className = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}

async function api(path, method = 'GET', body) {
  const headers = { Authorization: 'Bearer ' + session.token };
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(path, {
    method, headers, body: JSON.stringify(body), signal: session.controller.signal,
    mode: 'same-origin', redirect: 'error', cache: 'no-store',
  });
  const result = await response.json();
  if (!response.ok) {
    throw new Error(result.error_description || 'Request failed', { cause: response.status });
  }
  return result;
}

function setBusy(busy) {
  for (const control of document.querySelectorAll('button:not(#logout), input, select')) {
    control.disabled = busy;
  }
  if (!busy) showBrightness();
}

function signOut() {
  session?.controller.abort();
  session = null;
  byId('login').hidden = false;
  byId('bar').hidden = byId('panel').hidden = true;
  byId('login').reset();
  byId('add').reset();
  byId('new-flow').reset();
  byId('builder').open = false;
  for (const id of ['zones', 'zone', 'flows', 'when', 'then', 'error', 'status']) byId(id).replaceChildren();
  setBusy(false);
  byId('token').focus();
}

// Serialize changes and read back the final state after any Flow actions.
async function update(message, write) {
  const current = session;
  const focus = document.activeElement.id;
  setBusy(true);
  byId('error').textContent = '';
  byId('status').textContent = 'Updating…';
  let saved = false;
  try {
    if (write) {
      await write();
      if (current !== session) return;
      saved = true;
    }
    const data = await Promise.all([api('/api/manager/zones/zone'), api(devicesPath), api(flowsPath)]);
    if (current !== session) return;
    render(...data);
    byId('login').hidden = true;
    byId('bar').hidden = byId('panel').hidden = false;
    byId('status').textContent = message;
  } catch (error) {
    if (current !== session) return;
    if (byId('panel').hidden || error.cause === 401) signOut();
    byId('status').textContent = '';
    byId('error').textContent = saved ? 'Change saved. Refresh to see the latest state.'
      : error.cause ? error.message : 'Could not reach the local server. Check your connection.';
    byId('error').scrollIntoView({ block: 'nearest' });
  } finally {
    if (current === session) {
      setBusy(false);
      if (document.activeElement === document.body) byId(focus)?.focus({ preventScroll: true });
    }
  }
}

function deviceRow({ id, name, capabilitiesObj }) {
  const row = element('div', '', 'device');
  const top = element('div', '', 'row');
  top.append(element('strong', name));
  row.append(top);
  const { onoff, dim } = capabilitiesObj;
  const set = (key, value) => update('Device updated', () =>
    api(devicesPath + '/' + id + '/capability/' + key, 'PUT', { value }));

  if (onoff) {
    const button = element('button', onoff.value ? 'On' : 'Off', 'power');
    button.id = 'power-' + id;
    button.setAttribute('role', 'switch');
    button.setAttribute('aria-label', name);
    button.setAttribute('aria-checked', onoff.value);
    button.onclick = () => set('onoff', !onoff.value);
    top.append(button);
  }
  if (dim) {
    const line = element('div', '', 'row brightness');
    const slider = element('input');
    const value = element('span');
    slider.type = 'range';
    slider.id = 'dim-' + id;
    slider.min = '0';
    slider.max = '1';
    slider.step = '0.01';
    slider.value = dim.value;
    slider.setAttribute('aria-label', name + ' brightness');
    slider.oninput = () => {
      value.textContent = Math.round(slider.valueAsNumber * 100) + '%';
      slider.setAttribute('aria-valuetext', value.textContent);
    };
    slider.oninput();
    slider.onchange = async () => {
      await set('dim', slider.valueAsNumber);
      slider.value = dim.value;
      slider.oninput();
    };
    line.append('Brightness', slider, value);
    row.append(line);
  }
  return row;
}

function flowOptions(devices, zones) {
  const when = byId('when');
  const then = byId('then');
  const trigger = when.value;
  const action = then.value;
  when.replaceChildren(new Option('I press Run', 'homey:manager:flow:programmatic_trigger'));
  then.replaceChildren();
  for (const device of devices) {
    const name = device.name + ' (' + zones[device.zone].name + ')';
    const prefix = 'homey:device:' + device.id + ':';
    if (device.capabilitiesObj.onoff) {
      when.add(new Option(name + ' turns on', prefix + 'onoff_true'));
      when.add(new Option(name + ' turns off', prefix + 'onoff_false'));
      then.add(new Option('Turn on ' + name, prefix + 'on'));
      then.add(new Option('Turn off ' + name, prefix + 'off'));
      then.add(new Option('Toggle ' + name, prefix + 'toggle'));
    }
    if (device.capabilitiesObj.dim) then.add(new Option('Dim ' + name, prefix + 'dim'));
  }
  when.value = trigger;
  then.value = action;
  if (!when.value) when.selectedIndex = 0;
  if (!then.value) then.selectedIndex = 0;
  byId('builder').hidden = !devices.length;
}

function showBrightness() {
  const dim = byId('then').value.endsWith(':dim');
  byId('level').hidden = !dim;
  byId('percent').disabled = !dim;
  byId('percent').required = dim;
}

function render(zones, devices, flows) {
  const select = byId('zone');
  const selected = select.value;
  select.replaceChildren();
  const rooms = byId('zones');
  rooms.replaceChildren();
  const sorted = map => Object.values(map).sort((a, b) => a.name.localeCompare(b.name));
  const ordered = sorted(devices);
  flowOptions(ordered, zones);
  const groups = Map.groupBy(ordered, device => device.zone);
  for (const zone of sorted(zones)) {
    select.add(new Option(zone.name, zone.id, false, zone.id === selected));
    const members = groups.get(zone.id);
    if (!members) continue;
    const list = element('div', '', 'surface');
    list.append(...members.map(deviceRow));
    rooms.append(element('h2', zone.name), list);
  }
  if (!groups.size) {
    rooms.append(element('h2', 'No devices yet'),
      element('p', 'Add a switch or light to test controls and Flows without physical hardware.'));
  }

  const list = byId('flows');
  list.replaceChildren();
  for (const flow of sorted(flows)) {
    const row = element('div', '', 'row flow');
    const label = element('div');
    label.append(element('strong', flow.name),
      element('small', !flow.enabled ? 'Disabled' : flow.triggerable ? 'Manual' : 'Automatic'));
    const controls = element('div', '', 'row');
    row.append(label, controls);
    const toggle = element('button', flow.enabled ? 'Disable' : 'Enable', 'quiet');
    toggle.setAttribute('aria-label', toggle.textContent + ' ' + flow.name);
    toggle.onclick = () => update(flow.enabled ? 'Flow disabled' : 'Flow enabled', () =>
      api(flowsPath + '/' + flow.id, 'PUT', { enabled: !flow.enabled }));
    controls.append(toggle);
    if (flow.enabled && flow.triggerable) {
      const button = element('button', 'Run', 'secondary');
      button.id = 'run-' + flow.id;
      button.setAttribute('aria-label', 'Run ' + flow.name);
      button.onclick = () => update('Flow triggered', () => api(flowsPath + '/' + flow.id + '/trigger', 'POST', {}));
      controls.append(button);
    }
    list.append(row);
  }
  if (!list.childElementCount) list.append(element('p', 'No classic Flows on this server.'));
}

byId('login').onsubmit = event => {
  event.preventDefault();
  session = { token: byId('token').value.trim(), controller: new AbortController() };
  byId('token').value = '';
  update('Connected');
};
byId('logout').onclick = signOut;
byId('refresh').onclick = () => update('Up to date');
byId('then').onchange = showBrightness;
byId('new-flow').onsubmit = event => {
  event.preventDefault();
  const action = { id: byId('then').value };
  if (action.id.endsWith(':dim')) action.args = { dim: byId('percent').valueAsNumber / 100 };
  const body = {
    name: byId('flow-name').value.trim(), trigger: { id: byId('when').value },
    conditions: [], actions: [action],
  };
  update('Flow saved', async () => {
    await api(flowsPath, 'POST', body);
    byId('new-flow').reset();
    byId('builder').open = false;
  });
};
byId('add').onsubmit = event => {
  event.preventDefault();
  const capabilities = { onoff: false };
  if (byId('type').value === 'light') capabilities.dim = 0.5;
  const body = { name: byId('name').value.trim(), zone: byId('zone').value, capabilities };
  update('Device added', async () => {
    await api('/api/open-homey/device', 'POST', body);
    byId('name').value = '';
  });
};
