/**
 * Constants for web-global's gateway (`gateway.bluestep.net`), the origin b6p reaches for
 * knowledge bases and marketplace repos. Paths follow the approved b6p gateway contract: every
 * REST route sits under `/api/v1/<area>`.
 * @lastreviewed null
 */
export namespace Gateway {
  /**
   * The gateway used when the `gatewayUrl` config value is unset.
   * @lastreviewed null
   */
  export const DEFAULT_URL = "https://gateway.bluestep.net";

  /**
   * The prefixes of the platform tokens b6p accepts, stores and sends (web-shared `TokenPrefix`):
   * - `b6p_g_`: a global user's token, as minted since web-global's strict mints;
   * - `b6p_t_`: a tenant's own user's token;
   * - `b6pt_`: the legacy global token, still accepted everywhere (deprecated by the platform, never minted again).
   *
   * Minted tokens are the prefix and 48 lower-case hex characters; b6p checks only the prefix and that the rest is
   * printable ASCII (the alphabet is the platform's business). No prefix is a prefix of another.
   * @lastreviewed null
   */
  export const TOKEN_PREFIXES = ["b6p_g_", "b6p_t_", "b6pt_"] as const;

  /**
   * Prefixes the platform reserves and b6p never accepts as a platform token: `b6p_o_` is for OAuth access tokens.
   * A value with one is still a secret, so it is redacted like the others ({@link SECRET_PREFIXES}).
   * @lastreviewed null
   */
  export const RESERVED_TOKEN_PREFIXES = ["b6p_o_"] as const;

  /**
   * Every prefix that marks a secret: {@link TOKEN_PREFIXES} and {@link RESERVED_TOKEN_PREFIXES}. Anything starting
   * with one (in any letter case) is redacted from messages and refused where an id, alias, page or name belongs.
   * @lastreviewed null
   */
  export const SECRET_PREFIXES = [...TOKEN_PREFIXES, ...RESERVED_TOKEN_PREFIXES] as const;

  /**
   * The legacy prefix alone. Kept for consumers that imported it; core no longer reads it.
   * @deprecated Use {@link TOKEN_PREFIXES} to accept tokens and {@link SECRET_PREFIXES} to recognise secrets.
   * @lastreviewed null
   */
  export const TOKEN_PREFIX = "b6pt_";

  /**
   * How long one gateway request may take before it counts as the gateway being unavailable.
   * @lastreviewed null
   */
  export const REQUEST_TIMEOUT_MS = 30_000;

  /**
   * How long a git request may wait for the gateway's first byte (its response headers) before it
   * counts as the gateway being unavailable. Generous because the gateway may be waking the forge.
   * @lastreviewed null
   */
  export const GIT_FIRST_BYTE_TIMEOUT_MS = 30_000;

  /**
   * How long a git response body may go without yielding any bytes before it counts as the gateway
   * being unavailable. An idle timeout rather than a total one, so a large pack on a slow link is
   * never cut off while it is still arriving.
   * @lastreviewed null
   */
  export const GIT_IDLE_TIMEOUT_MS = 60_000;

  /**
   * The most days from the moment of rotation a refreshable token's rotation may set
   * (`core.gateway.tokens.rotate(idOrAlias, { days })` takes a whole number from 1 to this). The
   * gateway's own cap, by its clock.
   * @lastreviewed null
   */
  export const MAX_REFRESH_DAYS = 365;

  /**
   * The lifetimes a consumer offers as choices for a refreshed token (the web GUI's). Suggestions
   * only: any whole number of days up to {@link MAX_REFRESH_DAYS} is accepted.
   * @lastreviewed null
   */
  export const REFRESH_DAYS = [30, 60, 90, 180, 365] as const;

  /**
   * Device sign-in (`b6p auth login`) and the renewal of the token it makes. The token's scopes, lifetime and name
   * are the gateway's (`mcp, kb:read, kb:push, registry:read, tokens:self`; 90 days; refreshable;
   * `b6p on <host> <yyyy-MM-dd HH:mm>`): b6p asks for none of them.
   * @lastreviewed null
   */
  export namespace SignIn {
    /**
     * The `client` b6p names itself as when it starts a sign-in.
     * @lastreviewed null
     */
    export const CLIENT = "b6p";
    /**
     * The most code points of the computer's name sent as `host` (the gateway cuts to this too).
     * @lastreviewed null
     */
    export const MAX_HOST = 40;
    /**
     * The most code points of `client`, `clientVersion` and `platform`.
     * @lastreviewed null
     */
    export const MAX_LABEL = 32;
    /**
     * A renewal is due when this many days or fewer are left.
     * @lastreviewed null
     */
    export const RENEW_WITHIN_DAYS = 30;
    /**
     * A renewal gives the token this many days from the moment of renewal (the sign-in's own lifetime).
     * @lastreviewed null
     */
    export const RENEW_DAYS = 90;
    /**
     * A due renewal is tried at most once in this long on one computer (unless forced).
     * @lastreviewed null
     */
    export const RENEW_ATTEMPT_INTERVAL_MS = 24 * 60 * 60 * 1_000;
  }

  /**
   * Request headers specific to the gateway contract.
   * @lastreviewed null
   */
  export namespace Headers {
    /**
     * Sent on a token rotation so a retry of it is answered with the first attempt's result
     * instead of rotating again (16–128 visible ASCII characters; b6p sends a UUID).
     * @lastreviewed null
     */
    export const IDEMPOTENCY_KEY = "Idempotency-Key";

    /**
     * Response header of a knowledge-base page route (`/support/docs/…md`, `/console/docs/…md`) naming the
     * commit the page was read at.
     * @lastreviewed null
     */
    export const KNOWLEDGE_BASE_COMMIT = "X-Knowledge-Base-Commit";
  }

  /**
   * The global knowledge base whose pages the gateway serves to anyone, signed out, under
   * {@link Paths.PUBLIC_PAGES} (Docs). Other public knowledge bases have no page route yet.
   * @lastreviewed null
   */
  export const PUBLIC_PAGES_KB = "docs";

  /**
   * REST paths, relative to the gateway origin.
   * @lastreviewed null
   */
  export namespace Paths {
    export const KNOWLEDGE_BASES = "/api/v1/knowledge-bases";
    export const REGISTRY_REPOS = "/api/v1/registry/repos";
    export const REGISTRY_TOMBSTONES = "/api/v1/registry/tombstones";
    /**
     * The per-host check git's credential helper asks (`GET .../{host}`, scope `mcp`): b6p-core's proposal
     * (CU-1k5g91bw241), not yet served by web-global. See {@link GatewaySiteHosts}.
     * @lastreviewed null
     */
    export const GIT_CREDENTIAL_HOSTS = "/api/v1/git-credential/hosts";
    export const GIT = "/api/v1/git";
    export const TOKENS = "/api/v1/tokens";
    /**
     * Device sign-in's start (`POST`, no token): b6p's `b6p auth login`.
     * @lastreviewed null
     */
    export const DEVICE_LOGINS = "/api/v1/device-logins";
    /**
     * Device sign-in's poll (`POST {deviceCode}`, no token).
     * @lastreviewed null
     */
    export const DEVICE_LOGIN_POLL = "/api/v1/device-logins/poll";
    /**
     * The gateway's sign-in options (`GET`, anonymous); `deviceLogin: true` when device sign-in is on.
     * @lastreviewed null
     */
    export const AUTH_OPTIONS = "/api/v1/auth/options";
    /**
     * The gateway's MCP endpoint (streamable HTTP), which takes the same `b6pt_` token with the `mcp` scope.
     * @lastreviewed null
     */
    export const MCP = "/mcp";
    /**
     * Docs' pages as markdown, signed out: `/support/docs/<page>.md` ({@link PUBLIC_PAGES_KB}).
     * @lastreviewed null
     */
    export const PUBLIC_PAGES = "/support/docs";
    /**
     * An internal knowledge base's pages as markdown, with a `kb:read` token: `/console/docs/<name>/<page>.md`.
     * @lastreviewed null
     */
    export const INTERNAL_PAGES = "/console/docs";
  }

  /**
   * The token scopes the gateway checks. b6p reads with `kb:read` / `registry:read` and pushes a
   * knowledge base with `kb:push`. Managing the caller's own tokens needs `tokens:self`.
   * @lastreviewed null
   */
  export namespace Scopes {
    export const KB_READ = "kb:read";
    export const KB_PUSH = "kb:push";
    export const KB_MANAGE = "kb:manage";
    export const REGISTRY_READ = "registry:read";
    export const REGISTRY_PUSH = "registry:push";
    export const MCP = "mcp";
    export const TOKENS_SELF = "tokens:self";
    export const KB_REWRITE = "kb:rewrite";
    /**
     * Reading a tenant's secrets over its `/api/v1/secrets` (checked by the tenant, not the gateway; off by default).
     * @lastreviewed null
     */
    export const SECRETS_READ = "secrets:read";
    /**
     * Changing a tenant's secrets, projects and grants over its `/api/v1/secrets` (checked by the tenant; off by
     * default).
     * @lastreviewed null
     */
    export const SECRETS_WRITE = "secrets:write";
    /**
     * Every scope name the gateway issues. A device sign-in's approval naming anything else is off-contract.
     * @lastreviewed null
     */
    export const KNOWN: readonly string[] = [
      KB_READ,
      KB_PUSH,
      KB_MANAGE,
      KB_REWRITE,
      REGISTRY_READ,
      REGISTRY_PUSH,
      MCP,
      TOKENS_SELF,
      SECRETS_READ,
      SECRETS_WRITE,
    ];
  }
}
