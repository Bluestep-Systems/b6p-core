import { randomBytes } from "node:crypto";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { Gateway } from "../constants/Gateway";
import type {
  GatewayErrorBody,
  GatewayKnowledgeBase,
  GatewayKnowledgeBaseAccess,
  GatewayMarketplaceRepo,
  GatewayMarketplaceTombstone,
  GatewayMarketplaceRepoList,
  GatewayRollout,
  GatewayRolloutCounts,
  GatewayMintedTokenBody,
  GatewayTokenRecord,
  JsonValue,
} from "../types";
import type { GatewaySiteHostVia } from "../gateway/GatewaySiteHosts";

/**
 * The gateway's default lifetime for a minted token with no `expiresAt`.
 * @lastreviewed null
 */
const DEFAULT_TOKEN_LIFETIME_MS = 90 * 24 * 60 * 60 * 1_000;

/**
 * Live (unexpired) tokens one user may hold; a mint past it is `409 token-limit`.
 * @lastreviewed null
 */
const LIVE_TOKEN_LIMIT = 50;

/**
 * How long the gateway remembers a rotation's `Idempotency-Key` for replay.
 * @lastreviewed null
 */
const IDEMPOTENCY_WINDOW_MS = 10 * 60 * 1_000;

/**
 * How far on a refreshable token's rotation may set its new expiry: 365 days, plus the 5 minutes'
 * grace web-global allows for a client clock running ahead (the instant is stored as sent).
 * @lastreviewed null
 */
const MAX_REFRESH_MS = 365 * 24 * 60 * 60 * 1_000 + 5 * 60 * 1_000;

/**
 * A valid `Idempotency-Key`: 16–128 visible ASCII characters.
 * @lastreviewed null
 */
const IDEMPOTENCY_KEY = /^[\x21-\x7e]{16,128}$/;

/**
 * What the gateway answers in place of a rotation's real answer, after acting: a status, or a
 * dropped connection.
 * @lastreviewed null
 */
export type FakeGatewayLostAnswer = { status: 502 | 503 | 504 } | "drop";

/**
 * A remembered rotation, replayed for a retry with the same presenting token and key.
 * @lastreviewed null
 */
interface RotationReplay {
  targetId: string;
  at: number;
  body: GatewayMintedTokenBody;
}

/**
 * Whether `expiresAt` has passed.
 * @lastreviewed null
 */
function isExpired(expiresAt: string | null): boolean {
  return expiresAt !== null && Date.parse(expiresAt) <= Date.now();
}

/**
 * Metadata for a token granted with {@link FakeGateway.grantToken}. Everything is optional.
 * @lastreviewed null
 */
export interface FakeGatewayTokenOptions {
  /**
   * Defaults to `tok_<n>`.
   * @lastreviewed null
   */
  id?: string;
  /**
   * Defaults to `token-<n>`.
   * @lastreviewed null
   */
  alias?: string;
  /**
   * The global user who owns it; the token routes only show a user their own. Defaults to `"user"`.
   * @lastreviewed null
   */
  owner?: string;
  /**
   * ISO 8601; defaults to now. `null` is a token minted before the gateway recorded creation times.
   * @lastreviewed null
   */
  createdAt?: string | null;
  /**
   * ISO 8601 or `null` (never expires); defaults to 90 days after `createdAt`.
   * @lastreviewed null
   */
  expiresAt?: string | null;
  /**
   * Whether a rotation may set a new expiry. Defaults to `false`.
   * @lastreviewed null
   */
  refreshable?: boolean;
}

/**
 * A token the {@link FakeGateway} accepts, secret included, as {@link FakeGateway.issuedTokens}
 * reports it for assertions.
 * @lastreviewed null
 */
export interface FakeGatewayToken {
  secret: string;
  id: string;
  alias: string;
  owner: string;
  scopes: string[];
  createdAt: string | null;
  expiresAt: string | null;
  lastUsedAt: string | null;
  refreshable: boolean;
}

/**
 * One request the {@link FakeGateway} received, as recorded for assertions.
 * @lastreviewed null
 */
export interface FakeGatewayRequest {
  method: string;
  /**
   * Path without the query string.
   * @lastreviewed null
   */
  path: string;
  query: Record<string, string>;
  /**
   * The raw `Authorization` header, if any.
   * @lastreviewed null
   */
  authorization: string | undefined;
  /**
   * The request body (always `""` for a custom {@link FakeGatewayRoute}, whose body is left unread).
   * @lastreviewed null
   */
  body: string;
  /**
   * The raw `Idempotency-Key` header, if any.
   * @lastreviewed null
   */
  idempotencyKey: string | undefined;
  /**
   * The raw `If-Match` header, if any.
   * @lastreviewed null
   */
  ifMatch: string | undefined;
}

/**
 * A canned failure for the next request, served instead of the normal answer.
 * @lastreviewed null
 */
export interface FakeGatewayFailure {
  status: number;
  /**
   * A contract error body (sent as JSON), a raw string, or nothing.
   * @lastreviewed null
   */
  body?: GatewayErrorBody | string;
  /**
   * Extra response headers, such as `Retry-After`.
   * @lastreviewed null
   */
  headers?: Readonly<Record<string, string>>;
  /**
   * Serve this failure to the next request with this HTTP method rather than the very next
   * request, leaving requests of other methods alone. Lets a spec fail a `POST` that a `GET`
   * (the token list) precedes.
   * @lastreviewed null
   */
  method?: string;
}

/**
 * One device sign-in the fake has started (`POST /api/v1/device-logins`), for a spec to steer and inspect.
 * @lastreviewed null
 */
export interface FakeGatewayDeviceLogin {
  /**
   * b6p's secret half; a spec checks it never reaches a log line or an error.
   * @lastreviewed null
   */
  readonly deviceCode: string;
  /**
   * The code shown to the person, `XXXX-XXXX`.
   * @lastreviewed null
   */
  readonly userCode: string;
  /**
   * The start's body as sent (`client`, `clientVersion`, `host`, `platform`).
   * @lastreviewed null
   */
  readonly request: Record<string, unknown>;
  /**
   * `pending` until a spec allows or denies it; `delivered` once a poll collected the token.
   * @lastreviewed null
   */
  state: "pending" | "approved" | "denied" | "delivered" | "expired";
  /**
   * The interval the fake currently asks for, in seconds.
   * @lastreviewed null
   */
  interval: number;
  /**
   * How many polls it has answered.
   * @lastreviewed null
   */
  polls: number;
  /**
   * The approved answer, once allowed (secret included).
   * @lastreviewed null
   */
  answer?: Record<string, unknown>;
}

/**
 * How {@link FakeGateway.approveDeviceLogin} allows a sign-in. Every member is optional; the defaults are the real
 * gateway's grant.
 * @lastreviewed null
 */
export interface FakeGatewayDeviceApproval {
  /**
   * The claiming account; `null` sends `account: null` (an older replica). Default `{ name: "Ada Lovelace", login:
   * "ada@example.test" }`.
   * @lastreviewed null
   */
  account?: { name: string; login: string } | null;
  /**
   * The owner key the token is filed under (tokens:self lists by owner). Default `"user"`.
   * @lastreviewed null
   */
  owner?: string;
  /**
   * The minted token's prefix. Default `b6p_g_`.
   * @lastreviewed null
   */
  prefix?: string;
  /**
   * When it expires. Default 90 days from now.
   * @lastreviewed null
   */
  expiresAt?: string | null;
  /**
   * Change the approved answer before it is served (an off-contract answer, for a spec).
   * @lastreviewed null
   */
  edit?: (answer: Record<string, unknown>) => void;
}

/**
 * The scopes a device sign-in's token gets: the gateway's fixed grant.
 * @lastreviewed null
 */
const DEVICE_LOGIN_SCOPES = ["mcp", "kb:read", "kb:push", "registry:read", "tokens:self"] as const;

/**
 * The letters of a user code (RFC 8628 §6.1: no vowels, no look-alikes).
 * @lastreviewed null
 */
const USER_CODE_LETTERS = "BCDFGHJKLMNPQRSTVWXZ";

/**
 * An extra route, checked before the built-in REST routes. The git layer's specs mount the smart
 * HTTP endpoints here. The token is checked first (Bearer, or Basic with the token as password, as
 * the contract allows on git routes) and, when `scope` is given, that scope too; the handler only
 * sees authorised requests. Its body stream is left unread for the handler.
 * @lastreviewed null
 */
export interface FakeGatewayRoute {
  method: string;
  /**
   * Matched against the start of the request path.
   * @lastreviewed null
   */
  prefix: string;
  scope?: string;
  handler(req: http.IncomingMessage, res: http.ServerResponse): void | Promise<void>;
}

/**
 * An in-process gateway on `127.0.0.1` (an ephemeral port) answering the b6p gateway contract's
 * REST shapes and error codes, for specs in this package and its consumers. It is a real HTTP
 * server rather than an injected fetch so that the same instance can also serve git smart HTTP
 * (via {@link route}) to a git client that brings its own HTTP stack.
 *
 * Built in: `GET /api/v1/knowledge-bases` (scope `kb:read`, `?scope=` and `?tenant=` filters),
 * the global knowledge-base admin routes (`POST /api/v1/knowledge-bases` and `PATCH /api/v1/knowledge-bases/{id}`
 * need `kb:manage`; `GET /api/v1/knowledge-bases/{id}` needs `kb:read`, as the content read does for a private KB),
 * with an `ETag` and a mandatory `If-Match`, `428`/`412`, a strict
 * `access` of `{"kind":"public"|"private"|"true-supers"|"fleet-supers"|"supers"}`, `409 name-taken`; see
 * {@link accessUnsupported}, {@link internalAccessUnsupported} and {@link answersFleetSupers}),
 * `GET /api/v1/registry/repos` (scope `registry:read`) and `POST /api/v1/registry/repos` (scope `registry:push`:
 * `201`, `200` for an adopted empty repo, `409 repo-exists`, `400` for a bad name; see {@link emptyRepos}), the
 * repo lifecycle (`GET`, `PATCH` and `DELETE /api/v1/registry/repos/{name}`, `POST .../archive`, `.../unarchive`
 * and `.../rename`, `GET /api/v1/registry/tombstones`, `DELETE /api/v1/registry/tombstones/{tombstone}`: `404`,
 * `409 repo-archived`, `409 repo-exists`, `409 not-archived`, `403 not-permitted` for a purge without
 * {@link historyManager}; see {@link tombstones}), the package rollout routes (`GET /api/v1/registry/repos/{name}/rollouts`, `.../rollouts/{id}`
 * and `POST .../rollouts/{id}/retry`, scope `registry:push`: `403 not-permitted` unless {@link trueSuper}, `404`,
 * `409 rollout-not-behind`; see {@link rollouts}), the self-service token routes
 * (`GET`/`POST /api/v1/tokens`, `DELETE /api/v1/tokens/{id}`, `POST /api/v1/tokens/{id}/rotate`,
 * scope `tokens:self`, with `scope-escalation` and `alias-taken`; refreshable tokens, as web-global
 * proposed them under CU-1k5g91btqvr: `PATCH /api/v1/tokens/{id}` `{refreshable}`, and a rotation's
 * `expiresAt`; see {@link refreshableServed}), device sign-in (`POST /api/v1/device-logins` and `.../poll`, no token,
 * steered with {@link approveDeviceLogin}, {@link denyDeviceLogin}, {@link expireDeviceLogin}, {@link slowDownPolls};
 * 404 when {@link deviceLoginEnabled} is off), `GET /api/v1/auth/options`, the proposed git credential host check
 * (`GET /api/v1/git-credential/hosts/{host}`, scope `mcp`; see {@link siteHosts}), and `404 not-found` for anything
 * else.
 * A rotation honours `Idempotency-Key`: a retry with the same presenting token and key within 10
 * minutes gets the first attempt's answer and rotates nothing (see {@link loseNextRotateAnswer}).
 * Tokens are granted explicitly with their scopes; a request without one is `401 token-missing`,
 * an unknown or expired one `401 token-invalid`, a missing scope `403 scope-missing` with `scope`.
 * @lastreviewed null
 */
export class FakeGateway {
  /**
   * When `true`, a mint or rotate of a token with any scope but `mcp` is refused `403 not-permitted`
   * with reason `restricted-mints-disabled` (the gateway's rollout switch).
   * @lastreviewed null
   */
  restrictedMintsDisabled = false;

  /**
   * When `true`, a mint or rotate of a token holding `kb:rewrite` is refused `403 not-permitted` with
   * reason `rewrite-not-permitted` and `scope: "kb:rewrite"` (this account may not rewrite knowledge bases).
   * @lastreviewed null
   */
  rewriteNotPermitted = false;

  /**
   * When `true`, simulates the gateway before web-global #81's fix: a rotation retry that presents
   * the token the first attempt rotated away is `401 token-invalid` instead of a replay. When
   * `false` (the contract), the replay is served even though the presenting token is now revoked.
   * @lastreviewed null
   */
  selfRotationRetryRefused = false;

  /**
   * When `false`, simulates a gateway whose web-global predates refreshable tokens (contract 6.24.0): the
   * list and the mint/rotate answers leave `refreshable` out, and `PATCH /api/v1/tokens/{id}`, a mint asking
   * for `refreshable: true` and a rotation with an `expiresAt` are `503 registry-unavailable`, nothing changed.
   * @lastreviewed null
   */
  refreshableServed = true;

  /**
   * When `true`, simulates a gateway that predates public knowledge bases: a create or change that names
   * `access` is `400 invalid-request`, and no answer carries `access`.
   * @lastreviewed null
   */
  accessUnsupported = false;

  /**
   * When `true`, simulates a gateway that knows `public` and `private` but predates web-global contract 6.26.0's
   * internal kinds: a create or change setting `true-supers`, `fleet-supers` or `supers` is `400 invalid-request`,
   * as such a gateway answers today. (A gateway that knows them on a web-global that does not answers
   * `503 registry-unavailable` instead.)
   * @lastreviewed null
   */
  internalAccessUnsupported = false;

  /**
   * When `true` (the default, as every gateway answers until web-global writes the new spelling), a knowledge base
   * whose access is `true-supers` is answered as `{"kind":"fleet-supers"}` by the listing and the admin routes.
   * When `false`, it is answered as `{"kind":"true-supers"}`. A create or change accepts either spelling, as
   * web-shared 6.51.0 does.
   * @lastreviewed null
   */
  answersFleetSupers = true;

  /**
   * When `false`, device sign-in is switched off (`gateway.device-login.enabled`): its routes answer 404 and the
   * sign-in options say `deviceLogin: false`. Default `true`.
   * @lastreviewed null
   */
  deviceLoginEnabled = true;

  /**
   * The interval, in seconds, a started sign-in asks b6p to poll at. Default 5, as the gateway.
   * @lastreviewed null
   */
  deviceLoginInterval = 5;

  /**
   * Every device sign-in started, in order.
   * @lastreviewed null
   */
  readonly deviceLogins: FakeGatewayDeviceLogin[] = [];

  /**
   * Milliseconds each poll waits before it is answered (to stop a sign-in while a poll is under way).
   * @lastreviewed null
   */
  deviceLoginDelayMs = 0;

  /**
   * When positive, that many of the next polls of a pending sign-in answer `slow-down` (+5 s each).
   * @lastreviewed null
   */
  slowDownPolls = 0;

  /**
   * How many rotations actually happened (a replay does not count).
   * @lastreviewed null
   */
  rotations = 0;

  /**
   * Every request received, in arrival order.
   * @lastreviewed null
   */
  readonly requests: FakeGatewayRequest[] = [];
  /**
   * Knowledge bases the list route returns (to every token with `kb:read`).
   * @lastreviewed null
   */
  knowledgeBases: GatewayKnowledgeBase[] = [];
  /**
   * Marketplace repos the registry route returns.
   * @lastreviewed null
   */
  repos: GatewayMarketplaceRepo[] = [];
  /**
   * Repos made through `POST /api/v1/registry/repos`, by name. They are empty, so the listing does not show
   * them; a second create of one of these names is adopted (`200`). A name in {@link repos} answers
   * `409 repo-exists`.
   * @lastreviewed null
   */
  readonly emptyRepos = new Map<string, GatewayMarketplaceRepo>();
  /**
   * The tombstones a `DELETE /api/v1/registry/repos/{name}` left, by tombstone name (`_deleted-<id>-<name>`). A spec
   * can set one's `archived` to `false` to see `409 not-archived` on a purge.
   * @lastreviewed null
   */
  readonly tombstones = new Map<string, GatewayMarketplaceTombstone>();
  /**
   * The package rollouts the rollout routes answer, newest push first (the order the gateway answers in; a spec keeps
   * it). `GET /api/v1/registry/repos/{name}/rollouts[/{id}]` and `POST .../{id}/retry` need `registry:push`; a
   * spec edits a rollout in place to simulate the gateway driving it (`stage`, `consumers`, `counts`).
   * @lastreviewed null
   */
  rollouts: GatewayRollout[] = [];
  /**
   * Whether the caller of the rollout routes is a true-super. When `false` they answer `403 not-permitted`.
   * Defaults to `true`.
   * @lastreviewed null
   */
  trueSuper = true;
  /**
   * Whether the caller of `DELETE /api/v1/registry/tombstones/{tombstone}` holds the history-manager grant. When
   * `false` the purge answers `403 not-permitted`, worded as the gateway words it. Defaults to `true`.
   * @lastreviewed null
   */
  historyManager = true;
  /**
   * The sites the caller can sign in to, by host, for `GET /api/v1/git-credential/hosts/{host}` (scope `mcp`; b6p-core's
   * proposed contract, CU-1k5g91bw241): a host here answers `200 {"host","via"}`, any other `404 not-found`.
   * @lastreviewed null
   */
  readonly siteHosts = new Map<string, GatewaySiteHostVia>();
  /**
   * Milliseconds each built-in route waits before answering (to observe concurrency).
   * @lastreviewed null
   */
  delayMs = 0;
  /**
   * The most requests that were ever being handled at once.
   * @lastreviewed null
   */
  maxInFlight = 0;

  /**
   * Every secret this fake has ever accepted, granted or minted, revoked ones included, in issue
   * order. For leak checks: a spec can assert none of them reached a log line or an error.
   * @lastreviewed null
   */
  readonly issuedSecrets: string[] = [];

  private inFlight = 0;
  private repoSerial = 41;
  private readonly repoIds = new Map<string, number>();
  private readonly kbVersions = new Map<string, number>();
  private kbSerial = 0;
  private readonly tokens = new Map<string, FakeGatewayToken>();
  private tokenSerial = 0;
  private readonly failures: FakeGatewayFailure[] = [];
  private readonly routes: FakeGatewayRoute[] = [];
  private readonly replays = new Map<string, RotationReplay>();
  private readonly lostAnswers: FakeGatewayLostAnswer[] = [];

  private constructor(
    private readonly server: http.Server,
    /**
     * The gateway origin, e.g. `http://127.0.0.1:41234`, to use as `gatewayUrl`.
     * @lastreviewed null
     */
    readonly url: string
  ) {}

  /**
   * Start a fake gateway on `127.0.0.1` and an ephemeral port.
   * @lastreviewed null
   */
  static async start(): Promise<FakeGateway> {
    let fake: FakeGateway | undefined;
    const server = http.createServer((req, res) => {
      if (!fake) {
        res.writeHead(503).end();
        return;
      }
      fake.handle(req, res).catch(() => {
        if (!res.headersSent) {
          res.writeHead(500);
        }
        res.end();
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const { port } = server.address() as AddressInfo;
    fake = new FakeGateway(server, `http://127.0.0.1:${port}`);
    return fake;
  }

  /**
   * Accept `token` with these scopes (replacing any earlier grant).
   * @lastreviewed null
   */
  grantToken(token: string, scopes: readonly string[], options: FakeGatewayTokenOptions = {}): void {
    const n = ++this.tokenSerial;
    const createdAt = options.createdAt === undefined ? new Date().toISOString() : options.createdAt;
    const expiresAt =
      options.expiresAt === undefined
        ? new Date(Date.parse(createdAt ?? new Date().toISOString()) + DEFAULT_TOKEN_LIFETIME_MS).toISOString()
        : options.expiresAt;
    this.issuedSecrets.push(token);
    this.tokens.set(token, {
      secret: token,
      id: options.id ?? `tok_${n}`,
      alias: options.alias ?? `token-${n}`,
      owner: options.owner ?? "user",
      scopes: [...new Set(scopes)],
      createdAt,
      expiresAt,
      lastUsedAt: null,
      refreshable: options.refreshable ?? false,
    });
  }

  /**
   * Every token this fake currently accepts, secrets included (granted or minted through the
   * token routes).
   * @lastreviewed null
   */
  issuedTokens(): FakeGatewayToken[] {
    return [...this.tokens.values()].map((t) => ({ ...t, scopes: [...t.scopes] }));
  }

  /**
   * Stop accepting `token`; it then answers `401 token-invalid`.
   * @lastreviewed null
   */
  revokeToken(token: string): void {
    this.tokens.delete(token);
  }

  /**
   * Serve `failure` for the next request, before any auth check. Queued failures are served in order.
   * @lastreviewed null
   */
  failNext(failure: FakeGatewayFailure): void {
    this.failures.push(failure);
  }

  /**
   * Act on the next rotation (or replay of one) as usual, then answer `lost` instead of its result:
   * the lost `503` (or dropped connection) after which a client cannot tell whether it rotated.
   * Defaults to `{ status: 503 }`. Queued losses are used in order.
   * @lastreviewed null
   */
  loseNextRotateAnswer(lost: FakeGatewayLostAnswer = { status: 503 }): void {
    this.lostAnswers.push(lost);
  }

  /**
   * Allow the latest pending device sign-in, as the browser's Allow does: mint its token (the gateway's grant: the
   * five b6p scopes, 90 days, refreshable, named `b6p on <host> <yyyy-MM-dd HH:mm>`) and hold it for the next poll.
   * @throws {Error} no sign-in is pending
   * @lastreviewed null
   */
  approveDeviceLogin(options: FakeGatewayDeviceApproval = {}): FakeGatewayToken {
    const login = this.pendingDeviceLogin();
    const n = ++this.tokenSerial;
    const secret = `${options.prefix ?? "b6p_g_"}${randomBytes(24).toString("hex")}`;
    const started = new Date();
    const stamp = started.toISOString().slice(0, 16).replace("T", " ");
    const host = typeof login.request.host === "string" ? login.request.host : "computer";
    const record: FakeGatewayToken = {
      secret,
      id: `tok_${n}`,
      alias: `b6p on ${host} ${stamp}`,
      owner: options.owner ?? "user",
      scopes: [...DEVICE_LOGIN_SCOPES],
      createdAt: started.toISOString(),
      expiresAt:
        options.expiresAt === undefined
          ? new Date(started.getTime() + DEFAULT_TOKEN_LIFETIME_MS).toISOString()
          : options.expiresAt,
      lastUsedAt: null,
      refreshable: true,
    };
    this.issuedSecrets.push(secret);
    this.tokens.set(secret, record);
    const answer: Record<string, unknown> = {
      status: "approved",
      token: secret,
      tokenId: record.id,
      alias: record.alias,
      scopes: [...record.scopes],
      expiresAt: record.expiresAt,
      refreshable: true,
      account: options.account === undefined ? { name: "Ada Lovelace", login: "ada@example.test" } : options.account,
    };
    options.edit?.(answer);
    login.answer = answer;
    login.state = "approved";
    return { ...record, scopes: [...record.scopes] };
  }

  /**
   * Deny the latest pending device sign-in, as the browser's Deny does.
   * @lastreviewed null
   */
  denyDeviceLogin(): void {
    this.pendingDeviceLogin().state = "denied";
  }

  /**
   * Expire the latest pending device sign-in (its ten minutes are up).
   * @lastreviewed null
   */
  expireDeviceLogin(): void {
    this.pendingDeviceLogin().state = "expired";
  }

  private pendingDeviceLogin(): FakeGatewayDeviceLogin {
    const login = [...this.deviceLogins].reverse().find((l) => l.state === "pending");
    if (!login) {
      throw new Error("No device sign-in is pending.");
    }
    return login;
  }

  /**
   * Mount an extra route; see {@link FakeGatewayRoute}.
   * @lastreviewed null
   */
  route(route: FakeGatewayRoute): void {
    this.routes.push(route);
  }

  /**
   * The git URL the real gateway would give `org`/`repo`, on this fake's origin.
   * @lastreviewed null
   */
  gitUrl(org: string, repo: string): string {
    return `${this.url}${Gateway.Paths.GIT}/${org}/${repo}.git`;
  }

  /**
   * Stop the server and drop its open connections.
   * @lastreviewed null
   */
  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    this.inFlight++;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    try {
      const url = new URL(req.url ?? "/", this.url);
      const method = req.method ?? "GET";
      const custom = this.routes.find((r) => r.method === method && url.pathname.startsWith(r.prefix));
      const body = custom ? "" : await readBody(req);
      this.requests.push({
        method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        authorization: req.headers.authorization,
        body,
        idempotencyKey: headerOf(req, "idempotency-key"),
        ifMatch: headerOf(req, "if-match"),
      });

      const at = this.failures.findIndex((f) => f.method === undefined || f.method === req.method);
      const failure = at < 0 ? undefined : this.failures.splice(at, 1)[0];
      if (failure) {
        sendFailure(res, failure);
        return;
      }

      if (await this.handleDeviceLogin(method, url.pathname, body, res)) {
        return;
      }

      if (custom) {
        if (this.authorize(req, res, custom.scope)) {
          await custom.handler(req, res);
        }
        return;
      }

      if (this.delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, this.delayMs));
      }

      if (method === "GET" && url.pathname === Gateway.Paths.KNOWLEDGE_BASES) {
        if (!this.authorize(req, res, Gateway.Scopes.KB_READ)) {
          return;
        }
        const scope = url.searchParams.get("scope");
        const tenant = url.searchParams.get("tenant");
        const list = {
          knowledgeBases: this.knowledgeBases
            .filter((kb) => (!scope || kb.scope === scope) && (!tenant || kb.tenant === tenant))
            .map((kb) => (kb.access === undefined ? kb : { ...kb, access: this.wireAccess(kb.access) })),
        };
        sendJson(res, 200, list);
        return;
      }
      if (url.pathname === Gateway.Paths.KNOWLEDGE_BASES ? method === "POST" : this.adminIdOf(url.pathname) !== null) {
        if (this.authorize(req, res, method === "GET" ? Gateway.Scopes.KB_READ : Gateway.Scopes.KB_MANAGE)) {
          this.handleKbAdmin(method, url.pathname, body, req, res);
        }
        return;
      }
      const rolloutRoute = this.rolloutRoute(method, url.pathname);
      if (rolloutRoute) {
        if (this.authorize(req, res, Gateway.Scopes.REGISTRY_PUSH)) {
          this.handleRollout(rolloutRoute, res);
        }
        return;
      }
      const lifecycle = this.lifecycleRoute(method, url.pathname);
      if (lifecycle) {
        const read = method === "GET" && lifecycle.name !== undefined && lifecycle.action === undefined;
        if (this.authorize(req, res, read ? Gateway.Scopes.REGISTRY_READ : Gateway.Scopes.REGISTRY_PUSH)) {
          this.handleLifecycle(method, lifecycle, body, res);
        }
        return;
      }
      if (method === "GET" && url.pathname === Gateway.Paths.REGISTRY_REPOS) {
        if (!this.authorize(req, res, Gateway.Scopes.REGISTRY_READ)) {
          return;
        }
        const list: GatewayMarketplaceRepoList = { repos: this.repos };
        sendJson(res, 200, list);
        return;
      }
      if (method === "POST" && url.pathname === Gateway.Paths.REGISTRY_REPOS) {
        if (this.authorize(req, res, Gateway.Scopes.REGISTRY_PUSH)) {
          this.handleRepoCreate(body, res);
        }
        return;
      }
      if (method === "GET" && url.pathname.startsWith(`${Gateway.Paths.GIT_CREDENTIAL_HOSTS}/`)) {
        if (this.authorize(req, res, Gateway.Scopes.MCP)) {
          const host = decodeURIComponent(url.pathname.slice(Gateway.Paths.GIT_CREDENTIAL_HOSTS.length + 1));
          const via = this.siteHosts.get(host);
          if (via === undefined) {
            sendJson(res, 404, { error: "not-found", message: "Not one of your sites." });
          } else {
            sendJson(res, 200, { host, via });
          }
        }
        return;
      }
      if (url.pathname === Gateway.Paths.TOKENS || url.pathname.startsWith(`${Gateway.Paths.TOKENS}/`)) {
        if (this.replayRotation(method, url.pathname, req, res)) {
          return;
        }
        if (this.authorize(req, res, Gateway.Scopes.TOKENS_SELF)) {
          this.handleTokens(method, url.pathname, body, req, res);
        }
        return;
      }
      if (!this.authorize(req, res)) {
        return;
      }
      sendJson(res, 404, { error: "not-found", message: "Not found." });
    } finally {
      this.inFlight--;
    }
  }

  /**
   * The anonymous device sign-in routes and the sign-in options, answered as web-global's gateway does (its route
   * contract). They read no token. Returns `false`, having sent nothing, for any other request.
   * @lastreviewed null
   */
  private async handleDeviceLogin(
    method: string,
    pathname: string,
    body: string,
    res: http.ServerResponse
  ): Promise<boolean> {
    if (method === "GET" && pathname === Gateway.Paths.AUTH_OPTIONS) {
      sendJson(res, 200, {
        password: false,
        factors: [],
        sso: [{ id: "microsoft" }],
        deviceLogin: this.deviceLoginEnabled,
      });
      return true;
    }
    if (pathname !== Gateway.Paths.DEVICE_LOGINS && pathname !== Gateway.Paths.DEVICE_LOGIN_POLL) {
      return false;
    }
    if (!this.deviceLoginEnabled) {
      res.writeHead(404).end();
      return true;
    }
    if (method !== "POST") {
      sendJson(res, 404, { error: "not-found", message: "Not found." });
      return true;
    }
    const request = parseObject(body);
    if (pathname === Gateway.Paths.DEVICE_LOGINS) {
      const host = request?.host;
      if (
        request === null ||
        typeof request.client !== "string" ||
        request.client.length === 0 ||
        typeof host !== "string" ||
        host.trim().length === 0 ||
        [...host.trim()].length > 40
      ) {
        sendJson(res, 400, { error: "invalid-request", message: "Expected client and host." });
        return true;
      }
      const letters = Array.from(randomBytes(8), (b) => USER_CODE_LETTERS[b % USER_CODE_LETTERS.length]).join("");
      const login: FakeGatewayDeviceLogin = {
        deviceCode: randomBytes(32).toString("base64url"),
        userCode: `${letters.slice(0, 4)}-${letters.slice(4)}`,
        request,
        state: "pending",
        interval: this.deviceLoginInterval,
        polls: 0,
      };
      this.deviceLogins.push(login);
      sendJson(res, 201, {
        deviceCode: login.deviceCode,
        userCode: login.userCode,
        verificationUri: `${this.url}/device`,
        expiresIn: 600,
        interval: login.interval,
      });
      return true;
    }
    if (request === null || typeof request.deviceCode !== "string") {
      sendJson(res, 400, { error: "invalid-request", message: "Expected a JSON object: deviceCode (a string)" });
      return true;
    }
    if (this.deviceLoginDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.deviceLoginDelayMs));
    }
    const login = this.deviceLogins.find((l) => l.deviceCode === request.deviceCode);
    if (login) {
      login.polls++;
    }
    if (!login || login.state === "expired" || login.state === "delivered") {
      sendJson(res, 410, { error: "login-expired", message: "This code has expired or was used." });
    } else if (login.state === "denied") {
      sendJson(res, 403, { error: "login-denied", message: "The sign-in was denied in the browser" });
    } else if (login.state === "approved") {
      login.state = "delivered";
      sendJson(res, 200, login.answer ?? {});
    } else if (this.slowDownPolls > 0) {
      this.slowDownPolls--;
      login.interval += 5;
      sendJson(res, 200, { status: "slow-down", interval: login.interval });
    } else {
      sendJson(res, 200, { status: "pending", interval: login.interval });
    }
    return true;
  }

  /**
   * `POST /api/v1/registry/repos` for a request already authorised with `registry:push`: the contract's
   * `201`/`200`/`409 repo-exists`/`400`, with the request's metadata echoed. Name checks are the contract's.
   * @lastreviewed null
   */
  private handleRepoCreate(body: string, res: http.ServerResponse): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      parsed = null;
    }
    const record = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed : null;
    const name = record === null ? undefined : (record as { name?: unknown }).name;
    if (
      typeof name !== "string" ||
      !/^[a-z0-9]([a-z0-9._-]{0,98}[a-z0-9])?$/.test(name) ||
      name.includes("..") ||
      /\.(git|wiki|rss|atom)$/i.test(name)
    ) {
      sendJson(res, 400, { error: "invalid-request", message: "The request is not a valid repo create." });
      return;
    }
    if (this.repos.some((r) => r.name === name)) {
      sendJson(res, 409, { error: "repo-exists", message: "A repo of that name already exists." });
      return;
    }
    const { description, website, topics } = record as { description?: unknown; website?: unknown; topics?: unknown };
    const repo: GatewayMarketplaceRepo = {
      name,
      description: typeof description === "string" ? description : "",
      defaultBranch: "main",
      tags: [],
      gitUrl: this.gitUrl("marketplace", name),
      website: typeof website === "string" ? website : "",
      topics: Array.isArray(topics) ? topics.filter((t): t is string => typeof t === "string") : [],
      archived: false,
    };
    const adopted = this.emptyRepos.has(name);
    this.emptyRepos.set(name, repo);
    sendJson(res, adopted ? 200 : 201, repo);
  }

  /**
   * The repo lifecycle route a request is, or `undefined`. A repo name that could never be a marketplace repo name
   * is still a lifecycle route (it answers `404` after the token check), as on the gateway.
   * @lastreviewed null
   */
  private lifecycleRoute(method: string, pathname: string): LifecycleRoute | undefined {
    const tombstones = Gateway.Paths.REGISTRY_TOMBSTONES;
    if (pathname === tombstones && method === "GET") {
      return { tombstones: true };
    }
    if (pathname.startsWith(`${tombstones}/`) && method === "DELETE") {
      return { tombstone: safeDecode(pathname.slice(tombstones.length + 1)) };
    }
    const repos = `${Gateway.Paths.REGISTRY_REPOS}/`;
    if (!pathname.startsWith(repos)) {
      return undefined;
    }
    const [name, action, ...more] = pathname.slice(repos.length).split("/");
    if (more.length > 0 || name === "") {
      return undefined;
    }
    const decoded = safeDecode(name);
    if (action === undefined) {
      return method === "GET" || method === "PATCH" || method === "DELETE" ? { name: decoded } : undefined;
    }
    if (method === "POST" && (action === "archive" || action === "unarchive" || action === "rename")) {
      return { name: decoded, action };
    }
    return undefined;
  }

  /**
   * The rollout route a request is, or `undefined`: `GET .../repos/{name}/rollouts`, `GET .../rollouts/{id}` or
   * `POST .../rollouts/{id}/retry`.
   * @lastreviewed null
   */
  private rolloutRoute(method: string, pathname: string): { name: string; id?: string; retry: boolean } | undefined {
    const prefix = `${Gateway.Paths.REGISTRY_REPOS}/`;
    if (!pathname.startsWith(prefix)) {
      return undefined;
    }
    const [name, word, id, action, ...more] = pathname.slice(prefix.length).split("/");
    if (word !== "rollouts" || more.length > 0) {
      return undefined;
    }
    const decoded = safeDecode(name);
    if (id === undefined) {
      return method === "GET" ? { name: decoded, retry: false } : undefined;
    }
    if (action === undefined) {
      return method === "GET" ? { name: decoded, id, retry: false } : undefined;
    }
    return action === "retry" && method === "POST" ? { name: decoded, id, retry: true } : undefined;
  }

  private handleRollout(route: { name: string; id?: string; retry: boolean }, res: http.ServerResponse): void {
    const fail = (status: number, error: string, message: string): void => sendJson(res, status, { error, message });
    if (!this.trueSuper) {
      fail(403, "not-permitted", "Marketplace rollouts are read by a super user");
      return;
    }
    if (reservedOrInvalid(route.name)) {
      fail(404, "not-found", "No such rollout");
      return;
    }
    const ofRepo = this.rollouts.filter((r) => r.repo === route.name);
    if (route.id === undefined) {
      sendJson(res, 200, { rollouts: ofRepo.map(rolloutOnTheWire) });
      return;
    }
    const found = ofRepo.find((r) => r.id === route.id);
    if (!found) {
      fail(404, "not-found", "No such rollout");
      return;
    }
    if (!route.retry) {
      sendJson(res, 200, rolloutOnTheWire(found));
      return;
    }
    if (found.stage !== "BEHIND") {
      fail(
        409,
        "rollout-not-behind",
        `This rollout is ${found.stage}, not BEHIND: there is no organization left behind to apply again`
      );
      return;
    }
    found.stage = "APPLYING";
    found.code = null;
    found.reason = null;
    found.retriedBy = { classid: 1, seqnum: 2, at: new Date().toISOString() };
    for (const consumer of found.consumers) {
      if (consumer.status === "BEHIND") {
        consumer.status = "WAITING";
        consumer.code = null;
        consumer.reason = null;
        consumer.attempts = 0;
      }
    }
    const counts = { total: found.consumers.length } as GatewayRolloutCounts;
    for (const key of Object.keys(found.counts) as (keyof GatewayRolloutCounts)[]) {
      counts[key] = key === "total" ? found.consumers.length : found.consumers.filter((c) => c.status === key).length;
    }
    found.counts = counts;
    sendJson(res, 202, rolloutOnTheWire(found));
  }

  private find(name: string): GatewayMarketplaceRepo | undefined {
    return this.repos.find((r) => r.name === name) ?? this.emptyRepos.get(name);
  }

  private idOf(name: string): number {
    let id = this.repoIds.get(name);
    if (id === undefined) {
      id = ++this.repoSerial;
      this.repoIds.set(name, id);
    }
    return id;
  }

  private handleLifecycle(method: string, route: LifecycleRoute, body: string, res: http.ServerResponse): void {
    const fail = (status: number, error: string, message: string): void => sendJson(res, status, { error, message });
    if (route.tombstones) {
      sendJson(res, 200, {
        tombstones: [...this.tombstones.values()].sort((a, b) => (a.tombstone < b.tombstone ? -1 : 1)),
      });
      return;
    }
    if (route.tombstone !== undefined) {
      const found = this.tombstones.get(route.tombstone);
      if (!found) {
        fail(404, "not-found", "Not found.");
      } else if (!this.historyManager) {
        fail(
          403,
          "not-permitted",
          "Purging a deleted marketplace repo needs a super user holding the history-manager grant"
        );
      } else if (!found.archived) {
        fail(409, "not-archived", "This tombstone is not archived, so it is not purged; archive it first");
      } else {
        this.tombstones.delete(route.tombstone);
        res.writeHead(204).end();
      }
      return;
    }
    const name = route.name ?? "";
    const repo = reservedOrInvalid(name) ? undefined : this.find(name);
    if (!repo) {
      fail(404, "not-found", "Not found.");
      return;
    }
    const archivedRefusal = (): void =>
      fail(
        409,
        "repo-archived",
        "This repository is archived: it can be fetched, but not pushed to, edited or renamed; unarchive it first"
      );
    if (method === "GET") {
      sendJson(res, 200, repo);
    } else if (method === "PATCH") {
      const record = parseObject(body);
      const members = record === null ? [] : Object.keys(record);
      if (
        record === null ||
        members.length === 0 ||
        members.some((m) => !["description", "website", "topics"].includes(m))
      ) {
        fail(
          400,
          "invalid-request",
          record !== null && members.length === 0 ? "Nothing to change" : "The request is not a valid edit."
        );
      } else if (repo.archived) {
        archivedRefusal();
      } else {
        const { description, website, topics } = record as {
          description?: unknown;
          website?: unknown;
          topics?: unknown;
        };
        if (typeof description === "string") {
          repo.description = description;
        }
        if (typeof website === "string") {
          repo.website = website;
        }
        if (Array.isArray(topics)) {
          repo.topics = topics.filter((t): t is string => typeof t === "string");
        }
        sendJson(res, 200, repo);
      }
    } else if (method === "DELETE") {
      const id = this.idOf(name);
      let tombstone = `_deleted-${id}-${name}`.slice(0, 100);
      while (/\.(git|wiki|rss|atom)$/.test(tombstone)) {
        tombstone = tombstone.slice(0, -1);
      }
      this.repos = this.repos.filter((r) => r !== repo);
      this.emptyRepos.delete(name);
      this.tombstones.set(tombstone, {
        tombstone,
        deletedName: tombstone.slice(`_deleted-${id}-`.length),
        id,
        archived: true,
      });
      sendJson(res, 200, { name, tombstone });
    } else if (route.action === "rename") {
      const record = parseObject(body);
      const newName = record === null ? undefined : record.name;
      if (
        record === null ||
        Object.keys(record).length !== 1 ||
        typeof newName !== "string" ||
        reservedOrInvalid(newName) ||
        newName === name
      ) {
        fail(400, "invalid-request", "The request is not a valid rename.");
      } else if (repo.archived) {
        archivedRefusal();
      } else if (
        [...this.repos, ...this.emptyRepos.values()].some((r) => r.name.toLowerCase() === newName.toLowerCase())
      ) {
        fail(409, "repo-exists", "A repo already holds that name.");
      } else {
        const wasEmpty = this.emptyRepos.get(name) === repo;
        if (wasEmpty) {
          this.emptyRepos.delete(name);
          this.emptyRepos.set(newName, repo);
        }
        this.repoIds.set(newName, this.idOf(name));
        this.repoIds.delete(name);
        repo.name = newName;
        repo.gitUrl = this.gitUrl("marketplace", newName);
        sendJson(res, 200, repo);
      }
    } else {
      repo.archived = route.action === "archive";
      sendJson(res, 200, repo);
    }
  }

  private adminIdOf(path: string): string | null {
    const prefix = `${Gateway.Paths.KNOWLEDGE_BASES}/`;
    if (!path.startsWith(prefix)) {
      return null;
    }
    const rest = path.slice(prefix.length);
    return rest.length > 0 && !rest.includes("/") ? decodeURIComponent(rest) : null;
  }

  /**
   * `access` as this gateway answers it: exactly `{kind: "true-supers"}` spelled `fleet-supers` while
   * {@link answersFleetSupers} holds, anything else as stored (a test may store a raw value the gateway would never
   * send).
   * @lastreviewed null
   */
  private wireAccess(access: GatewayKnowledgeBaseAccess): JsonValue {
    // A raw stored value may be null or not an object at all.
    const stored: unknown = access;
    const exact =
      typeof stored === "object" &&
      stored !== null &&
      Object.keys(stored).length === 1 &&
      (stored as { kind?: unknown }).kind === "true-supers";
    return exact && this.answersFleetSupers ? { kind: "fleet-supers" } : access;
  }

  /**
   * The global knowledge-base admin routes, for a request already authorised for its scope (`kb:read` for `GET`, `kb:manage` otherwise). The knowledge
   * bases are the entries of {@link knowledgeBases}; a version starts at 1 and every change bumps it.
   * @lastreviewed null
   */
  private handleKbAdmin(
    method: string,
    path: string,
    body: string,
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): void {
    const invalid = (message: string): void => sendJson(res, 400, { error: "invalid-request", message });
    const detail = (kb: GatewayKnowledgeBase): Record<string, unknown> => ({
      id: kb.id,
      ref: kb.ref,
      scope: "global",
      name: kb.name,
      title: kb.title,
      liveBranch: kb.liveBranch,
      gitUrl: kb.gitUrl,
      ...(this.accessUnsupported || kb.access === undefined ? {} : { access: this.wireAccess(kb.access) }),
    });
    const send = (status: number, kb: GatewayKnowledgeBase): void => {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (kb.id !== null) {
        headers.ETag = `"${this.kbVersions.get(kb.id) ?? 1}"`;
      }
      res.writeHead(status, headers);
      res.end(JSON.stringify(detail(kb)));
    };
    let parsed: unknown;
    try {
      parsed = body.length === 0 ? {} : JSON.parse(body);
    } catch {
      invalid("The body is not JSON.");
      return;
    }
    const fields = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed : undefined;
    const record = (fields ?? {}) as Record<string, unknown>;
    // access is strict: exactly {"kind":"public"|"private"|"true-supers"|"fleet-supers"|"supers"} (the two
    // spellings of one kind, as web-shared 6.51.0 reads them), and refused outright by an older gateway (the
    // internal kinds by one before contract 6.26.0).
    const checkAccess = (): GatewayKnowledgeBaseAccess | undefined | null => {
      if (record.access === undefined) {
        return undefined;
      }
      const access = record.access as Record<string, unknown> | null;
      if (
        this.accessUnsupported ||
        typeof access !== "object" ||
        access === null ||
        Object.keys(access).length !== 1 ||
        (access.kind !== "public" &&
          access.kind !== "private" &&
          ((access.kind !== "true-supers" && access.kind !== "fleet-supers" && access.kind !== "supers") ||
            this.internalAccessUnsupported))
      ) {
        invalid(
          this.internalAccessUnsupported
            ? 'access must be {"kind":"public"} or {"kind":"private"}.'
            : 'access must be {"kind":"public"}, {"kind":"private"}, {"kind":"fleet-supers"} or {"kind":"supers"}.'
        );
        return null;
      }
      return { kind: access.kind === "fleet-supers" ? "true-supers" : access.kind };
    };
    const text = (field: string): string | undefined | null => {
      const value = record[field];
      if (value === undefined) {
        return undefined;
      }
      if (typeof value !== "string" || value.trim().length === 0) {
        invalid(`${field} must be non-empty text.`);
        return null;
      }
      return value;
    };

    if (fields === undefined) {
      invalid("The body must be a JSON object.");
      return;
    }
    if (method === "POST" && path === Gateway.Paths.KNOWLEDGE_BASES) {
      const name = text("name");
      const title = text("title");
      const liveBranch = text("liveBranch");
      const access = checkAccess();
      if (name === null || title === null || liveBranch === null || access === null) {
        return;
      }
      if (name === undefined) {
        invalid("name is required.");
        return;
      }
      if (this.knowledgeBases.some((kb) => kb.scope === "global" && kb.name.toLowerCase() === name.toLowerCase())) {
        sendJson(res, 409, { error: "name-taken", message: "A knowledge base has that name." });
        return;
      }
      const id = `00000000-0000-4000-8000-${String(++this.kbSerial).padStart(12, "0")}`;
      const kb: GatewayKnowledgeBase = {
        id,
        status: "ok",
        ref: `global/${name}`,
        scope: "global",
        tenant: null,
        name,
        title: title ?? name,
        liveBranch: liveBranch ?? "main",
        canPush: true,
        gitUrl: `${this.url}/git/global/${name}.git`,
        access: access ?? { kind: "private" },
      };
      this.knowledgeBases.push(kb);
      this.kbVersions.set(id, 1);
      send(201, kb);
      return;
    }
    const id = this.adminIdOf(path);
    const kb = this.knowledgeBases.find((candidate) => candidate.scope === "global" && candidate.id === id);
    if (kb === undefined) {
      sendJson(res, 404, { error: "not-found", message: "Not found." });
      return;
    }
    if (method === "GET") {
      send(200, kb);
      return;
    }
    if (method === "PATCH") {
      const ifMatch = headerOf(req, "if-match");
      if (ifMatch === undefined) {
        sendJson(res, 428, { error: "precondition-required", message: "This change needs an If-Match header." });
        return;
      }
      if (
        kb.id !== null &&
        ifMatch.replace(/^W\//, "").replace(/^"|"$/g, "") !== String(this.kbVersions.get(kb.id) ?? 1)
      ) {
        sendJson(res, 412, { error: "precondition-failed", message: "The knowledge base changed since it was read." });
        return;
      }
      const title = text("title");
      const liveBranch = text("liveBranch");
      const access = checkAccess();
      if (title === null || liveBranch === null || access === null) {
        return;
      }
      if (Object.keys(record).some((key) => key !== "title" && key !== "liveBranch" && key !== "access")) {
        invalid("An unknown field was sent.");
        return;
      }
      if (title !== undefined) {
        kb.title = title;
      }
      if (liveBranch !== undefined) {
        kb.liveBranch = liveBranch;
      }
      if (access !== undefined) {
        kb.access = access;
      }
      if (kb.id !== null) {
        this.kbVersions.set(kb.id, (this.kbVersions.get(kb.id) ?? 1) + 1);
      }
      send(200, kb);
      return;
    }
    sendJson(res, 404, { error: "not-found", message: "Not found." });
  }

  /**
   * The contract's §Tokens routes, for a request already authorised with `tokens:self`.
   * @lastreviewed null
   */
  private handleTokens(
    method: string,
    path: string,
    body: string,
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): void {
    const caller = this.tokens.get(tokenFrom(req.headers.authorization) ?? "");
    if (!caller) {
      sendJson(res, 401, { error: "token-invalid", message: "The access token is not valid." });
      return;
    }
    const own = [...this.tokens.values()].filter((t) => t.owner === caller.owner);
    const notFound = (): void => sendJson(res, 404, { error: "not-found", message: "Not found." });

    if (path === Gateway.Paths.TOKENS) {
      if (method === "GET") {
        // A gateway that predates refreshable tokens leaves the field out.
        const list: { tokens: (Omit<GatewayTokenRecord, "refreshable"> & { refreshable?: boolean })[] } = {
          tokens: own.map((t) => ({
            id: t.id,
            alias: t.alias,
            scopes: [...t.scopes],
            createdAt: t.createdAt,
            expiresAt: t.expiresAt,
            lastUsedAt: t.lastUsedAt,
            current: t === caller,
            ...(this.refreshableServed ? { refreshable: t.refreshable } : {}),
          })),
        };
        sendJson(res, 200, list);
        return;
      }
      if (method === "POST") {
        let parsed: unknown;
        try {
          parsed = JSON.parse(body);
        } catch {
          parsed = undefined;
        }
        const request = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
        const { alias, scopes } = request;
        if (
          typeof alias !== "string" ||
          alias.length === 0 ||
          !Array.isArray(scopes) ||
          !scopes.every((s): s is string => typeof s === "string")
        ) {
          sendJson(res, 400, { error: "invalid-request", message: "alias and scopes are required." });
          return;
        }
        if (scopes.some((s) => !caller.scopes.includes(s))) {
          sendJson(res, 403, {
            error: "scope-escalation",
            message: "The new token's scopes exceed the presenting token's.",
          });
          return;
        }
        if (own.some((t) => t.alias === alias)) {
          sendJson(res, 409, { error: "alias-taken", message: `The alias ${alias} is taken.` });
          return;
        }
        const createdAt = new Date().toISOString();
        let expiresAt: string | null;
        if (!("expiresAt" in request) || request.expiresAt === undefined) {
          // No expiry asked for: the sooner of 90 days and the presenting token's expiry.
          const full = Date.now() + DEFAULT_TOKEN_LIFETIME_MS;
          expiresAt = new Date(
            caller.expiresAt === null ? full : Math.min(full, Date.parse(caller.expiresAt))
          ).toISOString();
        } else if (request.expiresAt === null) {
          expiresAt = null;
        } else if (typeof request.expiresAt === "string") {
          expiresAt = request.expiresAt;
        } else {
          sendJson(res, 400, { error: "invalid-request", message: "expiresAt is not a date." });
          return;
        }
        if (caller.expiresAt !== null && (expiresAt === null || Date.parse(expiresAt) > Date.parse(caller.expiresAt))) {
          sendJson(res, 403, {
            error: "not-permitted",
            reason: "expiry-exceeds-presenting",
            presentingExpiresAt: caller.expiresAt,
            message: "A new token may not outlive the token that makes the request.",
          });
          return;
        }
        if (this.rewriteNotPermitted && scopes.includes("kb:rewrite")) {
          sendJson(res, 403, {
            error: "not-permitted",
            reason: "rewrite-not-permitted",
            scope: "kb:rewrite",
            message: "This account may not hold kb:rewrite.",
          });
          return;
        }
        if (this.restrictedMintsDisabled && scopes.some((s) => s !== "mcp")) {
          sendJson(res, 403, {
            error: "not-permitted",
            reason: "restricted-mints-disabled",
            message: "Minting tokens beyond mcp is not enabled yet.",
          });
          return;
        }
        if (own.filter((t) => !isExpired(t.expiresAt)).length >= LIVE_TOKEN_LIMIT) {
          sendJson(res, 409, {
            error: "token-limit",
            message: `A user may hold at most ${LIVE_TOKEN_LIMIT} live tokens.`,
            limit: LIVE_TOKEN_LIMIT,
          });
          return;
        }
        if (request.refreshable === true && !this.refreshableServed) {
          sendJson(res, 503, { error: "registry-unavailable", message: "web-global predates refreshable tokens." });
          return;
        }
        const refreshable = request.refreshable === true;
        sendJson(res, 201, this.mint(caller.owner, alias, scopes, createdAt, expiresAt, refreshable));
        return;
      }
      notFound();
      return;
    }

    const rest = path.slice(Gateway.Paths.TOKENS.length + 1).split("/");
    const target = own.find((t) => t.id === decodeURIComponent(rest[0]));
    if (!target) {
      notFound();
      return;
    }
    if (rest.length === 1 && method === "DELETE") {
      this.tokens.delete(target.secret);
      res.writeHead(204).end();
      return;
    }
    if (rest.length === 1 && method === "PATCH" && !this.refreshableServed) {
      sendJson(res, 503, { error: "registry-unavailable", message: "web-global predates refreshable tokens." });
      return;
    }
    if (rest.length === 1 && method === "PATCH") {
      const request = parseObject(body) ?? {};
      if (typeof request.refreshable !== "boolean") {
        sendJson(res, 400, { error: "invalid-request", message: "refreshable must be true or false." });
        return;
      }
      const lacking = target.scopes.find((s) => !caller.scopes.includes(s));
      if (request.refreshable && lacking !== undefined) {
        sendJson(res, 403, {
          error: "scope-escalation",
          scope: lacking,
          message: "The presenting token does not cover the target's scopes.",
        });
        return;
      }
      target.refreshable = request.refreshable;
      sendJson(res, 200, { id: target.id, refreshable: target.refreshable });
      return;
    }
    if (rest.length === 2 && rest[1] === "rotate" && method === "POST") {
      const key = headerOf(req, "idempotency-key");
      if (key !== undefined && !IDEMPOTENCY_KEY.test(key)) {
        sendJson(res, 400, { error: "invalid-request", message: "The Idempotency-Key is malformed." });
        return;
      }
      const remembered = key === undefined ? undefined : this.freshReplay(caller.secret, key);
      if (remembered && remembered.targetId !== target.id) {
        sendJson(res, 400, { error: "invalid-request", message: "The Idempotency-Key was used for another token." });
        return;
      }
      if (remembered) {
        this.answerRotation(res, remembered.body);
        return;
      }
      if (isExpired(target.expiresAt)) {
        sendJson(res, 400, {
          error: "invalid-request",
          reason: "token-expired",
          message: "An expired token cannot be rotated.",
        });
        return;
      }
      const request = parseObject(body) ?? {};
      let newExpiry: string | null = target.expiresAt;
      if (request.expiresAt !== undefined && !this.refreshableServed) {
        sendJson(res, 503, { error: "registry-unavailable", message: "web-global predates refreshable tokens." });
        return;
      }
      if (request.expiresAt !== undefined) {
        if (typeof request.expiresAt !== "string" || Number.isNaN(Date.parse(request.expiresAt))) {
          sendJson(res, 400, { error: "invalid-request", message: "expiresAt is not a date." });
          return;
        }
        if (!target.refreshable) {
          sendJson(res, 403, {
            error: "not-permitted",
            reason: "not-refreshable",
            message: "Only a refreshable token's rotation may set a new expiry.",
          });
          return;
        }
        const at = Date.parse(request.expiresAt);
        if (at <= Date.now()) {
          sendJson(res, 400, { error: "invalid-request", message: "A refreshed expiry must be in the future." });
          return;
        }
        if (at > Date.now() + MAX_REFRESH_MS) {
          sendJson(res, 403, {
            error: "not-permitted",
            reason: "expiry-too-far",
            message: "A refreshed expiry may be at most 365 days on.",
          });
          return;
        }
        newExpiry = new Date(at).toISOString();
      }
      if (this.rewriteNotPermitted && target.scopes.includes("kb:rewrite")) {
        sendJson(res, 403, {
          error: "not-permitted",
          reason: "rewrite-not-permitted",
          scope: "kb:rewrite",
          message: "This account may not hold kb:rewrite.",
        });
        return;
      }
      if (this.restrictedMintsDisabled && target.scopes.some((s) => s !== "mcp")) {
        sendJson(res, 403, {
          error: "not-permitted",
          reason: "restricted-mints-disabled",
          message: "Minting tokens beyond mcp is not enabled yet.",
        });
        return;
      }
      // The replacement keeps the target's absolute end date, unless a refreshable token's rotation set one.
      this.tokens.delete(target.secret);
      this.rotations++;
      const minted = this.mint(
        target.owner,
        target.alias,
        target.scopes,
        new Date().toISOString(),
        newExpiry,
        target.refreshable
      );
      if (key !== undefined) {
        this.replays.set(replayKey(caller.secret, key), { targetId: target.id, at: Date.now(), body: minted });
      }
      this.answerRotation(res, minted);
      return;
    }
    notFound();
  }

  /**
   * Serve a remembered rotation to a retry before the usual auth check, so a retry presenting the
   * token that rotation revoked still gets its answer (unless {@link selfRotationRetryRefused}).
   * Returns `false`, having sent nothing, when the request is not such a retry.
   * @lastreviewed null
   */
  private replayRotation(method: string, path: string, req: http.IncomingMessage, res: http.ServerResponse): boolean {
    const rest = path.slice(Gateway.Paths.TOKENS.length + 1).split("/");
    const presenter = tokenFrom(req.headers.authorization);
    const key = headerOf(req, "idempotency-key");
    if (method !== "POST" || rest.length !== 2 || rest[1] !== "rotate" || !presenter || key === undefined) {
      return false;
    }
    const remembered = this.freshReplay(presenter, key);
    if (!remembered || remembered.targetId !== decodeURIComponent(rest[0])) {
      return false;
    }
    if (!this.tokens.has(presenter) && this.selfRotationRetryRefused) {
      return false;
    }
    this.answerRotation(res, remembered.body);
    return true;
  }

  private freshReplay(presenter: string, key: string): RotationReplay | undefined {
    const remembered = this.replays.get(replayKey(presenter, key));
    return remembered && Date.now() - remembered.at < IDEMPOTENCY_WINDOW_MS ? remembered : undefined;
  }

  /**
   * Send a rotation's answer, or the next {@link loseNextRotateAnswer} loss in its place.
   * @lastreviewed null
   */
  private answerRotation(res: http.ServerResponse, body: GatewayMintedTokenBody): void {
    const lost = this.lostAnswers.shift();
    if (lost === "drop") {
      res.socket?.destroy();
    } else if (lost) {
      sendJson(res, lost.status, { error: "unavailable", message: "The answer was lost on the way back." });
    } else {
      sendJson(res, 201, body);
    }
  }

  private mint(
    owner: string,
    alias: string,
    scopes: readonly string[],
    createdAt: string | null,
    expiresAt: string | null,
    refreshable: boolean
  ): GatewayMintedTokenBody {
    const n = ++this.tokenSerial;
    const secret = `${Gateway.TOKEN_PREFIX}fake_${n}_${randomBytes(12).toString("hex")}`;
    const record: FakeGatewayToken = {
      secret,
      id: `tok_${n}`,
      alias,
      owner,
      scopes: [...new Set(scopes)],
      createdAt,
      expiresAt,
      lastUsedAt: null,
      refreshable,
    };
    this.issuedSecrets.push(secret);
    this.tokens.set(secret, record);
    return {
      id: record.id,
      token: secret,
      alias,
      scopes: [...record.scopes],
      expiresAt,
      ...(this.refreshableServed ? { refreshable } : {}),
    };
  }

  /**
   * Check the token (and scope); answer the contract's error and return `false` when it fails.
   * @lastreviewed null
   */
  private authorize(req: http.IncomingMessage, res: http.ServerResponse, scope?: string): boolean {
    const token = tokenFrom(req.headers.authorization);
    if (!token) {
      sendJson(res, 401, { error: "token-missing", message: "No access token was sent." });
      return false;
    }
    const granted = this.tokens.get(token);
    if (!granted || (granted.expiresAt !== null && Date.parse(granted.expiresAt) <= Date.now())) {
      sendJson(res, 401, { error: "token-invalid", message: "The access token is not valid." });
      return false;
    }
    if (scope && !granted.scopes.includes(scope)) {
      sendJson(res, 403, { error: "scope-missing", message: `The token lacks ${scope}.`, scope });
      return false;
    }
    granted.lastUsedAt = new Date().toISOString();
    return true;
  }
}

function tokenFrom(header: string | undefined): string | undefined {
  if (!header) {
    return undefined;
  }
  if (header.startsWith("Bearer ")) {
    return header.slice("Bearer ".length) || undefined;
  }
  if (header.startsWith("Basic ")) {
    const decoded = Buffer.from(header.slice("Basic ".length), "base64").toString("utf8");
    const colon = decoded.indexOf(":");
    return colon >= 0 ? decoded.slice(colon + 1) || undefined : undefined;
  }
  return undefined;
}

function headerOf(req: http.IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  return Array.isArray(value) ? value.join(", ") : value;
}

function replayKey(presenter: string, key: string): string {
  return `${presenter}\n${key}`;
}

/**
 * What a lifecycle request addresses: a repo (`name`, with an `action` for the `POST` routes), the tombstone list,
 * or one tombstone.
 * @lastreviewed null
 */
interface LifecycleRoute {
  name?: string;
  action?: "archive" | "unarchive" | "rename";
  tombstones?: true;
  tombstone?: string;
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function parseObject(body: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(body);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * A name no marketplace repo can have: the name rule, no `..`, or one the forge reserves.
 * @lastreviewed null
 */
function reservedOrInvalid(name: string): boolean {
  return (
    !/^[a-z0-9]([a-z0-9._-]{0,98}[a-z0-9])?$/.test(name) || name.includes("..") || /\.(git|wiki|rss|atom)$/i.test(name)
  );
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/**
 * A rollout as the gateway sends it: the public `pusher` union becomes `pusherKind` plus `pusher` (a person's
 * `{ classid, seqnum }`, or null for a rollout the gateway recorded after a crash). A fixture whose `pusher` names no
 * kind is a person's.
 * @lastreviewed null
 */
function rolloutOnTheWire(rollout: GatewayRollout): object {
  if (rollout.pusher.kind === "crash-recovery") {
    return { ...rollout, pusherKind: "crash-recovery", pusher: null };
  }
  const { classid, seqnum } = rollout.pusher;
  return { ...rollout, pusherKind: "global-user", pusher: { classid, seqnum } };
}

function sendJson(res: http.ServerResponse, status: number, body: object): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function sendFailure(res: http.ServerResponse, failure: FakeGatewayFailure): void {
  for (const [name, value] of Object.entries(failure.headers ?? {})) {
    res.setHeader(name, value);
  }
  if (failure.body === undefined) {
    res.writeHead(failure.status).end();
  } else if (typeof failure.body === "string") {
    res.writeHead(failure.status, { "Content-Type": "text/plain" }).end(failure.body);
  } else {
    sendJson(res, failure.status, failure.body);
  }
}
