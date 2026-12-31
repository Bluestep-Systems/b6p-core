import type { BearerAuthParams, GatewayMintedToken, GatewaySignInAccount, GatewaySignInRecord } from "../types";
import { AuthTypes } from "../constants";
import type { AuthProvider, GatewayStoredToken, Logger, Persistence, Prompt } from "../providers";
import { exclusive } from "../persistence/lockedMutation";
import { gatewayTokenProblem } from "../gateway/GatewayToken";

const PERSISTENCE_KEY = "bearerAuth";

/**
 * Secret-storage key written by the removed `BasicAuthProvider`. Purged by
 * {@link BearerAuthProvider.clear} so an upgraded install does not leave a
 * stored username/password pair behind indefinitely.
 */
const LEGACY_BASIC_PERSISTENCE_KEY = "basicAuth";

/** The {@link AuthParams.scheme} discriminant for this provider's credentials. */
const BEARER_SCHEME = "bearer";

/**
 * Core-layer bearer auth provider.
 *
 * Holds a single opaque token, prompted from the user and kept in secret
 * storage. Credential prompting and storage are delegated to the provider
 * interfaces, so this class stays platform-free.
 */
export class BearerAuthProvider implements AuthProvider<BearerAuthParams> {
  constructor(
    private readonly persistence: Persistence,
    private readonly prompt: Prompt,
    private readonly logger: Logger
  ) {}

  /**
   * Returns the bearer auth header value (`"Bearer <token>"`).
   * Prompts for a token if none is stored. A stored value that is not a platform token (a reserved `b6p_o_` one,
   * say, stored before 1.9.0 refused it) is never put in a header: it throws, the value unquoted.
   * @lastreviewed null
   */
  async authHeaderValue(): Promise<string> {
    const { token } = await this.getOrCreate();
    const problem = gatewayTokenProblem(token);
    if (problem !== null) {
      throw new Error(`The stored access token is not a platform token (${problem}); it was not sent.`);
    }
    return `${AuthTypes.BEARER_PREFIX}${token}`;
  }

  async getOrCreate(): Promise<BearerAuthParams> {
    const stored = await this.readStored();
    if (stored) {
      return stored;
    }
    this.prompt.info("No existing token found, please enter a new token.");
    return this.createNew();
  }

  /**
   * The stored credentials, or `undefined` if absent or unusable.
   *
   * Secret storage is shared with every other key the consumer keeps, and its
   * contents outlive any single version of this class, so what comes back is
   * parsed and checked rather than asserted. Anything that is not well-formed
   * `"bearer"` params is treated as absent, which routes the caller to a fresh
   * prompt instead of letting a malformed value reach the `Authorization`
   * header as `"Bearer undefined"`.
   */
  private async readStored(): Promise<BearerAuthParams | undefined> {
    const raw = await this.persistence.getSecret(PERSISTENCE_KEY);
    if (!raw) {
      return undefined;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.logger.warn("Stored bearer credentials are not valid JSON; discarding them.");
      return undefined;
    }
    if (!this.isBearerAuthParams(parsed)) {
      this.logger.warn("Stored bearer credentials are malformed; discarding them.");
      return undefined;
    }
    return parsed;
  }

  private isBearerAuthParams(value: unknown): value is BearerAuthParams {
    if (typeof value !== "object" || value === null) {
      return false;
    }
    const candidate = value as Partial<BearerAuthParams>;
    if (!(candidate.scheme === BEARER_SCHEME && typeof candidate.token === "string" && candidate.token.length > 0)) {
      return false;
    }
    // A sign-in record that is not well formed is dropped, never the token: the token still works, and b6p then
    // treats it as pasted (it does not revoke or renew what it cannot describe).
    if (candidate.signIn !== undefined && !isSignInRecord(candidate.signIn)) {
      this.logger.warn("The stored sign-in record is malformed; the token is kept and treated as pasted.");
      delete (candidate as { signIn?: unknown }).signIn;
    }
    return true;
  }

  /**
   * Prompt for a new token and store it.
   *
   * An **empty** entry is treated as cancellation, not as a token. It has to be:
   * {@link isBearerAuthParams} rejects a zero-length token, so storing one produced a
   * credential this class would immediately discard — `hasCredentials()` returned
   * false right after a "Token stored" log line, and the next `authHeaderValue()`
   * re-prompted, giving a user who keeps pressing Enter an unbounded prompt loop.
   *
   * A value that is not a platform token (`b6p_g_`, `b6p_t_`, `b6pt_`; the reserved `b6p_o_` is not one) is refused
   * unstored, as is a new value given to {@link update}.
   *
   * Note {@link update} deliberately reads empty as "keep the current token"; there
   * is no current token to keep here.
   * @lastreviewed null
   */
  async createNew(): Promise<BearerAuthParams> {
    const token = await this.prompt.inputBox({ prompt: "Enter your access token", password: true });
    if (token === undefined || token.length === 0) {
      throw new Error("Token entry cancelled");
    }
    refuseNonPlatform(token);
    const creds: BearerAuthParams = { scheme: BEARER_SCHEME, token };
    await this.persistence.setSecret(PERSISTENCE_KEY, JSON.stringify(creds));
    this.logger.info("Token stored");
    return creds;
  }

  /**
   * Update the stored token (prompts, keeps the old value on empty input).
   */
  async update(): Promise<BearerAuthParams> {
    const existing = await this.getOrCreate();
    const newToken = await this.prompt.inputBox({
      prompt: "Enter new access token (empty to keep current)",
      password: true,
    });
    if (newToken === undefined) {
      this.prompt.info("Cancelled");
      return existing;
    }
    if (newToken) {
      refuseNonPlatform(newToken);
    }
    // Keeping the current token keeps what is known about it (a device sign-in's record); a new one is pasted.
    const creds: BearerAuthParams = newToken ? { scheme: BEARER_SCHEME, token: newToken } : existing;
    await this.persistence.setSecret(PERSISTENCE_KEY, JSON.stringify(creds));
    if (creds.token === existing.token) {
      this.prompt.info("No changes made to the token.");
    } else {
      this.prompt.info("Token updated!");
    }
    return creds;
  }

  /**
   * Clear the stored token, along with any credentials left behind by the
   * removed basic-auth provider.
   */
  async clear(): Promise<void> {
    await this.persistence.deleteSecret(PERSISTENCE_KEY);
    await this.persistence.deleteSecret(LEGACY_BASIC_PERSISTENCE_KEY);
  }

  /**
   * Whether a usable token is currently stored.
   *
   * Agrees with {@link getOrCreate}: a stored value that would be discarded as
   * malformed reports `false`, so this never claims credentials that the next
   * `getOrCreate()` would throw away and re-prompt for.
   */
  async hasCredentials(): Promise<boolean> {
    return (await this.readStored()) !== undefined;
  }

  /**
   * The stored token, or `undefined` when none (or only a malformed one) is stored. Never prompts
   * and never logs the value.
   *
   * This is the gateway's accessor: web-global's gateway takes the same `b6pt_` token, sent on
   * every request (ruling 22). It exists so the gateway reads the token without becoming a caller
   * of {@link authHeaderValue}, which stays reserved for `SessionManager.login()`'s bootstrap and
   * would prompt when no token is stored.
   * @lastreviewed null
   */
  async storedToken(): Promise<string | undefined> {
    return (await this.readStored())?.token;
  }

  /**
   * Replace the stored token with `next`, but only while the stored token is still `expected`.
   * Never prompts, and neither value is logged or put in an error message.
   *
   * This is the write behind rotating the stored token through the gateway: the gateway has
   * already revoked `expected`, so `next` must take its place. It does not touch the web session,
   * which still bootstraps through {@link authHeaderValue}. A device sign-in's record follows the
   * token: `minted` (the gateway's answer) gives its new id, expiry and scopes; without it the id
   * becomes unknown (`null`).
   *
   * The compare-then-write runs under the store's lock ({@link storeSignIn} and {@link forget} take
   * the same one; across processes only when the persistence can lock). `auth set` / `auth update`
   * do not take it, so a write by them, or by a persistence that cannot lock, that lands between this
   * read and this write is overwritten. The value is read back after the write, so an overwrite that
   * lands before that read-back is reported (thrown) rather than reported as stored.
   *
   * @throws {Error} when `next` is empty, the stored token is no longer `expected`, the write fails,
   *   or the read-back finds something other than `next`
   * @lastreviewed null
   */
  async replaceStoredToken(expected: string, next: string, minted?: GatewayMintedToken): Promise<void> {
    if (next.length === 0) {
      throw new Error("The replacement token is empty; the stored token was left as it was.");
    }
    await exclusive(this.persistence, PERSISTENCE_KEY, async () => {
      const stored = await this.readStored();
      if (stored?.token !== expected) {
        throw new Error("The stored token is no longer the one that was rotated; it was left as it was.");
      }
      const creds: BearerAuthParams = { scheme: BEARER_SCHEME, token: next };
      if (stored.signIn) {
        // A rotation keeps the alias; the id, expiry and scopes are the replacement's when the gateway said them.
        creds.signIn = minted
          ? {
              ...stored.signIn,
              tokenId: minted.id,
              scopes: [...minted.scopes],
              expiresAt: minted.expiresAt,
              refreshable: minted.refreshable,
              storedAt: new Date().toISOString(),
            }
          : { ...stored.signIn, tokenId: null, storedAt: new Date().toISOString() };
      }
      await this.persistence.setSecret(PERSISTENCE_KEY, JSON.stringify(creds));
      // Read it back: another process sharing the store can write its stale copy over this one.
      if ((await this.readStored())?.token !== next) {
        throw new Error("The stored token was overwritten right after the replacement was written; it is not stored.");
      }
    });
    this.logger.info("Token replaced");
  }

  /**
   * The stored token and its sign-in record (`null` for a pasted token), or `undefined` when none is stored. Never
   * prompts and never logs the value.
   * @lastreviewed null
   */
  async storedSignIn(): Promise<GatewayStoredToken | undefined> {
    const stored = await this.readStored();
    return stored === undefined ? undefined : { token: stored.token, signIn: stored.signIn ?? null };
  }

  /**
   * Store `token`, made by a device sign-in, with its record, in place of whatever is stored, and read it back.
   * Runs under the store's lock (across processes when the persistence can lock), and reads what it replaces
   * inside it. Never prompts; neither value reaches a log line or a message.
   *
   * @returns what it replaced, `undefined` when nothing was stored
   * @throws {Error} the token or record is not usable, the write failed, or the read-back found something else
   * @lastreviewed null
   */
  async storeSignIn(token: string, signIn: GatewaySignInRecord): Promise<GatewayStoredToken | undefined> {
    if (token.length === 0 || !isSignInRecord(signIn)) {
      throw new Error("The signed-in token or its record is not usable; nothing was stored.");
    }
    return exclusive(this.persistence, PERSISTENCE_KEY, async () => {
      const previous = await this.storedSignIn();
      const creds: BearerAuthParams = { scheme: BEARER_SCHEME, token, signIn };
      await this.persistence.setSecret(PERSISTENCE_KEY, JSON.stringify(creds));
      if ((await this.readStored())?.token !== token) {
        throw new Error("The stored token was overwritten right after the new one was written; it is not stored.");
      }
      this.logger.info("Token stored");
      return previous;
    });
  }

  /**
   * Forget the stored token when it is still `expected` (under the store's lock), along with any credentials left
   * behind by the removed basic-auth provider. Never prompts.
   *
   * @returns `true` when it was forgotten (or nothing was stored), `false` when another token is stored now; that
   *   one is left as it is
   * @lastreviewed null
   */
  async forget(expected: string): Promise<boolean> {
    return exclusive(this.persistence, PERSISTENCE_KEY, async () => {
      const stored = await this.readStored();
      if (stored !== undefined && stored.token !== expected) {
        return false;
      }
      await this.clear();
      return true;
    });
  }
}

/**
 * Refuse, before anything is stored, a value that is not a platform token (`b6p_g_`, `b6p_t_`, `b6pt_`): the
 * reserved `b6p_o_`, a value with no prefix, or one with whitespace. The value is never quoted.
 * @lastreviewed null
 */
function refuseNonPlatform(token: string): void {
  const problem = gatewayTokenProblem(token);
  if (problem !== null) {
    throw new Error(`That is not a platform access token (${problem}); nothing was stored.`);
  }
}

/**
 * Whether `value` is a well-formed {@link GatewaySignInRecord}.
 * @lastreviewed null
 */
function isSignInRecord(value: unknown): value is GatewaySignInRecord {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const r = value as Partial<Record<keyof GatewaySignInRecord, unknown>>;
  return (
    typeof r.gateway === "string" &&
    r.gateway.length > 0 &&
    (r.tokenId === null || (typeof r.tokenId === "string" && r.tokenId.length > 0)) &&
    typeof r.alias === "string" &&
    (r.account === null || isAccount(r.account)) &&
    Array.isArray(r.scopes) &&
    r.scopes.every((scope) => typeof scope === "string") &&
    (r.expiresAt === null || (typeof r.expiresAt === "string" && !Number.isNaN(Date.parse(r.expiresAt)))) &&
    typeof r.refreshable === "boolean" &&
    typeof r.storedAt === "string"
  );
}

function isAccount(value: unknown): value is GatewaySignInAccount {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const a = value as Partial<Record<keyof GatewaySignInAccount, unknown>>;
  return typeof a.name === "string" && typeof a.login === "string";
}
