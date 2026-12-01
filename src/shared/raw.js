// What Diagnostics may keep of a raw response: structure and numbers, minus
// anything that identifies a person, an account or a conversation, and with
// long arrays cut short. Stored only in the extension's own storage.

const REDACT_KEYS = new Set([
  'email', 'name', 'displayname', 'display_name', 'profilepictureurl', 'profile_picture_url', 'picture', 'invitelink', 'maskedkey',
  'bedrockassumerrolearn', 'auth_id', 'paymentid', 'sub', 'conversationid', 'usageeventid', 'owninguser', 'owningteam',
  'serviceaccountid', 'cloudagentid', 'subscriptionproductid', 'userid', 'dashboarduserid',
]);

export const RAW_MAX_ARRAY = 30;
export const RAW_MAX_CHARS = 120000;

export function redactForRaw(value, depth = 0) {
  if (depth > 12) return '[deep]';
  if (Array.isArray(value)) {
    const head = value.slice(0, RAW_MAX_ARRAY).map((v) => redactForRaw(v, depth + 1));
    if (value.length > RAW_MAX_ARRAY) head.push(`… ${value.length - RAW_MAX_ARRAY} more`);
    return head;
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = REDACT_KEYS.has(k.toLowerCase()) && v !== null && v !== '' ? '[redacted]' : redactForRaw(v, depth + 1);
    }
    return out;
  }
  return value;
}

export function rawText(json) {
  const text = JSON.stringify(redactForRaw(json), null, 2) ?? 'null';
  return text.length > RAW_MAX_CHARS ? `${text.slice(0, RAW_MAX_CHARS)}\n… cut` : text;
}
