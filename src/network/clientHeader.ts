import { Http } from "../constants/Http";

/**
 * The program core is running inside, sent to BlueStep on every request in the `b6p-client` header so a request in a
 * server log can be traced to the client and version that made it.
 * @lastreviewed null
 */
export interface B6PClientIdentity {
  /**
   * The consumer's name, such as `b6p-cli` or `b6p-vscode`.
   * @lastreviewed null
   */
  readonly name: string;
  /**
   * The consumer's own version, such as `1.9.0`.
   * @lastreviewed null
   */
  readonly version: string;
}

/**
 * Fetch as core's network layers call it.
 * @lastreviewed null
 */
export type ClientFetch = (url: string | URL, init?: RequestInit) => Promise<Response>;

/**
 * This package's own version, read from its `package.json` (beside `dist/`), or `unknown` when that cannot be read.
 * @lastreviewed null
 */
export const CORE_VERSION: string = readCoreVersion();

function readCoreVersion(): string {
  try {
    // dist/network/clientHeader.js → the package root's package.json. Read at runtime: it is outside `rootDir`.
    const pkg: unknown = require("../../package.json");
    if (pkg !== null && typeof pkg === "object" && "version" in pkg && typeof pkg.version === "string") {
      return pkg.version;
    }
  } catch {
    // A bundler that drops package.json: the header still names core.
  }
  return "unknown";
}

/**
 * Keeps a product token to the characters an HTTP token allows (and a little less), so a consumer's odd name or
 * version can never make a header value fetch refuses, which would fail every request.
 * @lastreviewed null
 */
function productToken(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._+-]/g, "").slice(0, 64);
  return cleaned === "" ? "unknown" : cleaned;
}

/**
 * The `b6p-client` header's value: `<name>/<version> b6p-core/<core version>`, or only the core part when the consumer
 * did not name itself.
 * @param client The consumer, from `B6PProviders.client`.
 * @lastreviewed null
 */
export function clientHeaderValue(client?: B6PClientIdentity): string {
  const core = `b6p-core/${productToken(CORE_VERSION)}`;
  return client === undefined ? core : `${productToken(client.name)}/${productToken(client.version)} ${core}`;
}

/**
 * Wraps `fetchFn` so every request carries the `b6p-client` header. A header of that name the caller already set is
 * kept. The headers keep the shape the caller gave (plain object, `Headers` or pairs), so a consumer's own wrapped
 * fetch that spreads a plain object still sees every header.
 * @param fetchFn The fetch to wrap.
 * @param value The header's value, from {@link clientHeaderValue}.
 * @lastreviewed null
 */
export function withClientHeader(fetchFn: ClientFetch, value: string): ClientFetch {
  const name = Http.Headers.B6P_CLIENT;
  return (url, init) => {
    const headers = init?.headers;
    let next: NonNullable<RequestInit["headers"]>;
    if (headers === undefined) {
      next = { [name]: value };
    } else if (headers instanceof Headers) {
      next = new Headers(headers);
      if (!next.has(name)) {
        next.set(name, value);
      }
    } else if (Array.isArray(headers)) {
      next = headers.some(([k]) => k.toLowerCase() === name) ? headers : [...headers, [name, value]];
    } else {
      next = Object.keys(headers).some((k) => k.toLowerCase() === name) ? headers : { ...headers, [name]: value };
    }
    return fetchFn(url, { ...init, headers: next });
  };
}
