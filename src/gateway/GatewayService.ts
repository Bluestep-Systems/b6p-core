import { GatewayClient } from "./GatewayClient";
import { GatewayGit } from "./GatewayGit";
import { GatewayKb } from "./GatewayKb";
import { GatewaySiteHosts } from "./GatewaySiteHosts";
import type { GatewayGitOptions } from "./GatewayGit";
import { GatewayMarketplace } from "./GatewayMarketplace";
import type { GatewayContext } from "./GatewayContext";
import { GatewayTokenService, listVia } from "./GatewayTokenService";
import { GatewaySignInService } from "./GatewaySignIn";
import { Err } from "../Err";
import { Gateway } from "../constants/Gateway";
import { Http } from "../constants/Http";

/**
 * Why the gateway's `/mcp` would not take the stored token ({@link GatewayService.mcpCheck}):
 * - `token-missing`: no token is stored (signed out); nothing was sent;
 * - `token-malformed`: what is stored is not a platform token (`b6p_g_`, `b6p_t_` or `b6pt_`); nothing was sent;
 * - `token-invalid`: the gateway did not accept it: it has expired or was revoked (the gateway does not say which);
 * - `scope-missing`: the token lacks a scope `/mcp` needs (`scope` names it when the gateway did);
 * - `not-permitted`: any other 403.
 * @lastreviewed null
 */
export type GatewayMcpProblem =
  "token-missing" | "token-malformed" | "token-invalid" | "scope-missing" | "not-permitted";

/**
 * The stored token's own row, from the caller's token list (needs `tokens:self`).
 * @lastreviewed null
 */
export interface GatewayMcpTokenInfo {
  alias: string;
  scopes: string[];
  /**
   * When it expires, `null` for never.
   * @lastreviewed null
   */
  expiresAt: string | null;
  /**
   * Whether a rotation may give it a new expiry (`core.gateway.tokens.rotate(alias, { days })`).
   * @lastreviewed null
   */
  refreshable: boolean;
}

/**
 * What {@link GatewayService.mcpCheck} found.
 * @lastreviewed null
 */
export interface GatewayMcpCheck {
  /**
   * `true` when `/mcp` took the token.
   * @lastreviewed null
   */
  accepted: boolean;
  /**
   * Why not, when `accepted` is `false`; otherwise `null`.
   * @lastreviewed null
   */
  problem: GatewayMcpProblem | null;
  /**
   * For `scope-missing`: the scope the gateway named, else `null`.
   * @lastreviewed null
   */
  scope: string | null;
  /**
   * The status `/mcp` answered, `null` when nothing was sent.
   * @lastreviewed null
   */
  status: number | null;
  /**
   * The token's own row when it was accepted and may list the caller's tokens (`tokens:self`); otherwise `null`.
   * A consumer reads `expiresAt` and `refreshable` from it to say when to rotate.
   * @lastreviewed null
   */
  token: GatewayMcpTokenInfo | null;
  /**
   * Whether the same token holds the scopes BlueStep's tools need, `null` where it could not be told (the token
   * is missing, malformed or not live; `/mcp` refused it for another reason):
   * - `mcp`: `/mcp` took it (`true`) or refused it for the `mcp` scope (`false`);
   * - `kb:read`: from the token's own row when it may be read, else from a knowledge-base listing (refused for its
   *   scope = `false`).
   * @lastreviewed null
   */
  scopes: { mcp: boolean | null; "kb:read": boolean | null };
}

/**
 * The gateway subsystem: web-global's gateway (`gateway.bluestep.net`), reached for knowledge bases
 * and marketplace repos. It sits beside `core.script` as `core.gateway`.
 *
 * It holds the HTTP {@link client}, the {@link git} layer and the caller's own token management
 * ({@link tokens}); the knowledge-base and marketplace operations are added beside them as their
 * own members. Each is built over that one client, so every REST request made through it, every
 * git operation and every token rotation shares its one-at-a-time queue.
 * @lastreviewed null
 */
export class GatewayService {
  /**
   * The authenticated, sequential HTTP client for the gateway.
   * @lastreviewed null
   */
  readonly client: GatewayClient;

  /**
   * Pure-JS git over the gateway's smart HTTP endpoints (clone, fast-forward pull, status, push).
   * @lastreviewed null
   */
  readonly git: GatewayGit;

  /**
   * Self-service management of the caller's own tokens: list, create, revoke, rotate.
   * @lastreviewed null
   */
  readonly tokens: GatewayTokenService;

  /**
   * Device sign-in (`b6p auth login`), sign-out, renewal of the token a sign-in made, and an offline status of the
   * stored token.
   * @lastreviewed null
   */
  readonly signIn: GatewaySignInService;

  /**
   * Marketplace repos: list and pull a plain working clone (no push).
   * @lastreviewed null
   */
  readonly marketplace: GatewayMarketplace;

  /**
   * Knowledge bases: list, pull into a local folder, push back.
   * @lastreviewed null
   */
  readonly kb: GatewayKb;

  /**
   * Whether a host is one of the caller's sites, for git's credential helper.
   * @lastreviewed null
   */
  readonly siteHosts: GatewaySiteHosts;

  constructor(ctx: GatewayContext, options: { git?: GatewayGitOptions } = {}) {
    this.client = new GatewayClient(ctx);
    this.git = new GatewayGit(ctx, this.client, options.git);
    this.tokens = new GatewayTokenService(this.client, ctx);
    this.signIn = new GatewaySignInService(this.client, this.tokens, ctx);
    this.marketplace = new GatewayMarketplace(this.client, this.git);
    this.kb = new GatewayKb(this.client, this.git);
    this.siteHosts = new GatewaySiteHosts(this.client);
  }

  /**
   * The `Authorization` header for the gateway's `/mcp`, from the stored token, for an MCP client's header
   * helper. Offline and uncached: see {@link GatewayClient.mcpHeaders}.
   *
   * @throws {Err.GatewayConfigError} `url` is given and is not on the gateway's origin
   * @throws {Err.GatewayAuthError} `token-missing` (signed out) or `token-malformed`
   * @lastreviewed null
   */
  mcpHeaders(options: { url?: string } = {}): Promise<{ Authorization: string }> {
    return this.client.mcpHeaders(options);
  }

  /**
   * Whether the gateway's `/mcp` takes the stored token, and why not: signed out, malformed, not live (expired
   * or revoked), a missing scope, or not permitted.
   *
   * `/mcp`'s scope filter passes a token that is not live through (the tool then refuses it), so a `ping` alone
   * proves nothing. Liveness comes from `GET /api/v1/tokens`, whose authenticator checks the token: `401` is
   * `token-invalid`; `200` is live, with the token's own row (expiry, refreshable); a `403` (no `tokens:self`) is
   * live too, the row unknown. Whether it holds `kb:read` comes from that row, or, without one, from `GET
   * /api/v1/knowledge-bases` (a 403 for the scope = no). Only then is `/mcp` asked whether it refuses the token's
   * scope. Every request runs as ONE queue entry with ONE token read, so the verdict, the row and the scopes
   * describe the same token. The token is in no message.
   *
   * @throws {Err.GatewayError} the verdict could not be established: a 404, 429, 5xx, network failure, redirect
   *   or any other answer from any request (`GatewayUnavailableError` for 502/503/504 and the network)
   * @lastreviewed null
   */
  mcpCheck(): Promise<GatewayMcpCheck> {
    const refused = (
      problem: GatewayMcpProblem,
      status: number | null,
      scope: string | null = null,
      scopes: GatewayMcpCheck["scopes"] = { mcp: null, "kb:read": null }
    ): GatewayMcpCheck => ({ accepted: false, problem, scope, status, token: null, scopes });
    return this.client.sequence(async (seq) => {
      try {
        await seq.token();
      } catch (error) {
        if (error instanceof Err.GatewayAuthError && error.reason !== "token-invalid") {
          return refused(error.reason, null);
        }
        throw error;
      }
      let token: GatewayMcpTokenInfo | null = null;
      try {
        const own = (await listVia(seq.request)).find((entry) => entry.current);
        if (own !== undefined) {
          token = { alias: own.alias, scopes: own.scopes, expiresAt: own.expiresAt, refreshable: own.refreshable };
        }
      } catch (error) {
        if (error instanceof Err.GatewayAuthError) {
          return refused("token-invalid", error.status);
        }
        // A 403 comes after the authenticator took the token: live, but its row may not be read.
        if (!(error instanceof Err.GatewayScopeError || error instanceof Err.GatewayNotPermittedError)) {
          throw error;
        }
      }
      // kb:read under the same token: the row says, else a listing is asked (the same seq, so the same token).
      let kbRead: boolean;
      if (token !== null) {
        kbRead = token.scopes.includes("kb:read");
      } else {
        try {
          await seq.request(Http.Methods.GET, Gateway.Paths.KNOWLEDGE_BASES);
          kbRead = true;
        } catch (error) {
          if (error instanceof Err.GatewayAuthError) {
            return refused("token-invalid", error.status);
          }
          if (!(error instanceof Err.GatewayScopeError)) {
            throw error;
          }
          kbRead = false;
        }
      }
      const { refusal, status } = await this.client.mcpProbe(seq);
      if (refusal instanceof Err.GatewayAuthError) {
        return refused("token-invalid", status);
      }
      if (refusal instanceof Err.GatewayScopeError) {
        return refused("scope-missing", status, refusal.scope, {
          mcp: refusal.scope === null || refusal.scope === "mcp" ? false : null,
          "kb:read": kbRead,
        });
      }
      if (refusal !== null) {
        return refused("not-permitted", status, null, { mcp: null, "kb:read": kbRead });
      }
      return { accepted: true, problem: null, scope: null, status, token, scopes: { mcp: true, "kb:read": kbRead } };
    });
  }
}
