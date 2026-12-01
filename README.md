# Cursor usage

See what Cursor is spending, on this computer only. Nothing is sent anywhere else.

<table>
<tr>
<td><img src="docs/images/popup-en.webp" width="360" alt="Popup in English, showing the two model pools, extra usage, and the team pool"></td>
<td><img src="docs/images/popup-zh.webp" width="360" alt="The same popup in Traditional Chinese"></td>
</tr>
</table>

Every 5 minutes the extension reads the usage for the Cursor account already signed in to this Chrome profile, keeps each reading in a database inside the extension, and shows it in a small popup and a full dashboard.

## Install

No Node and no build. Chrome installs this from a folder.

1. Download the zip named `cursor-usage-` plus the version from the [latest release](https://github.com/1955m/cursor-usage-ext/releases/latest).
2. Unzip it. You get one folder with that same name.
3. In Chrome, open `chrome://extensions`.
4. Turn on **Developer mode** at the top right.
5. Click **Load unpacked** and choose the unzipped folder (the one that contains `manifest.json`).
6. Click the puzzle icon and pin **Cursor usage**.

If the popup says Cursor is not signed in, open [cursor.com](https://cursor.com) in this same Chrome profile, sign in, then press **Update now**.

To update later: download the new zip, unzip it, then press the reload icon on the extension’s card and point it at the new folder if Chrome asks.

## What you see

- **Cursor models** and **Other models**, each with a percent, a bar, and whether the pool is full.
- **Extra usage**, which starts after a pool reaches 100 percent.
- The **team pool** against the team limit, today’s spend, days left, and a projection.
- A dashboard with trends, models, events, past cycles, plan limits, diagnostics, and a database export.

<table>
<tr>
<td><img src="docs/images/dash-en.webp" width="640" alt="Dashboard in English"></td>
<td><img src="docs/images/dash-zh.webp" width="640" alt="Dashboard in Traditional Chinese"></td>
</tr>
</table>

## Language

The first time you open it, the language follows your browser. You can change it from the menu in the popup or the dashboard. **Auto** keeps following the browser. A manual choice stays until you pick **Auto** again.

English, 简体中文, 繁體中文, 繁體中文（香港）, 日本語, 한국어.

## Privacy

The extension sends data nowhere.

It only reads `https://cursor.com`. It does not read your cookies, and it does not store your email, name, or ids. The database stays in the extension’s private storage on this computer. Diagnostics can show a redacted copy of the last API response, and that copy stays on this computer too.

## For developers

From a clone, with Node 20 or newer:

```sh
npm ci
npm run build
```

Load the `dist` folder the same way: `chrome://extensions`, Developer mode, Load unpacked.

```sh
npm test
npm run lint
npm run build:test
npm run test:e2e
```

A tag `v*` that matches the version in `package.json` runs these checks, zips `dist` as `cursor-usage-<version>.zip`, and attaches it to the GitHub release. The release notes are that version’s section in [CHANGELOG.md](CHANGELOG.md).

Details: [docs/design.md](docs/design.md) and [docs/api-notes.md](docs/api-notes.md). Licensed under [MIT](LICENSE).
