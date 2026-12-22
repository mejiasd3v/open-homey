# open-homey

A self-hosted home automation server for experimenting with Homey Pro's local Web API. Run it on your own computer, create virtual devices and automate them with classic Flows. No subscription, account or cloud connection is required to run the server.

**Early prototype.** The goal is an open-source alternative to Homey Self-Hosted Server. Today it supports part of the v3 Local API. It does not pair physical devices, run Homey apps or connect to the official mobile app. See [compatibility and evidence](docs/compatibility.md).

## Start with Docker Compose

Clone this repository and generate a local server token once. Keep the token private. Anyone who has it can control this server.

```sh
git clone https://github.com/mejiasd3v/open-homey.git
cd open-homey
(umask 077 && set -C && printf 'OPEN_HOMEY_TOKEN=%s\n' "$(openssl rand -hex 32)" > .env)
docker compose up --build -d
```

Open [127.0.0.1:4859](http://127.0.0.1:4859). Copy the value after `OPEN_HOMEY_TOKEN=` from your local `.env` file into **Server token**. The page holds it in memory until you sign out or reload. Use a fresh token for open-homey. Never enter your Homey Pro API key in this form.

Compose publishes the port on loopback and keeps state in the `homey-data` volume. Use `docker compose down` to stop it and retain the volume. Keep this development server off the public internet. It uses plain HTTP and a single administrator token.

## Try a Flow

1. Add a **Switch** named Desk and a **Light** named Lamp.
2. Select **Create a Flow** and name it Reading time.
3. Under **When**, select **Desk (Home) turns on**. Under **Then**, select **Dim Lamp (Home)**. Enter 65 and save.
4. Switch Desk on. Lamp turns on at 65%. Turn Desk off and back on to trigger the Flow again.

You can also select **I press Run** for a manual Flow. Use **Refresh** to see changes made by another client. See [classic Flow cards](docs/flows.md) for conditions, grouped actions and API examples.

## Run from source

Use Node.js 22.14 or newer and the same `.env` setup. Stop Compose first if it is using the default port.

```sh
nub ci
nub run test
nub run start
```

The standard npm equivalents are `npm ci`, `npm test` and `npm start`. The process binds to `127.0.0.1:4859` by default. Change `PORT` or `OPEN_HOMEY_HOST` only if needed. Local runs use `./data/state.json` independently of the Docker volume. Use `OPEN_HOMEY_DATA` to choose another private directory. Run only one server per directory.

To try data from a hub you own, follow the [read-only snapshot guide](docs/import.md). The optional importer creates a separate offline copy of zones and supported virtual devices. No changes go back to your hub.

## Contributing

Start with the [compatibility checklist](docs/compatibility.md). Include a public reference or a minimal synthetic example with each behavior change. Keep API keys, real device IDs, home backups, firmware and proprietary source out of issues and commits.

[MIT license](LICENSE). Independent project. Homey and Homey Pro are trademarks of Athom B.V. This project has no affiliation with Athom.
