import { Err } from "../Err";
import { gatewayTokenPrefixOf, gatewayTokenProblem } from "../gateway/GatewayToken";
import { exclusive } from "../persistence/lockedMutation";
import type { Persistence } from "../providers";

/**
 * The secret-storage key of the secrets-only token, beside (never inside) the platform token's `bearerAuth`.
 * @lastreviewed null
 */
export const SECRETS_TOKEN_KEY = "secretsToken";

/**
 * What {@link SecretsTokenStore.status} says about the secrets-only token: whether one is stored, and its prefix.
 * Never the value.
 * @lastreviewed null
 */
export interface SecretsTokenStatus {
  present: boolean;
  /**
   * The stored token's prefix (`b6p_g_`, `b6p_t_`, `b6pt_`), or `null` when none is stored.
   * @lastreviewed null
   */
  prefix: string | null;
  /**
   * When it was stored (ISO 8601), or `null` when none is stored or the time is unknown.
   * @lastreviewed null
   */
  storedAt: string | null;
}

/**
 * Where the secrets-only token lives: the one stored token besides the platform token, read and written only by
 * `core.secrets`. The gateway, the MCP headers helper and git's credential helper never read it, and `core.secrets`
 * never reads the platform token.
 * @lastreviewed null
 */
export interface SecretsTokenStore {
  /**
   * The stored secrets token, or `undefined` when none (or only a malformed one) is stored. Never prompts.
   * @lastreviewed null
   */
  token(): Promise<string | undefined>;
  /**
   * Store `token`, replacing any earlier one.
   * @throws {Err.SecretsArgumentError} when it is not a platform token, or is the stored platform token itself
   * @lastreviewed null
   */
  store(token: string): Promise<void>;
  /**
   * Whether a secrets token is stored, and its prefix; never the value.
   * @lastreviewed null
   */
  status(): Promise<SecretsTokenStatus>;
  /**
   * Forget the stored secrets token. Returns whether one was stored.
   * @lastreviewed null
   */
  forget(): Promise<boolean>;
}

/**
 * The stored form: the token and when it was stored.
 * @lastreviewed null
 */
interface StoredSecretsToken {
  token: string;
  storedAt: string | null;
}

/**
 * {@link SecretsTokenStore} over the consumer's {@link Persistence} secret storage, under its own key
 * ({@link SECRETS_TOKEN_KEY}). Every write runs under that key's lock (across processes when the persistence can
 * lock) and is read back. No message quotes a token.
 * @lastreviewed null
 */
export class PersistedSecretsTokenStore implements SecretsTokenStore {
  /**
   * @param persistence the consumer's persistence
   * @param isPlatformToken whether a value is the stored platform token, so it is never stored here too (that would
   *   put the secrets scopes back on the everyday token). Compares only: the store never keeps or returns it.
   * @lastreviewed null
   */
  constructor(
    private readonly persistence: Persistence,
    private readonly isPlatformToken: (token: string) => Promise<boolean> = async () => false
  ) {}

  async token(): Promise<string | undefined> {
    return (await this.read())?.token;
  }

  async store(token: string): Promise<void> {
    const problem = typeof token === "string" ? gatewayTokenProblem(token) : "it is not text";
    if (problem !== null) {
      throw new Err.SecretsArgumentError(`The secrets token is not a platform token: ${problem}. It was not stored.`);
    }
    if (await this.isPlatformToken(token)) {
      throw new Err.SecretsArgumentError(
        "The secrets token is the stored platform token itself; a separate token holding only the secrets scopes is " +
          "needed. It was not stored."
      );
    }
    await exclusive(this.persistence, SECRETS_TOKEN_KEY, async () => {
      const stored: StoredSecretsToken = { token, storedAt: new Date().toISOString() };
      await this.persistence.setSecret(SECRETS_TOKEN_KEY, JSON.stringify(stored));
      if ((await this.read())?.token !== token) {
        throw new Err.SecretsError(
          "The secrets token was written but reads back differently; another writer changed it."
        );
      }
    });
  }

  async status(): Promise<SecretsTokenStatus> {
    const stored = await this.read();
    return stored === undefined
      ? { present: false, prefix: null, storedAt: null }
      : { present: true, prefix: gatewayTokenPrefixOf(stored.token), storedAt: stored.storedAt };
  }

  async forget(): Promise<boolean> {
    return exclusive(this.persistence, SECRETS_TOKEN_KEY, async () => {
      const had = (await this.persistence.getSecret(SECRETS_TOKEN_KEY)) !== undefined;
      await this.persistence.deleteSecret(SECRETS_TOKEN_KEY);
      return had;
    });
  }

  // The stored token, or undefined when absent or unusable (never quoted, never logged).
  private async read(): Promise<StoredSecretsToken | undefined> {
    const raw = await this.persistence.getSecret(SECRETS_TOKEN_KEY);
    if (!raw) {
      return undefined;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== "object" || parsed === null) {
        return undefined;
      }
      const record = parsed as Record<string, unknown>;
      if (typeof record.token !== "string" || gatewayTokenProblem(record.token) !== null) {
        return undefined;
      }
      return { token: record.token, storedAt: typeof record.storedAt === "string" ? record.storedAt : null };
    } catch {
      return undefined;
    }
  }
}
