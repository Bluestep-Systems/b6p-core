import type { GitCredentialHosts } from "../cache/GitCredentialHosts";
import type { GitCredentialResets } from "../cache/GitCredentialResets";
import type { GatewaySiteHostCheck } from "../gateway/GatewaySiteHosts";
import type { PlatformContext } from "../PlatformContext";
import type { GatewaySignInStore, GatewayTokenSource } from "../providers";
import type { GitConfigRunner } from "./GitConfigRunner";

/**
 * The dependency bundle of the git-credential subsystem ({@link GitCredentialService}): the shared
 * {@link PlatformContext} plus what only it reads. It never prompts and never drives the token's
 * lifecycle: the token is read through {@link token} and nothing here writes it.
 * @lastreviewed null
 */
export interface GitCredentialContext extends PlatformContext {
  /**
   * The stored `b6pt_` token, read without prompting (the gateway's source).
   * @lastreviewed null
   */
  readonly token: GatewayTokenSource;
  /**
   * The stored token with its device sign-in record, so a sign-in's token is never handed to the configured gateway
   * when its record names another. Optional: without it, every token is treated as pasted.
   * @lastreviewed null
   */
  readonly signIns?: Pick<GatewaySignInStore, "read">;
  /**
   * The configured gateway origin (core config `settings.gatewayUrl`), unvalidated.
   * @lastreviewed null
   */
  gatewayUrl(): Promise<string>;
  /**
   * The tenant hosts proved for the stored token: by a script pull, or by the gateway's word.
   * @lastreviewed null
   */
  readonly hosts: GitCredentialHosts;
  /**
   * Asks the gateway whether a host under {@link GitCredential.SITE_DOMAIN} is one of the caller's sites. Optional:
   * without it nothing can vouch for a new host, so setup writes no `*.<domain>` entry and the helper answers only
   * the gateway and the recorded hosts.
   * @lastreviewed null
   */
  readonly siteHosts?: GatewaySiteHostCheck;
  /**
   * The resets b6p wrote into the user's git config, so it removes only its own.
   * @lastreviewed null
   */
  readonly resets: GitCredentialResets;
  /**
   * Runs git (`git config`, `git var`, `git --version`) and edits config files under git's lock, for
   * reading the config in effect, and setting up and taking out the helper in the user's global config.
   * @lastreviewed null
   */
  readonly gitConfig: GitConfigRunner;
}
