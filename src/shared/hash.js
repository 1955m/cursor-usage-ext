// Short one-way hashes (SHA-256, hex). Used for event keys and to group
// events by conversation without keeping the conversation id.
export async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function shortHash(text, length = 16) {
  return (await sha256Hex(text)).slice(0, length);
}
