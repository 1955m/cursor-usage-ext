// Origin/Referer for this extension's own requests to the cursor.com API.
//
// A page on cursor.com sends `origin: https://cursor.com` and a dashboard
// referer. A service worker would send `origin: chrome-extension://<id>`, which
// the server may refuse. This one dynamic rule rewrites exactly those two
// headers, and only for requests that (a) this extension started and (b) go to
// the API path of the API origin. Nothing else is matched or modified.
import { API_ORIGIN, PAGE_ORIGIN } from '../shared/config.js';

export const RULE_ID = 1;

export function buildRule(extensionId) {
  return {
    id: RULE_ID,
    priority: 1,
    action: {
      type: 'modifyHeaders',
      requestHeaders: [
        { header: 'origin', operation: 'set', value: PAGE_ORIGIN },
        { header: 'referer', operation: 'set', value: `${PAGE_ORIGIN}/dashboard` },
      ],
    },
    condition: {
      urlFilter: `|${API_ORIGIN}/api/`,
      initiatorDomains: [extensionId],
      resourceTypes: ['xmlhttprequest'],
    },
  };
}

export async function installRule() {
  const rule = buildRule(chrome.runtime.id);
  await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: [RULE_ID], addRules: [rule] });
}
