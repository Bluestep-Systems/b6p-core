import { Gateway } from "../constants/Gateway";
import { Http } from "../constants/Http";
import { Err } from "../Err";
import { requestedCredentialHost } from "../gitCredential/hosts";
import type { GatewayClient } from "./GatewayClient";

/**
 * How the caller's account reaches a site the gateway vouched for, as web-global's tenant catalog decides it: a
 * fleet-scope account reaches every site (`fleet`), a reseller-scope one the sites under its reseller (`reseller`), any
 * other one the sites it is vouched into (`vouched`).
 * @lastreviewed null
 */
export type GatewaySiteHostVia = "fleet" | "reseller" | "vouched";

/**
 * The gateway's answer that a host is one of the caller's sites.
 * @lastreviewed null
 */
export interface GatewaySiteHost {
  /**
   * The host asked about, as asked (lowercase, no port).
   * @lastreviewed null
   */
  readonly host: string;
  readonly via: GatewaySiteHostVia;
}

/**
 * The one question git's credential helper asks the gateway about a host: is it a site the stored token's account
 * can sign in to? Implemented by {@link GatewaySiteHosts}; a {@link GitCredentialContext} takes it as an interface so
 * the helper's specs can stand one in.
 * @lastreviewed null
 */
export interface GatewaySiteHostCheck {
  /**
   * The gateway's answer for `host` about the account of `token`, or `null` when it is not one of that account's
   * sites. `token` is the one the caller will hand git, read once by the caller, so the answer is about exactly that
   * token and never about another one stored in between.
   * @throws {Err.GatewayError} the gateway could not say (unavailable, refused the token, answered off contract)
   * @lastreviewed null
   */
  check(host: string, token: string): Promise<GatewaySiteHost | null>;
}

const VIAS: ReadonlySet<string> = new Set<GatewaySiteHostVia>(["fleet", "reseller", "vouched"]);

/**
 * Asks the gateway whether a host is one of the caller's sites, so git's credential helper can answer a BlueStep
 * site it has not seen before (a GitSite's repository, say) without taking a host rule such as `*.bluestep.net` on
 * faith.
 *
 * The request presents the token the caller passes ({@link GatewayClient.sequenceAs}), not a fresh read of the
 * store, so the gateway vouches for exactly the token git will be handed. Every other rule of the client holds: the
 * gateway's origin only, queued, never redirected, and a stored token a sign-in made on another gateway is never
 * sent to the configured one.
 *
 * `GET /api/v1/git-credential/hosts/{host}` with the caller's token (scope `mcp`, the scope git's sign-in to a site
 * needs, so a token git could not use is never vouched for), through {@link GatewayClient} (gateway origin only,
 * queued, never redirected, the token only to its record's gateway): `200 {"host", "via"}` when the account can sign
 * in to that site (`via` is `fleet`, `reseller` or `vouched`), `404` when it cannot or the host is not a site. The
 * answer says nothing about any other host.
 *
 * //HUMAN-REVIEW-NEEDED: this route is b6p-core's proposal (CU-1k5g91bw241); web-global does not serve it yet. Until
 * it does, every check answers 404 and git keeps asking for a password on a site no script pull has reached. Check
 * the contract against web-global's once it exists.
 * @lastreviewed null
 */
export class GatewaySiteHosts implements GatewaySiteHostCheck {
  constructor(private readonly client: GatewayClient) {}

  /**
   * Whether `host` (a bare host, lowercase, no port, as {@link requestedCredentialHost} gives it) is one of the
   * sites of `token`'s account. A host in any other form is never sent and answers `null`.
   *
   * @throws {Err.GatewayUnexpectedResponseError} a `200` whose body is not the contract's, or names another host
   * @throws {Err.GatewayError} any other refusal or failure (the token refused, the gateway unavailable)
   * @lastreviewed null
   */
  async check(host: string, token: string): Promise<GatewaySiteHost | null> {
    if (requestedCredentialHost(host) !== host || host.includes(":")) {
      return null;
    }
    let body: unknown;
    try {
      body = await this.client.sequenceAs(token, (seq) =>
        seq.request(Http.Methods.GET, `${Gateway.Paths.GIT_CREDENTIAL_HOSTS}/${encodeURIComponent(host)}`)
      );
    } catch (error) {
      if (error instanceof Err.GatewayNotFoundError) {
        return null;
      }
      throw error;
    }
    if (
      typeof body !== "object" ||
      body === null ||
      Array.isArray(body) ||
      !("host" in body) ||
      !("via" in body) ||
      body.host !== host ||
      typeof body.via !== "string" ||
      !VIAS.has(body.via)
    ) {
      throw new Err.GatewayUnexpectedResponseError(
        "The gateway's answer about a git credential host is not the shape b6p expects.",
        200,
        null
      );
    }
    return { host, via: body.via as GatewaySiteHostVia };
  }
}
