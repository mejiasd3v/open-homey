# Homey Pro compatibility

The target is the [v3 Local Web API](https://athombv.github.io/node-homey-api/HomeyAPIV3Local.html) shared by newer Homey Pro models and [Homey Self-Hosted Server](https://homey.app/en-us/homey-self-hosted-server/). Athom describes the different generations in its [HTTP specification](https://api.developer.homey.app/http-and-socket.io/http-specification). The server is an independent implementation based on published interfaces and examples.

## What runs locally

Use `Authorization: Bearer <OPEN_HOMEY_TOKEN>` and JSON bodies. The token grants full local access. HTTP collection reads return objects keyed by UUID. Send the object directly for create and update operations. Request bodies are limited to 64 KiB.

| Area | Paths under `/api/manager` | Behavior |
| --- | --- | --- |
| [System](https://athombv.github.io/node-homey-api/HomeyAPIV3Local.ManagerSystem.html) | `/system/ping`, `/system/`, `/system/name` | Public ping with `X-Homey-Id`, minimal server identity, read and change the name |
| [Zones](https://athombv.github.io/node-homey-api/HomeyAPIV3Local.ManagerZones.html) | `/zones/zone`, `/zones/zone/:id` | List, read, create, rename, move and delete. The root and nonempty zones cannot be deleted. Activity tracking is absent. |
| [Devices](https://athombv.github.io/node-homey-api/HomeyAPIV3Local.ManagerDevices.html) | `/devices/device`, `/devices/device/:id` | List, read, rename, move, edit notes and delete virtual devices. Remove Flow references before deletion. |
| Capabilities | `/devices/device/:id/capability/:capabilityId` | GET returns a scalar. PUT accepts `{"value":true}` for `onoff` or `{"value":0.65}` for `dim`. Direct writes affect one capability. No transition options. |
| [Logic](https://athombv.github.io/node-homey-api/HomeyAPIV3Local.ManagerLogic.html) | `/logic/variable`, `/logic/variable/:id` | Create, list, read, rename, update and delete string, boolean and numeric variables. Flow tokens are absent. |
| [Classic Flows](flows.md) | `/flow/flow`, `/flow/flow/:id`, `/flow/flow/:id/trigger` | Manual and power-change triggers, on/off conditions, immediate switch and brightness actions |

Virtual device creation is an open-homey extension. POST `/api/open-homey/device` with `{"name":"Lamp","zone":"<zone UUID>","capabilities":{"onoff":false,"dim":0.5}}`. Supply one or both capabilities. The [importer](import.md) can populate a new directory from two read-only requests to a Homey Pro.

## Live events

Follow the [Socket.IO specification](https://api.developer.homey.app/http-and-socket.io/socket.io-specification) with WebSocket transport. Send `handshakeClient` on the root namespace with `{token, homeyId}`. Use the server token and the ID returned by ping. Join the returned `/api` namespace on the same connection. Send `subscribe` or `unsubscribe` with a URI. The callback receives an error and a result.

- `homey:device:<UUID>` emits `capability` with the capability ID, value, transaction ID and timestamp.
- `homey:manager:devices`, `homey:manager:zones`, `homey:manager:flow` and `homey:manager:logic` emit create, update and delete events. The devices manager also emits `capability.update`.

HTTP handles commands. The server applies all resulting Flow actions to a copy of state and replaces the state file before publishing events. A failed write or a cascade exceeding 128 changes aborts the whole command. This guard and the event payloads need comparison with hardware.

## Evidence and open work

Local tests exercise HTTP, WebSocket events, state recovery, Flow execution and the snapshot importer. Sample device, zone, Flow and variable responses were checked against the v3 Local item schemas published in `homey-api@3.21.3`. Matching those shapes does not establish client or hardware compatibility. No Athom client, firmware, app package or cloud service is bundled.

- [ ] Compare the same requests, status codes, event payloads and transaction ordering on an authorized Homey Pro. Use synthetic fixtures with identifying data removed.
- [ ] Verify real integration clients against the local API, including reconnects, capability discovery and unsupported operations.
- [ ] Extend the automation engine to cover Flow card discovery, tags, timers and Advanced Flow graphs.
- [ ] Implement physical device drivers and pairing. Radio protocols need compatible hardware.
- [ ] Investigate Homey Apps SDK compatibility and data migration formats using documented interfaces and openly licensed examples.

Homey v2, official app sign-in, cloud routing, the app store, native backup restoration, Homey Bridge and radio hardware are unsupported. The local token is specific to open-homey. It has no authority on a Homey Pro.
