import * as http from "node:http";
import type { AddressInfo } from "node:net";
import type { SecretAccess, SecretGrant, SecretPrincipalType, SecretsErrorCode } from "../secrets/SecretsTypes";

/**
 * One request {@link FakeSecretsTenant} received.
 * @lastreviewed null
 */
export interface FakeSecretsRequest {
  method: string;
  path: string;
  /**
   * The `Authorization` header as sent, if any.
   * @lastreviewed null
   */
  authorization: string | undefined;
  /**
   * The `Cookie` header as sent, if any (the secrets surface must never see a session cookie from b6p).
   * @lastreviewed null
   */
  cookie: string | undefined;
  body: string;
}

/**
 * One token the fake accepts: whose it is, its scopes, and whether its user is an org admin or a super user.
 * @lastreviewed null
 */
interface FakeSecretsToken {
  user: string;
  scopes: string[];
  orgAdmin: boolean;
  superUser: boolean;
}

/**
 * One stored secret. `value` is `null` for a secret copied with an org whose value was never set here.
 * @lastreviewed null
 */
interface FakeSecret {
  value: string | null;
  valueReadable: boolean;
  allowedHosts: string[];
  updatedAt: string;
  updatedBy: string;
}

/**
 * One project, its secrets and its grants.
 * @lastreviewed null
 */
interface FakeProject {
  description: string | null;
  secrets: Map<string, FakeSecret>;
  grants: SecretGrant[];
}

/**
 * A canned answer {@link FakeSecretsTenant.failures} gives instead of the route's own.
 * @lastreviewed null
 */
interface FakeSecretsFailure {
  status: number;
  body?: string;
  headers?: Record<string, string>;
}

/**
 * The contract's project and secret name form.
 * @lastreviewed null
 */
const NAME = /^(?!\.)[A-Za-z0-9_.-]{1,128}$/;

/**
 * The value size limit, in UTF-8 bytes.
 * @lastreviewed null
 */
const MAX_VALUE_BYTES = 64 * 1_024;

/**
 * A refusal the routes throw, answered as the contract's error body.
 * @lastreviewed null
 */
class Refusal {
  constructor(
    readonly status: number,
    readonly code: SecretsErrorCode | null,
    readonly message: string,
    readonly extra: Record<string, string> = {}
  ) {}
}

/**
 * An in-process tenant on `127.0.0.1` (an ephemeral port) answering the tenant secrets REST contract
 * (`/api/v1/secrets`, token lane), for specs in this package and its consumers.
 *
 * Tokens are granted explicitly ({@link grantToken}) with their scopes and their user; a request without a bearer,
 * or with an unknown one, is `401`. A `GET` needs `secrets:read` and anything else `secrets:write`, whatever else the
 * token holds (`mcp` included): `403 SCOPE_MISSING` with `scope`. With {@link enabled} off every route answers
 * `404 NOT_ENABLED`. Access within the tenant follows the project's grants for the token's user (`principalType`
 * `user`, `principalId` the user): a project the user holds no grant on is `404 NOT_FOUND`, a level they lack
 * `403 FORBIDDEN`; changing a secret's `valueReadable` or `allowedHosts` (sending a value that differs from the
 * stored one, or from the defaults `false` and `[]` on create) needs `admin`, as `write` only sets and clears values
 * (`403 FORBIDDEN` otherwise); a super user passes every check, and only org admins and supers create projects (the creator gets
 * `admin`). A project holding secrets is not removed (`409 CONFLICT`); a value over 64 KiB is `413 TOO_LARGE`; a
 * secret with no value reads `404 NOT_SET`. Every answer carries `Cache-Control: no-store`. {@link redirectTo} turns
 * every answer into a `302` there; {@link failures} answers canned responses first.
 * @lastreviewed null
 */
export class FakeSecretsTenant {
  /**
   * When `false`, the tenant has not switched secrets on: every route answers `404 NOT_ENABLED`.
   * @lastreviewed null
   */
  enabled = true;

  /**
   * When set, every request is answered `302` to this URL (which a client must not follow).
   * @lastreviewed null
   */
  redirectTo: string | null = null;

  /**
   * Canned answers given, in order, to the next requests instead of the routes' own.
   * @lastreviewed null
   */
  readonly failures: FakeSecretsFailure[] = [];

  /**
   * Every request received, in arrival order.
   * @lastreviewed null
   */
  readonly requests: FakeSecretsRequest[] = [];

  /**
   * The projects, by name. A spec may add or inspect them directly ({@link addProject}, {@link putSecret}).
   * @lastreviewed null
   */
  readonly projects = new Map<string, FakeProject>();

  /**
   * The most requests ever in flight at once.
   * @lastreviewed null
   */
  maxInFlight = 0;

  private inFlight = 0;
  private readonly tokens = new Map<string, FakeSecretsToken>();

  private constructor(
    private readonly server: http.Server,
    /**
     * The fake's origin, `http://127.0.0.1:<port>`.
     * @lastreviewed null
     */
    readonly url: string
  ) {}

  /**
   * Start a fake tenant on `127.0.0.1` and an ephemeral port.
   * @lastreviewed null
   */
  static async start(): Promise<FakeSecretsTenant> {
    let fake: FakeSecretsTenant | undefined;
    const server = http.createServer((req, res) => {
      if (!fake) {
        res.writeHead(503).end();
        return;
      }
      fake.handle(req, res).catch(() => {
        if (!res.headersSent) {
          res.writeHead(500);
        }
        res.end();
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const { port } = server.address() as AddressInfo;
    fake = new FakeSecretsTenant(server, `http://127.0.0.1:${port}`);
    return fake;
  }

  /**
   * Stop the server and drop its open connections.
   * @lastreviewed null
   */
  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  /**
   * Accept `token` with these scopes, for `options.user` (default `"user"`), replacing any earlier grant.
   * @lastreviewed null
   */
  grantToken(
    token: string,
    scopes: readonly string[],
    options: { user?: string; orgAdmin?: boolean; superUser?: boolean } = {}
  ): void {
    this.tokens.set(token, {
      user: options.user ?? "user",
      scopes: [...scopes],
      orgAdmin: options.orgAdmin ?? false,
      superUser: options.superUser ?? false,
    });
  }

  /**
   * Add a project (replacing one of that name) with these grants.
   * @lastreviewed null
   */
  addProject(name: string, grants: SecretGrant[] = [], description: string | null = null): void {
    this.projects.set(name, { description, secrets: new Map(), grants: [...grants] });
  }

  /**
   * Store a secret directly (`value` `null` for one with no value here), creating its project if needed.
   * @lastreviewed null
   */
  putSecret(
    project: string,
    name: string,
    value: string | null,
    options: { valueReadable?: boolean; allowedHosts?: string[] } = {}
  ): void {
    if (!this.projects.has(project)) {
      this.addProject(project);
    }
    this.projects.get(project)?.secrets.set(name, {
      value,
      valueReadable: options.valueReadable ?? false,
      allowedHosts: options.allowedHosts ?? [],
      updatedAt: new Date().toISOString(),
      updatedBy: "spec",
    });
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    this.inFlight++;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    try {
      const body = await readBody(req);
      const url = new URL(req.url ?? "/", this.url);
      const method = req.method ?? "GET";
      this.requests.push({
        method,
        path: url.pathname,
        authorization: req.headers.authorization,
        cookie: req.headers.cookie,
        body,
      });
      // Every answer is a little late, so overlapping requests would show in maxInFlight.
      await new Promise((resolve) => setTimeout(resolve, 2));
      const canned = this.failures.shift();
      if (canned) {
        res.writeHead(canned.status, { "Cache-Control": "no-store", ...canned.headers }).end(canned.body ?? "");
        return;
      }
      if (this.redirectTo !== null) {
        res.writeHead(302, { Location: this.redirectTo, "Cache-Control": "no-store" }).end();
        return;
      }
      try {
        const answer = this.route(method, url.pathname, body, req.headers.authorization);
        if (answer.body === undefined) {
          res.writeHead(answer.status, { "Cache-Control": "no-store" }).end();
        } else {
          res
            .writeHead(answer.status, { "Content-Type": "application/json", "Cache-Control": "no-store" })
            .end(JSON.stringify(answer.body));
        }
      } catch (error) {
        if (!(error instanceof Refusal)) {
          throw error;
        }
        res
          .writeHead(error.status, { "Content-Type": "application/json", "Cache-Control": "no-store" })
          .end(JSON.stringify({ error: error.message, status: error.status, code: error.code, ...error.extra }));
      }
    } finally {
      this.inFlight--;
    }
  }

  private route(
    method: string,
    path: string,
    body: string,
    authorization: string | undefined
  ): { status: number; body?: unknown } {
    const token = this.authenticate(authorization);
    const scope = method === "GET" ? "secrets:read" : "secrets:write";
    if (!token.scopes.includes(scope)) {
      throw new Refusal(403, "SCOPE_MISSING", `The token does not hold ${scope}.`, { scope });
    }
    if (!this.enabled) {
      throw new Refusal(404, "NOT_ENABLED", "Tenant secrets are not enabled.");
    }
    const parts = path.split("/").map((part) => decodeURIComponent(part));
    // ["", "api", "v1", "secrets", "projects", project?, kind?, name?, extra?]
    if (parts.slice(0, 5).join("/") !== "/api/v1/secrets/projects") {
      throw new Refusal(404, "NOT_FOUND", "No such route.");
    }
    const [projectName, kind, name, extra] = parts.slice(5);
    if (projectName === undefined) {
      if (method === "GET") {
        return { status: 200, body: this.listProjects(token) };
      }
      if (method === "POST") {
        return { status: 201, body: this.createProject(token, body) };
      }
      throw new Refusal(404, "NOT_FOUND", "No such route.");
    }
    const project = this.projects.get(projectName);
    const access = project === undefined ? [] : this.accessOf(token, project);
    if (project === undefined || access.length === 0) {
      throw new Refusal(404, "NOT_FOUND", "No such project.");
    }
    const need = (...levels: SecretAccess[]): void => {
      if (!levels.some((level) => access.includes(level))) {
        throw new Refusal(403, "FORBIDDEN", "The user's grants do not allow this.");
      }
    };
    if (kind === undefined && method === "DELETE") {
      need("admin");
      if (project.secrets.size > 0) {
        throw new Refusal(409, "CONFLICT", "The project still holds secrets.");
      }
      this.projects.delete(projectName);
      return { status: 204 };
    }
    if (kind === "secrets") {
      return this.secretRoute(token, method, project, need, name, extra, body);
    }
    if (kind === "grants") {
      need("admin");
      return this.grantRoute(method, project, name, extra, body);
    }
    throw new Refusal(404, "NOT_FOUND", "No such route.");
  }

  private secretRoute(
    token: FakeSecretsToken,
    method: string,
    project: FakeProject,
    need: (...levels: SecretAccess[]) => void,
    name: string | undefined,
    extra: string | undefined,
    body: string
  ): { status: number; body?: unknown } {
    if (name === undefined) {
      if (method !== "GET") {
        throw new Refusal(404, "NOT_FOUND", "No such route.");
      }
      need("read", "write");
      return {
        status: 200,
        body: [...project.secrets].map(([secretName, secret]) => metadataOf(secretName, secret)),
      };
    }
    if (!NAME.test(name)) {
      throw new Refusal(400, "INVALID", "The secret name is not valid.");
    }
    const secret = project.secrets.get(name);
    if (extra === "value" && method === "GET") {
      need("read");
      if (secret === undefined) {
        throw new Refusal(404, "NOT_FOUND", "No such secret.");
      }
      if (secret.value === null) {
        throw new Refusal(404, "NOT_SET", "The secret has no value in this tenant.");
      }
      return { status: 200, body: { value: secret.value } };
    }
    if (extra !== undefined) {
      throw new Refusal(404, "NOT_FOUND", "No such route.");
    }
    if (method === "PUT") {
      need("write");
      const request = parseJson(body);
      const value = request.value;
      if (value !== undefined && typeof value !== "string") {
        throw new Refusal(400, "INVALID", "The value is not a string.");
      }
      if (secret === undefined && value === undefined) {
        throw new Refusal(400, "INVALID", "A new secret needs a value.");
      }
      if (typeof value === "string" && Buffer.byteLength(value, "utf8") > MAX_VALUE_BYTES) {
        throw new Refusal(413, "TOO_LARGE", "The value is over 64 KiB.");
      }
      const hosts = request.allowedHosts;
      if (hosts !== undefined && (!Array.isArray(hosts) || !hosts.every((h) => typeof h === "string"))) {
        throw new Refusal(400, "INVALID", "The allowed hosts are not a list of strings.");
      }
      const readable = request.valueReadable;
      if (readable !== undefined && typeof readable !== "boolean") {
        throw new Refusal(400, "INVALID", "valueReadable is not a boolean.");
      }
      // Only admin turns on script reads or changes where a reference may go: write alone sets and clears values.
      const currentReadable = secret?.valueReadable ?? false;
      const currentHosts = secret?.allowedHosts ?? [];
      const changesReadable = readable !== undefined && readable !== currentReadable;
      const changesHosts =
        hosts !== undefined && JSON.stringify([...(hosts as string[])]) !== JSON.stringify(currentHosts);
      if (changesReadable || changesHosts) {
        need("admin");
      }
      const next: FakeSecret = {
        value: typeof value === "string" ? value : (secret?.value ?? null),
        valueReadable: readable ?? secret?.valueReadable ?? false,
        allowedHosts: (hosts as string[] | undefined) ?? secret?.allowedHosts ?? [],
        updatedAt: new Date().toISOString(),
        updatedBy: token.user,
      };
      project.secrets.set(name, next);
      return { status: 200, body: metadataOf(name, next) };
    }
    if (method === "DELETE") {
      need("write");
      if (secret === undefined) {
        throw new Refusal(404, "NOT_FOUND", "No such secret.");
      }
      project.secrets.delete(name);
      return { status: 204 };
    }
    throw new Refusal(404, "NOT_FOUND", "No such route.");
  }

  private grantRoute(
    method: string,
    project: FakeProject,
    principalType: string | undefined,
    principalId: string | undefined,
    body: string
  ): { status: number; body?: unknown } {
    if (principalType === undefined && method === "GET") {
      return { status: 200, body: project.grants };
    }
    if (principalType === undefined && method === "PUT") {
      const request = parseJson(body);
      const type = request.principalType;
      const id = request.principalId;
      const access = request.access;
      if (
        (type !== "user" && type !== "group" && type !== "script") ||
        typeof id !== "string" ||
        (access !== "read" && access !== "write" && access !== "admin")
      ) {
        throw new Refusal(400, "INVALID", "The grant is not valid.");
      }
      const grant: SecretGrant = { principalType: type as SecretPrincipalType, principalId: id, access };
      if (!project.grants.some((g) => g.principalType === type && g.principalId === id && g.access === access)) {
        project.grants.push(grant);
      }
      return { status: 200, body: grant };
    }
    if (principalType !== undefined && principalId !== undefined && method === "DELETE") {
      const before = project.grants.length;
      project.grants = project.grants.filter((g) => g.principalType !== principalType || g.principalId !== principalId);
      if (project.grants.length === before) {
        throw new Refusal(404, "NOT_FOUND", "No such grant.");
      }
      return { status: 204 };
    }
    throw new Refusal(404, "NOT_FOUND", "No such route.");
  }

  private authenticate(authorization: string | undefined): FakeSecretsToken {
    const match = /^Bearer (.+)$/.exec(authorization ?? "");
    if (!match) {
      throw new Refusal(401, null, "No access token.");
    }
    const token = this.tokens.get(match[1]);
    if (!token) {
      throw new Refusal(401, null, "The access token is not valid.");
    }
    return token;
  }

  private accessOf(token: FakeSecretsToken, project: FakeProject): SecretAccess[] {
    if (token.superUser) {
      return ["read", "write", "admin"];
    }
    return project.grants
      .filter((grant) => grant.principalType === "user" && grant.principalId === token.user)
      .map((grant) => grant.access);
  }

  private listProjects(token: FakeSecretsToken): unknown[] {
    return [...this.projects]
      .map(([name, project]) => ({ name, description: project.description, access: this.accessOf(token, project) }))
      .filter((project) => project.access.length > 0);
  }

  private createProject(token: FakeSecretsToken, body: string): unknown {
    if (!token.orgAdmin && !token.superUser) {
      throw new Refusal(403, "FORBIDDEN", "Only org admins create projects.");
    }
    const request = parseJson(body);
    const name = request.name;
    if (typeof name !== "string" || !NAME.test(name)) {
      throw new Refusal(400, "INVALID", "The project name is not valid.");
    }
    if (this.projects.has(name)) {
      throw new Refusal(409, "CONFLICT", "A project of that name exists.");
    }
    const description = typeof request.description === "string" ? request.description : null;
    this.addProject(name, [{ principalType: "user", principalId: token.user, access: "admin" }], description);
    return { name, description, access: ["admin"] };
  }
}

/**
 * A secret's metadata as the contract answers it: never the value.
 * @lastreviewed null
 */
function metadataOf(name: string, secret: FakeSecret): unknown {
  return {
    name,
    set: secret.value !== null,
    valueReadable: secret.valueReadable,
    allowedHosts: secret.allowedHosts,
    updatedAt: secret.updatedAt,
    updatedBy: secret.updatedBy,
  };
}

/**
 * A JSON object body, or `400 INVALID`.
 * @lastreviewed null
 */
function parseJson(body: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Falls through to the refusal.
  }
  throw new Refusal(400, "INVALID", "The body is not a JSON object.");
}

/**
 * The whole request body as text.
 * @lastreviewed null
 */
async function readBody(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}
