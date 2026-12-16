import type { PlatformContext } from "../PlatformContext";
import type { GatewayTokenSource } from "../providers";

/**
 * Fetch signature the secrets client calls; matches `globalThis.fetch`.
 * @lastreviewed null
 */
export type SecretsFetch = (url: string | URL, init?: RequestInit) => Promise<Response>;

/**
 * The dependency bundle of the secrets subsystem ({@link SecretsService}): the shared {@link PlatformContext} plus
 * the stored platform token and the fetch the requests go through.
 *
 * The tenant's `/api/v1/secrets` surface takes the stored token as `Authorization: Bearer` on every request (the
 * token lane), so the server checks `secrets:read` / `secrets:write` on each one; a session a token opened is
 * refused there. `sessionManager` is present (it comes with {@link PlatformContext}) but this subsystem must not use
 * it: its cookie carries no scopes. It holds no `auth` and no `persistence`: the token is read through
 * {@link secretsToken}, which never prompts, and nothing is stored.
 * @lastreviewed null
 */
export interface SecretsContext extends PlatformContext {
  /**
   * Where the stored platform token comes from, asked once per request.
   * @lastreviewed null
   */
  readonly secretsToken: GatewayTokenSource;
  /**
   * The fetch the client sends requests through.
   * @lastreviewed null
   */
  readonly fetchFn: SecretsFetch;
}
