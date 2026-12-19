import { AuthTypes, Gateway, Http, MimeTypes } from "../constants";
import { Err } from "../Err";
import { redactToken, redactTokenShapes } from "../gateway/GatewayToken";
import type { JsonValue } from "../types";
import type { SecretsContext } from "./SecretsContext";
import type { SecretsErrorCode } from "./SecretsTypes";

/**
 * Hosts plain http is allowed to, as for the gateway: the token never crosses a network in the clear.
 * @lastreviewed null
 */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * How long one request may take before it is given up, in milliseconds.
 * @lastreviewed null
 */
const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * The most of a server's error message a {@link Err.SecretsError} quotes.
 * @lastreviewed null
 */
const MAX_SERVER_MESSAGE = 300;

/**
 * Every code the contract defines, for an exact match: anything else is not a code this client knows.
 * @lastreviewed null
 */
const KNOWN_CODES: ReadonlySet<string> = new Set<SecretsErrorCode>([
  "NOT_ENABLED",
  "NOT_FOUND",
  "NOT_SET",
  "FORBIDDEN",
  "SCOPE_MISSING",
  "KEY_MISSING",
  "INVALID",
  "CONFLICT",
  "TOO_LARGE",
]);

/**
 * The token scopes the tenant's secrets surface checks: `secrets:read` for a `GET`, `secrets:write` for anything else.
 * @lastreviewed null
 */
export namespace SecretsScopes {
  export const READ = Gateway.Scopes.SECRETS_READ;
  export const WRITE = Gateway.Scopes.SECRETS_WRITE;
}

/**
 * The project and secret a request is about, carried onto any error it ends in.
 * @lastreviewed null
 */
export interface SecretsSubject {
  project?: string;
  name?: string;
}

/**
 * Options of {@link SecretsClient}.
 * @lastreviewed null
 */
export interface SecretsClientOptions {
  /**
   * How long one request may take, in milliseconds (default 30_000).
   * @lastreviewed null
   */
  timeoutMs?: number;
}

/**
 * Validate a tenant origin the stored token is to be sent to, and reduce it to its origin (a path is dropped: a
 * consumer may hand over a script's or a page's URL). Https, or plain http on loopback only; no credentials in the
 * URL. No message quotes the value: a token pasted into the wrong place would otherwise reach an error.
 * @throws {Err.SecretsConfigError} for anything the token must not be sent to
 * @lastreviewed null
 */
export function parseTenantOrigin(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Err.SecretsConfigError("The tenant URL is not a URL.");
  }
  if (url.username || url.password) {
    throw new Err.SecretsConfigError("The tenant URL carries credentials, which is not allowed.");
  }
  if (url.protocol === "https:") {
    return url.origin;
  }
  if (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname)) {
    return url.origin;
  }
  if (url.protocol === "http:") {
    throw new Err.SecretsConfigError(
      "The tenant URL uses plain http on a host that is not loopback; https is required there."
    );
  }
  throw new Err.SecretsConfigError("The tenant URL's scheme is neither https nor http.");
}

/**
 * The shortest value (or line of one) {@link redactSent} looks for: shorter ones would blank unrelated text, and
 * reveal the value by where they did.
 * @lastreviewed null
 */
const MIN_SCRUBBED = 4;

/**
 * `text` with the value just sent replaced by `[value]`: the whole value, and each line of a multi-line one, when at
 * least {@link MIN_SCRUBBED} characters long. The contract says a server message never holds a value; this does not
 * rely on it (a parser or validator error may echo its input).
 * @lastreviewed null
 */
export function redactSent(text: string, sent: string | undefined): string {
  if (sent === undefined) {
    return text;
  }
  const needles = [sent, ...sent.split(/\r\n|\r|\n/)]
    .filter((needle) => needle.length >= MIN_SCRUBBED)
    .sort((a, b) => b.length - a.length);
  return needles.reduce((out, needle) => out.split(needle).join("[value]"), text);
}

/**
 * The detail of an error about `subject`, its names redacted of token shapes.
 * @lastreviewed null
 */
function detailOf(
  subject: SecretsSubject,
  status: number | null,
  code: SecretsErrorCode | null
): Err.SecretsErrorDetail {
  return {
    status,
    code,
    project: subject.project === undefined ? null : redactTokenShapes(subject.project),
    secretName: subject.name === undefined ? null : redactTokenShapes(subject.name),
  };
}

/**
 * Map a refusal of the tenant's secrets surface to its typed error. The server's own message is quoted only
 * redacted (the token, and every token shape), on one line and cut short; it never carries a value by contract.
 *
 * @param status the HTTP status (non-2xx, not a redirect)
 * @param bodyText the raw body, `""` when there is none
 * @param what what was being attempted (`GET /api/v1/secrets/...`), already redacted
 * @param method the request's method, which decides the scope a `SCOPE_MISSING` names when the body does not
 * @param subject the project and secret asked about
 * @param token the token that was sent, redacted from anything the server said
 * @param sent the secret value the request carried, if any, redacted from anything the server said ({@link redactSent})
 * @lastreviewed null
 */
export function secretsErrorFor(
  status: number,
  bodyText: string,
  what: string,
  method: string,
  subject: SecretsSubject = {},
  token?: string,
  sent?: string
): Err.SecretsError {
  let record: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(bodyText);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      record = parsed as Record<string, unknown>;
    }
  } catch {
    // Not JSON: no code, no message.
  }
  const code =
    typeof record.code === "string" && KNOWN_CODES.has(record.code) ? (record.code as SecretsErrorCode) : null;
  const serverSaid =
    typeof record.error === "string"
      ? redactTokenShapes(redactToken(redactSent(record.error, sent), token))
          .replace(/[\u0000-\u001f\u007f]+/g, " ")
          .trim()
          .slice(0, MAX_SERVER_MESSAGE)
      : "";
  const said = serverSaid ? `: ${serverSaid}` : "";
  const tag = code ? `${status} ${code}` : `${status}`;
  const msg = (happened: string): string => `${what}: ${happened} (${tag})${said}`;
  const detail = detailOf(subject, status, code);

  if (status === 401) {
    return new Err.SecretsAuthError(msg("the tenant did not accept the access token"), "token-invalid", detail);
  }
  switch (code) {
    case "NOT_ENABLED":
      return new Err.SecretsNotEnabledError(msg("tenant secrets are not switched on for this tenant"), detail);
    case "NOT_FOUND":
      return new Err.SecretsNotFoundError(msg("not found, or not visible to this user"), detail);
    case "NOT_SET":
      return new Err.SecretsNotSetError(msg("the secret has no value in this tenant"), detail);
    case "FORBIDDEN":
      return new Err.SecretsForbiddenError(msg("this user's grants on the project do not allow it"), detail);
    case "SCOPE_MISSING": {
      const scope =
        record.scope === SecretsScopes.READ || record.scope === SecretsScopes.WRITE
          ? record.scope
          : method === Http.Methods.GET
            ? SecretsScopes.READ
            : SecretsScopes.WRITE;
      return new Err.SecretsScopeMissingError(msg(`the access token does not hold ${scope}`), scope, detail);
    }
    case "KEY_MISSING":
      return new Err.SecretsKeyMissingError(msg("the tenant key that encrypts this value is not available"), detail);
    case "INVALID":
      return new Err.SecretsInvalidError(msg("the tenant refused the request as invalid"), detail);
    case "CONFLICT":
      return new Err.SecretsConflictError(msg("the change conflicts with the current state"), detail);
    case "TOO_LARGE":
      return new Err.SecretsTooLargeError(msg("the value is over the tenant's size limit"), detail);
    case null:
      break;
  }
  if (status === 403) {
    return new Err.SecretsForbiddenError(msg("the tenant refused the request"), detail);
  }
  if (status === 413) {
    return new Err.SecretsTooLargeError(msg("the request is over the tenant's size limit"), detail);
  }
  if (status >= 500) {
    return new Err.SecretsUnavailableError(msg("the tenant answered with a server error"), detail);
  }
  return new Err.SecretsUnexpectedResponseError(
    msg(
      status === 404
        ? "the tenant answered without a secrets error code; it may not serve tenant secrets"
        : "the tenant answered without a secrets error code this client knows"
    ),
    "unknown-refusal",
    detail
  );
}

/**
 * The URL for `path` on `origin`, refused when it resolves off `origin`. The message quotes nothing.
 * @lastreviewed null
 */
function urlOn(origin: string, path: string): URL {
  if (!path.startsWith("/") || path.startsWith("//")) {
    throw new Err.SecretsConfigError("A secrets request path is not an absolute path; no request is sent.");
  }
  const url = new URL(path, origin);
  if (url.origin !== origin) {
    throw new Err.SecretsConfigError("A secrets request path resolves off the tenant's origin; no request is sent.");
  }
  return url;
}

/**
 * The HTTP client of the tenant's `/api/v1/secrets` surface (the token lane).
 *
 * Every request carries the secrets-only token as `Authorization: Bearer`, read without prompting on each request
 * ({@link SecretsContext.secretsTokenStore}); never the platform token, and never through `SessionManager` or its
 * cookie, whose session carries no scopes. The token is sent only to the origin the caller named, over https or loopback http
 * ({@link parseTenantOrigin}), and a request path that resolves elsewhere is refused unsent. A redirect is never
 * followed (`redirect-refused`): the place it names never sees the token. Requests run one at a time, in call order.
 *
 * Values pass through: nothing is cached, and no request or answer body reaches a log line or an error; the value a
 * request sent is scrubbed from the server's error text ({@link redactSent}). The debug log
 * records method, path (redacted of token shapes) and status only.
 * @lastreviewed null
 */
export class SecretsClient {
  private readonly timeoutMs: number;
  private tail: Promise<void> = Promise.resolve();

  constructor(
    private readonly ctx: SecretsContext,
    options: SecretsClientOptions = {}
  ) {
    const timeout = options.timeoutMs;
    this.timeoutMs = timeout !== undefined && Number.isFinite(timeout) && timeout > 0 ? timeout : DEFAULT_TIMEOUT_MS;
  }

  /**
   * Send one request and return its parsed JSON answer (`undefined` for an empty one, as a 204 is).
   *
   * @param tenant the tenant URL; only its origin is used, checked by {@link parseTenantOrigin}
   * @param method the HTTP method
   * @param path an absolute path on the tenant origin, already encoded
   * @param body a JSON body; may hold a value, so it is never logged or quoted
   * @param subject the project and secret asked about, for the error's detail
   * @param sent the secret value `body` carries, if any, scrubbed from any error text
   * @throws {Err.SecretsError} a subclass naming what went wrong
   * @lastreviewed null
   */
  request(
    tenant: string,
    method: string,
    path: string,
    body?: JsonValue,
    subject: SecretsSubject = {},
    sent?: string
  ): Promise<JsonValue | undefined> {
    // Checked before queuing, so a refused origin fails at once and never waits behind other requests.
    const origin = parseTenantOrigin(tenant);
    const url = urlOn(origin, path);
    return this.sequence(() => this.send(url, method, body, subject, sent));
  }

  // One request at a time, in call order; a failure does not stop the ones after it.
  private sequence<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(work, work);
    this.tail = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  private async send(
    url: URL,
    method: string,
    body: JsonValue | undefined,
    subject: SecretsSubject,
    sent: string | undefined
  ): Promise<JsonValue | undefined> {
    const token = await this.readToken(subject);
    // The path carries caller input (project and secret names), which may be a pasted secret: redacted.
    const what = redactTokenShapes(`${method} ${url.pathname}`, token);
    const headers: Record<string, string> = {
      [Http.Headers.AUTHORIZATION]: `${AuthTypes.BEARER_PREFIX}${token}`,
      [Http.Headers.ACCEPT]: MimeTypes.APPLICATION_JSON,
    };
    // "manual": the redirect arrives as a 3xx this client names, rather than a TypeError. Never followed.
    const init: RequestInit = { method, headers, redirect: "manual" };
    if (body !== undefined) {
      headers[Http.Headers.CONTENT_TYPE] = MimeTypes.APPLICATION_JSON;
      init.body = JSON.stringify(body);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    timer.unref?.();
    init.signal = controller.signal;

    let response: Response;
    let text: string | null;
    try {
      try {
        response = await this.ctx.fetchFn(url, init);
      } catch (error) {
        const why = controller.signal.aborted
          ? `no answer within ${this.timeoutMs} ms`
          : `the request failed (${redactTokenShapes(redactSent(error instanceof Error ? error.message : String(error), sent), token)})`;
        throw new Err.SecretsUnavailableError(
          `${what}: the tenant could not be reached: ${why}.`,
          detailOf(subject, null, null)
        );
      }
      try {
        text = await response.text();
      } catch {
        // The status stands; only the body is missing.
        text = null;
      }
    } finally {
      clearTimeout(timer);
    }

    this.ctx.logger.debug(`secrets ${what} -> ${response.status}`);
    if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
      // Location is not quoted: it is server-supplied and names a place the token was not sent.
      throw new Err.SecretsUnexpectedResponseError(
        `${what}: the tenant answered with a redirect (${response.status}), which was not followed.`,
        "redirect-refused",
        detailOf(subject, response.status, null)
      );
    }
    if (!response.ok) {
      throw secretsErrorFor(response.status, text ?? "", what, method, subject, token, sent);
    }
    if (text === null) {
      throw new Err.SecretsUnavailableError(
        `${what}: the tenant answered ${response.status} but the body did not arrive.`,
        detailOf(subject, response.status, null)
      );
    }
    if (text.length === 0) {
      return undefined;
    }
    try {
      return JSON.parse(text) as JsonValue;
    } catch {
      // The body is not quoted: it may be a value.
      throw new Err.SecretsUnexpectedResponseError(
        `${what}: the tenant answered ${response.status} with a body that is not JSON.`,
        "off-contract",
        detailOf(subject, response.status, null)
      );
    }
  }

  // The secrets-only token, or the typed refusal before anything is sent. Never the platform token in its place.
  private async readToken(subject: SecretsSubject): Promise<string> {
    const token = await this.ctx.secretsTokenStore.token();
    if (token === undefined || token.length === 0) {
      throw new Err.SecretsAuthError(
        "No secrets token is stored; tenant secrets take that token, never the platform token. Nothing was sent.",
        "secrets-token-missing",
        detailOf(subject, null, null)
      );
    }
    return token;
  }
}
