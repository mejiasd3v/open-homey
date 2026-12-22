# Import a Homey Pro snapshot

This optional CLI reads your Homey Pro once and creates **virtual devices** for offline automation. Switching or dimming one changes local state only. The server never syncs these values with the hub. The two reads happen in sequence, so the snapshot can include changes made between requests.

## Run the import

Use Node.js 22.14 or newer. In the Homey Web App, create a temporary personal API key with only `homey.zone.readonly` and `homey.device.readonly`. Verify your hub's local address before sending the key. Prefer HTTPS. Plain HTTP exposes the key and response data to anyone able to observe traffic.

From the project root, replace the example origin with your own. This Bash or Zsh example reads the key without echoing it or putting it in shell history.

```sh
export OPEN_HOMEY_DATA="$HOME/open-homey-snapshot"
(
  export HOMEY_URL="https://your-homey.example"
  printf 'Homey API key: '
  IFS= read -rs HOMEY_API_KEY || exit 1
  printf '\n'
  export HOMEY_API_KEY
  nub --node src/import.js
)
```

Revoke the temporary key after use. Start the server with the same `OPEN_HOMEY_DATA` to use the snapshot. The directory must be new, with an existing parent. If you omit the variable, the importer uses `./data`. An existing directory, even an empty one, stops the import. The CLI never merges or overwrites state.

## What gets saved

- `state.json` contains a new local server identity, the zone tree with UUIDs, names and zone icons, and virtual devices with UUIDs, names and zone assignments. Names and IDs may identify your home. Keep the file private.
- Only boolean `capabilitiesObj.onoff.value` and numeric `capabilitiesObj.dim.value` from 0 through 1 are eligible. The CLI skips devices with an invalid ID, blank name, unknown zone or no eligible value. It reports skipped devices and counts unsupported or invalid capabilities on devices with valid identities and zones.
- The CLI discards source settings, drivers, notes, identifiers in device data, activity and other metadata. It saves no key or hub address. Flows and variables start empty.
- A failed request, redirect, invalid JSON map or broken zone tree stops the import before writing. The CLI reports errors without printing response bodies or credentials.

## Public API references

The CLI sends a bearer token only to the configured HTTP or HTTPS origin. It uses two Web API v3 Local endpoints documented by Homey.

- [GET /api/manager/zones/zone](https://athombv.github.io/node-homey-api/HomeyAPIV3Local.ManagerZones.html#getZones)
- [GET /api/manager/devices/device](https://athombv.github.io/node-homey-api/HomeyAPIV3Local.ManagerDevices.html#getDevices)
- [Local personal access token](https://athombv.github.io/node-homey-api/HomeyAPI.html#.createLocalAPI) and [HTTP response example](https://api.developer.homey.app/http-and-socket.io/http-specification)

Compatibility has been tested with a local HTTP fixture only. No hub or account is required for the tests.
