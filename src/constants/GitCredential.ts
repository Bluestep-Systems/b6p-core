/**
 * Constants for b6p as git's credential helper ({@link GitCredentialService}).
 * @lastreviewed null
 */
export namespace GitCredential {
  /**
   * The username answered with the token. Both git proxies (the platform's and the gateway's) read
   * only the Basic password, but Basic needs a username; this is the one `bsjs-git` sends.
   * @lastreviewed null
   */
  export const USERNAME = "b6p";

  /**
   * The helper command written into git config by default: git runs `<command> get|store|erase`
   * through the shell, so the leading `!` makes it a shell command rather than a
   * `git credential-<name>` program.
   * @lastreviewed null
   */
  export const DEFAULT_HELPER = "!b6p auth git-credential";

  /**
   * The domain BlueStep's sites are served under. When the configured gateway's host is under it, setup routes every
   * `*.<domain>` host to b6p (one `credential.https://*.<domain>.helper` entry), and the helper answers such a host
   * the first time only after the gateway vouches for it. The domain itself never decides who gets the token.
   * @lastreviewed null
   */
  export const SITE_DOMAIN = "bluestep.net";
}
