import { graphQlString } from "@bluestep-systems/b6p-core-bsjs-git";
import { ApiEndpoints, Http, MimeTypes } from "../constants";
import { Err } from "../Err";
import { redactTokenShapes } from "../gateway/GatewayToken";
import type { GitSiteContext } from "./GitSiteContext";

/**
 * A general git repository addressed by its URL: the origin that serves it and the repo name that GitSites name in
 * their source as `forge:<name>`.
 * @lastreviewed null
 */
export interface GitSiteRepoRef {
  /** The platform origin, e.g. `https://config.bluestep.net` @lastreviewed null */
  origin: string;
  /** The repository's name, e.g. `marketing-site` @lastreviewed null */
  repoName: string;
}

/** Where a GitSite's deploy stands, as the platform reports it. @lastreviewed null */
export type GitSiteDeployState = "NOT_DEPLOYED" | "PENDING" | "DEPLOYED" | "FAILED";

/**
 * A GitSite's deploy, mirroring the platform's `GitSiteDeployStatus` GraphQL type field for field.
 * @lastreviewed null
 */
export interface GitSiteDeployStatus {
  /** The GitSite's topId @lastreviewed null */
  siteId: string;
  state: GitSiteDeployState;
  /** The configured source: `forge:<name>` or `https://github.com/<owner>/<repo>` @lastreviewed null */
  source: string;
  /** The configured ref, or the source's default branch @lastreviewed null */
  ref: string;
  /** The commit the site serves; null before its first successful deploy @lastreviewed null */
  deployedCommit: string | null;
  /** Why the last deploy failed; null unless the state is FAILED @lastreviewed null */
  error: string | null;
}

/**
 * Limits of the wait helpers ({@link GitSiteService.waitForDeploy}, {@link GitSiteService.waitForDeploys}).
 * @lastreviewed null
 */
export interface GitSiteWaitOptions {
  /**
   * Time between two reads, in milliseconds (default 2_000). A value that is not a finite number of zero or more
   * falls back to the default.
   * @lastreviewed null
   */
  pollIntervalMs?: number;
  /**
   * How long to wait at most, in milliseconds (default 10 minutes). `0` reads once and returns. A value
   * that is not a finite number of zero or more falls back to the default. When it runs out the wait returns the last
   * status read, still not ended (see {@link isGitSiteDeployEnded}); the deploy is not cancelled.
   * @lastreviewed null
   */
  timeoutMs?: number;
  /**
   * Ends the wait early: the pending sleep is dropped and the wait rejects with the signal's reason. The deploy is
   * not cancelled.
   * @lastreviewed null
   */
  signal?: AbortSignal;
}

/** One entry of a GraphQL response's `errors`, as far as this service reads it. @lastreviewed null */
interface GqlErrorEntry {
  message?: string;
  extensions?: { code?: string; classification?: string };
}

/** The GraphQL response envelope: data and/or errors. @lastreviewed null */
interface GqlEnvelope<T> {
  data?: T | null;
  errors?: GqlErrorEntry[];
}

/** The selection set requested for every `GitSiteDeployStatus` answer. @lastreviewed null */
const STATUS_FIELDS = "siteId state source ref deployedCommit error";

/** What a general repo URL looks like, for the refusals that name it. @lastreviewed null */
const EXPECTED_URL = "https://<host>/git/general/<name>.git";

/**
 * Whether a deploy has finished: `DEPLOYED` or `FAILED`. `PENDING` is under way and `NOT_DEPLOYED` has not started.
 * @lastreviewed null
 */
export function isGitSiteDeployEnded(status: Pick<GitSiteDeployStatus, "state">): boolean {
  return status.state === "DEPLOYED" || status.state === "FAILED";
}

/**
 * GitSite deploys against the platform's GraphQL surface: queue a deploy of one site (`deployGitSite`) or of every
 * site fed by a BlueStep Git repository (`deployGitSitesFromRepo`), and read a site's deploy status
 * (`gitSiteDeployStatus`). The platform owns every gate (the caller's rights, whether the id is a GitSite); this
 * service sends the operation and reports what came back.
 *
 * A deploy is asynchronous: the mutations answer `PENDING`, and {@link waitForDeploy} polls until `DEPLOYED` or
 * `FAILED`. A `FAILED` deploy is returned, not thrown.
 *
 * Both mutations are sent once, never repeated: a repeat after a lost answer would queue a second deploy, possibly of
 * another commit. A transport failure there means the outcome is unknown; {@link status} tells. The reads keep the
 * session's normal retries.
 *
 * The site's id is written into the document as a string literal, never declared as a variable: web 26.12.07.00
 * types id slots `TopId` and refuses an id variable declared `String!` or `ID!`, and a literal fits both it and
 * earlier servers.
 *
 * A failure of the operation itself is an `Err.GitSiteError`: a refusal (`NOT_FOUND`, `PRECONDITION`, `FORBIDDEN`
 * in `codes`) or a malformed answer is `GitSiteOperationError`, an HTTP failure with no GraphQL answer is
 * `GitSiteHttpError`. Failures of the session underneath keep their own `Err.SessionError` classes.
 * @lastreviewed null
 */
export class GitSiteService {
  constructor(private readonly ctx: GitSiteContext) {}

  /**
   * Parse a general repo git URL into its {@link GitSiteRepoRef}.
   *
   * Accepts `https://<host>/git/general/<name>.git` (the `.git` suffix and a trailing slash are optional). A user
   * name and password in the URL are accepted and dropped: the session's own token is what signs in. Refused: a
   * non-https scheme, any other path, a query or a fragment, and a name with a percent-escape.
   *
   * No refusal quotes the user name, password, query or fragment, and a value that is not a URL at all is not
   * quoted: either may be a pasted secret.
   * @throws Err.GitSiteUrlError when the URL is not a general repo URL
   * @lastreviewed null
   */
  static parseRepoUrl(repoUrl: string): GitSiteRepoRef {
    let url: URL;
    try {
      url = new URL(repoUrl);
    } catch {
      throw new Err.GitSiteUrlError(`Not a general repo URL: the value is not a URL (expected ${EXPECTED_URL})`);
    }
    const shown = redactTokenShapes(`${url.protocol}//${url.host}${url.pathname}`);
    if (url.protocol !== "https:") {
      throw new Err.GitSiteUrlError(
        `Not a general repo URL: ${shown} uses ${url.protocol.replace(/:$/, "")} (expected ${EXPECTED_URL})`
      );
    }
    if (url.search !== "" || url.hash !== "") {
      throw new Err.GitSiteUrlError(
        `Not a general repo URL: ${shown} carries a query or a fragment (expected ${EXPECTED_URL})`
      );
    }
    const match = /^\/git\/general\/([^/]+?)(\.git)?\/?$/.exec(url.pathname);
    if (!match || match[1] === ".git" || match[1] === "." || match[1] === ".." || match[1].includes("%")) {
      throw new Err.GitSiteUrlError(`Not a general repo URL: ${shown} (expected ${EXPECTED_URL})`);
    }
    return { origin: url.origin, repoName: match[1] };
  }

  /**
   * Queue a deploy of one GitSite and return the platform's answer: the site, `PENDING`. Sent once, never repeated.
   * @param origin the tenant's https origin
   * @param siteId the GitSite's topId
   * @throws Err.GitSiteOperationError with `NOT_FOUND`, `PRECONDITION` or `FORBIDDEN` among `codes` when refused
   * @throws Err.GitSiteUrlError when `origin` is not an https origin
   * @lastreviewed null
   */
  async deploy(origin: string, siteId: string): Promise<GitSiteDeployStatus> {
    const base = GitSiteService.bareOrigin(origin);
    return GitSiteService.requireResult(
      "deployGitSite",
      (
        await this.gql<{ deployGitSite: GitSiteDeployStatus }>(
          base,
          `mutation Deploy { deployGitSite(id: ${graphQlString(siteId)}) { ${STATUS_FIELDS} } }`,
          {},
          0
        )
      ).deployGitSite
    );
  }

  /**
   * Queue a deploy of every GitSite of the tenant whose source is the BlueStep Git repository `repoName`
   * (`forge:<repoName>`) and that the caller may edit. The answer is each deploy started, `PENDING`; empty when no
   * such site uses the repository. Sent once, never repeated.
   * @param origin the tenant's https origin
   * @param repoName the repository's name
   * @throws Err.GitSiteOperationError with `FORBIDDEN` or `PRECONDITION` among `codes` when refused
   * @throws Err.GitSiteUrlError when `origin` is not an https origin
   * @lastreviewed null
   */
  async deployFromRepo(origin: string, repoName: string): Promise<GitSiteDeployStatus[]> {
    const base = GitSiteService.bareOrigin(origin);
    return GitSiteService.requireResult(
      "deployGitSitesFromRepo",
      (
        await this.gql<{ deployGitSitesFromRepo: GitSiteDeployStatus[] }>(
          base,
          `mutation DeployFromRepo($name: String!) { deployGitSitesFromRepo(name: $name) { ${STATUS_FIELDS} } }`,
          { name: repoName },
          0
        )
      ).deployGitSitesFromRepo
    );
  }

  /**
   * Where one GitSite's deploy stands now. Read with the session's normal retries.
   * @param origin the tenant's https origin
   * @param siteId the GitSite's topId
   * @throws Err.GitSiteOperationError with `NOT_FOUND`, `PRECONDITION` or `FORBIDDEN` among `codes` when refused
   * @throws Err.GitSiteUrlError when `origin` is not an https origin
   * @lastreviewed null
   */
  async status(origin: string, siteId: string): Promise<GitSiteDeployStatus> {
    return this.fetchStatus(GitSiteService.bareOrigin(origin), siteId);
  }

  /**
   * Poll one site's status until its deploy has ended ({@link isGitSiteDeployEnded}) or the wait runs out, and
   * return the last status read: a timeout is not an error, the caller sees a status that has not ended. Progress
   * goes to the logger per observed transition, not per poll.
   *
   * A read that fails in transport (a 5xx with no GraphQL answer, the session's retries used up, a timeout, a
   * response cut off mid-body) does not end the wait: the deploy goes on, so the next read is tried, up to five in
   * a row. A refusal (the site was deleted, the caller's rights changed) is thrown. The caller's signal and the
   * deadline bound each read in flight, and an abort is never answered with a status.
   * @throws Err.GitSiteOperationError on a refusal
   * @lastreviewed null
   */
  async waitForDeploy(origin: string, siteId: string, options: GitSiteWaitOptions = {}): Promise<GitSiteDeployStatus> {
    const base = GitSiteService.bareOrigin(origin);
    const [result] = await this.pollAll(base, [siteId], [null], options);
    return result;
  }

  /**
   * {@link waitForDeploy} for every status in `statuses` (typically what {@link deployFromRepo} returned) under one
   * shared deadline. The sites are read one at a time, never concurrently (the session behind the service is not
   * safe for overlapping requests), round after round. The answer holds one status per input, in input order; ones
   * that had already ended are not read again. The first refusal ends the whole wait. An empty input answers an
   * empty list at once.
   * @lastreviewed null
   */
  async waitForDeploys(
    origin: string,
    statuses: readonly GitSiteDeployStatus[],
    options: GitSiteWaitOptions = {}
  ): Promise<GitSiteDeployStatus[]> {
    const base = GitSiteService.bareOrigin(origin);
    if (statuses.length === 0) {
      return [];
    }
    return this.pollAll(
      base,
      statuses.map((s) => s.siteId),
      statuses,
      options
    );
  }

  /**
   * The wait loop under {@link waitForDeploy} and {@link waitForDeploys}: rounds over the sites not yet ended, one
   * read at a time, with one shared deadline. `seed` holds each site's status so far (null for none).
   * @lastreviewed null
   */
  private async pollAll(
    origin: string,
    siteIds: readonly string[],
    seed: readonly (GitSiteDeployStatus | null)[],
    options: GitSiteWaitOptions
  ): Promise<GitSiteDeployStatus[]> {
    const deadline = GitSiteService.deadlineOf(options.timeoutMs);
    const interval =
      options.pollIntervalMs !== undefined && Number.isFinite(options.pollIntervalMs) && options.pollIntervalMs >= 0
        ? options.pollIntervalMs
        : GitSiteService.DEFAULT_POLL_INTERVAL_MS;
    const signal = options.signal;
    const latest = [...seed];
    const failedReads = siteIds.map(() => 0);
    let anyRead = false;
    for (let round = 0; ; round++) {
      signal?.throwIfAborted();
      if (round > 0) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          break;
        }
        // Clamped so the last sleep ends at the deadline and is followed by one final round rather than overshooting
        // by a whole interval, and to the longest delay a timer takes (a longer one fires at once).
        await GitSiteService.sleep(Math.min(interval, remaining, GitSiteService.MAX_TIMER_MS), signal);
      }
      let lastFailure: unknown = null;
      for (let i = 0; i < siteIds.length; i++) {
        const before = latest[i];
        if (before !== null && isGitSiteDeployEnded(before)) {
          continue;
        }
        // Each read is bounded by the caller's signal and by what is left of the budget. The first read of the whole
        // wait gets a floor so that a budget of 0 still reads once.
        const limit = anyRead
          ? deadline - Date.now()
          : Math.max(deadline - Date.now(), GitSiteService.FIRST_READ_FLOOR_MS);
        if (limit <= 0) {
          return GitSiteService.finish(latest, lastFailure);
        }
        const readSignal = AbortSignal.any([
          AbortSignal.timeout(Math.min(limit, GitSiteService.MAX_TIMER_MS)),
          ...(signal ? [signal] : []),
        ]);
        let current: GitSiteDeployStatus;
        try {
          current = await GitSiteService.raceAbort(this.fetchStatus(origin, siteIds[i], readSignal), readSignal);
        } catch (e) {
          // The caller's abort wins over everything, and a read that outlived the budget ends the wait.
          signal?.throwIfAborted();
          if (readSignal.aborted) {
            return GitSiteService.finish(latest, new Err.RequestTimeoutError());
          }
          if (!GitSiteService.isTransportFailure(e) || ++failedReads[i] > GitSiteService.MAX_FAILED_READS) {
            throw e;
          }
          this.ctx.logger.warn(
            `Reading the deploy of site ${GitSiteService.shown(siteIds[i])} failed (${failedReads[i]} in a row), reading again: ${GitSiteService.firstLine(e)}`
          );
          lastFailure = e;
          continue;
        }
        // A read that came back after an abort is not an answer to anyone.
        signal?.throwIfAborted();
        anyRead = true;
        failedReads[i] = 0;
        if (before === null || current.state !== before.state) {
          this.ctx.logger.info(`GitSite ${GitSiteService.shown(siteIds[i])}: ${current.state}`);
        }
        latest[i] = current;
      }
      if (latest.every((s) => s !== null && isGitSiteDeployEnded(s))) {
        return latest as GitSiteDeployStatus[];
      }
      if (deadline - Date.now() <= 0) {
        break;
      }
    }
    return GitSiteService.finish(latest, null);
  }

  /**
   * The statuses a wait ends with when its time is up: every site's last one. A site never read has none, and then
   * the wait has nothing to report and throws `failure` (or a timeout when there is none).
   * @lastreviewed null
   */
  private static finish(latest: readonly (GitSiteDeployStatus | null)[], failure: unknown): GitSiteDeployStatus[] {
    if (latest.some((s) => s === null)) {
      throw failure ?? new Err.RequestTimeoutError();
    }
    return latest as GitSiteDeployStatus[];
  }

  /**
   * Settle with `promise`, or reject with the signal's reason the moment it aborts, so a request that ignores its
   * signal cannot hold the wait. The abandoned request's own outcome is swallowed.
   * @lastreviewed null
   */
  private static raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const onAbort = (): void => reject(signal.reason);
      if (signal.aborted) {
        promise.catch(() => {});
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
      promise.then(
        (v) => {
          signal.removeEventListener("abort", onAbort);
          resolve(v);
        },
        (e) => {
          signal.removeEventListener("abort", onAbort);
          reject(e);
        }
      );
    });
  }

  /** A site id as it may be shown in a log or an error: a pasted secret is masked. @lastreviewed null */
  private static shown(siteId: string): string {
    return redactTokenShapes(siteId);
  }

  /**
   * The absolute deadline of a wait that starts now. A NaN or infinite budget would otherwise never reach it, so it
   * falls back to the default.
   * @lastreviewed null
   */
  private static deadlineOf(timeoutMs: number | undefined): number {
    const budget =
      timeoutMs !== undefined && Number.isFinite(timeoutMs) && timeoutMs >= 0
        ? timeoutMs
        : GitSiteService.DEFAULT_TIMEOUT_MS;
    return Date.now() + budget;
  }

  private async fetchStatus(origin: string, siteId: string, signal?: AbortSignal): Promise<GitSiteDeployStatus> {
    return GitSiteService.requireResult(
      "gitSiteDeployStatus",
      (
        await this.gql<{ gitSiteDeployStatus: GitSiteDeployStatus }>(
          origin,
          `query Status { gitSiteDeployStatus(id: ${graphQlString(siteId)}) { ${STATUS_FIELDS} } }`,
          {},
          undefined,
          signal
        )
      ).gitSiteDeployStatus
    );
  }

  /**
   * The bare https origin of `origin`. This is a public entry point that takes the origin directly, so what
   * {@link parseRepoUrl} guarantees is re-established here: https only (a plaintext origin would carry the
   * session's token in the clear), with no user name, password or path. The value is not quoted in the refusal.
   * @throws Err.GitSiteUrlError when `origin` is not an https origin
   * @lastreviewed null
   */
  private static bareOrigin(origin: string): string {
    try {
      const url = new URL(origin);
      if (url.protocol !== "https:") {
        throw new Error("not https");
      }
      return url.origin;
    } catch {
      throw new Err.GitSiteUrlError("Not a platform origin (expected https://<host>)");
    }
  }

  /**
   * POST one GraphQL operation to the origin's `/gql` through the managed session (`csrfFetch`) and return its
   * `data`.
   *
   * The body is read before the status: the platform sends its GraphQL errors with a non-200 status too, and those
   * are the platform's answer, not a transport failure.
   * @param retries Passed to the session manager's retrying fetch; `0` for a request that must not be repeated
   * after a failure (`csrfFetch` still sends once more a request the server refused as anonymous: it did not run)
   * @throws Err.GitSiteOperationError with the platform's messages and codes on any GraphQL error, and with this
   * client's own diagnosis on a 200 that is no GraphQL answer
   * @throws Err.GitSiteHttpError on a non-OK answer that carries no GraphQL errors
   * @lastreviewed null
   */
  private async gql<T>(
    origin: string,
    query: string,
    variables: Record<string, unknown>,
    retries?: number,
    signal?: AbortSignal
  ): Promise<T> {
    if (retries === 0) {
      // A request that must not be repeated cannot lean on csrfFetch's retry to recover a stale session. Fetching
      // the CSRF token first logs in when the session has expired, so the one POST finds a live session.
      await this.ctx.sessionManager.fetch(new URL(ApiEndpoints.CSRF_TOKEN, origin));
    }
    const response = await this.ctx.sessionManager.csrfFetch(
      new URL(ApiEndpoints.GQL, origin),
      {
        method: Http.Methods.POST,
        headers: {
          [Http.Headers.CONTENT_TYPE]: MimeTypes.APPLICATION_JSON,
        },
        body: JSON.stringify({ query, variables }),
        ...(signal ? { signal } : {}),
      },
      retries
    );
    let text: string;
    try {
      text = await response.text();
    } catch (e) {
      // The connection dropped after the headers. Outside the session's own retrying, so a read (which may be
      // repeated) reports it as the transport failure it is; a send-once mutation's outcome is unknown and the
      // original error stands.
      if (retries === 0) {
        throw e;
      }
      throw new Err.RetryAttemptsExhaustedError(`the response body could not be read: ${GitSiteService.firstLine(e)}`);
    }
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
        typeof e?.message === "string" && e.message !== ""
          ? redactTokenShapes(e.message)
          : "The platform sent an error with no message"
      );
      const codes = envelope.errors
        .map((e) => e?.extensions?.code ?? e?.extensions?.classification)
        .filter((c): c is string => typeof c === "string");
      throw new Err.GitSiteOperationError(messages, { fromPlatform: true, codes: [...new Set(codes)] });
    }
    if (!response.ok) {
      throw new Err.GitSiteHttpError(response.status, redactTokenShapes(text.slice(0, 300)));
    }
    if (!isJson) {
      // A 200 that isn't JSON is a proxy or login page, not a GraphQL answer.
      throw new Err.GitSiteOperationError(["The platform answered 200 with a body that is not JSON"]);
    }
    if (!envelope) {
      throw new Err.GitSiteOperationError(["The platform answered 200 with a body that is not a GraphQL envelope"]);
    }
    if (envelope.data === null || envelope.data === undefined) {
      throw new Err.GitSiteOperationError(["The platform answered neither data nor errors"]);
    }
    return envelope.data;
  }

  /**
   * The non-null answer a GraphQL root field declared `!` must carry; a missing or null one is a malformed
   * envelope, not a result.
   * @lastreviewed null
   */
  private static requireResult<T>(field: string, value: T | null | undefined): T {
    if (value === null || value === undefined) {
      throw new Err.GitSiteOperationError([`The platform answered without a ${field} result`]);
    }
    return value;
  }

  /**
   * Whether a failed status read says nothing about the deploy: the answer never arrived or came from something in
   * front of the platform.
   * @lastreviewed null
   */
  private static isTransportFailure(e: unknown): boolean {
    return (
      (e instanceof Err.GitSiteHttpError && e.status >= 500) ||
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

  /** Poll spacing while waiting on a deploy. @lastreviewed null */
  private static readonly DEFAULT_POLL_INTERVAL_MS = 2_000;

  /** Overall wait budget: a deploy is a git fetch and a checkout, so minutes are generous. @lastreviewed null */
  private static readonly DEFAULT_TIMEOUT_MS = 10 * 60_000;

  /** The longest delay `setTimeout` takes; a longer one fires after 1 ms. @lastreviewed null */
  private static readonly MAX_TIMER_MS = 2_147_483_647;

  /** How many status reads in a row may fail in transport before the wait gives up. @lastreviewed null */
  private static readonly MAX_FAILED_READS = 5;

  /** The least time the first read of a wait may take, so a budget of 0 still reads once. @lastreviewed null */
  private static readonly FIRST_READ_FLOOR_MS = 10_000;
}
