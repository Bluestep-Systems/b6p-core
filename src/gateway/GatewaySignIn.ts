import * as os from "node:os";
import { Gateway } from "../constants/Gateway";
import { Http } from "../constants/Http";
import { Err } from "../Err";
import type { GatewayStoredToken } from "../providers";
import type { GatewayMintedToken, GatewaySignInAccount, GatewaySignInRecord, JsonObject, JsonValue } from "../types";
import {
  parseGatewayOrigin,
  type GatewayAnonymousResponse,
  type GatewayClient,
  type GatewayPin,
} from "./GatewayClient";
import type { GatewayContext } from "./GatewayContext";
import { containsTokenShape, gatewayTokenPrefixOf, gatewayTokenProblem, redactTokenShapes } from "./GatewayToken";
import type { GatewayTokenService } from "./GatewayTokenService";
import { listVia } from "./GatewayTokenService";
import { deferSignals, keepUnstored } from "./GatewaySecretRecovery";

const DAY_MS = 24 * 60 * 60 * 1_000;

/**
 * What a started sign-in hands the consumer to show: the code the person types on the gateway's `/device` page, and
 * where that page is. The device code (b6p's secret half) is never handed out.
 * @lastreviewed null
 */
export interface GatewaySignInCode {
  /**
   * The code to type, shown `XXXX-XXXX`. Show it to the person; never log it.
   * @lastreviewed null
   */
  userCode: string;
  /**
   * The page to type it on (`https://gateway.bluestep.net/device`). The code is never put in it.
   * @lastreviewed null
   */
  verificationUri: string;
  /**
   * When the code expires (ISO 8601), by this computer's clock: ten minutes from the start.
   * @lastreviewed null
   */
  expiresAt: string;
}

/**
 * Options for {@link GatewaySignInService.login}.
 * @lastreviewed null
 */
export interface GatewayLoginOptions {
  /**
   * The gateway to sign in to (`https://gateway.example.com`), when it is not the configured one (`b6p auth login
   * --hostname`). The sign-in is pinned to it; nothing is written to the configuration until its token is stored,
   * and then, under the sign-in lock, it becomes the configured `gatewayUrl` ({@link GatewayLoginResult.gatewayChanged}).
   * Until then the configured gateway and the stored token are as they were. Defaults to the configured gateway.
   * @lastreviewed null
   */
  gateway?: string;
  /**
   * Called once, when the gateway has given a code, before b6p starts waiting: print the code and the page (and
   * offer to open the page). b6p polls only after it returns.
   * @lastreviewed null
   */
  onCode(code: GatewaySignInCode): void | Promise<void>;
  /**
   * The consumer's version, shown on the confirm page (`b6p 1.8.0 on …`). Left out when not given or not printable
   * (at most 32 characters).
   * @lastreviewed null
   */
  clientVersion?: string;
  /**
   * The computer's name, shown on the confirm page as its own name for itself. Defaults to `os.hostname()`.
   * Control and direction characters are dropped and it is cut to 40 characters.
   * @lastreviewed null
   */
  host?: string;
  /**
   * The platform, shown on the confirm page. Defaults to `process.platform`.
   * @lastreviewed null
   */
  platform?: string;
  /**
   * Stops the wait (Ctrl-C): the login then rejects with {@link Err.GatewayDeviceLoginError} `aborted`, and the code
   * expires at the gateway.
   * @lastreviewed null
   */
  signal?: AbortSignal;
  /**
   * How to wait between polls; defaults to a timer that ends early when `signal` aborts. A consumer may supply its
   * own (to drive a spinner, or in tests).
   * @lastreviewed null
   */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/**
 * Why a token b6p meant to revoke was not revoked:
 * - `pasted`: it was pasted (`b6p auth set`), so it may be in use elsewhere; only revoked when asked;
 * - `other-gateway`: a sign-in on another gateway made it; b6p never sends a token to a gateway that did not make it;
 * - `unreachable`: the gateway did not answer (offline, timeout, 502/503/504);
 * - `already-gone`: the gateway no longer takes it, or does not list it (expired, or revoked elsewhere);
 * - `scope-missing`: it lacks `tokens:self`, so it may not revoke itself;
 * - `failed`: any other refusal.
 * @lastreviewed null
 */
export type GatewayRevokeProblem =
  | "pasted"
  | "other-gateway"
  | "unreachable"
  | "already-gone"
  | "scope-missing"
  | "failed";

/**
 * The stored token a new sign-in replaced, and what became of it.
 * @lastreviewed null
 */
export interface GatewayReplacedToken {
  /**
   * `login` when a device sign-in made it, else `pasted`.
   * @lastreviewed null
   */
  method: "login" | "pasted";
  /**
   * Its name and id, when a sign-in made it; else `null`.
   * @lastreviewed null
   */
  alias: string | null;
  tokenId: string | null;
  /**
   * Who allowed it, when a sign-in made it and the gateway said; else `null`.
   * @lastreviewed null
   */
  account: GatewaySignInAccount | null;
  /**
   * `true` when the gateway revoked it.
   * @lastreviewed null
   */
  revoked: boolean;
  /**
   * Why not, when `revoked` is `false`; else `null`.
   * @lastreviewed null
   */
  problem: GatewayRevokeProblem | null;
}

/**
 * What {@link GatewaySignInService.login} did: the token it stored (described, never the secret) and the one it
 * replaced.
 * @lastreviewed null
 */
export interface GatewayLoginResult {
  /**
   * The gateway signed in to.
   * @lastreviewed null
   */
  gateway: string;
  account: GatewaySignInAccount | null;
  alias: string;
  tokenId: string;
  scopes: string[];
  expiresAt: string | null;
  refreshable: boolean;
  /**
   * The token this sign-in took the place of, `null` when none was stored.
   * @lastreviewed null
   */
  replaced: GatewayReplacedToken | null;
  /**
   * When the sign-in was to another gateway ({@link GatewayLoginOptions.gateway}): the configured gateway before
   * (`null` when its setting was unusable) and now. `null` when the configured gateway did not change.
   * @lastreviewed null
   */
  gatewayChanged: { from: string | null; to: string } | null;
}

/**
 * What {@link GatewaySignInService.logout} did.
 * @lastreviewed null
 */
export interface GatewayLogoutResult {
  /**
   * `false` when no token was stored (nothing was done).
   * @lastreviewed null
   */
  wasSignedIn: boolean;
  method: "login" | "pasted" | null;
  alias: string | null;
  account: GatewaySignInAccount | null;
  /**
   * `true` when the gateway revoked the token.
   * @lastreviewed null
   */
  revoked: boolean;
  /**
   * Why it was not revoked, when it was not and b6p had a token; else `null`.
   * @lastreviewed null
   */
  problem: GatewayRevokeProblem | null;
  /**
   * `true` when the token is no longer stored. `false` only when another token was stored meanwhile (by another
   * b6p), which is left as it is.
   * @lastreviewed null
   */
  forgotten: boolean;
}

/**
 * Why {@link GatewaySignInService.renewIfDue} did or did not renew:
 * - `renewed`: rotated to a fresh lifetime and stored;
 * - `not-signed-in`, `pasted`: no token, or one b6p did not make (rotate a pasted one with `core.gateway.tokens`);
 * - `not-refreshable`, `never-expires`: nothing to renew;
 * - `other-gateway`: a sign-in on another gateway made it; it is renewed only there;
 * - `not-due`: more than 30 days are left;
 * - `checked-recently`: a renewal was tried on this computer less than a day ago;
 * - `expired`: too late to renew; sign in again;
 * - `failed`: the renewal was tried and did not work (`error` says why).
 * @lastreviewed null
 */
export type GatewayRenewReason =
  | "renewed"
  | "not-signed-in"
  | "pasted"
  | "not-refreshable"
  | "never-expires"
  | "other-gateway"
  | "not-due"
  | "checked-recently"
  | "expired"
  | "failed";

/**
 * What {@link GatewaySignInService.renewIfDue} did.
 * @lastreviewed null
 */
export interface GatewayRenewResult {
  renewed: boolean;
  reason: GatewayRenewReason;
  /**
   * The stored token's expiry after the call (the new one when renewed), `null` for never or no token.
   * @lastreviewed null
   */
  expiresAt: string | null;
  /**
   * For `failed`, what went wrong; else `null`. A {@link Err.GatewayTokenStoreError} here means the token WAS
   * rotated (the old one is revoked) and its replacement, carried in the error, could not be stored: show it.
   * @lastreviewed null
   */
  error: Error | null;
}

/**
 * The stored sign-in, described offline ({@link GatewaySignInService.status}). Never the secret.
 * @lastreviewed null
 */
export interface GatewaySignInStatus {
  signedIn: boolean;
  /**
   * `login` (a device sign-in made it), `pasted`, or `null` when signed out.
   * @lastreviewed null
   */
  method: "login" | "pasted" | null;
  /**
   * The token's prefix (`b6p_g_`, `b6p_t_` or `b6pt_`), for a masked display; `null` when signed out or not a
   * platform token.
   * @lastreviewed null
   */
  tokenPrefix: string | null;
  /**
   * The configured gateway, `null` when its setting is unusable.
   * @lastreviewed null
   */
  gateway: string | null;
  /**
   * For a sign-in: the gateway that made it, and whether it is the configured one. Otherwise `null`.
   * @lastreviewed null
   */
  signedInGateway: string | null;
  onConfiguredGateway: boolean | null;
  /**
   * For a sign-in, what the gateway said about the token; otherwise `null`.
   * @lastreviewed null
   */
  alias: string | null;
  tokenId: string | null;
  account: GatewaySignInAccount | null;
  scopes: string[] | null;
  expiresAt: string | null;
  refreshable: boolean | null;
  /**
   * For a sign-in that expires: whole days left (negative once expired), whether it has expired, and whether a
   * renewal is due (30 days or fewer left, refreshable, not expired). Otherwise `null`.
   * @lastreviewed null
   */
  daysLeft: number | null;
  expired: boolean | null;
  renewDue: boolean | null;
}

/**
 * `b6p auth login`'s core (`core.gateway.signIn`): the gateway's device sign-in, modelled on `gh auth login`, plus
 * sign-out, renewal and an offline status of the ONE stored token.
 *
 * - **Sign-in**: start (`POST /api/v1/device-logins`, no token) → the consumer shows the code and page → poll
 *   (`POST /api/v1/device-logins/poll`) at the gateway's interval, slower when it says `slow-down` → the approved
 *   answer's token is stored with its record (id, name, account, scopes, expiry, refreshable) → the token it
 *   replaced is revoked when a sign-in made it, presenting that token's own `tokens:self`. The gateway fixes the
 *   scopes, lifetime and name; b6p asks for nothing. 404 on the start is "this gateway does not offer it"
 *   ({@link Err.GatewayDeviceLoginError} `unavailable`).
 * - **The token arrives in the poll's answer, over TLS.** The gateway seals it at rest (X25519 + AES-256-GCM, keyed
 *   by the device code it holds only as a hash) and opens it itself on the collecting poll; b6p has no key and
 *   nothing to unseal.
 * - **Sign-out** revokes a token a sign-in made (a pasted one only when asked), then forgets it. Offline, it forgets
 *   it and says the token stays live.
 * - **Renewal** ({@link renewIfDue}): for a consumer's ordinary commands, never for the MCP header helper (a rotation
 *   revokes the old secret at once, which would cut the connection the helper is opening).
 *
 * Never logged and never in a message: the device code, the user code and any token. A token is sent only to the
 * gateway that made it.
 * @lastreviewed null
 */
export class GatewaySignInService {
  constructor(
    private readonly client: GatewayClient,
    private readonly tokens: GatewayTokenService,
    private readonly ctx: GatewayContext
  ) {}

  /**
   * Whether the configured gateway offers device sign-in, from its anonymous sign-in options (`deviceLogin: true`).
   * `false` for a gateway that predates it, has it switched off, or has no sign-in options at all (404).
   *
   * @throws {Err.GatewayError} the gateway could not be asked (network, timeout, a redirect, a 5xx)
   * @lastreviewed null
   */
  async available(): Promise<boolean> {
    const answer = await this.client.anonymous(Http.Methods.GET, Gateway.Paths.AUTH_OPTIONS);
    if (answer.status === 404) {
      return false;
    }
    if (answer.status < 200 || answer.status >= 300) {
      throw refusal(answer, "could not read the gateway's sign-in options");
    }
    return isObject(answer.body) && answer.body.deviceLogin === true;
  }

  /**
   * Sign b6p in through the browser: start a device sign-in, hand the code to `options.onCode`, wait while the
   * person allows it on the gateway's `/device` page, then store the token and revoke the one it replaced (when a
   * sign-in made that one, on this gateway). See {@link GatewaySignInService} for the whole flow.
   *
   * Waiting: polls at the gateway's interval (5 s), plus a little jitter, slower after `slow-down` or a `429`; a
   * gateway that does not answer one poll (offline, 502/503/504) is polled again until the code expires.
   *
   * @throws {Err.GatewayDeviceLoginError} `unavailable` (404: the gateway does not offer it), `denied`, `expired`,
   *   `rate-limited` (on the start), `aborted` (`options.signal`)
   * @throws {Err.GatewayUnavailableError} the start went unanswered, or the gateway said `503 unavailable`
   * @throws {Err.GatewayInvalidRequestError} the gateway refused the start or a poll as malformed
   * @throws {Err.GatewayUnexpectedResponseError} an answer the contract does not describe; no token was received
   * @throws {Err.GatewayOffContractTokenError} the approved answer carried a token but was malformed (or the token
   *   is not a platform token): the error carries the secret, unstored; it is live until it expires or is revoked
   * @throws {Err.GatewayTokenStoreError} the token was received but could not be stored; the error carries it
   * @throws {Err.GatewayConfigError} the configured gateway URL is unusable
   * @lastreviewed null
   */
  async login(options: GatewayLoginOptions): Promise<GatewayLoginResult> {
    if (typeof options?.onCode !== "function") {
      throw new Err.GatewayInvalidArgumentError("A sign-in needs an onCode callback to show the code.");
    }
    const sleep = options.sleep ?? sleepFor;
    const { signal } = options;
    // One origin for the whole sign-in: every request goes there, a changed setting is refused, and the record
    // names it.
    // One origin for the whole sign-in: the configured gateway, or the one named in `options.gateway`, pinned as a
    // target (anonymous requests only; the configuration is not touched until the token is stored).
    let configured: string | null;
    try {
      configured = await this.client.origin();
    } catch (error) {
      if (options.gateway === undefined) {
        throw error;
      }
      configured = null;
    }
    const origin = options.gateway === undefined ? (configured as string) : parseGatewayOrigin(options.gateway);
    const switching = origin !== configured;
    if (switching && this.ctx.gatewaySignIn.setGatewayUrl === undefined) {
      throw new Err.GatewayConfigError(
        "This b6p cannot make another gateway the configured one, so it cannot sign in to it; nothing was sent."
      );
    }
    const pin: GatewayPin = switching ? { origin, signal, target: true } : { origin, signal };
    throwIfAborted(signal);

    const body: JsonObject = { client: Gateway.SignIn.CLIENT, host: hostLabel(options.host ?? os.hostname()) };
    const clientVersion = label(options.clientVersion);
    if (clientVersion !== null) {
      body.clientVersion = clientVersion;
    }
    const platform = label(options.platform ?? process.platform);
    if (platform !== null) {
      body.platform = platform;
    }

    const started = startedFrom(await this.ask(Gateway.Paths.DEVICE_LOGINS, body, pin), origin);
    // The code's lifetime is measured on a monotonic clock: a wall-clock step neither ends nor stretches it.
    const deadline = monotonic() + started.expiresIn * 1_000;
    await options.onCode({
      userCode: started.userCode,
      verificationUri: started.verificationUri,
      expiresAt: new Date(Date.now() + started.expiresIn * 1_000).toISOString(),
    });

    const what = `${Http.Methods.POST} ${Gateway.Paths.DEVICE_LOGIN_POLL}`;
    let interval = started.interval;
    for (;;) {
      throwIfAborted(signal);
      // Never sooner than the gateway allows; a wait that outlasts the code ends the sign-in here.
      const wait = interval * 1_000 + Math.floor(Math.random() * 250);
      if (wait >= deadline - monotonic()) {
        throw expired();
      }
      await sleep(wait, signal);
      throwIfAborted(signal);

      let answer: GatewayAnonymousResponse;
      try {
        answer = await this.ask(Gateway.Paths.DEVICE_LOGIN_POLL, { deviceCode: started.deviceCode }, pin);
      } catch (error) {
        // One unanswered poll is not the end: the code is still good until it expires.
        if (error instanceof Err.GatewayUnavailableError) {
          continue;
        }
        throw error;
      }
      const answered = isObject(answer.body) ? answer.body : undefined;
      // A token in any answer is a minted secret: it is stored, or handed back in the error, never dropped.
      if (answered !== undefined && typeof answered.token === "string" && answered.token.length > 0) {
        if (answer.status === 200 && (answered.status === "approved" || answered.status === undefined)) {
          return this.collect(answered, origin, switching ? configured : undefined, what, signal);
        }
        throw keepUnstored(
          this.ctx,
          new Err.GatewayOffContractTokenError(
            `${what}: an answer that is not an approval (${answer.status}) carried a token; it was not stored. It stays live until it expires or is revoked on My Account.`,
            "login",
            answered.token,
            false
          )
        );
      }
      if (answer.status === 200 && answered !== undefined) {
        const next = intervalOf(answered.interval);
        if (answered.status === "pending") {
          interval = Math.max(interval, next ?? interval);
          continue;
        }
        if (answered.status === "slow-down") {
          interval = next !== null && next > interval ? next : interval + 5;
          continue;
        }
        if (answered.status === "approved") {
          throw new Err.GatewayUnexpectedResponseError(
            `${what}: the gateway said the sign-in was approved but sent no token; sign in again.`,
            200,
            null
          );
        }
      }
      const code = knownCode(answer.code);
      if (answer.status === 403 && code === "login-denied") {
        throw new Err.GatewayDeviceLoginError(
          `${what}: the sign-in was denied in the browser (403 login-denied).`,
          "denied",
          403
        );
      }
      if (answer.status === 410) {
        throw expired(410);
      }
      if (answer.status === 404) {
        throw new Err.GatewayDeviceLoginError(
          `${what}: the gateway stopped offering device sign-in while it waited (404).`,
          "unavailable",
          404
        );
      }
      if (answer.status === 429) {
        interval = Math.max(interval + 5, answer.retryAfterSeconds ?? 0);
        continue;
      }
      if (answer.status === 502 || answer.status === 503 || answer.status === 504) {
        continue;
      }
      throw refusal(answer, "the poll's answer is not one the contract describes");
    }
  }

  /**
   * Sign out: revoke the stored token when a device sign-in made it (a pasted one only with `revokePasted`), then
   * forget it. The revoke presents the token itself (its own `tokens:self`), and only to the gateway that made it;
   * whatever the gateway says, or when it cannot be reached, the token is forgotten and the result says whether it
   * was revoked and why not. Runs under the sign-in lock (one login, renewal or sign-out at a time), on one gateway
   * origin throughout.
   *
   * @throws {Err.GatewayConfigError} the configured gateway URL is unusable, or changed during the sign-out (nothing
   *   was sent to the new one, and nothing was forgotten)
   * @lastreviewed null
   */
  async logout(options: { revokePasted?: boolean } = {}): Promise<GatewayLogoutResult> {
    const origin = await this.client.origin();
    return this.ctx.gatewaySignIn.exclusive(async () => {
      const stored = await this.ctx.gatewaySignIn.read();
      if (stored === undefined) {
        return {
          wasSignedIn: false,
          method: null,
          alias: null,
          account: null,
          revoked: false,
          problem: null,
          forgotten: true,
        };
      }
      let problem: GatewayRevokeProblem | null;
      if (stored.signIn === null && options.revokePasted !== true) {
        problem = "pasted";
      } else if (stored.signIn !== null && stored.signIn.gateway !== origin) {
        problem = "other-gateway";
      } else {
        problem = await this.revokeWith(stored.token, stored.signIn?.tokenId ?? null, { origin });
      }
      const forgotten = await this.ctx.gatewaySignIn.forget(stored.token);
      return {
        wasSignedIn: true,
        method: stored.signIn === null ? "pasted" : "login",
        alias: stored.signIn?.alias ?? null,
        account: stored.signIn?.account ?? null,
        revoked: problem === null,
        problem,
        forgotten,
      };
    });
  }

  /**
   * Renew the stored token when a device sign-in made it, it is refreshable, and 30 days or fewer are left: rotate
   * it (`core.gateway.tokens.rotate`) to 90 days from now, and store the replacement with its record. At most one
   * attempt a day on one computer, and one login, renewal or sign-out at a time (the sign-in lock, shared by every
   * b6p process that can share it); the state is read again inside the lock, and the rotation presents exactly the
   * token read there and refuses unsent if the store has changed, so a token another b6p just stored is never
   * rotated in its place.
   *
   * For a consumer's ordinary commands, before their first gateway request. Never call it from an MCP header
   * helper: a rotation revokes the old secret at once.
   *
   * Never throws for the gateway's answer or the lock: a failure is `reason: "failed"` with the `error`, so it never
   * fails the command it runs before. A replacement that was received but not stored is in that error
   * ({@link Err.GatewayTokenStoreError}).
   *
   * @param options.force renew now whatever is left, and whatever the day's attempt (`b6p auth refresh`)
   * @param options.now the time to judge by (ms since the epoch); defaults to now
   * @lastreviewed null
   */
  async renewIfDue(options: { force?: boolean; now?: number } = {}): Promise<GatewayRenewResult> {
    const force = options.force === true;
    const now = options.now ?? Date.now();
    let origin: string;
    try {
      origin = await this.client.origin();
    } catch (error) {
      return failed(error, null);
    }
    const first = renewVerdict(await this.ctx.gatewaySignIn.read(), origin, now, force);
    if (first !== null) {
      return first;
    }
    try {
      return await this.ctx.gatewaySignIn.exclusive(async () => {
        // Again, inside the lock: another process may have renewed, signed in or signed out meanwhile.
        const stored = await this.ctx.gatewaySignIn.read();
        const verdict = renewVerdict(stored, origin, now, force);
        if (verdict !== null) {
          return verdict;
        }
        const current = stored as GatewayStoredToken;
        const signIn = current.signIn as GatewaySignInRecord;
        if (!force) {
          const last = Date.parse((await this.ctx.gatewaySignIn.lastRenewAttempt()) ?? "");
          if (!Number.isNaN(last) && now - last >= 0 && now - last < Gateway.SignIn.RENEW_ATTEMPT_INTERVAL_MS) {
            return { renewed: false, reason: "checked-recently", expiresAt: signIn.expiresAt, error: null };
          }
        }
        await this.ctx.gatewaySignIn.recordRenewAttempt(new Date(now).toISOString());
        try {
          const rotated = await this.tokens.rotate(signIn.tokenId ?? signIn.alias, {
            days: Gateway.SignIn.RENEW_DAYS,
            expectedToken: current.token,
            origin,
          });
          if (!rotated.rotatedCurrent) {
            // Not reachable while `expectedToken` refuses another target; if it ever is, the secret is kept.
            return failed(
              keepUnstored(
                this.ctx,
                new Err.GatewayTokenStoreError(
                  "A token other than the stored one was rotated; its replacement is here, unstored.",
                  rotated.token
                )
              ),
              signIn.expiresAt
            );
          }
          this.ctx.logger.info(
            redactTokenShapes(`Renewed the signed-in gateway token "${signIn.alias}".`, current.token)
          );
          return { renewed: true, reason: "renewed", expiresAt: rotated.token.expiresAt, error: null };
        } catch (error) {
          return failed(error, signIn.expiresAt);
        }
      });
    } catch (error) {
      // The lock could not be had (another b6p holds it too long) or its state could not be read.
      return failed(error, null);
    }
  }

  /**
   * The stored sign-in, described from what b6p stored: offline, instant, never the secret. `b6p auth status`.
   * @lastreviewed null
   */
  async status(options: { now?: number } = {}): Promise<GatewaySignInStatus> {
    const now = options.now ?? Date.now();
    let gateway: string | null;
    try {
      gateway = await this.client.origin();
    } catch {
      gateway = null;
    }
    const stored = await this.ctx.gatewaySignIn.read();
    const signIn = stored?.signIn ?? null;
    const expiresAt = signIn?.expiresAt ?? null;
    const expiresMs = expiresAt === null ? NaN : Date.parse(expiresAt);
    const known = signIn !== null && !Number.isNaN(expiresMs);
    const expired = known ? expiresMs <= now : null;
    return {
      signedIn: stored !== undefined,
      method: stored === undefined ? null : signIn === null ? "pasted" : "login",
      tokenPrefix: stored === undefined ? null : gatewayTokenPrefixOf(stored.token),
      gateway,
      signedInGateway: signIn?.gateway ?? null,
      onConfiguredGateway: signIn === null ? null : signIn.gateway === gateway,
      alias: signIn?.alias ?? null,
      tokenId: signIn?.tokenId ?? null,
      account: signIn?.account ?? null,
      scopes: signIn === null ? null : [...signIn.scopes],
      expiresAt,
      refreshable: signIn?.refreshable ?? null,
      daysLeft: known ? Math.floor((expiresMs - now) / DAY_MS) : null,
      expired,
      renewDue: known
        ? signIn.refreshable && !expired && expiresMs - now <= Gateway.SignIn.RENEW_WITHIN_DAYS * DAY_MS
        : null,
    };
  }

  /**
   * One anonymous request of a sign-in: on the pinned origin, stopped by its signal (as `aborted`).
   * @lastreviewed null
   */
  private async ask(path: string, body: JsonObject, pin: GatewayPin): Promise<GatewayAnonymousResponse> {
    try {
      return await this.client.anonymous(Http.Methods.POST, path, body, pin);
    } catch (error) {
      if (error instanceof Err.GatewayAbortedError) {
        throw new Err.GatewayDeviceLoginError(
          "The sign-in was stopped while b6p was asking the gateway. If it had just been allowed, its token was never received: it is listed on My Account, where it can be revoked.",
          "aborted",
          null
        );
      }
      throw error;
    }
  }

  /**
   * An approval's token: stored and the replaced token retired; or, when the caller stopped the sign-in while the
   * approval was on its way, stored without retiring anything, and the stop reported plainly.
   * @lastreviewed null
   */
  private async collect(
    body: JsonObject,
    origin: string,
    switchedFrom: string | null | undefined,
    what: string,
    signal: AbortSignal | undefined
  ): Promise<GatewayLoginResult> {
    if (!signal?.aborted) {
      return this.finish(body, origin, switchedFrom, what, true);
    }
    const result = await this.finish(body, origin, switchedFrom, what, false);
    const replaced =
      result.replaced === null
        ? ""
        : result.replaced.alias === null
          ? " The token it replaced (pasted) was not revoked."
          : ` The token it replaced, "${result.replaced.alias}", was not revoked: it stays live until it expires or is revoked on My Account.`;
    throw new Err.GatewayDeviceLoginError(
      redactTokenShapes(
        `The sign-in was allowed just as it was stopped. Its token "${result.alias}" was stored, so b6p is signed in.${replaced}`
      ),
      "aborted",
      null,
      null,
      true
    );
  }

  /**
   * Store the approved answer's token with its record and, when `retire`, revoke the token it replaced; under the
   * sign-in lock. Every received token is stored, or handed back in the error.
   * @lastreviewed null
   */
  private async finish(
    body: JsonObject,
    origin: string,
    switchedFrom: string | null | undefined,
    what: string,
    retire: boolean
  ): Promise<GatewayLoginResult> {
    const token = body.token as string;
    const problem = gatewayTokenProblem(token);
    // Every piece of metadata is shown, logged or stored beside the token: none may carry a secret.
    const tokenId =
      typeof body.tokenId === "string" &&
      TOKEN_ID.test(body.tokenId) &&
      !containsTokenShape(body.tokenId) &&
      !body.tokenId.includes(token)
        ? body.tokenId
        : null;
    const alias = aliasOf(body.alias);
    const account = accountOf(body.account);
    const expiresAt = body.expiresAt;
    if (
      problem !== null ||
      tokenId === null ||
      alias === null ||
      !isStringArray(body.scopes) ||
      !body.scopes.every((scope) => SCOPE.test(scope) && Gateway.Scopes.KNOWN.includes(scope)) ||
      !(expiresAt === null || (typeof expiresAt === "string" && !Number.isNaN(Date.parse(expiresAt)))) ||
      typeof body.refreshable !== "boolean" ||
      account === undefined
    ) {
      const why = problem === null ? "the rest of the answer was malformed" : `the token is not usable (${problem})`;
      throw keepUnstored(
        this.ctx,
        new Err.GatewayOffContractTokenError(
          `${what}: the sign-in was approved and a token was sent, but ${why}; it was not stored. It stays live until it expires or is revoked on My Account.`,
          "login",
          token,
          false
        )
      );
    }
    const record: GatewaySignInRecord = {
      gateway: origin,
      tokenId,
      alias,
      account,
      scopes: [...body.scopes],
      expiresAt,
      refreshable: body.refreshable,
      storedAt: new Date().toISOString(),
    };
    const minted: GatewayMintedToken = {
      id: tokenId,
      token,
      alias,
      scopes: [...record.scopes],
      expiresAt,
      refreshable: record.refreshable,
      neverExpires: expiresAt === null,
    };
    let stored = false;
    try {
      return await this.ctx.gatewaySignIn.exclusive(async () => {
        // The store, and for a sign-in to another gateway the switch of the configured one, finish once begun: a
        // signal waits until both are written. The token goes first: until the switch lands, the configured
        // gateway gets nothing (a token is sent only to the gateway that made it), so no request ever carries the
        // old token to the new gateway or the new token to the old one.
        const previous = await deferSignals(async () => {
          const before = await this.ctx.gatewaySignIn.store(token, record);
          stored = true;
          if (switchedFrom !== undefined) {
            const setGatewayUrl = this.ctx.gatewaySignIn.setGatewayUrl;
            try {
              if (setGatewayUrl === undefined) {
                throw new Error("this store cannot set the configured gateway");
              }
              await setGatewayUrl.call(this.ctx.gatewaySignIn, origin);
            } catch (error) {
              const why = redactTokenShapes(error instanceof Error ? error.message : String(error), token);
              throw new Err.GatewayConfigError(
                `Signed in and stored the token "${alias}", but the new gateway could not be made the configured one (${why}). Until it is, b6p sends that token nowhere: set gatewayUrl to the gateway you signed in to.`
              );
            }
          }
          return before;
        });
        this.ctx.logger.info(redactTokenShapes(`Signed in to the gateway; stored the token "${alias}".`, token));
        let replaced: GatewayReplacedToken | null = null;
        if (previous !== undefined && previous.token !== token) {
          replaced = retire
            ? await this.retire(previous, origin)
            : {
                method: previous.signIn === null ? "pasted" : "login",
                alias: previous.signIn?.alias ?? null,
                tokenId: previous.signIn?.tokenId ?? null,
                account: previous.signIn?.account ?? null,
                revoked: false,
                problem: "failed",
              };
        }
        return {
          gateway: origin,
          account,
          alias,
          tokenId,
          scopes: [...record.scopes],
          expiresAt,
          refreshable: record.refreshable,
          replaced,
          gatewayChanged: switchedFrom === undefined ? null : { from: switchedFrom, to: origin },
        };
      });
    } catch (error) {
      if (stored) {
        throw error;
      }
      const why = redactTokenShapes(error instanceof Error ? error.message : String(error), token);
      throw keepUnstored(
        this.ctx,
        new Err.GatewayTokenStoreError(
          redactTokenShapes(`Signed in as "${alias}", but the token could not be stored: ${why}`, token),
          minted
        )
      );
    }
  }

  /**
   * Revoke the token a new sign-in replaced, when a sign-in on this gateway made it; never a pasted one.
   * @lastreviewed null
   */
  private async retire(previous: GatewayStoredToken, origin: string): Promise<GatewayReplacedToken> {
    const signIn = previous.signIn;
    const described = {
      method: signIn === null ? ("pasted" as const) : ("login" as const),
      alias: signIn?.alias ?? null,
      tokenId: signIn?.tokenId ?? null,
      account: signIn?.account ?? null,
    };
    let problem: GatewayRevokeProblem | null;
    if (signIn === null) {
      problem = "pasted";
    } else if (signIn.gateway !== origin) {
      problem = "other-gateway";
    } else {
      try {
        problem = await this.revokeWith(previous.token, signIn.tokenId, { origin });
      } catch {
        // The setting changed after the new token was stored: nothing was sent anywhere else.
        problem = "failed";
      }
    }
    return { ...described, revoked: problem === null, problem };
  }

  /**
   * Revoke `token` at the pinned origin, presenting `token` itself: by `tokenId`, or, when that is not known, the
   * list's `current` entry. `null` when revoked, else why not. Never throws for the gateway's answer.
   *
   * @throws {Err.GatewayConfigError} the configured gateway is no longer the pinned origin; nothing was sent
   * @lastreviewed null
   */
  private async revokeWith(
    token: string,
    tokenId: string | null,
    pin: GatewayPin
  ): Promise<GatewayRevokeProblem | null> {
    try {
      await this.client.sequenceAs(
        token,
        async (seq) => {
          let id = tokenId;
          if (id === null) {
            const own = (await listVia(seq.request)).find((entry) => entry.current);
            if (own === undefined) {
              throw new Err.GatewayNotFoundError("The token is not in its own list.", "not-found");
            }
            id = own.id;
          }
          await seq.request(Http.Methods.DELETE, `${Gateway.Paths.TOKENS}/${encodeURIComponent(id)}`);
        },
        pin
      );
      return null;
    } catch (error) {
      if (error instanceof Err.GatewayConfigError) {
        throw error;
      }
      if (error instanceof Err.GatewayUnavailableError) {
        return "unreachable";
      }
      if (
        (error instanceof Err.GatewayAuthError && error.reason === "token-invalid") ||
        error instanceof Err.GatewayNotFoundError
      ) {
        return "already-gone";
      }
      if (error instanceof Err.GatewayScopeError) {
        return "scope-missing";
      }
      return "failed";
    }
  }
}

/**
 * The longest poll interval b6p reads from the gateway, in seconds; a longer one (or a wait past the code's
 * lifetime) ends the sign-in as expired rather than being shortened.
 * @lastreviewed null
 */
const MAX_INTERVAL_S = 86_400;

/**
 * Milliseconds on a monotonic clock, for the code's lifetime and the waits: a wall-clock step changes nothing.
 * @lastreviewed null
 */
function monotonic(): number {
  return performance.now();
}

/**
 * The error codes the device sign-in routes answer (the route contract). Only these reach a message or an error's
 * `code`; anything else in the body's `error` is not passed on.
 * @lastreviewed null
 */
const KNOWN_CODES = new Set([
  "invalid-request",
  "rate-limited",
  "unavailable",
  "login-denied",
  "login-expired",
  "not-found",
  "too-large",
]);

function knownCode(code: string | null): string | null {
  return code !== null && KNOWN_CODES.has(code) ? code : null;
}

/**
 * A token id as the gateway sends it (a UUID; the fake's `tok_<n>`).
 * @lastreviewed null
 */
const TOKEN_ID = /^[A-Za-z0-9._:-]{1,128}$/;

/**
 * A scope's wire name.
 * @lastreviewed null
 */
const SCOPE = /^[a-z][a-z0-9:_-]{0,63}$/;

/**
 * The token's name as the gateway makes it: `b6p on <host> <yyyy-MM-dd HH:mm>`.
 * @lastreviewed null
 */
const ALIAS = /^b6p on \S(?:.*\S)? \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/;

/**
 * The approved answer's alias when it is the contract's shape (at most 64 code points, printable, no token
 * prefix), else `null`: it is logged and shown, so nothing else is taken.
 * @lastreviewed null
 */
function aliasOf(value: JsonValue | undefined): string | null {
  return typeof value === "string" &&
    [...value].length <= 64 &&
    ALIAS.test(value) &&
    !new RegExp(UNPRINTABLE.source).test(value) &&
    !containsTokenShape(value)
    ? value
    : null;
}

/**
 * Server text b6p stores and shows (an account's name and login): printable, at most 256 code points, no token
 * prefix.
 * @lastreviewed null
 */
function isShownText(value: JsonValue | undefined): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    [...value].length <= 256 &&
    !new RegExp(UNPRINTABLE.source).test(value) &&
    !containsTokenShape(value)
  );
}

/**
 * A started sign-in: the contract's `201` answer, checked.
 * @lastreviewed null
 */
interface Started {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

/**
 * The start's answer, checked, or the error it amounts to.
 * @lastreviewed null
 */
function startedFrom(answer: GatewayAnonymousResponse, origin: string): Started {
  const { status, what } = answer;
  if (status === 404) {
    throw new Err.GatewayDeviceLoginError(
      `${what}: this gateway does not offer device sign-in (404). It is switched off there, or the gateway predates it.`,
      "unavailable",
      404
    );
  }
  if (status === 429) {
    const wait = answer.retryAfterSeconds === null ? "" : ` Try again in ${answer.retryAfterSeconds} seconds.`;
    throw new Err.GatewayDeviceLoginError(
      `${what}: too many sign-ins were started from this network (429 rate-limited).${wait}`,
      "rate-limited",
      429,
      answer.retryAfterSeconds
    );
  }
  if (status !== 200 && status !== 201) {
    throw refusal(answer, "the gateway did not start the sign-in");
  }
  const body = answer.body;
  if (!isObject(body)) {
    throw unexpectedStart(answer);
  }
  const { deviceCode, userCode, verificationUri } = body;
  const expiresIn = body.expiresIn;
  if (
    typeof deviceCode !== "string" ||
    !/^[\x21-\x7e]{16,512}$/.test(deviceCode) ||
    typeof userCode !== "string" ||
    !/^[\x20-\x7e]{1,32}$/.test(userCode) ||
    typeof verificationUri !== "string" ||
    !isDevicePage(verificationUri, origin) ||
    typeof expiresIn !== "number" ||
    !Number.isInteger(expiresIn) ||
    expiresIn < 1 ||
    expiresIn > 3_600
  ) {
    throw unexpectedStart(answer);
  }
  return { deviceCode, userCode, verificationUri, expiresIn, interval: intervalOf(body.interval) ?? 5 };
}

function unexpectedStart(answer: GatewayAnonymousResponse): Err.GatewayUnexpectedResponseError {
  return new Err.GatewayUnexpectedResponseError(
    `${answer.what}: the gateway's answer is not the started sign-in the contract describes; nothing was started on this side.`,
    answer.status,
    knownCode(answer.code)
  );
}

/**
 * The typed error for an answer nothing above explains. The server's message is never quoted (a poll's body is
 * the device code's business).
 * @lastreviewed null
 */
function refusal(answer: GatewayAnonymousResponse, happened: string): Err.GatewayError {
  const code = knownCode(answer.code);
  const tag = code === null ? `${answer.status}` : `${answer.status} ${code}`;
  const message = `${answer.what}: ${happened} (${tag}).`;
  if (answer.status === 400) {
    return new Err.GatewayInvalidRequestError(message, code);
  }
  if (answer.status === 502 || answer.status === 503 || answer.status === 504) {
    return new Err.GatewayUnavailableError(message, answer.status, code);
  }
  return new Err.GatewayUnexpectedResponseError(message, answer.status, code);
}

function expired(status: number | null = null): Err.GatewayDeviceLoginError {
  return new Err.GatewayDeviceLoginError(
    "The sign-in code expired before it was allowed in the browser.",
    "expired",
    status
  );
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new Err.GatewayDeviceLoginError(
      "The sign-in was stopped before it was allowed; its code expires at the gateway.",
      "aborted",
      null
    );
  }
}

/**
 * The default wait between polls: a timer, ended early by `signal`. Not unref'd: it is what keeps the process
 * waiting for the browser.
 * @lastreviewed null
 */
function sleepFor(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/**
 * The verdict of a renewal before anything is sent, or `null` when one is due (or forced) and may be tried.
 * @lastreviewed null
 */
function renewVerdict(
  stored: GatewayStoredToken | undefined,
  origin: string,
  now: number,
  force: boolean
): GatewayRenewResult | null {
  const no = (reason: GatewayRenewReason, expiresAt: string | null = null): GatewayRenewResult => ({
    renewed: false,
    reason,
    expiresAt,
    error: null,
  });
  if (stored === undefined) {
    return no("not-signed-in");
  }
  const signIn = stored.signIn;
  if (signIn === null) {
    return no("pasted");
  }
  if (signIn.expiresAt === null) {
    return no("never-expires");
  }
  if (!signIn.refreshable) {
    return no("not-refreshable", signIn.expiresAt);
  }
  if (signIn.gateway !== origin) {
    return no("other-gateway", signIn.expiresAt);
  }
  const left = Date.parse(signIn.expiresAt) - now;
  if (left <= 0) {
    return no("expired", signIn.expiresAt);
  }
  if (!force && left > Gateway.SignIn.RENEW_WITHIN_DAYS * DAY_MS) {
    return no("not-due", signIn.expiresAt);
  }
  return null;
}

function failed(error: unknown, expiresAt: string | null): GatewayRenewResult {
  return {
    renewed: false,
    reason: "failed",
    expiresAt,
    error: error instanceof Error ? error : new Error(String(error)),
  };
}

/**
 * Characters never sent in a label: controls (C0, C1, line and paragraph separators) and direction overrides,
 * isolates and marks, which the gateway refuses (they could make a name on the confirm page read as something else).
 * @lastreviewed null
 */
// Built from a string of escapes: a regular expression literal holding U+2028 is emitted with the raw character,
// which ends the line and breaks the compiled file.
const UNPRINTABLE = new RegExp(
  "[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069\\u200e\\u200f\\u061c\\ufeff]",
  "g"
);

/**
 * The computer's name as the gateway takes it: unprintable characters dropped, trimmed, cut to 40 code points;
 * `computer` when nothing is left.
 * @lastreviewed null
 */
function hostLabel(raw: string): string {
  const cleaned = [...String(raw).replace(UNPRINTABLE, "").trim()].slice(0, Gateway.SignIn.MAX_HOST).join("").trim();
  return cleaned.length > 0 ? cleaned : "computer";
}

/**
 * An optional label (`clientVersion`, `platform`): trimmed, at most 32 code points and printable, else `null` (left
 * out rather than refused).
 * @lastreviewed null
 */
function label(raw: string | undefined): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const value = raw.trim();
  if (
    value.length === 0 ||
    [...value].length > Gateway.SignIn.MAX_LABEL ||
    new RegExp(UNPRINTABLE.source).test(value)
  ) {
    return null;
  }
  return value;
}

/**
 * A poll interval the gateway sent, in whole seconds from 1 to 60, else `null`.
 * @lastreviewed null
 */
function intervalOf(value: JsonValue | undefined): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_INTERVAL_S ? value : null;
}

/**
 * The page a code is typed on, as the contract fixes it: exactly `<the pinned gateway's origin>/device` (https, or http
 * only for a loopback gateway, which the origin's own rules allow), with no credentials, query or fragment. Anything
 * else (another host, a path or query carrying the code) is an off-contract start, and the value is never shown.
 * @lastreviewed null
 */
function isDevicePage(value: string, origin: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.origin === origin &&
    (url.protocol === "https:" || url.protocol === "http:") &&
    url.username === "" &&
    url.password === "" &&
    url.pathname === "/device" &&
    url.search === "" &&
    url.hash === "" &&
    !value.includes("?") &&
    !value.includes("#") &&
    value === `${origin}/device`
  );
}

/**
 * The approved answer's `account`: the account, `null` when absent or null (an older gateway replica), or
 * `undefined` when it is there and malformed.
 * @lastreviewed null
 */
function accountOf(value: JsonValue | undefined): GatewaySignInAccount | null | undefined {
  if (value === undefined || value === null) {
    return null;
  }
  if (isObject(value) && isShownText(value.name) && isShownText(value.login)) {
    return { name: value.name, login: value.login };
  }
  return undefined;
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: JsonValue | undefined): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string");
}
