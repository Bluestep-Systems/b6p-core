import { AuthTypes } from "../constants/AuthTypes";
import { Gateway } from "../constants/Gateway";
import { Http } from "../constants/Http";
import { MimeTypes } from "../constants/MimeTypes";
import { Err } from "../Err";
import type { GatewayErrorBody, JsonValue } from "../types";
import type { GatewayContext } from "./GatewayContext";
import { containsTokenShape, gatewayTokenProblem, redactToken, redactTokenShapes } from "./GatewayToken";

/**
 * Hosts allowed to use plain `http:`; everything else must be `https:`, so the bearer token never
 * crosses a network in the clear. Loopback is allowed for local fakes and port-forwards.
 * @lastreviewed null
 */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * Options for one gateway REST request.
 * @lastreviewed null
 */
export interface GatewayRequestOptions {
  /**
   * Query parameters; `undefined` values are left out.
   * @lastreviewed null
   */
  query?: Readonly<Record<string, string | undefined>>;
  /**
   * JSON request body.
   * @lastreviewed null
   */
  body?: JsonValue;
  /**
   * Extra request headers, e.g. `Idempotency-Key`. A name the client sets itself (`Authorization`,
   * `Accept`, `Content-Type`) or a credential header (`Cookie`, `Proxy-Authorization`) is refused
   * with {@link Err.GatewayConfigError} and nothing is sent, as is a name that is not an HTTP token
   * or a value with control characters. No message quotes a value.
   * @lastreviewed null
   */
  headers?: Readonly<Record<string, string>>;
}

/**
 * Header names (lower case) a caller's {@link GatewayRequestOptions.headers} may not set: the ones
 * the client sets itself, and every header that carries a credential.
 * @lastreviewed null
 */
const RESERVED_HEADERS = new Set(["authorization", "proxy-authorization", "cookie", "accept", "content-type"]);

/**
 * An HTTP header name (RFC 9110 token).
 * @lastreviewed null
 */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/**
 * An HTTP header value: visible ASCII, spaces and tabs only.
 * @lastreviewed null
 */
const HEADER_VALUE = /^[\t\x20-\x7e]*$/;

/**
 * Check a caller's extra headers before anything is sent. Messages name the header, never its value.
 * @lastreviewed null
 */
function checkExtraHeaders(headers: Readonly<Record<string, string>>): void {
  for (const [name, value] of Object.entries(headers)) {
    if (!HEADER_NAME.test(name)) {
      throw new Err.GatewayConfigError(
        "A gateway request header name is not a valid HTTP header name; nothing was sent."
      );
    }
    if (RESERVED_HEADERS.has(name.toLowerCase())) {
      throw new Err.GatewayConfigError(
        `A gateway request may not carry a caller-set ${name} header (the client owns it); nothing was sent.`
      );
    }
    if (typeof value !== "string" || !HEADER_VALUE.test(value)) {
      throw new Err.GatewayConfigError(
        `The gateway request header ${name} has a value that is not valid; nothing was sent.`
      );
    }
  }
}

/**
 * The handle a {@link GatewayClient.sequence} unit sends its requests through. Every request it
 * sends presents the one token read by its first {@link token} call.
 * @lastreviewed null
 */
export interface GatewaySequence {
  /**
   * The stored token, read once on first call (a typed {@link Err.GatewayAuthError} when none is
   * usable) and the same value on every later call and request of the unit. A secret: never log
   * it or put it in a message.
   * @lastreviewed null
   */
  token(): Promise<string>;
  /**
   * Send one request as part of the unit. Await each before sending the next: the unit holds the
   * client's queue, so its own requests are not queued behind one another.
   * @lastreviewed null
   */
  request(method: string, path: string, options?: GatewayRequestOptions): Promise<JsonValue | undefined>;
  /**
   * Like {@link request}, but also returns the status and the `ETag` header.
   * @lastreviewed null
   */
  requestDetailed(method: string, path: string, options?: GatewayRequestOptions): Promise<GatewayResponse>;
}

/**
 * One REST answer with what a caller may need besides the body.
 * @lastreviewed null
 */
export interface GatewayResponse {
  /**
   * The HTTP status (a 2xx; anything else is thrown).
   * @lastreviewed null
   */
  status: number;
  /**
   * The parsed JSON body, `undefined` when it was empty.
   * @lastreviewed null
   */
  body: JsonValue | undefined;
  /**
   * The `ETag` response header exactly as sent, `null` when there was none.
   * @lastreviewed null
   */
  etag: string | null;
}

/**
 * Tuning for a {@link GatewayClient}.
 * @lastreviewed null
 */
export interface GatewayClientOptions {
  /**
   * Milliseconds before a request is abandoned as {@link Err.GatewayUnavailableError}.
   * Defaults to `Gateway.REQUEST_TIMEOUT_MS`.
   * @lastreviewed null
   */
  timeoutMs?: number;
}

/**
 * Options for {@link GatewayClient.getText}.
 * @lastreviewed null
 */
export interface GatewayTextOptions {
  /**
   * Send the stored token. `false` sends no `Authorization` header and never reads the token store, so a
   * signed-out read (Docs' pages) works with no token and can never carry one.
   * @lastreviewed null
   */
  auth: boolean;
  /**
   * The one path a redirect may lead to: on the gateway's origin, exactly this path, no query. Any other
   * redirect, and a second one, is refused (`redirect-refused`) and not followed. Left out, every
   * redirect is refused.
   * @lastreviewed null
   */
  redirectTo?: string;
}

/**
 * A text answer from {@link GatewayClient.getText}.
 * @lastreviewed null
 */
export interface GatewayTextResponse {
  /**
   * The HTTP status (a 2xx; anything else is thrown).
   * @lastreviewed null
   */
  status: number;
  /**
   * The body, decoded as UTF-8.
   * @lastreviewed null
   */
  text: string;
  /**
   * The path that answered: the one asked for, or {@link GatewayTextOptions.redirectTo} after its redirect.
   * @lastreviewed null
   */
  path: string;
  /**
   * The `X-Knowledge-Base-Commit` header when it is a hexadecimal commit id, else `null`.
   * @lastreviewed null
   */
  commit: string | null;
}

/**
 * What {@link GatewayClient.mcpProbe} learned: the status `/mcp` answered, and the typed refusal when it was a
 * 401 or 403 (the gateway's token filter), else `null` (the token got past the filter).
 * @lastreviewed null
 */
export interface GatewayMcpProbe {
  status: number;
  refusal: Err.GatewayError | null;
}

/**
 * What pins an operation's requests ({@link GatewayClient.sequenceAs}, {@link GatewayClient.anonymous}): the one
 * gateway origin they all go to (a configured gateway that no longer is this origin is refused with
 * {@link Err.GatewayConfigError}, nothing sent), and the signal that stops them, queued or under way
 * ({@link Err.GatewayAbortedError}).
 * @lastreviewed null
 */
export interface GatewayPin {
  origin: string;
  signal?: AbortSignal;
  /**
   * `true` when the caller named `origin` itself (a device sign-in to a gateway other than the configured one):
   * the configured gateway need not match it. Only anonymous requests may use such a pin; a request carrying a token
   * is refused unsent.
   * @lastreviewed null
   */
  target?: boolean;
}

/**
 * An `error` code as the gateway's contract spells them; anything else in that member is not passed on.
 * @lastreviewed null
 */
const ERROR_CODE = /^[a-z][a-z0-9-]{0,39}$/;

/**
 * An answer to {@link GatewayClient.anonymous}, whatever its status.
 * @lastreviewed null
 */
export interface GatewayAnonymousResponse {
  /**
   * The HTTP status (never a redirect: that is thrown).
   * @lastreviewed null
   */
  status: number;
  /**
   * The parsed JSON body; `undefined` when it was empty, not JSON, or (for a refusal) did not arrive.
   * @lastreviewed null
   */
  body: JsonValue | undefined;
  /**
   * The body's `error` code, when it had one.
   * @lastreviewed null
   */
  code: string | null;
  /**
   * The `Retry-After` header in seconds, when it was a whole number.
   * @lastreviewed null
   */
  retryAfterSeconds: number | null;
  /**
   * What was asked, for messages (`POST /api/v1/device-logins`).
   * @lastreviewed null
   */
  what: string;
}

/**
 * One raw exchange of {@link GatewayClient}'s text requests: the response, its body (`null` when the body
 * failed to arrive), and what was asked, for messages.
 * @lastreviewed null
 */
interface RawExchange {
  response: Response;
  text: string | null;
  url: URL;
  what: string;
  token: string | undefined;
}

/**
 * A commit id as the knowledge-base page routes send it.
 * @lastreviewed null
 */
const COMMIT_ID = /^[0-9a-f]{7,64}$/;

/**
 * Validate a configured gateway URL and reduce it to its origin. Throws
 * {@link Err.GatewayConfigError} for anything the token must not be sent to.
 * @lastreviewed null
 */
export function parseGatewayOrigin(raw: string): string {
  // No message below quotes the value, its host or its path: a token pasted into the wrong setting
  // would otherwise reach every error the client throws.
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Err.GatewayConfigError("The configured gateway URL is not a URL.");
  }
  if (url.username || url.password) {
    throw new Err.GatewayConfigError("The configured gateway URL carries credentials, which is not allowed.");
  }
  if (url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) {
    throw new Err.GatewayConfigError(
      "The configured gateway URL is not a bare origin: it has a path, a query or a fragment."
    );
  }
  if (url.protocol === "https:") {
    return url.origin;
  }
  if (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname)) {
    return url.origin;
  }
  if (url.protocol === "http:") {
    throw new Err.GatewayConfigError(
      "The configured gateway URL uses plain http on a host that is not loopback; https is required there."
    );
  }
  throw new Err.GatewayConfigError("The configured gateway URL's scheme is neither https nor http.");
}

/**
 * Parse a gateway error body. Best-effort: anything that is not a JSON object yields `{}`.
 * @lastreviewed null
 */
function parseErrorBody(text: string): GatewayErrorBody {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {};
  }
  const record = parsed as Record<string, unknown>;
  const body: GatewayErrorBody = {};
  if (typeof record.error === "string") {
    body.error = record.error;
  }
  if (typeof record.message === "string") {
    body.message = record.message;
  }
  if (typeof record.scope === "string") {
    body.scope = record.scope;
  }
  if (typeof record.limit === "number" && Number.isInteger(record.limit) && record.limit > 0) {
    body.limit = record.limit;
  }
  // A reason is a short code; anything else is ignored rather than quoted.
  if (typeof record.reason === "string" && /^[a-z0-9-]{1,64}$/.test(record.reason)) {
    body.reason = record.reason;
  }
  if (
    typeof record.presentingExpiresAt === "string" &&
    record.presentingExpiresAt.length <= 40 &&
    !Number.isNaN(Date.parse(record.presentingExpiresAt))
  ) {
    body.presentingExpiresAt = record.presentingExpiresAt;
  }
  return body;
}

/**
 * Map a gateway error response to its typed error. Exported so the git layer, which sees the
 * status (and a best-effort body) through its own HTTP client, maps failures exactly as REST does.
 *
 * @param status the HTTP status (non-2xx)
 * @param bodyText the raw response body, `""` when there is none
 * @param what what was being attempted, e.g. `GET /api/v1/knowledge-bases`; must not contain the token
 * @param token the token that was sent, redacted from anything the server said
 * @lastreviewed null
 */
export function gatewayErrorFor(status: number, bodyText: string, what: string, token?: string): Err.GatewayError {
  const body = parseErrorBody(bodyText);
  const code = body.error ?? null;
  const said = body.message ? `: ${redactToken(body.message, token)}` : "";
  const tag = code ? `${status} ${code}` : `${status}`;
  const msg = (happened: string): string => `${what}: ${happened} (${tag})${said}`;

  switch (status) {
    case 401: {
      const reason = code === "token-missing" ? "token-missing" : "token-invalid";
      const happened =
        reason === "token-missing"
          ? "the gateway received no access token"
          : "the gateway did not accept the access token";
      return new Err.GatewayAuthError(msg(happened), reason, status);
    }
    case 403:
      if (code === "scope-missing") {
        const scope = body.scope ?? null;
        const lacks = scope ? `the access token lacks the ${scope} scope` : "the access token lacks a required scope";
        return new Err.GatewayScopeError(msg(lacks), scope);
      }
      if (code === "scope-escalation") {
        return new Err.GatewayScopeEscalationError(
          msg("a new token's scopes may not exceed those of the token making the request"),
          body.scope !== undefined && /^[a-z0-9:_-]{1,64}$/.test(body.scope) ? body.scope : null
        );
      }
      return new Err.GatewayNotPermittedError(
        msg("this user is not permitted to do this"),
        code,
        body.reason ?? null,
        body.presentingExpiresAt ?? null,
        body.scope !== undefined && /^[a-z0-9:_-]{1,64}$/.test(body.scope) ? body.scope : null
      );
    case 400:
      if (body.reason === "token-expired") {
        return new Err.GatewayTokenExpiredError(msg("the token has expired, so it cannot be rotated"), code);
      }
      return new Err.GatewayInvalidRequestError(msg("the gateway rejected the request as malformed"), code);
    case 404:
      return new Err.GatewayNotFoundError(msg("not found, or not visible to this user"), code);
    case 409:
      if (code === "alias-taken") {
        return new Err.GatewayAliasTakenError(msg("another of this user's tokens already has that alias"));
      }
      if (code === "token-limit") {
        const limit = body.limit ?? null;
        const full = limit
          ? `this user already has the maximum of ${limit} live tokens`
          : "this user already has the maximum number of live tokens";
        return new Err.GatewayTokenLimitError(msg(full), limit);
      }
      if (code === "live-branch-unprotected") {
        return new Err.GatewayLiveBranchUnprotectedError(
          msg(
            "the gateway refused the push because the knowledge base's live branch is not protected on the forge; nothing was pushed"
          )
        );
      }
      if (code === "repo-exists") {
        return new Err.GatewayRepoExistsError(
          msg("a marketplace repo of that name already exists (with history, archived, or differing in case)")
        );
      }
      if (code === "repo-archived") {
        return new Err.GatewayRepoArchivedError(
          msg("the marketplace repo is archived, so it cannot be pushed to, edited or renamed; unarchive it first")
        );
      }
      if (code === "not-archived") {
        return new Err.GatewayNotArchivedError(msg("the tombstone is not archived, so it is not purged"));
      }
      if (code === "rewrite-in-progress") {
        return new Err.GatewayRewriteInProgressError(msg("another change holds the repo; nothing was changed"));
      }
      if (code === "rollout-not-behind") {
        return new Err.GatewayRolloutNotBehindError(
          msg("the rollout is not BEHIND, so no organization is left behind to apply again")
        );
      }
      // Only the git routes' conflicts (a push that does not build on the head; a bodyless 409 from
      // the git proxy) are about a branch head. Any other 409 code is some other conflict.
      if (code === null || code === "non-fast-forward") {
        return new Err.GatewayConflictError(msg("the update does not build on the current branch head"), code);
      }
      return new Err.GatewayConflictError(msg("the request conflicts with the current state"), code);
    case 412:
      return new Err.GatewayPreconditionFailedError(
        msg("the knowledge base changed after it was read, so nothing was changed"),
        code
      );
    case 428:
      return new Err.GatewayPreconditionRequiredError(
        msg("the change did not say which version it was made against"),
        code
      );
    case 413:
      return new Err.GatewayTooLargeError(msg("the request is larger than the gateway accepts"), code);
    case 422:
      if (code === "consumers-unreadable") {
        return new Err.GatewayConsumersUnreadableError(
          msg("the gateway cannot tell which organizations take this package, so the push is refused")
        );
      }
      return new Err.GatewayUnexpectedResponseError(
        msg("the gateway answered with an unexpected status"),
        status,
        code
      );
    case 503:
      if (code === "registry-unavailable") {
        return new Err.GatewayUnavailableError(
          msg("web-global, which holds the registry, could not answer"),
          status,
          code
        );
      }
      return new Err.GatewayUnavailableError(msg("the gateway or the forge behind it is unavailable"), status, code);
    case 502:
      if (code === "forge-unavailable") {
        return new Err.GatewayForgeUnavailableError(msg("the gateway or the forge behind it is unavailable"));
      }
      return new Err.GatewayUnavailableError(msg("the gateway or the forge behind it is unavailable"), status, code);
    case 504:
      return new Err.GatewayUnavailableError(msg("the gateway or the forge behind it is unavailable"), status, code);
    default:
      return new Err.GatewayUnexpectedResponseError(
        msg("the gateway answered with an unexpected status"),
        status,
        code
      );
  }
}

/**
 * HTTP client for web-global's gateway.
 *
 * Every request carries `Authorization: Bearer <b6pt_ token>`, asked of the injected
 * {@link GatewayContext.gatewayToken} each time. There is no session, no login and no cookie: this
 * is deliberately not {@link SessionManager}, which bootstraps the web origin's cookie session.
 *
 * REST requests made through this client ({@link request} / {@link getJson}) run **one at a time**,
 * in call order, so a burst from a caller cannot fan out into parallel token reads or parallel
 * connections (the same discipline `SessionManager` keeps). {@link sequence} puts a longer task, such
 * as one of the git layer's operations, in the same queue. {@link authHeadersFor} is not queued: a
 * request a caller sends itself with that header is outside it unless wrapped in `sequence`.
 *
 * Redirects are never followed; a 3xx is an {@link Err.GatewayUnexpectedResponseError} with code
 * `redirect-refused`. A request path that resolves off the gateway's origin is refused unsent.
 *
 * The token never appears in a thrown message or a log line: the client never formats it, and
 * anything the server says is passed through {@link redactToken} first.
 * @lastreviewed null
 */
export class GatewayClient {
  private tail: Promise<unknown> = Promise.resolve();
  private readonly timeoutMs: number;

  constructor(
    private readonly ctx: GatewayContext,
    options: GatewayClientOptions = {}
  ) {
    this.timeoutMs = options.timeoutMs ?? Gateway.REQUEST_TIMEOUT_MS;
  }

  /**
   * The validated gateway origin (e.g. `https://gateway.bluestep.net`), with no trailing slash.
   * @lastreviewed null
   */
  async origin(): Promise<string> {
    return parseGatewayOrigin(await this.ctx.gatewayUrl());
  }

  /**
   * The `Authorization` header for a request to `url`, for a caller that sends requests itself
   * (the git layer hands this to its HTTP client). Throws {@link Err.GatewayConfigError} when
   * `url` is not on the gateway's origin, so a server-supplied URL cannot redirect the token, and
   * {@link Err.GatewayAuthError} when no usable token is available.
   * @lastreviewed null
   */
  async authHeadersFor(url: string): Promise<Record<string, string>> {
    const origin = await this.origin();
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      throw new Err.GatewayConfigError("A URL handed to the gateway client is not a URL.");
    }
    if (target.origin !== origin) {
      throw new Err.GatewayConfigError(
        "A URL handed to the gateway client is not on the gateway's origin; no token is sent to it."
      );
    }
    const token = await this.requireToken();
    await this.requireOwnGateway(token, origin);
    return { [Http.Headers.AUTHORIZATION]: `${AuthTypes.BEARER_PREFIX}${token}` };
  }

  /**
   * `GET` a JSON resource.
   * @lastreviewed null
   */
  async getJson(path: string, query?: GatewayRequestOptions["query"]): Promise<JsonValue | undefined> {
    return this.request(Http.Methods.GET, path, { query });
  }

  /**
   * Send one REST request and return its parsed JSON body (`undefined` for an empty body). Queued
   * behind any request already in flight on this client.
   *
   * @param method HTTP method
   * @param path absolute path on the gateway, e.g. `/api/v1/knowledge-bases`
   * @throws {Err.GatewayError} a subclass naming what went wrong
   * @lastreviewed null
   */
  request(method: string, path: string, options: GatewayRequestOptions = {}): Promise<JsonValue | undefined> {
    return this.sequence((seq) => seq.request(method, path, options));
  }

  /**
   * {@link request}, returning the status and `ETag` header with the body. Same queue, same rules (gateway
   * origin only, no redirects, timeout, token redaction).
   * @lastreviewed null
   */
  requestDetailed(method: string, path: string, options: GatewayRequestOptions = {}): Promise<GatewayResponse> {
    return this.sequence((seq) => seq.requestDetailed(method, path, options));
  }

  /**
   * Run `unit` as ONE entry in this client's one-at-a-time queue, behind any request or unit
   * already in flight. Nothing else on this client runs until `unit` settles. The git layer wraps
   * a whole operation (several HTTP requests) in this so git traffic and REST calls never overlap
   * (it ignores `seq`); token rotation runs list + rotate + store in it, so nothing queued can
   * present the just-revoked token.
   *
   * `seq.token()` reads the stored token once, on first use, and every later call and every
   * `seq.request` of the unit presents that same value.
   *
   * Inside `unit`, send REST requests through `seq` only. Calling {@link request} or `sequence` on
   * this client from inside it waits behind the unit itself and never runs.
   * @lastreviewed null
   */
  sequence<T>(unit: (seq: GatewaySequence) => Promise<T>): Promise<T> {
    return this.queue(unit, () => this.requireToken());
  }

  /**
   * {@link sequence}, presenting `token` instead of the stored one (and, with `pin`, only to the pinned origin, and
   * stopped by its signal; see {@link GatewayPin}): for a request that must be made with a token
   * b6p holds but is not (or soon not) the stored one, such as revoking the token a new sign-in replaced, with
   * that token's own `tokens:self`. `token` is checked as the stored one is ({@link gatewayTokenProblem}); every
   * other rule is {@link sequence}'s (gateway origin only, queued, no redirects, never in a message).
   * @lastreviewed null
   */
  sequenceAs<T>(token: string, unit: (seq: GatewaySequence) => Promise<T>, pin?: GatewayPin): Promise<T> {
    return this.queue(unit, async () => checkedToken(token), pin);
  }

  /**
   * One JSON request that carries no token and no cookie, for the gateway's anonymous routes (device sign-in's
   * start and poll, the sign-in options). Queued like every request, gateway origin only, never redirected.
   * Unlike {@link request} it does not throw for a non-2xx answer: the caller reads `status`, `code` and
   * `retryAfterSeconds` and decides. The server's own message is never returned, so nothing it echoes (a code
   * from the body) can reach a message.
   *
   * @throws {Err.GatewayUnavailableError} no answer (network, timeout), or a 2xx whose body broke off
   * @throws {Err.GatewayUnexpectedResponseError} a redirect (`redirect-refused`)
   * @throws {Err.GatewayConfigError} the configured gateway URL or the path is unusable
   * @lastreviewed null
   */
  anonymous(
    method: string,
    path: string,
    body?: JsonValue,
    pin?: Partial<GatewayPin>
  ): Promise<GatewayAnonymousResponse> {
    const fixed =
      pin?.origin === undefined ? undefined : { origin: pin.origin, signal: pin.signal, target: pin.target };
    return this.queue(
      async () => {
        const exchange = await this.sendRaw(
          fixed === undefined ? await this.origin() : await this.pinnedOrigin(fixed),
          method,
          path,
          null,
          MimeTypes.APPLICATION_JSON,
          body === undefined ? undefined : JSON.stringify(body),
          pin?.signal
        );
        const { response, text, what } = exchange;
        this.refuseRedirect(response, what);
        if (text === null && response.ok) {
          throw new Err.GatewayUnavailableError(
            `${what}: the gateway answered ${response.status} but the body did not arrive.`,
            response.status,
            null
          );
        }
        let parsed: JsonValue | undefined;
        try {
          parsed = text === null || text.length === 0 ? undefined : (JSON.parse(text) as JsonValue);
        } catch {
          parsed = undefined;
        }
        // Only a code shaped like the contract's codes; anything else (a server echoing a secret there) is dropped.
        const code =
          typeof parsed === "object" &&
          parsed !== null &&
          !Array.isArray(parsed) &&
          typeof parsed.error === "string" &&
          ERROR_CODE.test(parsed.error) &&
          !containsTokenShape(parsed.error)
            ? parsed.error
            : null;
        const retryAfter = response.headers.get("Retry-After");
        const retryAfterSeconds =
          retryAfter !== null && /^\d{1,6}$/.test(retryAfter.trim()) ? Number(retryAfter) : null;
        return { status: response.status, body: parsed, code, retryAfterSeconds, what };
      },
      async () => {
        throw new Err.GatewayConfigError("An anonymous gateway request may not read the token.");
      },
      pin?.signal === undefined ? undefined : { origin: pin.origin, signal: pin.signal }
    );
  }

  /**
   * `pin.origin`, after checking the configured gateway still is that origin: a setting changed in the middle of
   * an operation is refused, so nothing an operation began on one gateway (a device code, a token) is sent to
   * another.
   * @lastreviewed null
   */
  private async pinnedOrigin(pin: { origin?: string; target?: boolean }): Promise<string> {
    if (pin.origin === undefined) {
      return this.origin();
    }
    if (pin.target === true) {
      return parseGatewayOrigin(pin.origin);
    }
    let now: string | null;
    try {
      now = await this.origin();
    } catch {
      now = null;
    }
    if (now !== pin.origin) {
      throw new Err.GatewayConfigError(
        "The configured gateway changed while an operation on another gateway was under way; nothing was sent."
      );
    }
    return pin.origin;
  }

  private queue<T>(
    unit: (seq: GatewaySequence) => Promise<T>,
    readToken: () => Promise<string>,
    pin?: Partial<GatewayPin>
  ): Promise<T> {
    const run = async (): Promise<T> => {
      if (pin?.signal?.aborted) {
        throw new Err.GatewayAbortedError("The operation was stopped before this request was sent.");
      }
      let read: Promise<string> | undefined;
      let open = true;
      const token = (): Promise<string> => (read ??= readToken());
      const seq: GatewaySequence = {
        token,
        request: async (method, path, options = {}) => {
          if (!open) {
            throw new Err.GatewayConfigError("A gateway request was sent through a sequence that has ended.");
          }
          return (await this.send(method, path, options, token, pin)).body;
        },
        requestDetailed: async (method, path, options = {}) => {
          if (!open) {
            throw new Err.GatewayConfigError("A gateway request was sent through a sequence that has ended.");
          }
          return this.send(method, path, options, token, pin);
        },
      };
      try {
        return await unit(seq);
      } finally {
        open = false;
      }
    };
    const result = this.tail.then(run, run);
    this.tail = result.catch(() => undefined);
    return result;
  }

  /**
   * The `Authorization` header an MCP client sends to the gateway's `/mcp`, from the stored token: what a
   * header helper (Claude Code's `headersHelper`, Codex's `http_headers_helper`) prints. Offline: it reads the
   * token store on every call and caches nothing, so a token replaced by a rotation is the one returned
   * next time, and it never sends a request.
   *
   * @param options.url the URL the MCP client is connecting to, when it says (Claude Code passes it to the
   *   helper as `CLAUDE_CODE_MCP_SERVER_URL`). It must be on the gateway's origin, so a configuration naming
   *   the helper for another server cannot obtain the token for it.
   * @throws {Err.GatewayConfigError} `url` is not a URL or not on the gateway's origin (the message quotes
   *   neither), or the configured gateway URL is unusable
   * @throws {Err.GatewayAuthError} `token-missing` (signed out) or `token-malformed`
   * @lastreviewed null
   */
  async mcpHeaders(options: { url?: string } = {}): Promise<{ Authorization: string }> {
    const origin = await this.origin();
    if (options.url !== undefined) {
      let target: URL;
      try {
        target = new URL(options.url);
      } catch {
        throw new Err.GatewayConfigError("The MCP server URL is not a URL; no token is given for it.");
      }
      if (target.origin !== origin || target.username || target.password) {
        throw new Err.GatewayConfigError(
          "The MCP server URL is not on the gateway's origin; b6p's token is given only for the gateway."
        );
      }
    }
    const token = await this.requireToken();
    await this.requireOwnGateway(token, origin);
    return { Authorization: `${AuthTypes.BEARER_PREFIX}${token}` };
  }

  /**
   * Send one JSON-RPC `ping` to the gateway's `/mcp` with `seq`'s token, inside a {@link sequence} unit the caller
   * holds (it is not queued itself; calling it outside one breaks the queue's promise). The answer says only
   * whether the `mcp` scope filter refused: that filter passes a token that is not live through, so a 2xx does
   * NOT show the token is valid. {@link GatewayService.mcpCheck} establishes that first.
   *
   * @returns the 2xx status, or the typed 401/403 refusal
   * @throws {Err.GatewayError} any other answer, typed by its status (502/503/504 `GatewayUnavailableError`, a
   *   redirect `redirect-refused`, 404, 429 and the rest as {@link gatewayErrorFor} maps them): not established
   * @lastreviewed null
   */
  async mcpProbe(seq: GatewaySequence): Promise<GatewayMcpProbe> {
    const exchange = await this.sendRaw(
      await this.origin(),
      Http.Methods.POST,
      Gateway.Paths.MCP,
      seq.token,
      `${MimeTypes.APPLICATION_JSON}, text/event-stream`,
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })
    );
    const { response, what, token } = exchange;
    this.refuseRedirect(response, what);
    const status = response.status;
    if (status === 401 || status === 403) {
      return { status, refusal: gatewayErrorFor(status, exchange.text ?? "", what, token) };
    }
    if (status < 200 || status >= 300) {
      throw gatewayErrorFor(status, exchange.text ?? "", what, token);
    }
    return { status, refusal: null };
  }

  /**
   * `GET` a text resource, such as a knowledge-base page (`/support/docs/<page>.md`). The same rules as
   * {@link request} (gateway origin only, queued, timeout, the token never in a message), plus:
   * - with `auth: false` no token is read or sent;
   * - the status decides: a 404 (or any refusal) is thrown as what it is even when its body then fails to
   *   arrive; only a 2xx whose body breaks off is {@link Err.GatewayUnavailableError};
   * - a redirect is followed only to {@link GatewayTextOptions.redirectTo}, once, on the same origin; the
   *   token is never sent anywhere else;
   * - an HTML answer is refused (`not-text`): the address reached a web page, not the file.
   *
   * @throws {Err.GatewayError} a subclass naming what went wrong (404 is {@link Err.GatewayNotFoundError})
   * @lastreviewed null
   */
  getText(path: string, options: GatewayTextOptions): Promise<GatewayTextResponse> {
    return this.sequence(async (seq) => {
      const readToken = options.auth ? seq.token : null;
      // One origin for the whole call: the redirect is checked against, and sent to, the origin the first
      // request went to, never a configuration read again in between.
      const origin = await this.origin();
      const first = await this.sendRaw(origin, Http.Methods.GET, path, readToken, TEXT_ACCEPT);
      if (isRedirect(first.response)) {
        const target = options.redirectTo;
        if (target === undefined || !this.redirectsTo(first, target, origin)) {
          this.refuseRedirect(first.response, first.what);
        }
        const second = await this.sendRaw(origin, Http.Methods.GET, target as string, readToken, TEXT_ACCEPT);
        this.refuseRedirect(second.response, second.what);
        return textAnswer(second, target as string);
      }
      return textAnswer(first, path);
    });
  }

  /**
   * Refuse, unsent, to present the stored token to `origin` when a device sign-in on another gateway made it: a
   * token is sent only to the gateway that made it. A sign-in to another gateway stores its token before it makes
   * that gateway the configured one, so in between, and after a manual `gatewayUrl` change, the configured gateway
   * gets nothing. A pasted token (no record) and a token that is not the stored one are not checked here.
   * @throws {Err.GatewayConfigError} the stored token belongs to another gateway
   * @lastreviewed null
   */
  private async requireOwnGateway(token: string, origin: string): Promise<void> {
    // A context built without a sign-in store (a consumer's own, or a spec's) has no sign-in records to honour.
    const signIns = this.ctx.gatewaySignIn as GatewayContext["gatewaySignIn"] | undefined;
    const stored = signIns === undefined ? undefined : await signIns.read();
    if (stored !== undefined && stored.token === token && stored.signIn !== null && stored.signIn.gateway !== origin) {
      throw new Err.GatewayConfigError(
        "The stored token was made by a sign-in on another gateway, so b6p does not send it to the configured one; nothing was sent. Sign in to the configured gateway, or set gatewayUrl back to the one that made it."
      );
    }
  }

  private async requireToken(): Promise<string> {
    return checkedToken(await this.ctx.gatewayToken.token());
  }

  // The URL for `path` on the gateway's origin, refused when it is not an absolute path or resolves off it.
  private async urlFor(path: string): Promise<URL> {
    return urlOn(await this.origin(), path);
  }

  // Whether a redirect answer leads exactly to `target` on `origin` (the first request's), with no query.
  private redirectsTo(exchange: RawExchange, target: string, origin: string): boolean {
    const location = exchange.response.headers.get("Location");
    if (location === null) {
      return false;
    }
    let to: URL;
    let want: URL;
    try {
      to = new URL(location, exchange.url);
      want = urlOn(origin, target);
    } catch {
      return false;
    }
    return (
      to.origin === origin &&
      want.origin === origin &&
      !to.username &&
      !to.password &&
      to.search === "" &&
      samePathname(to.pathname, want.pathname)
    );
  }

  // Throw `redirect-refused` for a redirect answer; anything else passes.
  private refuseRedirect(response: Response, what: string): void {
    if (isRedirect(response)) {
      // Location is not quoted: it is server-supplied and names a place the token was not sent.
      throw new Err.GatewayUnexpectedResponseError(
        `${what}: the gateway answered with a redirect (${response.status}), which was not followed.`,
        response.status,
        "redirect-refused"
      );
    }
  }

  // One request, its status and its body (null when the body failed to arrive after the status did). Never
  // follows a redirect; reads no configuration of any kind; sends the token only when `readToken` is given.
  private async sendRaw(
    origin: string,
    method: string,
    path: string,
    readToken: (() => Promise<string>) | null,
    accept: string,
    body?: string,
    signal?: AbortSignal
  ): Promise<RawExchange> {
    const url = urlOn(origin, path);
    const token = readToken === null ? undefined : await readToken();
    // The path may carry caller input, a pasted secret included: never logged or quoted raw.
    const what = redactTokenShapes(`${method} ${url.pathname}`, token);
    const headers: Record<string, string> = { [Http.Headers.ACCEPT]: accept };
    if (token !== undefined) {
      headers[Http.Headers.AUTHORIZATION] = `${AuthTypes.BEARER_PREFIX}${token}`;
    }
    const init: RequestInit = { method, headers, redirect: "manual" };
    if (body !== undefined) {
      headers[Http.Headers.CONTENT_TYPE] = MimeTypes.APPLICATION_JSON;
      init.body = body;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    timer.unref?.();
    const stop = (): void => controller.abort();
    signal?.addEventListener("abort", stop, { once: true });
    init.signal = controller.signal;
    try {
      let response: Response;
      try {
        if (signal?.aborted) {
          throw new Err.GatewayAbortedError(`${what}: the operation was stopped before this request was sent.`);
        }
        response = await this.ctx.fetchFn(url, init);
      } catch (error) {
        if (signal?.aborted) {
          throw new Err.GatewayAbortedError(`${what}: the operation was stopped while this request was under way.`);
        }
        const why = controller.signal.aborted
          ? `no answer within ${this.timeoutMs} ms`
          : `the request failed (${redactToken(error instanceof Error ? error.message : String(error), token)})`;
        throw new Err.GatewayUnavailableError(`${what}: the gateway could not be reached: ${why}.`, null, null);
      }
      this.ctx.logger.debug(`gateway ${what} -> ${response.status}`);
      let text: string | null;
      try {
        text = await response.text();
      } catch {
        // The status has arrived and stands; only the body is missing.
        text = null;
      }
      // An answer that arrived is returned even when the signal fired meanwhile: it may carry a secret, which the
      // caller must keep.
      return { response, text, url, what, token };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
    }
  }

  private async send(
    method: string,
    path: string,
    options: GatewayRequestOptions,
    readToken: () => Promise<string>,
    pin?: Partial<GatewayPin>
  ): Promise<GatewayResponse> {
    const url = pin?.origin === undefined ? await this.urlFor(path) : urlOn(await this.pinnedOrigin(pin), path);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) {
        url.searchParams.set(key, value);
      }
    }
    if (options.headers) {
      checkExtraHeaders(options.headers);
    }
    if (pin?.target === true) {
      throw new Err.GatewayConfigError(
        "A request carrying a token was asked for on a gateway that is not the configured one; nothing was sent."
      );
    }
    const token = await readToken();
    await this.requireOwnGateway(token, url.origin);
    const what = redactTokenShapes(`${method} ${url.pathname}${url.search}`, token);

    // The caller's headers go first, so the client's own (already refused above) could never be overridden.
    const headers: Record<string, string> = {
      ...options.headers,
      [Http.Headers.AUTHORIZATION]: `${AuthTypes.BEARER_PREFIX}${token}`,
      [Http.Headers.ACCEPT]: MimeTypes.APPLICATION_JSON,
    };
    // "manual", not "error": the redirect then arrives as a 3xx this client can name, rather than
    // a TypeError indistinguishable from the network being down. It is never followed either way.
    const init: RequestInit = { method, headers, redirect: "manual" };
    if (options.body !== undefined) {
      headers[Http.Headers.CONTENT_TYPE] = MimeTypes.APPLICATION_JSON;
      init.body = JSON.stringify(options.body);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    timer.unref?.();
    const signal = pin?.signal;
    const stop = (): void => controller.abort();
    signal?.addEventListener("abort", stop, { once: true });
    init.signal = controller.signal;
    const stopped = (): Err.GatewayAbortedError =>
      new Err.GatewayAbortedError(`${what}: the operation was stopped while this request was under way.`);

    const failure = (error: unknown): string =>
      controller.signal.aborted
        ? `no answer within ${this.timeoutMs} ms`
        : `the request failed (${redactToken(error instanceof Error ? error.message : String(error), token)})`;
    let response: Response;
    // The status decides before the body: a refusal whose body then breaks off is still that refusal.
    let text: string | null;
    let bodyFailure = "";
    try {
      try {
        if (signal?.aborted) {
          throw stopped();
        }
        response = await this.ctx.fetchFn(url, init);
      } catch (error) {
        if (signal?.aborted) {
          throw stopped();
        }
        throw new Err.GatewayUnavailableError(
          `${what}: the gateway could not be reached: ${failure(error)}.`,
          null,
          null
        );
      }
      try {
        text = await response.text();
      } catch (error) {
        text = null;
        bodyFailure = failure(error);
      }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
    }

    this.ctx.logger.debug(`gateway ${what} -> ${response.status}`);
    if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
      // Location is not quoted: it is server-supplied and names a place the token was not sent.
      throw new Err.GatewayUnexpectedResponseError(
        `${what}: the gateway answered with a redirect (${response.status}), which was not followed.`,
        response.status,
        "redirect-refused"
      );
    }
    if (!response.ok) {
      throw gatewayErrorFor(response.status, text ?? "", what, token);
    }
    if (text === null) {
      throw new Err.GatewayUnavailableError(`${what}: the gateway could not be reached: ${bodyFailure}.`, null, null);
    }
    const etag = response.headers.get("ETag");
    if (text.length === 0) {
      return { status: response.status, body: undefined, etag };
    }
    try {
      return { status: response.status, body: JSON.parse(text) as JsonValue, etag };
    } catch {
      throw new Err.GatewayUnexpectedResponseError(
        `${what}: the gateway answered ${response.status} with a body that is not JSON.`,
        response.status,
        null
      );
    }
  }
}

/**
 * `token`, when it is a usable gateway token; else the typed refusal (`token-missing`, `token-malformed`). The
 * reason never quotes the value.
 * @lastreviewed null
 */
function checkedToken(token: string | undefined): string {
  if (token === undefined || token.length === 0) {
    throw new Err.GatewayAuthError("No gateway access token is available.", "token-missing", null);
  }
  const problem = gatewayTokenProblem(token);
  if (problem) {
    throw new Err.GatewayAuthError(`The gateway access token is not usable: ${problem}.`, "token-malformed", null);
  }
  return token;
}

/**
 * What a text request accepts: a knowledge base's page routes answer `text/plain`.
 * @lastreviewed null
 */
const TEXT_ACCEPT = `${MimeTypes.TEXT_PLAIN}, text/markdown`;

/**
 * Whether `response` is a redirect (manual redirect mode hands it over unfollowed).
 * @lastreviewed null
 */
function isRedirect(response: Response): boolean {
  return response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400);
}

/**
 * Two URL paths compared by what they name: each percent-decoded where it can be, so `%20` and a space,
 * or `(` and `%28`, agree.
 * @lastreviewed null
 */
function samePathname(a: string, b: string): boolean {
  const decode = (value: string): string => {
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  };
  return decode(a) === decode(b);
}

/**
 * The {@link GatewayTextResponse} of a non-redirect exchange, or the error it amounts to. The status decides
 * first: a refusal stays what it is even when its body never arrived.
 * @lastreviewed null
 */
function textAnswer(exchange: RawExchange, path: string): GatewayTextResponse {
  const { response, text, what, token } = exchange;
  if (!response.ok) {
    throw gatewayErrorFor(response.status, text ?? "", what, token);
  }
  if (text === null) {
    throw new Err.GatewayUnavailableError(
      `${what}: the gateway answered ${response.status} but the body did not arrive.`,
      response.status,
      null
    );
  }
  const type = (response.headers.get(Http.Headers.CONTENT_TYPE) ?? "").toLowerCase();
  if (type.includes("text/html")) {
    throw new Err.GatewayUnexpectedResponseError(
      `${what}: the gateway answered ${response.status} with a web page, not the file asked for.`,
      response.status,
      "not-text"
    );
  }
  const commit = response.headers.get(Gateway.Headers.KNOWLEDGE_BASE_COMMIT);
  return {
    status: response.status,
    text,
    path,
    commit: commit !== null && COMMIT_ID.test(commit) ? commit : null,
  };
}

/**
 * The URL for `path` on `origin`, refused when `path` is not an absolute path or resolves off `origin`. Neither
 * message quotes the path: it may carry caller or server input.
 * @lastreviewed null
 */
function urlOn(origin: string, path: string): URL {
  if (!path.startsWith("/") || path.startsWith("//")) {
    throw new Err.GatewayConfigError("A gateway request path is not an absolute path.");
  }
  const url = new URL(path, origin);
  // URL parsing reads `\\` as `/` and drops tabs and newlines, so a path like `/\\host/x` resolves to
  // another host. Checked on the built URL, before any header exists, as in authHeadersFor.
  if (url.origin !== origin) {
    throw new Err.GatewayConfigError("A gateway request path resolves off the gateway's origin; no request is sent.");
  }
  return url;
}
