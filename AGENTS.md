# Agent notes

Chrome extension. It reads cursor.com usage in the signed-in browser and stores it locally. It does not send that data anywhere.

## Install

Needs Node 20 or newer.

```sh
npm ci
npm run build
```

Load the `dist` folder in Chrome: `chrome://extensions`, Developer mode, Load unpacked.

## Check

```sh
npm run lint
npm test
```

Do not add a host permission other than `https://cursor.com/*`. Do not commit secrets, account data, or local paths.
