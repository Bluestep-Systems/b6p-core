import { randomUUID } from "node:crypto";
import { Gateway } from "../constants/Gateway";
import { Http } from "../constants/Http";
import { Err } from "../Err";
import type {
  GatewayCreatedToken,
  GatewayMintedToken,
  GatewayTokenCreateRequest,
  GatewayTokenRefreshableResult,
  GatewayTokenRevokeResult,
  GatewayTokenRotateOptions,
  GatewayTokenRotateResult,
  GatewayTokenSummary,
  JsonObject,
  JsonValue,
} from "../types";
import type { GatewayClient, GatewayRequestOptions, GatewaySequence } from "./GatewayClient";
import type { GatewayContext } from "./GatewayContext";
import { containsTokenShape, gatewayTokenProblem, redactToken } from "./GatewayToken";
import { deferSignals, keepUnstored } from "./GatewaySecretRecovery";

/**
 * Whitespace or control characters; refused in an alias or a scope.
 * @lastreviewed null
 */
const BAD_CHARS = /[\s\u0000-\u001f\u007f]/;

/**
 * The default lifetime of a token minted with no expiry (ruling 48's cap applies against it).
 * @lastreviewed null
 */
const DEFAULT_LIFETIME_MS = 90 * 24 * 60 * 60 * 1_000;

/**
 * A cap that cuts no more than this off the 90 days is applied but not reported (`expiryCapped` stays null).
 * @lastreviewed null
 */
const REPORTABLE_CUT_MS = 24 * 60 * 60 * 1_000;

/**
 * One day, for a refreshable token's new lifetime.
 * @lastreviewed null
 */
const DAY_MS = 24 * 60 * 60 * 1_000;

/**
 * Self-service management of the caller's own gateway access tokens (`core.gateway.tokens`), per
 * the contract's §Tokens. Every route needs the `tokens:self` scope on the presenting token, which
 * is the one b6p has stored; nothing here addresses another user.
 *
 * Secrets: a minted secret is returned once, in the result, and never logged or put in an error
 * message. Every request goes through the gateway's one {@link GatewayClient}, so they stay
 * sequential with the rest of the gateway's traffic.
 *
 * There is still ONE stored token. {@link rotate} replaces it when the rotated token is the stored
 * one; {@link revoke} of the stored token leaves it in place (dead) and says so, and the consumer
 * decides what to do. Warning about and confirming a never-expiring token is the consumer's job;
 * results carry `neverExpires` so it can tell.
 * @lastreviewed null
 */
export class GatewayTokenService {
  constructor(
    private readonly client: GatewayClient,
    private readonly ctx: GatewayContext
  ) {}

  /**
   * The caller's tokens. `current` marks the one that made the request (the stored one).
   * @throws {Err.GatewayError} a subclass; `GatewayScopeError` with `scope: "tokens:self"` when the
   *   stored token may not manage tokens
   * @lastreviewed null
   */
  async list(): Promise<GatewayTokenSummary[]> {
    return listVia((method, path) => this.client.request(method, path));
  }

  /**
   * Mint a new token for the caller. The result holds the secret, which the gateway shows only
   * this once.
   *
   * - `expiresAt` left out: none is sent. The gateway mints for the sooner of 90 days and the
   *   presenting token's expiry; when that cut more than 24 hours off the 90 days, the result's
   *   `expiryCapped` says so and gives the date the gateway returned.
   * - `expiresAt` a date, or `null` (never): sent as given, and `expiryCapped` is `null`. A `403
   *   not-permitted` with reason `expiry-exceeds-presenting` is
   *   {@link Err.GatewayTokenExpiryRefusedError}.
   *
   * - `refreshable: true` is sent as given, after a list read shows the gateway offers refreshable
   *   tokens ({@link Err.GatewayRefreshableUnsupportedError}, unsent, when it does not); anything but a
   *   boolean is refused unsent.
   *
   * @throws {Err.GatewayInvalidArgumentError} before sending, for an empty or malformed alias or scope
   *   list, an expiry that is not a date, or a `refreshable` that is not a boolean
   * @throws {Err.GatewayInvalidRequestError} the gateway rejected the request (`400 invalid-request`)
   * @throws {Err.GatewayScopeEscalationError} a scope the presenting token lacks was asked for
   * @throws {Err.GatewayAliasTakenError} another of the caller's tokens has the alias
   * @throws {Err.GatewayTokenLimitError} the caller already holds the maximum number of live tokens
   * @throws {Err.GatewayTokenExpiryRefusedError} the requested expiry outlives the presenting token
   * @throws {Err.GatewayRestrictedMintsDisabledError} the gateway is not yet minting tokens beyond `mcp`
   * @throws {Err.GatewayRewriteNotPermittedError} the account may not hold `kb:rewrite`
   * @throws {Err.GatewayOffContractTokenError} the token was minted but the answer was malformed;
   *   the error carries the secret
   * @lastreviewed null
   */
  async create(request: GatewayTokenCreateRequest): Promise<GatewayCreatedToken> {
    checkAlias(request.alias);
    const scopes = checkScopes(request.scopes);
    const body: JsonObject = { alias: request.alias, scopes };
    if (request.expiresAt === null) {
      body.expiresAt = null;
    } else if (request.expiresAt !== undefined) {
      if (!isIsoDateTime(request.expiresAt)) {
        throw new Err.GatewayInvalidArgumentError(
          "The token's expiry is not an ISO 8601 date-time with a time zone (Z or an offset)."
        );
      }
      body.expiresAt = request.expiresAt;
    }
    if (request.refreshable !== undefined && typeof request.refreshable !== "boolean") {
      throw new Err.GatewayInvalidArgumentError("Refreshable must be true or false.");
    }
    if (request.refreshable === true) {
      // An older web-global refuses a refreshable mint with a 503 that would read as an unknown outcome;
      // its list says nothing about the flag, so ask that first and refuse unsent.
      const listed = await listSupport((method, path) => this.client.request(method, path));
      requireRefreshableServed(listed.refreshableKnown);
      body.refreshable = true;
    }
    const what = `${Http.Methods.POST} ${Gateway.Paths.TOKENS}`;
    const answer = await outcomeUnknownOnUnavailable(
      () =>
        this.client
          .request(Http.Methods.POST, Gateway.Paths.TOKENS, { body })
          .catch(explainMintRefusal(request.expiresAt)),
      "create",
      "a token may have been minted, and its secret was never received"
    );
    const mintedAt = Date.now();
    const parsed = parseMinted(answer, what, "the token may have been minted");
    if (parsed.minted) {
      let expiryCapped: GatewayCreatedToken["expiryCapped"] = null;
      // Derived from the answer: the gateway minted for min(90 days, the presenting token's expiry).
      if (request.expiresAt === undefined && parsed.minted.expiresAt !== null) {
        const cut = mintedAt + DEFAULT_LIFETIME_MS - Date.parse(parsed.minted.expiresAt);
        // A cut of a day or less is not worth reporting.
        if (cut > REPORTABLE_CUT_MS) {
          expiryCapped = { cappedTo: parsed.minted.expiresAt, requested: "90d" };
        }
      }
      return { ...parsed.minted, expiryCapped };
    }
    throw keepUnstored(
      this.ctx,
      new Err.GatewayOffContractTokenError(
        `${what}: a token was minted, but the gateway's answer describing it was malformed.`,
        "create",
        parsed.secret,
        false
      )
    );
  }

  /**
   * Revoke one of the caller's tokens, by id or alias (resolved through the list first, in the
   * same queue entry and with the same token as the revoke).
   * Revoking the stored token is allowed: the result says `revokedCurrent: true`, and the stored
   * token is left in place for the consumer to deal with.
   *
   * @throws {Err.GatewayInvalidArgumentError} before sending, for an empty id-or-alias or one containing a token prefix
   * @throws {Err.GatewayNotFoundError} no token of the caller's has that id or alias
   * @throws {Err.GatewayTokenAmbiguousError} it matches one token's id and another's alias
   * @lastreviewed null
   */
  async revoke(idOrAlias: string): Promise<GatewayTokenRevokeResult> {
    const wanted = checkIdOrAlias(idOrAlias);
    // One queue entry and one token read: `current` describes the token the DELETE presents.
    return this.client.sequence(async (seq) => {
      const target = pick(await listVia(seq.request), wanted);
      await seq.request(Http.Methods.DELETE, `${Gateway.Paths.TOKENS}/${encodeURIComponent(target.id)}`);
      return { id: target.id, alias: target.alias, revokedCurrent: target.current };
    });
  }

  /**
   * Rotate one of the caller's tokens, by id or alias: the gateway atomically mints a replacement
   * with the same alias, scopes and absolute end date and revokes the old one. When the rotated
   * token is the stored one, the replacement is stored in its place.
   *
   * **A new lifetime.** With `options.days`, the replacement expires that many days from now
   * instead (sent as `expiresAt`, computed once, so a retry sends the same instant). Only a
   * refreshable token's rotation may set one: when the list just read says the token is not
   * refreshable, {@link Err.GatewayTokenNotRefreshableError} is thrown and nothing is sent, and the
   * gateway's own `403 not-permitted` reason `not-refreshable` becomes the same error.
   *
   * The list, the rotate request and the store run as one entry in the client's queue and present
   * one read of the stored token, so nothing queued behind can present the revoked token, and the
   * store replaces exactly the token that was rotated. A secret the gateway returns is never
   * dropped, whatever fails after it arrives.
   *
   * **Idempotency.** Each call generates one `Idempotency-Key` (a UUID) and sends it on the rotate
   * request. When that request goes unanswered ({@link Err.GatewayUnavailableError}: a dropped
   * connection, a timeout, `502`/`503`/`504`), it is retried once, at once, in the same queue
   * entry, with the same key and the same presenting token; the gateway answers such a retry with
   * the first attempt's result and never rotates twice. A successful retry is the normal path (a
   * stored token's replacement is stored). An unanswered retry is
   * {@link Err.GatewayOutcomeUnknownError} (`retried: true`), and so is a retry refused `401` or
   * `404` when the target is the stored token: the first attempt most likely rotated, and so
   * revoked, the very token the retry presents. The store is then left untouched. Any other error on
   * the retry passes through. The key is not a secret, but it is never logged or put in a message.
   *
   * @throws {Err.GatewayInvalidArgumentError} before sending, for `days` that is not one of
   *   a whole number from 1 to `Gateway.MAX_REFRESH_DAYS`
   * @throws {Err.GatewayTokenNotRefreshableError} `days` was given for a token that is not refreshable
   * @throws {Err.GatewayTokenExpiryTooFarError} the gateway's clock puts the new expiry past its 365-day cap
   * @throws {Err.GatewayTokenScopeNotCoveredError} the stored token lacks some of the target's scopes
   * @throws {Err.GatewayRefreshableUnsupportedError} `days` was given and the gateway does not offer refreshable tokens
   * @throws {Err.GatewayNotFoundError} no token of the caller's has that id or alias
   * @throws {Err.GatewayTokenExpiredError} the target has expired (`400 invalid-request` reason `token-expired`)
   * @throws {Err.GatewayInvalidRequestError} the gateway refused the rotation (`400 invalid-request`)
   * @throws {Err.GatewayOutcomeUnknownError} the rotation may have happened and its answer never arrived
   * @throws {Err.GatewayTokenAmbiguousError} it matches one token's id and another's alias
   * @throws {Err.GatewayRewriteNotPermittedError} the token holds `kb:rewrite` and the account may not
   * @throws {Err.GatewayTokenStoreError} the stored token was rotated (so it is already revoked) but
   *   its replacement could not be stored; the error carries the replacement, secret included
   * @throws {Err.GatewayOffContractTokenError} the token was rotated but the answer was malformed; the
   *   error carries the secret, and says whether it was stored (only tried for the stored token)
   * @lastreviewed null
   */
  async rotate(idOrAlias: string, options: GatewayTokenRotateOptions = {}): Promise<GatewayTokenRotateResult> {
    const wanted = checkIdOrAlias(idOrAlias);
    const { days } = options;
    if (
      days !== undefined &&
      (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > Gateway.MAX_REFRESH_DAYS)
    ) {
      throw new Err.GatewayInvalidArgumentError(
        `A refreshed token's lifetime must be a whole number of days from 1 to ${Gateway.MAX_REFRESH_DAYS}.`
      );
    }
    const { expectedToken } = options;
    // ONE queue entry for list + rotate + store, so no queued request runs between the gateway
    // revoking the old token and the replacement landing in the store; and ONE token read
    // (`seq.token()`), so `current`, the token the rotate presents and the store's `expected` agree.
    // With `expectedToken`, that one token is the given one, and the store must still hold it.
    const run = <T>(unit: (seq: GatewaySequence) => Promise<T>): Promise<T> =>
      expectedToken === undefined
        ? this.client.sequence(unit)
        : this.client.sequenceAs(
            expectedToken,
            unit,
            options.origin === undefined ? undefined : { origin: options.origin }
          );
    return run(async (seq) => {
      if (expectedToken !== undefined && (await this.ctx.gatewayToken.token()) !== expectedToken) {
        throw new Err.GatewayConflictError(
          "The stored token is no longer the one this rotation was asked for; nothing was rotated.",
          "stored-token-changed"
        );
      }
      const listed = await listSupport(seq.request);
      const target = pick(listed.tokens, wanted);
      if (expectedToken !== undefined && !target.current) {
        throw new Err.GatewayInvalidArgumentError(
          "The given id or alias names a token other than the stored one; nothing was rotated."
        );
      }
      if (days !== undefined) {
        requireRefreshableServed(listed.refreshableKnown);
      }
      if (days !== undefined && !target.refreshable) {
        throw new Err.GatewayTokenNotRefreshableError(
          `The token "${target.alias}" is not refreshable, so its rotation cannot set a new expiry; nothing was rotated.`
        );
      }
      const path = `${Gateway.Paths.TOKENS}/${encodeURIComponent(target.id)}/rotate`;
      const what = `${Http.Methods.POST} ${path}`;
      // One key per call, reused only by this call's one retry. Not a secret, but never logged or quoted.
      const idempotencyKey = randomUUID();
      // Computed once, so the retry asks for the same instant as the first attempt.
      const expiresAt = days === undefined ? undefined : new Date(Date.now() + days * DAY_MS).toISOString();
      // From the request on, the gateway may revoke the old secret at any moment: a signal waits until the
      // replacement is stored (or kept in a recovery file), so Ctrl-C never strands b6p with neither.
      return deferSignals(async () => {
        const answer = await sendRotate(
          () =>
            seq
              .request(Http.Methods.POST, path, {
                headers: { [Gateway.Headers.IDEMPOTENCY_KEY]: idempotencyKey },
                ...(expiresAt === undefined ? {} : { body: { expiresAt } }),
              })
              .catch(explainMintRefusal(expiresAt))
              .catch((error: unknown) => {
                // On a rotation, scope-escalation is about the token being rotated, not a new token's scopes.
                if (error instanceof Err.GatewayScopeEscalationError) {
                  throw scopeNotCovered(what, target.alias, error.scope, "rotate it");
                }
                throw error;
              }),
          what,
          target,
          this.ctx.logger
        );
        const parsed = parseMinted(answer, what, "the token may have been rotated");
        const secret = parsed.minted ? parsed.minted.token : parsed.secret;
        const replaced = { id: target.id, alias: target.alias };

        if (!target.current) {
          if (!parsed.minted) {
            throw keepUnstored(
              this.ctx,
              new Err.GatewayOffContractTokenError(
                `${what}: the token "${target.alias}" was rotated and the old one is revoked, but the gateway's answer describing the replacement was malformed. It is not the stored token, so nothing was stored.`,
                "rotate",
                secret,
                false
              )
            );
          }
          return { replaced, token: parsed.minted, rotatedCurrent: false };
        }

        // The stored token is already revoked at the gateway: offer the secret to the store even
        // when the rest of the answer is off-contract, and never drop it.
        let storeFailure: string | undefined;
        try {
          const problem = gatewayTokenProblem(secret);
          if (problem) {
            throw new Error(`the replacement is not usable as a gateway token: ${problem}`);
          }
          await this.ctx.gatewayTokenStore.replace(await seq.token(), secret, parsed.minted);
        } catch (error) {
          storeFailure = redactToken(
            redactToken(error instanceof Error ? error.message : String(error), secret),
            await seq.token()
          );
        }

        if (!parsed.minted) {
          const outcome =
            storeFailure === undefined
              ? "The replacement was stored in its place."
              : `The replacement could not be stored: ${storeFailure}`;
          throw keepUnstored(
            this.ctx,
            new Err.GatewayOffContractTokenError(
              `${what}: the stored token "${target.alias}" was rotated and the old one is revoked, but the gateway's answer describing the replacement was malformed. ${outcome}`,
              "rotate",
              secret,
              storeFailure === undefined
            )
          );
        }
        if (storeFailure !== undefined) {
          throw keepUnstored(
            this.ctx,
            new Err.GatewayTokenStoreError(
              `The stored token "${target.alias}" was rotated and the old one is revoked, but the replacement could not be stored: ${storeFailure}`,
              parsed.minted
            )
          );
        }
        this.ctx.logger.info(`Rotated the stored gateway token "${target.alias}" and stored its replacement.`);
        return { replaced, token: parsed.minted, rotatedCurrent: true };
      });
    });
  }

  /**
   * Turn one of the caller's tokens' `refreshable` flag on or off, by id or alias (resolved through
   * the list first, in the same queue entry and with the same token as the change). A `tokens:self`
   * token may do either, for any of the caller's tokens, itself included. The request is sent even
   * when the list says the flag is already as asked; the result's `was` tells the consumer.
   *
   * @throws {Err.GatewayInvalidArgumentError} before sending, for an empty id-or-alias or one containing a token prefix
   * @throws {Err.GatewayNotFoundError} no token of the caller's has that id or alias, it was revoked or
   *   rotated between the list and the change (a coded 404), or the gateway does not serve the route
   *   (a bare 404: one that predates refreshable tokens)
   * @throws {Err.GatewayTokenAmbiguousError} it matches one token's id and another's alias
   * @throws {Err.GatewayRefreshableUnsupportedError} the gateway does not offer refreshable tokens; nothing sent
   * @throws {Err.GatewayTokenScopeNotCoveredError} turning it on, the stored token lacks some of the target's scopes
   * @throws {Err.GatewayUnexpectedResponseError} the answer is not the one the contract describes; the
   *   flag may have changed
   * @lastreviewed null
   */
  async setRefreshable(idOrAlias: string, refreshable: boolean): Promise<GatewayTokenRefreshableResult> {
    const wanted = checkIdOrAlias(idOrAlias);
    if (typeof refreshable !== "boolean") {
      throw new Err.GatewayInvalidArgumentError("Refreshable must be true or false.");
    }
    return this.client.sequence(async (seq) => {
      const listed = await listSupport(seq.request);
      const target = pick(listed.tokens, wanted);
      requireRefreshableServed(listed.refreshableKnown);
      const path = `${Gateway.Paths.TOKENS}/${encodeURIComponent(target.id)}`;
      const what = `${Http.Methods.PATCH} ${path}`;
      const answer = await seq.request(Http.Methods.PATCH, path, { body: { refreshable } }).catch((error: unknown) => {
        // The token was just listed. A gateway serving the route answers a missing token with a coded
        // 404 (`not-found`); a bare 404 means the route itself is not served.
        if (error instanceof Err.GatewayScopeEscalationError) {
          throw scopeNotCovered(what, target.alias, error.scope, "make it refreshable");
        }
        if (error instanceof Err.GatewayNotFoundError) {
          throw new Err.GatewayNotFoundError(
            error.code === null
              ? `${what}: not found (404). The token was in the list a moment ago, so the gateway most likely predates refreshable tokens.`
              : `${what}: the token is gone (404 ${error.code}): it was in the list a moment ago, so it was revoked or rotated meanwhile.`,
            error.code
          );
        }
        throw error;
      });
      if (!isObject(answer) || typeof answer.refreshable !== "boolean") {
        throw unexpected(what, "does not say whether the token is now refreshable; it may have changed");
      }
      // An answer about another token is no confirmation for this one.
      const answeredId = answer.id === undefined ? target.id : idOf(answer.id);
      if (answeredId !== target.id) {
        throw unexpected(what, "describes a different token; this token's flag may have changed");
      }
      return {
        id: target.id,
        alias: target.alias,
        refreshable: answer.refreshable,
        was: target.refreshable,
        current: target.current,
      };
    });
  }
}

/**
 * Sends one request; either the client's queued `request` or a {@link GatewaySequence}'s.
 * @lastreviewed null
 */
type Send = (method: string, path: string, options?: GatewayRequestOptions) => Promise<JsonValue | undefined>;

/**
 * `GET /api/v1/tokens`, parsed.
 * @lastreviewed null
 */
export async function listVia(send: Send): Promise<GatewayTokenSummary[]> {
  return (await listSupport(send)).tokens;
}

/**
 * `GET /api/v1/tokens`, parsed, and whether the gateway serves refreshable tokens: it does when every
 * entry carries a boolean `refreshable` (a gateway whose web-global predates contract 6.24.0 leaves the
 * member out). The list always holds the presenting token, so it is never empty.
 * @lastreviewed null
 */
async function listSupport(send: Send): Promise<{ tokens: GatewayTokenSummary[]; refreshableKnown: boolean }> {
  const what = `${Http.Methods.GET} ${Gateway.Paths.TOKENS}`;
  const body = await send(Http.Methods.GET, Gateway.Paths.TOKENS);
  const tokens = isObject(body) ? body.tokens : undefined;
  if (!Array.isArray(tokens)) {
    throw unexpected(what, "is not the token list the contract describes");
  }
  const summaries = tokens.map((entry) => {
    const summary = toSummary(entry);
    if (!summary) {
      throw unexpected(what, "lists a token that is not shaped as the contract describes");
    }
    return summary;
  });
  const refreshableKnown = tokens.length > 0 && tokens.every((entry) => isObject(entry) && "refreshable" in entry);
  return { tokens: summaries, refreshableKnown };
}

/**
 * A `403 scope-escalation` on a change to an existing token, retyped: the presenting token lacks some of
 * the target's scopes. `scope` is shown only when the gateway named one that looks like a scope.
 * @lastreviewed null
 */
function scopeNotCovered(
  what: string,
  alias: string,
  scope: string | null,
  action: string
): Err.GatewayTokenScopeNotCoveredError {
  const lacks = scope === null ? "some of its scopes" : `its ${scope} scope`;
  return new Err.GatewayTokenScopeNotCoveredError(
    `${what}: the token making the request lacks ${lacks}, so it may not ${action} (token "${alias}", 403 scope-escalation)`,
    scope
  );
}

/**
 * Refuse, before anything is sent, a request about refreshable tokens to a gateway that does not serve them.
 * @lastreviewed null
 */
function requireRefreshableServed(refreshableKnown: boolean): void {
  if (!refreshableKnown) {
    throw new Err.GatewayRefreshableUnsupportedError(
      "The gateway does not offer refreshable tokens: its token list says nothing about them (web-global contract 6.24.0 adds them). Nothing was sent."
    );
  }
}

/**
 * Check an id-or-alias argument before anything is sent, and return it trimmed. A value that
 * contains a token prefix (`b6p_g_`, `b6p_t_`, `b6pt_`, `b6p_o_`, any case) anywhere is taken for a pasted secret: refused, never sent, never quoted.
 * @lastreviewed null
 */
function checkIdOrAlias(idOrAlias: string): string {
  const wanted = typeof idOrAlias === "string" ? idOrAlias.trim() : "";
  if (wanted.length === 0) {
    throw new Err.GatewayInvalidArgumentError("No token id or alias was given.");
  }
  if (containsTokenShape(wanted)) {
    throw new Err.GatewayInvalidArgumentError(
      `The given id or alias contains a token prefix (${Gateway.SECRET_PREFIXES.join(", ")}), so it looks like a token secret; it was not sent.`
    );
  }
  return wanted;
}

/**
 * The one token whose id or alias is `wanted`. Messages never quote `wanted`: it is user input,
 * and may be a secret the guard above did not recognise.
 * @lastreviewed null
 */
function pick(tokens: readonly GatewayTokenSummary[], wanted: string): GatewayTokenSummary {
  const matches = tokens.filter((t) => t.id === wanted || t.alias === wanted);
  if (matches.length === 0) {
    throw new Err.GatewayNotFoundError("No token of this user has the given id or alias.", "not-found");
  }
  if (matches.length > 1) {
    const ids = matches.map((t) => t.id);
    throw new Err.GatewayTokenAmbiguousError(
      `The given id or alias is the id of one of this user's tokens and the alias of another (ids ${ids.join(", ")}).`,
      ids
    );
  }
  return matches[0];
}

/**
 * For a mint or rotate request's `.catch`: turn a `403 not-permitted` whose body gave a known reason
 * into its typed error. Any other reason, or none, stays the plain {@link Err.GatewayNotPermittedError}
 * (the gateway may add reasons). Nothing is inferred client-side.
 * @param requested the expiry the request asked for (`undefined` when it named none)
 * @lastreviewed null
 */
function explainMintRefusal(requested: string | null | undefined): (error: unknown) => never {
  return (error) => {
    if (error instanceof Err.GatewayNotPermittedError && error.code === "not-permitted") {
      if (error.reason === "expiry-exceeds-presenting" && error.presentingExpiresAt !== null) {
        throw new Err.GatewayTokenExpiryRefusedError(
          `${error.message.split(": ")[0]}: the new token would outlive the token making the request, which expires at ${error.presentingExpiresAt} (403 not-permitted)`,
          requested,
          error.presentingExpiresAt
        );
      }
      if (error.reason === "restricted-mints-disabled") {
        throw new Err.GatewayRestrictedMintsDisabledError(
          `${error.message.split(": ")[0]}: the gateway is not yet issuing tokens beyond the mcp scope (403 not-permitted)`
        );
      }
      if (error.reason === "not-refreshable") {
        throw new Err.GatewayTokenNotRefreshableError(
          `${error.message.split(": ")[0]}: the token is not refreshable, so its rotation cannot set a new expiry (403 not-permitted)`
        );
      }
      if (error.reason === "expiry-too-far") {
        throw new Err.GatewayTokenExpiryTooFarError(
          `${error.message.split(": ")[0]}: the new expiry is more than 365 days on by the gateway's clock (403 not-permitted)`
        );
      }
      if (error.reason === "rewrite-not-permitted") {
        throw new Err.GatewayRewriteNotPermittedError(
          `${error.message.split(": ")[0]}: this account may not hold the ${error.scope ?? "kb:rewrite"} scope (403 not-permitted)`,
          error.scope ?? "kb:rewrite"
        );
      }
    }
    throw error;
  };
}

/**
 * Send a mint request, never retried (a mint has no idempotency key). A
 * {@link Err.GatewayUnavailableError} there (a dropped connection, a timeout, or `502`/`503`/`504`)
 * does not say whether the gateway acted, so it becomes {@link Err.GatewayOutcomeUnknownError};
 * every other error passes through. A rotation goes through {@link sendRotate} instead.
 * @lastreviewed null
 */
async function outcomeUnknownOnUnavailable(
  send: () => Promise<JsonValue | undefined>,
  operation: "create",
  consequence: string
): Promise<JsonValue | undefined> {
  try {
    return await send();
  } catch (error) {
    if (error instanceof Err.GatewayUnavailableError) {
      throw new Err.GatewayOutcomeUnknownError(
        `${error.message} The outcome is unknown: ${consequence}.`,
        operation,
        error.status
      );
    }
    throw error;
  }
}

/**
 * Send a rotate request and, when it goes unanswered, retry it once (`send` carries the same
 * idempotency key and presents the same token both times); see {@link GatewayTokenService.rotate}
 * for what each outcome of the retry becomes.
 * @lastreviewed null
 */
async function sendRotate(
  send: () => Promise<JsonValue | undefined>,
  what: string,
  target: GatewayTokenSummary,
  logger: GatewayContext["logger"]
): Promise<JsonValue | undefined> {
  const lost = `the token "${target.alias}" may have been rotated, in which case the old one is revoked and its replacement was never received`;
  let first: Err.GatewayUnavailableError;
  try {
    return await send();
  } catch (error) {
    if (!(error instanceof Err.GatewayUnavailableError)) {
      throw error;
    }
    first = error;
  }
  logger.debug(`${what}: no answer (${first.status ?? "no status"}); retrying once with the same idempotency key`);
  try {
    return await send();
  } catch (error) {
    if (error instanceof Err.GatewayUnavailableError) {
      throw new Err.GatewayOutcomeUnknownError(
        `${error.message} The first attempt went unanswered too, and so did its one retry. The outcome is unknown: ${lost}.`,
        "rotate",
        error.status,
        true
      );
    }
    const refusedAsRevoked =
      (error instanceof Err.GatewayAuthError && error.status === 401) || error instanceof Err.GatewayNotFoundError;
    if (target.current && refusedAsRevoked) {
      // The retry presents the stored token, which the first attempt, if it went through, revoked.
      // That is not the stored token being invalid, and the store must not be cleared over it.
      // Only the status: the code (`token-invalid`, `not-found`) would misreport what happened.
      throw new Err.GatewayOutcomeUnknownError(
        `${what}: the first attempt went unanswered, and its one retry was refused (${error.status}) as if the stored token "${target.alias}" were already revoked. The first attempt most likely rotated it, which revokes the old token, and its replacement was never received. The stored token was left as it was.`,
        "rotate",
        first.status,
        true
      );
    }
    throw error;
  }
}

/**
 * Strict ISO 8601 date-time with a time zone: `YYYY-MM-DDTHH:MM[:SS[.fff]]` then `Z` or `±HH:MM`.
 * The calendar fields must exist (no month 13, no 30 February). A plain date is refused: the
 * contract types `expiresAt` as an instant, and a date alone would leave its time zone to guesswork.
 * @lastreviewed null
 */
const ISO_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-](\d{2}):(\d{2}))$/;

function isIsoDateTime(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }
  const m = ISO_DATE_TIME.exec(value);
  if (!m) {
    return false;
  }
  const [year, month, day, hour, minute] = [m[1], m[2], m[3], m[4], m[5]].map(Number);
  const second = m[6] === undefined ? 0 : Number(m[6]);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) {
    return false;
  }
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day < 1 || day > daysInMonth) {
    return false;
  }
  if (m[7] !== "Z" && (Number(m[8]) > 14 || Number(m[9]) > 59)) {
    return false;
  }
  return !Number.isNaN(Date.parse(value));
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: JsonValue | undefined): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string");
}

function isNullableString(value: JsonValue | undefined): value is string | null {
  return value === null || typeof value === "string";
}

/**
 * The contract does not fix the id's JSON type; accept a string or a number and keep it as a string.
 * @lastreviewed null
 */
function idOf(value: JsonValue | undefined): string | undefined {
  if (typeof value === "string" && value.length > 0) {
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}

function toSummary(entry: JsonValue): GatewayTokenSummary | undefined {
  if (!isObject(entry)) {
    return undefined;
  }
  const id = idOf(entry.id);
  const { alias, scopes, expiresAt, current } = entry;
  // Left out by a gateway that predates refreshable tokens: none of its tokens is refreshable. A null is off-contract.
  const refreshable = entry.refreshable === undefined ? false : entry.refreshable;
  const created = entry.createdAt ?? null;
  const lastUsedAt = entry.lastUsedAt ?? null;
  if (
    id === undefined ||
    typeof alias !== "string" ||
    !isStringArray(scopes) ||
    !isNullableString(created) ||
    !isNullableString(expiresAt) ||
    !isNullableString(lastUsedAt) ||
    typeof current !== "boolean" ||
    typeof refreshable !== "boolean"
  ) {
    return undefined;
  }
  return {
    id,
    alias,
    scopes,
    createdAt: created,
    expiresAt,
    lastUsedAt,
    current,
    refreshable,
    neverExpires: expiresAt === null,
    expired: expiresAt !== null && Date.parse(expiresAt) <= Date.now(),
  };
}

/**
 * A parsed mint/rotate answer: the full token, or, for an off-contract answer that still carried
 * a secret, the secret alone (which must never be dropped).
 * @lastreviewed null
 */
type ParsedMint = { minted: GatewayMintedToken; secret?: undefined } | { minted?: undefined; secret: string };

/**
 * Parse a mint/rotate answer. The body holds a secret, so a failure never quotes it. Throws
 * {@link Err.GatewayUnexpectedResponseError} only when the answer carries no secret at all.
 * @lastreviewed null
 */
function parseMinted(answer: JsonValue | undefined, what: string, consequence: string): ParsedMint {
  if (isObject(answer) && typeof answer.token === "string" && answer.token.length > 0) {
    const token = answer.token;
    const id = idOf(answer.id);
    const { alias, scopes, expiresAt } = answer;
    // Left out by a gateway that predates refreshable tokens. A null is off-contract (the secret is still kept).
    const refreshable = answer.refreshable === undefined ? false : answer.refreshable;
    if (
      id !== undefined &&
      typeof alias === "string" &&
      isStringArray(scopes) &&
      isNullableString(expiresAt) &&
      typeof refreshable === "boolean"
    ) {
      return { minted: { id, token, alias, scopes, expiresAt, refreshable, neverExpires: expiresAt === null } };
    }
    return { secret: token };
  }
  throw unexpected(what, `is not the minted token the contract describes, and carries no token; ${consequence}`);
}

function unexpected(what: string, problem: string): Err.GatewayUnexpectedResponseError {
  return new Err.GatewayUnexpectedResponseError(`${what}: the gateway's answer ${problem}.`, null, null);
}

function checkAlias(alias: string): void {
  if (typeof alias !== "string" || alias.length === 0) {
    throw new Err.GatewayInvalidArgumentError("The token's alias is empty.");
  }
  if (BAD_CHARS.test(alias)) {
    throw new Err.GatewayInvalidArgumentError("The token's alias contains whitespace or control characters.");
  }
  if (containsTokenShape(alias)) {
    throw new Err.GatewayInvalidArgumentError(
      `The token's alias contains a token prefix (${Gateway.SECRET_PREFIXES.join(", ")}), which is reserved for token secrets; it was not sent.`
    );
  }
}

function checkScopes(scopes: readonly string[]): string[] {
  if (!Array.isArray(scopes) || scopes.length === 0) {
    throw new Err.GatewayInvalidArgumentError("The token's scope list is empty.");
  }
  for (const scope of scopes) {
    if (typeof scope !== "string" || scope.length === 0 || BAD_CHARS.test(scope)) {
      throw new Err.GatewayInvalidArgumentError("A scope in the token's scope list is empty or contains whitespace.");
    }
  }
  return [...new Set(scopes)];
}
