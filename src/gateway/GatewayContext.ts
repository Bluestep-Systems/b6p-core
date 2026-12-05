import type { PlatformContext } from "../PlatformContext";
import type { GatewaySignInStore, GatewayTokenSource, GatewayTokenStore } from "../providers";

/**
 * Fetch signature the gateway client calls; matches `globalThis.fetch`.
 * @lastreviewed null
 */
export type GatewayFetch = (url: string | URL, init?: RequestInit) => Promise<Response>;

/**
 * The dependency bundle of the gateway subsystem ({@link GatewayService}): the shared
 * {@link PlatformContext} plus what only the gateway reads. {@link B6PCore} spreads its one
 * platform bundle into this, the same as it does for `ScriptContext`.
 *
 * It holds no `persistence` and no `auth`: the gateway is a second origin that sends the stored
 * `b6pt_` token on every request, read through {@link gatewayToken}. `sessionManager` is present
 * (it comes with {@link PlatformContext}) but the gateway must not use it: that is the web
 * session's cookie bootstrap. Nor may it drive the credential's lifecycle (prompting, clearing).
 * Its writes are {@link gatewayTokenStore} (putting a rotated replacement in place of the stored
 * token, which the gateway has just revoked) and {@link gatewaySignIn} (storing the token a device
 * sign-in made, and forgetting it on sign-out).
 * @lastreviewed null
 */
export interface GatewayContext extends PlatformContext {
  /**
   * Where the `b6pt_` token comes from, asked once per request.
   * @lastreviewed null
   */
  readonly gatewayToken: GatewayTokenSource;
  /**
   * Where the replacement goes when the stored token is rotated; read only by
   * {@link GatewayTokenService.rotate}.
   * @lastreviewed null
   */
  readonly gatewayTokenStore: GatewayTokenStore;
  /**
   * The stored token with a device sign-in's record, the renewal lock and the last renewal attempt; read and
   * written only by {@link GatewaySignInService} (`core.gateway.signIn`).
   * @lastreviewed null
   */
  readonly gatewaySignIn: GatewaySignInStore;
  /**
   * The configured gateway origin (unvalidated; the client checks it before every request).
   * @lastreviewed null
   */
  gatewayUrl(): Promise<string>;
  /**
   * Keep a secret b6p received but could not store in a new `0600` recovery file, returning its path (`null` when
   * none could be written). Optional: without it, no file is written and the error carries the secret alone.
   * @lastreviewed null
   */
  recoverSecret?(secret: string): string | null;
  /**
   * The fetch the client sends requests through.
   * @lastreviewed null
   */
  readonly fetchFn: GatewayFetch;
}
