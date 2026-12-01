# Cursor usage

See what Cursor is spending, on this computer only. Nothing is sent anywhere else.

![Popup in English, showing the two model pools, extra usage, and the team pool](docs/images/popup-en.webp)

Every 5 minutes the extension reads the usage for the Cursor account already signed in to this Chrome profile, keeps each reading in a database inside the extension, and shows it in a small popup and a full dashboard.

## Install

1. Install [Node.js](https://nodejs.org) if you do not have it. Use the LTS button.
2. On this page, click **Code**, then **Download ZIP**. Unzip it.
3. Open a terminal in the unzipped folder and run:

```sh
npm ci
npm run build
```

4. In Chrome, open `chrome://extensions`.
5. Turn on **Developer mode** at the top right.
6. Click **Load unpacked** and choose the **dist** folder inside the unzipped folder.
7. Click the puzzle icon and pin **Cursor usage**.

If the popup says Cursor is not signed in, open [cursor.com](https://cursor.com) in this same Chrome profile, sign in, then press **Update now**.

To update later: download again, run the same two commands, then press the reload icon on the extension’s card.

## What you see

- **Cursor models** and **Other models**, each with a percent, a bar, and whether the pool is full.
- **Extra usage**, which starts after a pool reaches 100 percent.
- The **team pool** against the team limit, today’s spend, days left, and a projection.
- A dashboard with trends, models, events, past cycles, plan limits, diagnostics, and a database export.

![Dashboard in English](docs/images/dash-en.webp)

## Language

The first time you open it, the language follows your browser. You can change it from the menu in the popup or the dashboard. **Auto** keeps following the browser. A manual choice stays until you pick **Auto** again.

English, 简体中文, 繁體中文, 繁體中文（香港）, 日本語, 한국어.

![The same popup in Traditional Chinese](docs/images/popup-zh.webp)

## Privacy

The extension sends data nowhere.

It only reads `https://cursor.com`. It does not read your cookies, and it does not store your email, name, or ids. The database stays in the extension’s private storage on this computer. Diagnostics can show a redacted copy of the last API response, and that copy stays on this computer too.

## For developers

```sh
npm test
npm run lint
npm run build:test
npm run test:e2e
```

Details: [docs/design.md](docs/design.md) and [docs/api-notes.md](docs/api-notes.md). Licensed under [MIT](LICENSE).
