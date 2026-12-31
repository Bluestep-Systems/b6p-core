/**
 * The project every tenant has, which a bare secret name (`KEY`, no `project/`) means.
 * @lastreviewed null
 */
export const DEFAULT_SECRET_PROJECT = "default";

/**
 * One access level on a secrets project. Levels are independent: `write` does not imply `read`, and only `admin`
 * (and super users) may change a project's grants.
 * @lastreviewed null
 */
export type SecretAccess = "read" | "write" | "admin";

/**
 * Who a grant is for: a user, a group or a script (one grant per script, shared by its draft and published versions).
 * @lastreviewed null
 */
export type SecretPrincipalType = "user" | "group" | "script";

/**
 * The error codes the tenant's `/api/v1/secrets` answers carry (`{"error", "status", "code"}`).
 * @lastreviewed null
 */
export type SecretsErrorCode =
  | "NOT_ENABLED"
  | "NOT_FOUND"
  | "NOT_SET"
  | "FORBIDDEN"
  | "SCOPE_MISSING"
  | "KEY_MISSING"
  | "INVALID"
  | "CONFLICT"
  | "TOO_LARGE";

/**
 * A secrets project the caller has any grant on (a super user sees every project).
 * @lastreviewed null
 */
export interface SecretProject {
  name: string;
  description: string | null;
  /**
   * The caller's own access levels on it. A level this client does not know is left out, never read as more.
   * @lastreviewed null
   */
  access: SecretAccess[];
}

/**
 * What {@link SecretsService.createProject} sends.
 * @lastreviewed null
 */
export interface SecretProjectCreateRequest {
  name: string;
  description?: string;
}

/**
 * One secret's metadata. The value is never part of it.
 * @lastreviewed null
 */
export interface SecretMetadata {
  name: string;
  /**
   * `false` for a secret whose structure was copied with an org but whose value was never set here.
   * @lastreviewed null
   */
  set: boolean;
  /**
   * Whether scripts may read the value (`B.secret.get`); off by default, so scripts hold only a reference.
   * @lastreviewed null
   */
  valueReadable: boolean;
  /**
   * The hosts a script may send a reference to; empty for no restriction.
   * @lastreviewed null
   */
  allowedHosts: string[];
  updatedAt: string | null;
  updatedBy: string | null;
}

/**
 * What {@link SecretsService.set} sends. `value` is required when the secret does not exist yet; left out, the
 * stored value stays and only the other fields change. `write` on the project sets and clears values only: changing
 * `valueReadable` or `allowedHosts` needs `admin` on it (or a true super user), else the tenant answers `FORBIDDEN`.
 * @lastreviewed null
 */
export interface SecretSetRequest {
  /**
   * The value, as text or as UTF-8 bytes (which must decode as UTF-8). Core never reads stdin itself: the
   * consumer passes what it read.
   * @lastreviewed null
   */
  value?: string | Uint8Array;
  /**
   * Whether scripts may read the value (`B.secret.get`). Changing it needs `admin` on the project.
   * @lastreviewed null
   */
  valueReadable?: boolean;
  /**
   * The hosts a script may send a reference to (empty for no restriction). Changing it needs `admin` on the project.
   * @lastreviewed null
   */
  allowedHosts?: string[];
}

/**
 * One grant on a secrets project. `principalId` is opaque to clients: the platform defines its form.
 * @lastreviewed null
 */
export interface SecretGrant {
  principalType: SecretPrincipalType;
  principalId: string;
  access: SecretAccess;
}

/**
 * A secret's address: its project and its name. Both are case-sensitive.
 * @lastreviewed null
 */
export interface SecretAddress {
  project: string;
  name: string;
}

/**
 * One secret {@link SecretsService.resolve} read: the reference as given, its address and its value.
 * @lastreviewed null
 */
export interface ResolvedSecret extends SecretAddress {
  ref: string;
  value: string;
}
