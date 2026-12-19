import { Http } from "../constants";
import { Err } from "../Err";
import { redactTokenShapes } from "../gateway/GatewayToken";
import type { JsonObject, JsonValue } from "../types";
import { SecretsClient, type SecretsClientOptions, type SecretsSubject } from "./SecretsClient";
import type { SecretsContext } from "./SecretsContext";
import type { SecretsTokenStatus } from "./SecretsTokenStore";
import {
  DEFAULT_SECRET_PROJECT,
  type ResolvedSecret,
  type SecretAccess,
  type SecretAddress,
  type SecretGrant,
  type SecretMetadata,
  type SecretPrincipalType,
  type SecretProject,
  type SecretProjectCreateRequest,
  type SecretSetRequest,
} from "./SecretsTypes";

/**
 * A project or secret name as the contract allows it: letters, digits, `_`, `.` and `-`, 1 to 128 of them, not
 * starting with `.`.
 * @lastreviewed null
 */
const NAME = /^(?!\.)[A-Za-z0-9_.-]{1,128}$/;

/**
 * The longest principal id this client sends (it is opaque; the platform defines its form).
 * @lastreviewed null
 */
const MAX_PRINCIPAL_ID = 512;

/**
 * The contract's base path.
 * @lastreviewed null
 */
const BASE = "/api/v1/secrets/projects";

const ACCESS_LEVELS: readonly SecretAccess[] = ["read", "write", "admin"];
const PRINCIPAL_TYPES: readonly SecretPrincipalType[] = ["user", "group", "script"];

/**
 * Whether `value` is a project or secret name the contract allows.
 * @lastreviewed null
 */
export function isSecretName(value: string): boolean {
  return NAME.test(value);
}

/**
 * Parse a secret reference: `NAME` means `default/NAME`, `PROJECT/NAME` names another project. The refusal never
 * quotes the reference: a value pasted in its place must not reach an error.
 *
 * @param ref the reference
 * @param what how the refusal names it (default `"The secret reference"`)
 * @throws {Err.SecretsArgumentError} when it is not one of those forms, or a part is not a valid name
 * @lastreviewed null
 */
export function parseSecretRef(ref: string, what = "The secret reference"): SecretAddress {
  const parts = ref.split("/");
  if (parts.length === 1 && isSecretName(parts[0])) {
    return { project: DEFAULT_SECRET_PROJECT, name: parts[0] };
  }
  if (parts.length === 2 && isSecretName(parts[0]) && isSecretName(parts[1])) {
    return { project: parts[0], name: parts[1] };
  }
  throw new Err.SecretsArgumentError(
    `${what} is not NAME or PROJECT/NAME, where each part is 1 to 128 letters, digits, "_", "." or "-", not starting with ".".`
  );
}

/**
 * Refuse a project or secret name outside the contract's form, without quoting it.
 * @lastreviewed null
 */
function requireName(value: string, what: string): string {
  if (typeof value !== "string" || !isSecretName(value)) {
    throw new Err.SecretsArgumentError(
      `${what} is not 1 to 128 letters, digits, "_", "." or "-", not starting with "."; nothing was sent.`
    );
  }
  return value;
}

/**
 * The detail of a refusal about `subject`, its names redacted of token shapes.
 * @lastreviewed null
 */
function detailOf(subject: SecretsSubject): Err.SecretsErrorDetail {
  return {
    project: subject.project === undefined ? null : redactTokenShapes(subject.project),
    secretName: subject.name === undefined ? null : redactTokenShapes(subject.name),
  };
}

/**
 * The value as text: a string as is, bytes decoded as UTF-8 (refused when they are not UTF-8).
 * @lastreviewed null
 */
function valueText(value: string | Uint8Array, subject: SecretsSubject): string {
  if (typeof value === "string") {
    return value;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(value);
  } catch {
    throw new Err.SecretsArgumentError("The value is not valid UTF-8; nothing was sent.", detailOf(subject));
  }
}

/**
 * The answer was not what the contract says. Nothing of the answer is quoted: it may hold a value.
 * @lastreviewed null
 */
function offContract(what: string, subject: SecretsSubject): Err.SecretsUnexpectedResponseError {
  return new Err.SecretsUnexpectedResponseError(
    `The tenant's answer to ${what} is not in the form the secrets contract gives.`,
    "off-contract",
    detailOf(subject)
  );
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: JsonValue | undefined): string | null | false {
  if (value === undefined || value === null) {
    return null;
  }
  return typeof value === "string" ? value : false;
}

function parseProject(value: JsonValue | undefined): SecretProject | null {
  if (!isObject(value) || typeof value.name !== "string") {
    return null;
  }
  const description = optionalString(value.description);
  if (description === false) {
    return null;
  }
  const access = value.access === undefined ? [] : value.access;
  if (!Array.isArray(access)) {
    return null;
  }
  // A level this client does not know is dropped, never read as more access.
  const levels = ACCESS_LEVELS.filter((level) => access.includes(level));
  return { name: value.name, description, access: levels };
}

function parseMetadata(value: JsonValue | undefined): SecretMetadata | null {
  if (!isObject(value) || typeof value.name !== "string" || typeof value.set !== "boolean") {
    return null;
  }
  const valueReadable = value.valueReadable === undefined ? false : value.valueReadable;
  const hosts = value.allowedHosts === undefined || value.allowedHosts === null ? [] : value.allowedHosts;
  const updatedAt = optionalString(value.updatedAt);
  const updatedBy = optionalString(value.updatedBy);
  if (
    typeof valueReadable !== "boolean" ||
    !Array.isArray(hosts) ||
    !hosts.every((host) => typeof host === "string") ||
    updatedAt === false ||
    updatedBy === false
  ) {
    return null;
  }
  return {
    name: value.name,
    set: value.set,
    valueReadable,
    allowedHosts: hosts as string[],
    updatedAt,
    updatedBy,
  };
}

function parseGrant(value: JsonValue | undefined): SecretGrant | null {
  if (
    !isObject(value) ||
    typeof value.principalType !== "string" ||
    typeof value.principalId !== "string" ||
    typeof value.access !== "string"
  ) {
    return null;
  }
  const principalType = PRINCIPAL_TYPES.find((type) => type === value.principalType);
  const access = ACCESS_LEVELS.find((level) => level === value.access);
  if (principalType === undefined || access === undefined) {
    return null;
  }
  return { principalType, principalId: value.principalId, access };
}

function parseList<T>(
  answer: JsonValue | undefined,
  parse: (value: JsonValue | undefined) => T | null,
  what: string,
  subject: SecretsSubject
): T[] {
  if (!Array.isArray(answer)) {
    throw offContract(what, subject);
  }
  return answer.map((entry) => {
    const parsed = parse(entry);
    if (parsed === null) {
      throw offContract(what, subject);
    }
    return parsed;
  });
}

/**
 * Refuse a principal type or id this client will not send. The id is opaque but goes into a path: it must be
 * non-empty text without control characters, and neither `.` nor `..` nor holding `/`, so it can never act as a URL
 * path step (`new URL` would resolve a dot segment away). Neither is quoted.
 * @lastreviewed null
 */
function requirePrincipal(type: SecretPrincipalType, id: string): void {
  if (!PRINCIPAL_TYPES.includes(type)) {
    throw new Err.SecretsArgumentError('The principal type is not "user", "group" or "script"; nothing was sent.');
  }
  if (typeof id !== "string" || id.length === 0 || id.length > MAX_PRINCIPAL_ID || /[\u0000-\u001f\u007f]/.test(id)) {
    throw new Err.SecretsArgumentError(
      `The principal id is empty, longer than ${MAX_PRINCIPAL_ID} characters or holds a control character; nothing was sent.`
    );
  }
  if (id === "." || id === ".." || id.includes("/") || id.includes("\\")) {
    throw new Err.SecretsArgumentError(
      'The principal id is "." or "..", or holds "/" or "\\", so it would act as a URL path step; nothing was sent.'
    );
  }
}

/**
 * One URL path segment, percent-encoded. Never a dot segment: names cannot start with `.`
 * ({@link isSecretName}) and principal ids `.` and `..` are refused (`requirePrincipal`). Dots stay unencoded, since
 * a server firewall (Spring Security's, for one) refuses an encoded period.
 * @lastreviewed null
 */
function segment(value: string): string {
  const encoded = encodeURIComponent(value);
  if (encoded === "." || encoded === "..") {
    throw new Err.SecretsArgumentError("A path segment would be a dot segment; nothing was sent.");
  }
  return encoded;
}

/**
 * Tenant secrets (`core.secrets`): a tenant's secrets projects, the secrets in them and their grants, over the
 * tenant's `/api/v1/secrets` surface.
 *
 * Every method takes the tenant's URL first (only its origin is used) and sends the secrets-only token as
 * `Authorization: Bearer` on that request ({@link SecretsClient}), so the tenant checks the token's `secrets:read`
 * (reads) or `secrets:write` (changes) scope on each call. That token is stored apart from the platform token
 * ({@link setToken}, {@link tokenStatus}, {@link forgetToken}), and the platform token is never sent here: nothing
 * that holds the everyday token (the gateway, an MCP client, git) can read secrets with it. Access within the tenant is
 * by grants, per project: `read`, `write` and `admin`, independent of each other.
 *
 * Values pass through: core never caches, logs or quotes one, and never reads stdin; the consumer hands a value to
 * {@link set} and receives one from {@link getValue} or {@link resolve}. A project or secret name the caller gave is
 * checked against the contract's form before anything is sent, and reaches an error only redacted of token shapes.
 * @lastreviewed null
 */
export class SecretsService {
  private readonly client: SecretsClient;

  constructor(
    private readonly ctx: SecretsContext,
    options: SecretsClientOptions = {}
  ) {
    this.client = new SecretsClient(ctx, options);
  }

  /**
   * Store the secrets-only token, replacing any earlier one. It must be a platform token (`b6p_g_`, `b6p_t_`,
   * `b6pt_`) and must not be the stored platform token. Its scopes are not checked here (no request is made): a
   * token without `secrets:read` / `secrets:write` is refused by the tenant (`SCOPE_MISSING`).
   * @throws {Err.SecretsArgumentError} when it is not a platform token or is the platform token; never quoting it
   * @lastreviewed null
   */
  setToken(token: string): Promise<void> {
    return this.ctx.secretsTokenStore.store(token);
  }

  /**
   * Whether a secrets token is stored, its prefix and when it was stored; never the value.
   * @lastreviewed null
   */
  tokenStatus(): Promise<SecretsTokenStatus> {
    return this.ctx.secretsTokenStore.status();
  }

  /**
   * Forget the stored secrets token. Returns whether one was stored.
   * @lastreviewed null
   */
  forgetToken(): Promise<boolean> {
    return this.ctx.secretsTokenStore.forget();
  }

  /**
   * The projects the caller has any grant on (every project, for a super user), with the caller's access on each.
   * @throws {Err.SecretsError} a subclass naming what went wrong
   * @lastreviewed null
   */
  async listProjects(tenant: string): Promise<SecretProject[]> {
    const answer = await this.client.request(tenant, Http.Methods.GET, BASE);
    return parseList(answer, parseProject, "the project list", {});
  }

  /**
   * Create a project (org admins and super users). The tenant gives the creator `admin` on it.
   * @throws {Err.SecretsError} a subclass naming what went wrong (`CONFLICT` when the name is taken)
   * @lastreviewed null
   */
  async createProject(tenant: string, request: SecretProjectCreateRequest): Promise<SecretProject> {
    const name = requireName(request.name, "The project name");
    const subject = { project: name };
    const body: JsonObject = { name };
    if (request.description !== undefined) {
      body.description = request.description;
    }
    const answer = await this.client.request(tenant, Http.Methods.POST, BASE, body, subject);
    const project = parseProject(answer);
    if (project === null) {
      throw offContract("the project create", subject);
    }
    return project;
  }

  /**
   * Remove a project (`admin` on it). The tenant refuses (`CONFLICT`) while the project holds secrets.
   * @throws {Err.SecretsError} a subclass naming what went wrong
   * @lastreviewed null
   */
  async removeProject(tenant: string, project: string): Promise<void> {
    const name = requireName(project, "The project name");
    await this.client.request(tenant, Http.Methods.DELETE, `${BASE}/${segment(name)}`, undefined, { project: name });
  }

  /**
   * The secrets in a project (`read` or `write` on it): metadata only, never values.
   * @throws {Err.SecretsError} a subclass naming what went wrong
   * @lastreviewed null
   */
  async list(tenant: string, project: string = DEFAULT_SECRET_PROJECT): Promise<SecretMetadata[]> {
    const name = requireName(project, "The project name");
    const subject = { project: name };
    const answer = await this.client.request(
      tenant,
      Http.Methods.GET,
      `${BASE}/${segment(name)}/secrets`,
      undefined,
      subject
    );
    return parseList(answer, parseMetadata, "the secret list", subject);
  }

  /**
   * The names of the secrets in a project, in the tenant's order (`read` or `write` on it). A name whose secret has
   * no value here (after an org copy) is included; {@link list} says which.
   * @throws {Err.SecretsError} a subclass naming what went wrong
   * @lastreviewed null
   */
  async names(tenant: string, project: string = DEFAULT_SECRET_PROJECT): Promise<string[]> {
    return (await this.list(tenant, project)).map((secret) => secret.name);
  }

  /**
   * Create or change a secret. Setting or clearing the value needs `write` on its project; changing
   * `valueReadable` or `allowedHosts` needs `admin` on it (or a true super user), else the tenant answers
   * `FORBIDDEN` (`Err.SecretsForbiddenError`). A new secret needs `value`; leaving it out of a change keeps the stored
   * value. Returns the secret's metadata.
   * @throws {Err.SecretsArgumentError} for a name outside the contract's form, or a byte value that is not UTF-8
   * @throws {Err.SecretsError} a subclass naming what the tenant refused (`TOO_LARGE`, `INVALID`, `FORBIDDEN`, ...)
   * @lastreviewed null
   */
  async set(tenant: string, address: SecretAddress, request: SecretSetRequest): Promise<SecretMetadata> {
    const subject = this.subjectOf(address);
    const body: JsonObject = {};
    const sent = request.value === undefined ? undefined : valueText(request.value, subject);
    if (sent !== undefined) {
      body.value = sent;
    }
    if (request.valueReadable !== undefined) {
      body.valueReadable = request.valueReadable;
    }
    if (request.allowedHosts !== undefined) {
      if (!Array.isArray(request.allowedHosts) || !request.allowedHosts.every((host) => typeof host === "string")) {
        throw new Err.SecretsArgumentError(
          "The allowed hosts are not a list of host names; nothing was sent.",
          detailOf(subject)
        );
      }
      body.allowedHosts = [...request.allowedHosts];
    }
    const answer = await this.client.request(tenant, Http.Methods.PUT, this.secretPath(subject), body, subject, sent);
    const metadata = parseMetadata(answer);
    if (metadata === null) {
      throw offContract("the secret write", subject);
    }
    return metadata;
  }

  /**
   * A secret's value (`read` on its project). The tenant audits the read (`SECRET-CLI`). A secret that exists with
   * no value here is `Err.SecretsNotSetError`.
   * @throws {Err.SecretsError} a subclass naming what went wrong
   * @lastreviewed null
   */
  async getValue(tenant: string, address: SecretAddress): Promise<string> {
    const subject = this.subjectOf(address);
    const answer = await this.client.request(
      tenant,
      Http.Methods.GET,
      `${this.secretPath(subject)}/value`,
      undefined,
      subject
    );
    if (!isObject(answer) || typeof answer.value !== "string") {
      throw offContract("the value read", subject);
    }
    return answer.value;
  }

  /**
   * Remove a secret (`write` on its project).
   * @throws {Err.SecretsError} a subclass naming what went wrong
   * @lastreviewed null
   */
  async remove(tenant: string, address: SecretAddress): Promise<void> {
    const subject = this.subjectOf(address);
    await this.client.request(tenant, Http.Methods.DELETE, this.secretPath(subject), undefined, subject);
  }

  /**
   * Read the values of `refs` (each `NAME`, meaning `default/NAME`, or `PROJECT/NAME`), one request at a time, in
   * order; a reference repeated is read once and answered once, at its first place. Every reference is checked
   * before any is read, and the first failure ends the whole read (no partial answer is returned).
   * @throws {Err.SecretsArgumentError} when a reference is malformed (named by its position, never quoted)
   * @throws {Err.SecretsError} a subclass naming what went wrong (`NOT_SET`, `FORBIDDEN`, ...), carrying the project
   *   and secret
   * @lastreviewed null
   */
  async resolve(tenant: string, refs: readonly string[]): Promise<ResolvedSecret[]> {
    const wanted: Array<SecretAddress & { ref: string }> = [];
    const seen = new Set<string>();
    refs.forEach((ref, index) => {
      const address = parseSecretRef(ref, `Secret reference ${index + 1} of ${refs.length}`);
      const key = `${address.project}/${address.name}`;
      if (!seen.has(key)) {
        seen.add(key);
        wanted.push({ ref, ...address });
      }
    });
    const resolved: ResolvedSecret[] = [];
    for (const entry of wanted) {
      resolved.push({ ...entry, value: await this.getValue(tenant, entry) });
    }
    return resolved;
  }

  /**
   * A project's grants (`admin` on it).
   * @throws {Err.SecretsError} a subclass naming what went wrong
   * @lastreviewed null
   */
  async listGrants(tenant: string, project: string): Promise<SecretGrant[]> {
    const name = requireName(project, "The project name");
    const subject = { project: name };
    const answer = await this.client.request(
      tenant,
      Http.Methods.GET,
      `${BASE}/${segment(name)}/grants`,
      undefined,
      subject
    );
    return parseList(answer, parseGrant, "the grant list", subject);
  }

  /**
   * Give a user, group or script one access level on a project (`admin` on it). Levels are independent: granting
   * `write` gives no `read`.
   * @throws {Err.SecretsError} a subclass naming what went wrong
   * @lastreviewed null
   */
  async setGrant(tenant: string, project: string, grant: SecretGrant): Promise<void> {
    const name = requireName(project, "The project name");
    requirePrincipal(grant.principalType, grant.principalId);
    if (!ACCESS_LEVELS.includes(grant.access)) {
      throw new Err.SecretsArgumentError(
        'The access level is not "read", "write" or "admin"; nothing was sent.',
        detailOf({ project: name })
      );
    }
    const body: JsonObject = {
      principalType: grant.principalType,
      principalId: grant.principalId,
      access: grant.access,
    };
    await this.client.request(tenant, Http.Methods.PUT, `${BASE}/${segment(name)}/grants`, body, { project: name });
  }

  /**
   * Remove a principal's grants on a project (`admin` on it).
   * @throws {Err.SecretsError} a subclass naming what went wrong
   * @lastreviewed null
   */
  async removeGrant(
    tenant: string,
    project: string,
    principalType: SecretPrincipalType,
    principalId: string
  ): Promise<void> {
    const name = requireName(project, "The project name");
    requirePrincipal(principalType, principalId);
    await this.client.request(
      tenant,
      Http.Methods.DELETE,
      `${BASE}/${segment(name)}/grants/${segment(principalType)}/${segment(principalId)}`,
      undefined,
      { project: name }
    );
  }

  // The address checked against the contract's form, as a request subject.
  private subjectOf(address: SecretAddress): Required<SecretsSubject> {
    return {
      project: requireName(address.project, "The project name"),
      name: requireName(address.name, "The secret name"),
    };
  }

  private secretPath(subject: Required<SecretsSubject>): string {
    return `${BASE}/${segment(subject.project)}/secrets/${segment(subject.name)}`;
  }
}
