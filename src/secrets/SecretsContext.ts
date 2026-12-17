import type { PlatformContext } from "../PlatformContext";
import type { SecretsTokenStore } from "./SecretsTokenStore";

/**
 * Fetch signature the secrets client calls; matches `globalThis.fetch`.
 * @lastreviewed null
 */
export type SecretsFetch = (url: string | URL, init?: RequestInit) => Promise<Response>;

/**
 * The dependency bundle of the secrets subsystem ({@link SecretsService}): the shared {@link PlatformContext} plus
 * the secrets-only token's store and the fetch the requests go through.
 *
 * The tenant's `/api/v1/secrets` surface takes the secrets-only token as `Authorization: Bearer` on every request (the
 * token lane), so the server checks `secrets:read` / `secrets:write` on each one; a session a token opened is
 * refused there. That token is a second stored token, kept apart from the platform token so that nothing holding the
 * everyday token (the gateway, an MCP client, git) can read secrets. This subsystem never sees the platform token.
 * `sessionManager` is present (it comes with {@link PlatformContext}) but this subsystem must not use it: its cookie
 * carries no scopes. It holds no `auth` and no raw `persistence`: the token is read through {@link secretsTokenStore},
 * which never prompts.
 * @lastreviewed null
 */
export interface SecretsContext extends PlatformContext {
  /**
   * The secrets-only token: read once per request, and set, described and forgotten by `core.secrets`.
   * @lastreviewed null
   */
  readonly secretsTokenStore: SecretsTokenStore;
  /**
   * The fetch the client sends requests through.
   * @lastreviewed null
   */
  readonly fetchFn: SecretsFetch;
}
