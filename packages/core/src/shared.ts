/** Headers that describe one transport hop (RFC 9110 §7.6.1), never a message payload. */
export const HOP_BY_HOP_HEADERS: ReadonlySet<string> = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

export const INTERNAL_ERROR_BODY = '{"error":"internal"}';

/** Lowercased tokens listed in a Connection header value. */
export function connectionTokens(value: string | null): Set<string> {
  const tokens = new Set<string>();
  if (value === null) return tokens;
  for (const part of value.split(',')) {
    const token = part.trim().toLowerCase();
    if (token.length > 0) tokens.add(token);
  }
  return tokens;
}

export function isHopByHopHeader(lowerName: string, tokens: ReadonlySet<string>): boolean {
  return HOP_BY_HOP_HEADERS.has(lowerName) || tokens.has(lowerName);
}
