import { Gateway } from "../constants/Gateway";

/**
 * The prefix of {@link Gateway.TOKEN_PREFIXES} `candidate` starts with, or `null`. Case-sensitive: the platform mints
 * lower case, and a token is compared byte for byte.
 * @lastreviewed null
 */
export function gatewayTokenPrefixOf(candidate: string): (typeof Gateway.TOKEN_PREFIXES)[number] | null {
  return Gateway.TOKEN_PREFIXES.find((prefix) => candidate.startsWith(prefix)) ?? null;
}

/**
 * Why a candidate value is not a gateway access token, or `null` when it is one. The reason never
 * quotes the value: a token pasted into the wrong place must not reach a log or an error message.
 *
 * Checked: one of {@link Gateway.TOKEN_PREFIXES} (`b6p_g_`, `b6p_t_`, legacy `b6pt_`; the reserved `b6p_o_` is
 * refused), something after it, and only printable ASCII (`0x21`–`0x7E`).
 * Whitespace and control characters would corrupt the `Authorization` header, and a character
 * outside ASCII (a smart quote or `…` from a paste) makes fetch refuse the header, which would
 * otherwise surface as the gateway being unreachable. Within printable ASCII the alphabet is the
 * gateway's business and is not checked.
 * @lastreviewed null
 */
export function gatewayTokenProblem(candidate: string): string | null {
  if (candidate.length === 0) {
    return "it is empty";
  }
  if (Gateway.RESERVED_TOKEN_PREFIXES.some((prefix) => candidate.startsWith(prefix))) {
    return `it starts with ${Gateway.RESERVED_TOKEN_PREFIXES.join(" or ")}, which is reserved and is not a platform token`;
  }
  const prefix = gatewayTokenPrefixOf(candidate);
  if (prefix === null) {
    return `it does not start with ${Gateway.TOKEN_PREFIXES.join(", ")}`;
  }
  if (candidate.length === prefix.length) {
    return `it has nothing after ${prefix}`;
  }
  if (/[^\x21-\x7e]/.test(candidate)) {
    return "it contains a character that is not printable ASCII (whitespace, a control character or a non-ASCII character)";
  }
  return null;
}

/**
 * What a redacted secret is replaced with: its prefix (lower case) and an ellipsis.
 * @lastreviewed null
 */
function placeholderFor(secret: string): string {
  const lower = secret.toLowerCase();
  const prefix = Gateway.SECRET_PREFIXES.find((p) => lower.startsWith(p));
  // A stored token always has an accepted prefix; anything else keeps the placeholder b6p always used.
  return `${prefix ?? "b6pt_"}…`;
}

/**
 * Replace every occurrence of `token` in `text` with a fixed placeholder. Applied to anything the
 * gateway sends back before it reaches a message, so a server that echoes the token cannot leak it.
 * @lastreviewed null
 */
export function redactToken(text: string, token: string | undefined): string {
  if (!token) {
    return text;
  }
  return text.split(token).join(placeholderFor(token));
}

/**
 * A secret-shaped run: one of {@link Gateway.SECRET_PREFIXES} in any letter case and what follows it up to a path,
 * query or quoting delimiter. The prefixes are spelled out (a `b6p_o_` included) so the four shapes are all caught.
 * @lastreviewed null
 */
const SECRET_SHAPE = new RegExp(
  `(?:${Gateway.SECRET_PREFIXES.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})[^\\s"'<>/\\\\?#&;,]*`,
  "gi"
);

/**
 * {@link redactToken}, then every token-shaped run (any of {@link Gateway.SECRET_PREFIXES}, `b6p_g_`, `b6p_t_`,
 * `b6pt_` and the reserved `b6p_o_`, in any letter case, and what follows it up to a path, query or quoting
 * delimiter) replaced too. For text built from caller input (a request path, a folder) that may hold a pasted
 * secret other than the stored token.
 * @lastreviewed null
 */
export function redactTokenShapes(text: string, token?: string): string {
  return redactToken(text, token).replace(SECRET_SHAPE, (run) => placeholderFor(run));
}

/**
 * Whether `text` holds any of {@link Gateway.SECRET_PREFIXES} in any letter case: a value that may be a pasted
 * secret, refused where an id, alias, page or name belongs and never quoted.
 * @lastreviewed null
 */
export function containsTokenShape(text: string): boolean {
  const lower = text.toLowerCase();
  return Gateway.SECRET_PREFIXES.some((prefix) => lower.includes(prefix));
}
