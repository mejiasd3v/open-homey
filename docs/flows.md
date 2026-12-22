# Classic Flows

This subset runs local automations on virtual devices. It follows the public Homey Pro v3 Local API and public Flow examples. No physical hub was used to verify it.

## HTTP interface

Send the bearer token and JSON directly to `/api/manager/flow` plus the path below.

| Method | Path | Request | Result |
| --- | --- | --- | --- |
| GET | `/flow` | None | Object keyed by Flow ID |
| GET | `/flow/:id` | None | One Flow |
| POST | `/flow` | Flow fields | Created Flow |
| PUT | `/flow/:id` | Fields to change | Updated Flow |
| DELETE | `/flow/:id` | None | `null` |
| POST | `/flow/:id/trigger` | Empty body or `{}` | `null` |

Create requires a nonempty `name`, one `trigger` object, and the `conditions` and `actions` arrays. The optional `enabled` flag defaults to true. The optional `folder` is a string ID or null and is stored as metadata only. PUT replaces supplied arrays in full. Read-only fields are `id` and `triggerable`. The latter identifies the manual trigger. Starting a disabled Flow or a device-triggered Flow manually returns HTTP 409.

## Cards

Each card has a full `id` and an optional `args` object, empty unless stated. Replace `D` with a device ID. The device must have the corresponding capability.

| Role | ID | Behavior |
| --- | --- | --- |
| Trigger | `homey:manager:flow:programmatic_trigger` | Start via POST |
| Trigger | `homey:device:D:onoff_true` or `homey:device:D:onoff_false` | Run on a change to true or false, respectively |
| Condition | `homey:device:D:on` | Test `onoff`. Use `"inverted": true` to test for off |
| Action | `homey:device:D:on`, `homey:device:D:off` or `homey:device:D:toggle` | Set or invert `onoff` |
| Action | `homey:device:D:dim` | Requires `"args": {"dim": 0.4}` with a number from 0 to 1 inclusive |

Conditions use `group` values `group1` (default), `group2` or `group3`. All conditions in one group must pass. Any passing group, or no conditions, selects actions in `group` `then` (default). Otherwise only `else` actions run. Inversion defaults to false. Action fields `delay` and `duration` can only be omitted or null.

A dim action also sets power if the device has `onoff` and its `setOnDim` option is not false. Zero turns it off. A positive value turns it on. The engine combines actions for the same device before sending changes. It keeps the last brightness, applies switch operations in order, and drops a conflicting brightness if an explicit switch action sets power. A dim-only device gets just the brightness.

## Try it locally

Run the server on its default port. From the project root, use the same local `.env` file or export the same `OPEN_HOMEY_TOKEN`. This creates a virtual light and a Flow. The first run turns the light on at 40 percent. Subsequent runs alternate between off and 40 percent.

```sh
nub --node --env-file-if-exists=.env --input-type=module <<'JS'
async function api(path, body) {
  const response = await fetch('http://127.0.0.1:4859/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      authorization: 'Bearer ' + process.env.OPEN_HOMEY_TOKEN,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error_description);
  return result;
}

const root = Object.values(await api('manager/zones/zone')).find(zone => zone.parent === null);
const lamp = await api('open-homey/device', {
  name: 'Desk lamp', zone: root.id, capabilities: { onoff: false, dim: 0 },
});
const device = 'homey:device:' + lamp.id + ':';
const flow = await api('manager/flow/flow', {
  name: 'Reading light',
  trigger: { id: 'homey:manager:flow:programmatic_trigger', args: {} },
  conditions: [{ id: device + 'on', group: 'group1', inverted: true }],
  actions: [
    { id: device + 'dim', args: { dim: 0.4 }, group: 'then' },
    { id: device + 'off', group: 'else' },
  ],
});
await api('manager/flow/flow/' + flow.id + '/trigger', {});
const { onoff, dim } = (await api('manager/devices/device/' + lamp.id)).capabilitiesObj;
console.log(flow.id, onoff.value, dim.value);
JS
```

## Evidence and limits

- The [v3 Local ManagerFlow reference](https://athombv.github.io/node-homey-api/HomeyAPIV3Local.ManagerFlow.html#createFlow) gives HTTP verbs, paths, input fields and result types. The [Flow reference](https://athombv.github.io/node-homey-api/HomeyAPIV3Local.ManagerFlow.Flow.html) lists properties. The direct JSON body, default values, null responses, error statuses and action ordering above describe open-homey behavior where the reference is incomplete.
- [A classic Flow example](https://community.homey.app/t/how-to-pro-cloud-tool-to-fix-advanced-flows-after-removing-and-re-adding-devices/65018/159) shows the manual ID, `triggerable`, action groups and null timing fields. [A standard Flow export](https://community.homey.app/t/tutorial-pro-home-assistant-integreren-met-homey-pro-en-v-v/77587/125) and [community notes on groups](https://github.com/timvdhoorn/homey-cli-skill/blob/HEAD/references/flow-json-schema.md#standard-flow--trigger--conditions--actions) illustrate grouping and inversion.
- The [SDK device capability reference](https://apps-sdk-v3.developer.homey.app/tutorial-device-capabilities.html) lists system cards. Public examples for [lights](https://community.homey.app/t/ikea-bulbs-colorloop/146562/2) and [power changes](https://community.homey.app/t/easee-and-dacia-spring/160165/5) show full device IDs in Advanced Flow cards. Reusing these IDs in classic Flows is an inference. The [SDK light guidelines](https://apps.developer.homey.app/the-basics/devices/best-practices/lights) explain power and brightness coupling.

Advanced Flows, app cards, tags, scheduling, delays, durations, folder management and card discovery are unsupported. Unknown fields and cards return HTTP 400. The server handles cascading changes and rolls back a failed request.
