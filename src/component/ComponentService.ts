import { graphQlString } from "@bluestep-systems/b6p-core-bsjs-git";
import { ApiEndpoints, Http, MimeTypes } from "../constants";
import { Err } from "../Err";
import { redactTokenShapes } from "../gateway/GatewayToken";
import type { ComponentContext } from "./ComponentContext";

/**
 * A custom component addressed by its git repo URL: the origin that serves it
 * and the repo name that is its identity (the module-federation container name).
 * @lastreviewed null
 */
export interface ComponentRef {
  /** The platform origin, e.g. `https://config.bluestep.net` @lastreviewed null */
  origin: string;
  /** The component's repo name, e.g. `revenue-tile` @lastreviewed null */
  repoName: string;
}

/** Lifecycle of one custom-component build, as the platform reports it. @lastreviewed null */
export type BuildState = "QUEUED" | "RUNNING" | "SUCCEEDED" | "FAILED";

/** One structured build diagnostic from the platform's builder. @lastreviewed null */
export interface BuildDiagnostic {
  severity: "ERROR" | "WARNING" | "INFO";
  /** Repo-relative source path, when the diagnostic has one @lastreviewed null */
  file: string | null;
  line: number | null;
  column: number | null;
  message: string;
}

/**
 * The state of one build of a custom component, mirroring the platform's
 * `ComponentBuildStatus` GraphQL type field for field.
 * @lastreviewed null
 */
export interface ComponentBuildStatus {
  buildId: string;
  ref: string;
  sha: string;
  state: BuildState;
  diagnostics: BuildDiagnostic[];
  /** Builder pod console output; present only for a watchdog-condemned build @lastreviewed null */
  log: string | null;
  /** Same-origin remoteEntry.js URL for this build's artifact; null unless servable @lastreviewed null */
  entryUrl: string | null;
  queuedAt: string | null;
  finishedAt: string | null;
  /** The component's rowVersion after a publish; null from build submits and status reads @lastreviewed null */
  componentRowVersion: number | null;
}

/**
 * Options of {@link ComponentService.build}.
 * @lastreviewed null
 */
export interface ComponentBuildOptions {
  /** The component's git repo URL @lastreviewed null */
  repoUrl: string;
  /** Branch to build; omitted, the platform builds `draft` @lastreviewed null */
  ref?: string;
  /** Poll the build until it ends instead of returning the queued build @lastreviewed null */
  wait?: boolean;
  /**
   * Time between two reads while waiting, in milliseconds (default 3_000). A value that is not a finite number of
   * zero or more falls back to the default.
   * @lastreviewed null
   */
  pollIntervalMs?: number;
  /**
   * How long to wait at most, in milliseconds (default 15 minutes). `0` ends the wait before the first read. A value
   * that is not a finite number of zero or more falls back to the default. When it runs out the wait throws
   * `Err.ComponentBuildTimeoutError`; the build is not cancelled.
   * @lastreviewed null
   */
  timeoutMs?: number;
  /**
   * Ends the wait early: the pending sleep is dropped and the wait rejects with the signal's reason. The build is
   * not cancelled.
   * @lastreviewed null
   */
  signal?: AbortSignal;
}

/**
 * The texts of a component's catalog row: what people and the Build assistant read about it. A publish does not
 * copy them from the repo.
 * @lastreviewed null
 */
export interface ComponentCatalogFields {
  /** The name people see, e.g. `Revenue Tile` @lastreviewed null */
  displayName: string;
  /** One line about the component @lastreviewed null */
  summary: string;
  /** The longer text @lastreviewed null */
  description: string;
  /** Short "use this when" lines @lastreviewed null */
  useCases: string[];
}

/**
 * Options of {@link ComponentService.create}.
 * @lastreviewed null
 */
export interface ComponentCreateOptions extends ComponentCatalogFields {
  /** The org to create it in, `https://<host>` @lastreviewed null */
  origin: string;
  /** The name of its git repo. It cannot be changed later @lastreviewed null */
  repoName: string;
}

/**
 * Options of {@link ComponentService.update}: the component, and the catalog fields to change. A field left out
 * stays as it is; `useCases` replaces the whole list.
 * @lastreviewed null
 */
export interface ComponentUpdateOptions extends Partial<ComponentCatalogFields> {
  /** The component's git repo URL @lastreviewed null */
  repoUrl: string;
}

/**
 * One component as the tenant's catalog has it.
 * @lastreviewed null
 */
export interface ComponentRecord {
  /** The catalog id (`<n>___<n>`) @lastreviewed null */
  id: string;
  displayName: string | null;
  repoName: string | null;
  /** The clone URL the platform gives; null while the component has no repo @lastreviewed null */
  repoUrl: string | null;
  summary: string | null;
  description: string | null;
  useCases: string[];
}

/** A catalog row from the tenant's custom-component catalog. @lastreviewed null */
interface CatalogEntry {
  topId: string;
  repoName: string | null;
}

/** A catalog row as {@link RECORD_FIELDS} asks for it. @lastreviewed null */
interface RecordRow extends CatalogEntry {
  displayName?: string | null;
  gitCloneUrl?: string | null;
  summary?: string | null;
  description?: string | null;
  useCases?: string[] | null;
}

/** One entry of a GraphQL response's `errors`, as far as this service reads it. @lastreviewed null */
interface GqlErrorEntry {
  message?: string;
  path?: unknown;
  extensions?: { code?: string; classification?: string };
}

/** The GraphQL response envelope: data and/or errors. @lastreviewed null */
interface GqlEnvelope<T> {
  data?: T | null;
  errors?: GqlErrorEntry[];
  /** `committed: false` when the platform rolled the request's transaction back @lastreviewed null */
  extensions?: { bluestepTransaction?: { committed?: unknown } };
}

/** The selection set requested for every `ComponentBuildStatus` answer. @lastreviewed null */
const BUILD_STATUS_FIELDS = `buildId ref sha state
  diagnostics { severity file line column message }
  log entryUrl queuedAt finishedAt componentRowVersion`;

/** The selection set requested for every {@link ComponentRecord}. @lastreviewed null */
const RECORD_FIELDS = "topId displayName repoName gitCloneUrl summary description useCases";

/**
 * The error codes the platform gives a create or an update it refused before committing anything. `INTERNAL` is left
 * out on purpose: by itself, an unexpected server error says nothing certain about the write.
 * @lastreviewed null
 */
const REFUSAL_CODES: ReadonlySet<string> = new Set([
  "FORBIDDEN",
  "UNAUTHENTICATED",
  "NOT_FOUND",
  "PRECONDITION",
  "DUPLICATE",
  "CONCURRENT_MODIFICATION",
  "InvalidSyntax",
  "ValidationError",
]);

/**
 * The platform's two refusals of a repo name another component has: the same name, and one that differs only in `.`,
 * `-` and `_`. Both come with the code `PRECONDITION` and no reason, so the words are what tells them apart.
 * @lastreviewed null
 */
const NAME_TAKEN = /already used by another component|collides with an existing component/i;

/** What a component repo URL looks like, for the refusals that name it. @lastreviewed null */
const EXPECTED_URL = "https://<host>/git/component/<name>.git";

/**
 * Custom-component operations against the platform's GraphQL surface: create a
 * component with its repo (`createCustomComponent`), list the catalog
 * (`customComponents`), change the catalog fields (`updateCustomComponent`),
 * submit a build (`buildCustomComponent`), read a build's state
 * (`customComponentBuild`), and publish the current draft
 * (`publishCustomComponent`). The platform owns every gate — this service sends
 * the operation and reports what came back; it never builds or validates
 * locally.
 *
 * An existing component is addressed by its git repo URL
 * (`https://<host>/git/component/<name>.git`): the origin names the tenant, the
 * repo name is resolved to the component's catalog id through the
 * `customComponents` query on first use and cached for the lifetime of this
 * service instance.
 *
 * The component's id is written into each document as a string literal, never
 * declared as a variable: web 26.12.07.00 types id slots `TopId` and refuses an
 * id variable declared `String!` or `ID!`, servers before it have no `TopId`
 * type, and a literal fits both. The id is the platform's own, read from its
 * catalog.
 *
 * A failure of the operation itself is an `Err.ComponentError`: a refusal or a
 * malformed answer is `ComponentOperationError`, an HTTP failure with no GraphQL
 * answer is `ComponentHttpError`. Failures of the session underneath (no
 * credentials, retries used up, a timeout) keep their own `Err.SessionError`
 * classes. No message quotes a URL's user name, password, query or fragment.
 *
 * Everything it needs arrives through the constructor as a
 * {@link ComponentContext} — unlike the script tree it reads no files and keeps
 * no store, so the shared bundle is the whole bundle.
 * @lastreviewed null
 */
export class ComponentService {
  constructor(private readonly ctx: ComponentContext) {}

  /** repoName resolution cache, keyed `origin|repoName`, per service instance. @lastreviewed null */
  private readonly idCache = new Map<string, string>();

  /**
   * Parse a component git repo URL into its {@link ComponentRef}.
   *
   * Accepts `https://<host>/git/component/<name>.git` (the `.git` suffix and a
   * trailing slash are optional). A user name and password in the URL are
   * accepted and dropped: the session's own token is what signs in. Refused: a
   * non-https scheme, any other path (a script repo URL, a bare origin), a query
   * or a fragment, and a name with a percent-escape.
   *
   * No refusal quotes the user name, password, query or fragment, and a value
   * that is not a URL at all is not quoted: either may be a pasted secret.
   * @throws Err.ComponentUrlError when the URL is not a component repo URL
   * @lastreviewed null
   */
  static parseRepoUrl(repoUrl: string): ComponentRef {
    let url: URL;
    try {
      url = new URL(repoUrl);
    } catch {
      throw new Err.ComponentUrlError(`Not a component repo URL: the value is not a URL (expected ${EXPECTED_URL})`);
    }
    // What a refusal may show: scheme, host and path. Never the user name, password, query or fragment.
    const shown = redactTokenShapes(`${url.protocol}//${url.host}${url.pathname}`);
    // Only https gives a usable origin: ssh/git/file URLs have origin "null",
    // and http would carry the session token in the clear.
    if (url.protocol !== "https:") {
      throw new Err.ComponentUrlError(
        `Not a component repo URL: ${shown} uses ${url.protocol.replace(/:$/, "")} (expected ${EXPECTED_URL})`
      );
    }
    if (url.search !== "" || url.hash !== "") {
      throw new Err.ComponentUrlError(
        `Not a component repo URL: ${shown} carries a query or a fragment (expected ${EXPECTED_URL})`
      );
    }
    const match = /^\/git\/component\/([^/]+?)(\.git)?\/?$/.exec(url.pathname);
    if (!match || match[1] === ".git" || match[1] === "." || match[1] === ".." || match[1].includes("%")) {
      throw new Err.ComponentUrlError(`Not a component repo URL: ${shown} (expected ${EXPECTED_URL})`);
    }
    return { origin: url.origin, repoName: match[1] };
  }

  /**
   * Create a component and its git repo, and return its catalog row. The platform checks the name and the caller's
   * permission, and undoes the row when the repo cannot be made. The repo starts with the platform's own scaffold on
   * `draft`.
   *
   * The request is sent once, never repeated: a second one after a lost answer would meet the first one's name.
   * @throws Err.ComponentNameTakenError when another component has the name; no other name is tried
   * @throws Err.ComponentOperationError when the platform refused for another reason; nothing was created
   * @throws Err.ComponentOutcomeUnknownError when the answer does not tell; {@link list} does
   * @throws Err.ComponentUrlError when `origin` is not an https origin
   * @lastreviewed null
   */
  async create(opts: ComponentCreateOptions): Promise<ComponentRecord> {
    const origin = ComponentService.requireOrigin(opts.origin);
    const { repoName, displayName, summary, description, useCases } = opts;
    let created: ComponentRecord;
    try {
      created = await this.writeOnce(
        origin,
        "create",
        repoName,
        "createCustomComponent",
        `mutation Create($inputs: [CreateCustomComponentInput!]!) { createCustomComponent(inputs: $inputs) { ${RECORD_FIELDS} } }`,
        { displayName, repoName, summary, description, useCases, provisionRepo: true }
      );
    } catch (e) {
      if (e instanceof Err.ComponentOperationError && e.messages.some((m) => NAME_TAKEN.test(m))) {
        throw new Err.ComponentNameTakenError(redactTokenShapes(repoName), e.messages, e.codes);
      }
      throw e;
    }
    this.idCache.set(`${origin}|${repoName}`, created.id);
    return created;
  }

  /**
   * The components of the tenant's catalog that the caller may see, in the platform's order (by name). With `name`,
   * only those whose repo name or display name contains it, in any case and with blanks, `.`, `-` and `_` alike: the
   * platform takes two repo names that differ only in those for the same.
   * @throws Err.ComponentUrlError when `origin` is not an https origin
   * @lastreviewed null
   */
  async list(opts: { origin: string; name?: string }): Promise<ComponentRecord[]> {
    const origin = ComponentService.requireOrigin(opts.origin);
    const rows = await this.fetchCatalog<RecordRow>(origin, RECORD_FIELDS);
    const records = rows.map((row) => ComponentService.toRecord(row));
    if (opts.name === undefined) {
      return records;
    }
    const wanted = ComponentService.foldName(opts.name);
    return records.filter((r) =>
      [r.repoName, r.displayName].some((n) => n !== null && ComponentService.foldName(n).includes(wanted))
    );
  }

  /**
   * Change the catalog fields of a component and return its row as the platform now has it. The write carries the
   * version of the row read just before it, so the platform refuses it (`CONCURRENT_MODIFICATION`) when someone else
   * wrote the row in between.
   *
   * The write is sent once, never repeated. Only `ComponentOutcomeUnknownError` leaves the outcome open: every other
   * error, those of the read before the write included, means that nothing was changed.
   * @throws Err.ComponentNotFoundError when the repo name is not in the catalog
   * @throws Err.ComponentOperationError when the platform refused, or the read's answer was malformed
   * @throws Err.ComponentHttpError when the read got no GraphQL answer
   * @throws Err.ComponentOutcomeUnknownError when the write's answer does not tell; {@link list} does
   * @lastreviewed null
   */
  async update(opts: ComponentUpdateOptions): Promise<ComponentRecord> {
    const { origin, repoName } = ComponentService.parseRepoUrl(opts.repoUrl);
    const rows = await this.fetchCatalog<CatalogEntry & { rowVersion?: number }>(origin, "topId repoName rowVersion");
    const row = ComponentService.requireRow(rows, repoName);
    if (typeof row.rowVersion !== "number") {
      throw new Err.ComponentOperationError([`The platform's catalog row for ${repoName} carries no version`]);
    }
    const { displayName, summary, description, useCases } = opts;
    return this.writeOnce(
      origin,
      "update",
      repoName,
      "updateCustomComponent",
      `mutation Update($inputs: [UpdateCustomComponentInput!]!) { updateCustomComponent(inputs: $inputs) { ${RECORD_FIELDS} } }`,
      { topId: row.topId, expectedVersion: row.rowVersion, displayName, summary, description, useCases }
    );
  }

  /**
   * Submit a build of the component's source at `ref` (the platform defaults it
   * to the `draft` working branch) and return the platform's answer: the QUEUED
   * build, or — submits are idempotent per commit — the already active or
   * succeeded build of that commit.
   *
   * With `wait`, polls the build until it reaches a terminal state and returns
   * that instead. A `FAILED` build is returned, not thrown. See
   * {@link ComponentBuildOptions} for the wait's limits.
   * @throws Err.ComponentBuildTimeoutError when the wait runs out; the build is not cancelled
   * @lastreviewed null
   */
  async build(opts: ComponentBuildOptions): Promise<ComponentBuildStatus> {
    const component = ComponentService.parseRepoUrl(opts.repoUrl);
    const id = await this.resolveComponentId(component);
    return this.evictingOnRefusal(component, async () => {
      // Sent with the session's normal retries: a submit is idempotent per commit, so a repeat after a lost answer
      // returns the build the first one queued.
      const submitted = ComponentService.requireResult(
        "buildCustomComponent",
        (
          await this.gql<{ buildCustomComponent: ComponentBuildStatus }>(
            component.origin,
            `mutation Build($ref: String) { buildCustomComponent(id: ${graphQlString(id)}, ref: $ref) { ${BUILD_STATUS_FIELDS} } }`,
            { ref: opts.ref ?? null }
          )
        ).buildCustomComponent
      );
      if (!opts.wait || submitted.state === "SUCCEEDED" || submitted.state === "FAILED") {
        return submitted;
      }
      return this.waitForBuild(component, id, submitted, opts.pollIntervalMs, opts.timeoutMs, opts.signal);
    });
  }

  /**
   * The build to report on: the newest build of the exact `sha` when given,
   * else the component's newest build overall. Null when nothing was ever
   * built.
   * @lastreviewed null
   */
  async status(opts: { repoUrl: string; sha?: string }): Promise<ComponentBuildStatus | null> {
    const component = ComponentService.parseRepoUrl(opts.repoUrl);
    const id = await this.resolveComponentId(component);
    return this.evictingOnRefusal(component, () => this.fetchStatus(component.origin, id, opts.sha ?? null));
  }

  /**
   * Publish the component's current draft. The platform requires a SUCCEEDED
   * build of exactly the draft's current commit — publish never builds — and
   * answers the published build. A refusal (no build, stale build, artifact
   * aged out, no permission) arrives as a GraphQL error and is thrown with the
   * platform's own explanation and codes.
   *
   * The request is sent once, never repeated: the draft can move between two
   * tries, and a second try would then act on another commit than the first. A
   * transport failure here means the outcome is unknown; {@link status} tells.
   * @lastreviewed null
   */
  async publish(opts: { repoUrl: string }): Promise<ComponentBuildStatus> {
    const component = ComponentService.parseRepoUrl(opts.repoUrl);
    const id = await this.resolveComponentId(component);
    return this.evictingOnRefusal(component, async () =>
      ComponentService.requireResult(
        "publishCustomComponent",
        (
          await this.gql<{ publishCustomComponent: ComponentBuildStatus }>(
            component.origin,
            `mutation Publish { publishCustomComponent(id: ${graphQlString(id)}) { ${BUILD_STATUS_FIELDS} } }`,
            {},
            0
          )
        ).publishCustomComponent
      )
    );
  }

  /**
   * Resolve a {@link ComponentRef} to the component's catalog id through the
   * tenant's `customComponents` catalog, cached per origin+name for this
   * service instance. An unknown name throws naming the names that do exist,
   * since the caller most likely holds a clone whose component was renamed or
   * deleted.
   * @throws Err.ComponentUrlError when `ref.origin` is not an https origin
   * @lastreviewed null
   */
  async resolveComponentId(ref: ComponentRef): Promise<string> {
    const origin = ComponentService.requireOrigin(ref.origin);
    const cacheKey = `${origin}|${ref.repoName}`;
    const cached = this.idCache.get(cacheKey);
    if (cached) {
      return cached;
    }
    const hit = ComponentService.requireRow(await this.fetchCatalog(origin, "topId repoName"), ref.repoName);
    this.idCache.set(cacheKey, hit.topId);
    return hit.topId;
  }

  /**
   * The bare https origin of a value a public method takes directly, which re-establishes what
   * {@link parseRepoUrl} guarantees the other operations: https only (a plaintext origin would carry the session's
   * token in the clear), with no user name, password or path. The value is not quoted in the refusal.
   * @throws Err.ComponentUrlError when it is not an https URL
   * @lastreviewed null
   */
  private static requireOrigin(value: string): string {
    try {
      const url = new URL(value);
      if (url.protocol === "https:") {
        return url.origin;
      }
    } catch {
      // Not a URL: refused below, like a URL of another scheme.
    }
    throw new Err.ComponentUrlError("Not a component origin (expected https://<host>)");
  }

  /** The tenant's catalog, each row with `fields`. @lastreviewed null */
  private async fetchCatalog<R extends CatalogEntry = CatalogEntry>(origin: string, fields: string): Promise<R[]> {
    const data = await this.gql<{ customComponents: R[] }>(
      origin,
      `query Catalog { customComponents { ${fields} } }`,
      {}
    );
    return ComponentService.requireResult("customComponents", data.customComponents);
  }

  /**
   * The catalog row of exactly this repo name, with an id.
   * @throws Err.ComponentNotFoundError naming the repo names that do exist
   * @lastreviewed null
   */
  private static requireRow<R extends CatalogEntry>(catalog: readonly R[], repoName: string): R {
    const hit = catalog.find((c) => c.repoName === repoName);
    if (!hit) {
      const known = catalog.map((c) => c.repoName).filter((n): n is string => typeof n === "string");
      throw new Err.ComponentNotFoundError(repoName, known);
    }
    if (typeof hit.topId !== "string" || hit.topId === "") {
      throw new Err.ComponentOperationError([`The platform's catalog row for ${repoName} carries no id`]);
    }
    return hit;
  }

  /**
   * A catalog row as this service hands it out.
   * @throws Err.ComponentOperationError when the row has no id
   * @lastreviewed null
   */
  private static toRecord(row: RecordRow | null | undefined): ComponentRecord {
    if (typeof row?.topId !== "string" || row.topId === "") {
      throw new Err.ComponentOperationError(["The platform answered a component with no id"]);
    }
    return {
      id: row.topId,
      displayName: row.displayName ?? null,
      repoName: row.repoName ?? null,
      repoUrl: row.gitCloneUrl ?? null,
      summary: row.summary ?? null,
      description: row.description ?? null,
      useCases: row.useCases ?? [],
    };
  }

  /** A name as {@link list} compares it. @lastreviewed null */
  private static foldName(name: string): string {
    return name.replace(/[\s.-]/g, "_").toLowerCase();
  }

  /**
   * Send one create or update of one component, once, and read the row it answers.
   *
   * What fails before it is sent (no sign-in, no connection) is thrown as it is. After that only a refusal that is
   * certain to have written nothing is thrown as the platform's; everything else is an unknown outcome.
   * @param field The mutation's root field, which answers a list of one row
   * @param input The one entry of the mutation's `$inputs`
   * @lastreviewed null
   */
  private async writeOnce(
    origin: string,
    operation: "create" | "update",
    repoName: string,
    field: string,
    query: string,
    input: Record<string, unknown>
  ): Promise<ComponentRecord> {
    await this.warmUp(origin);
    try {
      const data = await this.post<Record<string, RecordRow[] | null | undefined>>(
        origin,
        query,
        { inputs: [input] },
        0,
        true
      );
      return ComponentService.toRecord(ComponentService.requireResult(field, data[field])[0]);
    } catch (e) {
      if (e instanceof Err.ComponentOperationError && e.nothingWritten) {
        throw e;
      }
      throw new Err.ComponentOutcomeUnknownError(
        operation,
        redactTokenShapes(repoName),
        ComponentService.firstLine(e),
        e
      );
    }
  }

  /**
   * Poll `customComponentBuild` for the submitted build's sha until it reports
   * a terminal state. Progress goes to the logger per observed transition, not
   * per poll, so a quiet build logs twice rather than two hundred times.
   *
   * The platform answers the newest build of the sha. A build id other than the
   * one being watched is therefore a newer build of the same commit (someone
   * submitted it again, after a failure): the wait moves to that one.
   *
   * A read that fails in transport (a 5xx with no GraphQL answer, the session's
   * retries used up, a timeout) does not end the wait: the build goes on, so
   * the next read is tried, up to {@link MAX_FAILED_READS} in a row.
   * @lastreviewed null
   */
  private async waitForBuild(
    component: ComponentRef,
    id: string,
    submitted: ComponentBuildStatus,
    pollIntervalMs = ComponentService.DEFAULT_POLL_INTERVAL_MS,
    timeoutMs = ComponentService.DEFAULT_BUILD_TIMEOUT_MS,
    signal?: AbortSignal
  ): Promise<ComponentBuildStatus> {
    // A NaN or infinite budget would otherwise never reach the deadline.
    const budget = Number.isFinite(timeoutMs) && timeoutMs >= 0 ? timeoutMs : ComponentService.DEFAULT_BUILD_TIMEOUT_MS;
    const interval =
      Number.isFinite(pollIntervalMs) && pollIntervalMs >= 0
        ? pollIntervalMs
        : ComponentService.DEFAULT_POLL_INTERVAL_MS;
    const deadline = Date.now() + budget;
    let buildId = submitted.buildId;
    let lastState: BuildState = submitted.state;
    let failedReads = 0;
    this.ctx.logger.info(`Build ${buildId} of ${component.repoName}@${submitted.sha}: ${lastState}`);
    for (;;) {
      signal?.throwIfAborted();
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Err.ComponentBuildTimeoutError(component.repoName, submitted.sha, buildId, lastState, budget);
      }
      // Clamped so the last sleep ends at the deadline and is followed by one final poll rather than overshooting
      // by a whole interval, and to the longest delay a timer takes (a longer one fires at once).
      await ComponentService.sleep(Math.min(interval, remaining, ComponentService.MAX_TIMER_MS), signal);
      let current: ComponentBuildStatus | null;
      try {
        current = await this.fetchStatus(component.origin, id, submitted.sha);
        failedReads = 0;
      } catch (e) {
        if (!ComponentService.isTransportFailure(e) || ++failedReads > ComponentService.MAX_FAILED_READS) {
          throw e;
        }
        this.ctx.logger.warn(
          `Reading build ${buildId} failed (${failedReads} in a row), reading again: ${ComponentService.firstLine(e)}`
        );
        continue;
      }
      if (!current) {
        // The read raced the new record; read again.
        continue;
      }
      if (current.buildId !== buildId) {
        this.ctx.logger.info(
          `Build ${buildId} of ${component.repoName}@${current.sha} was replaced by build ${current.buildId}; waiting on that one`
        );
        buildId = current.buildId;
        lastState = current.state;
        this.ctx.logger.info(`Build ${buildId} of ${component.repoName}@${current.sha}: ${lastState}`);
      } else if (current.state !== lastState) {
        lastState = current.state;
        this.ctx.logger.info(`Build ${buildId} of ${component.repoName}@${current.sha}: ${lastState}`);
      }
      if (current.state === "SUCCEEDED" || current.state === "FAILED") {
        return current;
      }
    }
  }

  private async fetchStatus(origin: string, id: string, sha: string | null): Promise<ComponentBuildStatus | null> {
    const data = await this.gql<{ customComponentBuild: ComponentBuildStatus | null }>(
      origin,
      `query Status($sha: String) { customComponentBuild(id: ${graphQlString(id)}, sha: $sha) { ${BUILD_STATUS_FIELDS} } }`,
      { sha }
    );
    // This root field is nullable, so null is an answer ("never built") — but a
    // MISSING field is a malformed envelope and must not read as never-built.
    if (!("customComponentBuild" in data)) {
      throw new Err.ComponentOperationError(["The platform answered without a customComponentBuild result"]);
    }
    return data.customComponentBuild;
  }

  /**
   * Sign in when the session has expired, before a request that must not be repeated: it cannot lean on
   * `csrfFetch`'s retry to recover a stale session, and fetching the CSRF token first logs in, so the one POST
   * finds a live session.
   * @lastreviewed null
   */
  private async warmUp(origin: string): Promise<void> {
    await this.ctx.sessionManager.fetch(new URL(ApiEndpoints.CSRF_TOKEN, origin));
  }

  /**
   * {@link post}, after {@link warmUp} for a request that must not be repeated (`retries` 0).
   * @lastreviewed null
   */
  private async gql<T>(
    origin: string,
    query: string,
    variables: Record<string, unknown>,
    retries?: number
  ): Promise<T> {
    if (retries === 0) {
      await this.warmUp(origin);
    }
    return this.post<T>(origin, query, variables, retries);
  }

  /**
   * POST one GraphQL operation to the origin's `/gql` through the managed
   * session (`csrfFetch`) and return its `data`.
   *
   * The body is read before the status: the platform sends its GraphQL errors
   * with a non-200 status too (an internal error is a 500 with `errors`), and
   * those are the platform's answer, not a transport failure.
   * @param retries Passed to the session manager's retrying fetch; `0` for a request that must not be repeated
   * after a failure (`csrfFetch` still sends once more a request the server refused as anonymous: it did not run)
   * @param rowWrite Whether the operation only writes catalog rows, in the request's one transaction, so that a refusal
   * means nothing was written. Never for a publish: it moves a git branch first, and can be refused after that
   * @throws Err.ComponentOperationError with the platform's messages and codes on any GraphQL error, and with this
   * client's own diagnosis on a 200 that is no GraphQL answer
   * @throws Err.ComponentHttpError on a non-OK answer that carries no GraphQL errors
   * @lastreviewed null
   */
  private async post<T>(
    origin: string,
    query: string,
    variables: Record<string, unknown>,
    retries?: number,
    rowWrite = false
  ): Promise<T> {
    const response = await this.ctx.sessionManager.csrfFetch(
      new URL(ApiEndpoints.GQL, origin),
      {
        method: Http.Methods.POST,
        headers: {
          [Http.Headers.CONTENT_TYPE]: MimeTypes.APPLICATION_JSON,
        },
        body: JSON.stringify({ query, variables }),
      },
      retries
    );
    const text = await response.text();
    let parsed: unknown;
    let isJson = true;
    try {
      parsed = JSON.parse(text);
    } catch {
      isJson = false;
    }
    // `null`, arrays and primitives parse as valid JSON but are no envelope.
    const envelope =
      isJson && typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
        ? (parsed as GqlEnvelope<T>)
        : undefined;
    if (envelope && Array.isArray(envelope.errors) && envelope.errors.length > 0) {
      const messages = envelope.errors.map((e) =>
        typeof e?.message === "string" && e.message !== "" ? e.message : "The platform sent an error with no message"
      );
      const codes = envelope.errors
        .map((e) => e?.extensions?.code ?? e?.extensions?.classification)
        .filter((c): c is string => typeof c === "string");
      throw new Err.ComponentOperationError(messages, {
        fromPlatform: true,
        codes: [...new Set(codes)],
        nothingWritten:
          rowWrite &&
          (envelope.extensions?.bluestepTransaction?.committed === false ||
            envelope.errors.every((e) => ComponentService.isRefusal(e))),
      });
    }
    if (!response.ok) {
      throw new Err.ComponentHttpError(response.status, redactTokenShapes(text.slice(0, 300)));
    }
    if (!isJson) {
      // A 200 that isn't JSON is a proxy or login page, not a GraphQL answer.
      throw new Err.ComponentOperationError(["The platform answered 200 with a body that is not JSON"]);
    }
    if (!envelope) {
      throw new Err.ComponentOperationError(["The platform answered 200 with a body that is not a GraphQL envelope"]);
    }
    if (envelope.data === null || envelope.data === undefined) {
      throw new Err.ComponentOperationError(["The platform answered neither data nor errors"]);
    }
    return envelope.data;
  }

  /**
   * Whether one GraphQL error is a refusal of the whole operation, made before anything was committed. An error whose
   * `path` goes below the root field is about reading the result, which comes after the write.
   * @lastreviewed null
   */
  private static isRefusal(e: GqlErrorEntry | null | undefined): boolean {
    const code = e?.extensions?.code ?? e?.extensions?.classification;
    const belowRoot = Array.isArray(e?.path) && e.path.length > 1;
    return typeof code === "string" && REFUSAL_CODES.has(code) && !belowRoot;
  }

  /**
   * The non-null answer a GraphQL root field declared `!` must carry; a missing
   * or null one is a malformed envelope, not a result.
   * @lastreviewed null
   */
  private static requireResult<T>(field: string, value: T | null | undefined): T {
    if (value === null || value === undefined) {
      throw new Err.ComponentOperationError([`The platform answered without a ${field} result`]);
    }
    return value;
  }

  /**
   * Run `op`, and when the platform refuses it, evict the component's cached
   * catalog id first — a component deleted and recreated under the same repo
   * name gets a new id, and a stale entry would otherwise refuse forever in a
   * long-lived service (the VS Code extension holds one for the whole session).
   * Only a refusal the platform sent evicts; a malformed answer says nothing
   * about the id.
   * @lastreviewed null
   */
  private async evictingOnRefusal<T>(component: ComponentRef, op: () => Promise<T>): Promise<T> {
    try {
      return await op();
    } catch (e) {
      if (e instanceof Err.ComponentOperationError && e.fromPlatform) {
        this.idCache.delete(`${component.origin}|${component.repoName}`);
      }
      throw e;
    }
  }

  /**
   * Whether a failed status read says nothing about the build: the answer never arrived or came from something in
   * front of the platform.
   * @lastreviewed null
   */
  private static isTransportFailure(e: unknown): boolean {
    return (
      (e instanceof Err.ComponentHttpError && e.status >= 500) ||
      e instanceof Err.RetryAttemptsExhaustedError ||
      e instanceof Err.RequestTimeoutError
    );
  }

  /**
   * The first line of an error's message, with anything shaped like a token masked: a session error's message can
   * be a whole stack.
   * @lastreviewed null
   */
  private static firstLine(e: unknown): string {
    const message = e instanceof Error ? e.message : String(e);
    return redactTokenShapes(message.split("\n")[0]);
  }

  /**
   * Wait `ms`, or reject with the signal's reason as soon as it aborts. The timer is cleared on abort and the
   * listener removed when the timer fires, so nothing is left behind either way.
   * @lastreviewed null
   */
  private static sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      const onAbort = (): void => {
        clearTimeout(timer);
        reject(signal?.reason);
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  /** Poll spacing while waiting on a build. @lastreviewed null */
  private static readonly DEFAULT_POLL_INTERVAL_MS = 3_000;

  /**
   * Overall wait budget for `build --wait`. Generous on purpose: a build is one
   * Kubernetes Job including image pull and queue time, and the platform's own
   * watchdog condemns a dead Job well inside this window.
   * @lastreviewed null
   */
  private static readonly DEFAULT_BUILD_TIMEOUT_MS = 15 * 60_000;

  /** The longest delay `setTimeout` takes; a longer one fires after 1 ms. @lastreviewed null */
  private static readonly MAX_TIMER_MS = 2_147_483_647;

  /** How many status reads in a row may fail in transport before the wait gives up. @lastreviewed null */
  private static readonly MAX_FAILED_READS = 5;
}
