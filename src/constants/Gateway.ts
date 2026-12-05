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
   * Every global-user access token the gateway accepts starts with this.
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
    export const GIT = "/api/v1/git";
    export const TOKENS = "/api/v1/tokens";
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
  }
}
