import * as nodeFs from "node:fs";
import * as path from "node:path";
import { Gateway } from "../constants/Gateway";
import { Err } from "../Err";
import { Http } from "../constants/Http";
import type {
  GatewayKnowledgeBase,
  GatewayKnowledgeBaseAccess,
  GatewayKnowledgeBaseAccessInput,
  GatewayKnowledgeBaseAccessKind,
  GatewayKnowledgeBaseChanges,
  GatewayKnowledgeBaseCreateRequest,
  GatewayKnowledgeBaseDetail,
  GatewayKnowledgeBaseStatus,
  GatewayKnowledgeBaseVersion,
  JsonValue,
} from "../types";
import type { GatewayClient, GatewayResponse } from "./GatewayClient";
import type { GatewayGit } from "./GatewayGit";
import { containsTokenShape, redactTokenShapes } from "./GatewayToken";

/**
 * Filters for {@link GatewayKb.list}.
 * @lastreviewed null
 */
export interface GatewayKbListOptions {
  /**
   * Only global or only tenant knowledge bases.
   * @lastreviewed null
   */
  scope?: "global" | "tenant";
  /**
   * Only this tenant's knowledge bases (`U<seqnum>`).
   * @lastreviewed null
   */
  tenant?: string;
}

/**
 * Options for {@link GatewayKb.pull}.
 * @lastreviewed null
 */
export interface GatewayKbPullOptions {
  /**
   * The folder `dir` is relative to. The consumer passes its own working directory; core never reads
   * `process.cwd()`.
   * @lastreviewed null
   */
  cwd: string;
  /**
   * Where the clone lives, relative to `cwd` (or absolute). Defaults to the knowledge base's name
   * (global) or `<tenant>-<name>` (tenant).
   * @lastreviewed null
   */
  dir?: string;
}

/**
 * What {@link GatewayKb.pull} did.
 * @lastreviewed null
 */
export interface GatewayKbPullResult {
  /**
   * The knowledge base that was pulled.
   * @lastreviewed null
   */
  kb: GatewayKnowledgeBase;
  /**
   * The absolute folder of the clone.
   * @lastreviewed null
   */
  dir: string;
  /**
   * `cloned` (a new clone of the live branch), `fast-forwarded`, `up-to-date`, or `ahead` (the clone
   * has commits the gateway lacks and nothing new to pull).
   * @lastreviewed null
   */
  outcome: "cloned" | "fast-forwarded" | "up-to-date" | "ahead";
  /**
   * The branch checked out, or `null` on a detached head.
   * @lastreviewed null
   */
  branch: string | null;
  /**
   * The commit before the pull, `null` for a fresh clone.
   * @lastreviewed null
   */
  from: string | null;
  /**
   * The commit now checked out.
   * @lastreviewed null
   */
  to: string;
}

/**
 * Options for {@link GatewayKb.push}.
 * @lastreviewed null
 */
export interface GatewayKbPushOptions {
  /**
   * The absolute folder a relative `dir` is resolved against. Required for a relative `dir`; core
   * never reads `process.cwd()`.
   * @lastreviewed null
   */
  cwd?: string;
}

/**
 * What {@link GatewayKb.push} did.
 * @lastreviewed null
 */
export interface GatewayKbPushResult {
  /**
   * `false` when the clone had no commits the gateway lacks, so nothing was sent.
   * @lastreviewed null
   */
  pushed: boolean;
  /**
   * The commit the branch is at.
   * @lastreviewed null
   */
  commit: string;
  /**
   * The knowledge base's `ref`, e.g. `global/onboarding`.
   * @lastreviewed null
   */
  ref: string;
}

/**
 * Why {@link GatewayKb.readPage} read a clone instead of the gateway:
 * - `no-token`: no usable token is stored, so neither the listing nor an internal page could be asked for;
 * - `refused`: the gateway answered 401 or 403 (token not accepted, a scope missing, not permitted);
 * - `unavailable`: no answer (network, timeout), a 502/503/504, or a body that broke off;
 * - `unexpected`: an answer that is not the page (a redirect other than a folder's to its README, a web page,
 *   another status);
 * - `no-route`: the gateway serves this knowledge base's pages at no address (public ones other than Docs,
 *   private and tenant ones), so a clone is the only place to read it.
 * @lastreviewed null
 */
export type GatewayKbPageFallbackReason = "no-token" | "refused" | "unavailable" | "unexpected" | "no-route";

/**
 * Options for {@link GatewayKb.readPage}.
 * @lastreviewed null
 */
export interface GatewayKbReadPageOptions {
  /**
   * A clone of the knowledge base to read when the gateway does not answer with the page (absolute, or
   * relative to `cwd`). It must be a clone of that knowledge base. Never fetched or changed.
   * @lastreviewed null
   */
  clone?: string;
  /**
   * The folder a relative `clone` is resolved against. Core never reads `process.cwd()`.
   * @lastreviewed null
   */
  cwd?: string;
  /**
   * `false` to never read the clone (the gateway's answer or an error). Default `true`.
   * @lastreviewed null
   */
  fallback?: boolean;
}

/**
 * One knowledge-base page, from {@link GatewayKb.readPage}.
 * @lastreviewed null
 */
export interface GatewayKbPage {
  /**
   * The knowledge base's `ref`, e.g. `global/fleet`.
   * @lastreviewed null
   */
  ref: string;
  /**
   * The file that answered, as a path in the knowledge base (e.g. `Deployment/README.md` for `Deployment`).
   * @lastreviewed null
   */
  page: string;
  /**
   * Where it came from.
   * @lastreviewed null
   */
  source: "gateway" | "clone";
  /**
   * The commit it was read at: the gateway's `X-Knowledge-Base-Commit` (`null` when it sent none), or the
   * clone's head commit.
   * @lastreviewed null
   */
  commit: string | null;
  /**
   * The page's markdown, untouched (decoded as UTF-8).
   * @lastreviewed null
   */
  text: string;
  /**
   * The clone's absolute folder when `source` is `clone`, else `null`.
   * @lastreviewed null
   */
  clone: string | null;
  /**
   * Why the clone was read, when it was; else `null`.
   * @lastreviewed null
   */
  fallbackReason: GatewayKbPageFallbackReason | null;
}

/**
 * The file a page address names, and the folder README to try when that file is not there.
 * @lastreviewed null
 */
interface PageTarget {
  file: string;
  folderReadme: string | null;
}

/**
 * Turn a page address into the repository path to read: empty for the top README; `<folder>/` for that
 * folder's README; `<page>.md` as given; `<page>` as `<page>.md`, else `<page>/README.md` when `<page>` is a
 * folder. Refuses (`bad-page`, nothing sent, the page not quoted) an access token, an absolute or drive path,
 * a backslash, a control or invisible character, and an empty, `.` or `..` segment.
 * @lastreviewed null
 */
function pageTarget(raw: unknown): PageTarget {
  const bad = (why: string): Err.GatewayKbPageError =>
    new Err.GatewayKbPageError(`The page address ${why}; nothing was read.`, "bad-page");
  if (typeof raw !== "string") {
    throw bad("is not text");
  }
  if (containsTokenShape(raw)) {
    throw bad("contains an access token");
  }
  if (raw === "") {
    return { file: README, folderReadme: null };
  }
  if (HIDDEN_CHARACTERS.test(raw) || raw.includes("\\")) {
    throw bad("contains a backslash, a control character or an invisible character");
  }
  if (raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) {
    throw bad("is an absolute path; pages are addressed from the top of the knowledge base");
  }
  const folder = raw.endsWith("/");
  const segments = (folder ? raw.slice(0, -1) : raw).split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw bad("has an empty, . or .. segment");
  }
  const joined = segments.join("/");
  if (folder) {
    return { file: `${joined}/${README}`, folderReadme: null };
  }
  if (/\.md$/i.test(joined)) {
    return { file: joined, folderReadme: null };
  }
  return { file: `${joined}.md`, folderReadme: `${joined}/${README}` };
}

/**
 * A knowledge base's name, as the gateway holds it (web-global `KnowledgeBaseName`): lower-case letters, digits and
 * `-`, starting and ending with a letter or digit, at most 64 characters.
 * @lastreviewed null
 */
const KB_NAME = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

/**
 * A tenant key, `U<seqnum>` (web-global `GitTarget.TenantKnowledgeBase`); `u` is taken as `U`.
 * @lastreviewed null
 */
const TENANT_ID = /^[Uu][1-9][0-9]{0,18}$/;

/**
 * A folder's index page.
 * @lastreviewed null
 */
const README = "README.md";

/**
 * A repository path as a URL path: each segment percent-encoded.
 * @lastreviewed null
 */
function encodePath(repoPath: string): string {
  return repoPath.split("/").map(encodeURIComponent).join("/");
}

/**
 * Whether `repoPath` ends in a README, which the gateway (and the clone read) match in any letter case.
 * @lastreviewed null
 */
function isReadme(repoPath: string): boolean {
  return /(^|\/)readme\.md$/i.test(repoPath);
}

/**
 * Why the gateway did not answer with a page, from what it threw, or the error itself when that is final:
 * a 404 (and a knowledge base the listing does not show, which the gateway would answer 404 for) is never
 * followed by a clone read, and a local configuration problem is the caller's to see.
 * @lastreviewed null
 */
function fallbackReasonFor(error: unknown, ref: string): GatewayKbPageFallbackReason {
  if (error instanceof Err.GatewayNotFoundError) {
    throw new Err.GatewayKbPageError(
      `Knowledge base ${ref}: the gateway has no such page, or it is not visible to this user (404).`,
      "not-found",
      null,
      "gateway",
      404
    );
  }
  if (error instanceof Err.GatewayKnowledgeBaseError && error.reason === "not-found") {
    throw new Err.GatewayKbPageError(
      `No knowledge base "${ref}" is visible to this user.`,
      "not-found",
      null,
      "gateway"
    );
  }
  if (error instanceof Err.GatewayAuthError) {
    return error.reason === "token-invalid" ? "refused" : "no-token";
  }
  if (error instanceof Err.GatewayScopeError || error instanceof Err.GatewayNotPermittedError) {
    return "refused";
  }
  if (error instanceof Err.GatewayUnavailableError) {
    return "unavailable";
  }
  if (
    error instanceof Err.GatewayUnexpectedResponseError ||
    error instanceof Err.GatewayTooLargeError ||
    error instanceof Err.GatewayInvalidRequestError ||
    error instanceof Err.GatewayConflictError
  ) {
    return "unexpected";
  }
  throw error;
}

/**
 * What each fallback reason means, for messages.
 * @lastreviewed null
 */
const FALLBACK_WORDS: Readonly<Record<GatewayKbPageFallbackReason, string>> = {
  "no-token": "no usable access token is stored",
  refused: "the gateway refused the access token",
  unavailable: "the gateway could not be reached or did not answer",
  unexpected: "the gateway's answer was not the page",
  "no-route": "the gateway serves this knowledge base's pages at no address",
};

/**
 * Compare two git URLs by what they address, ignoring a trailing slash and the letter case of A–Z (the
 * forge's repository names are case-insensitive).
 * @lastreviewed null
 */
function sameRepoUrl(a: string, b: string): boolean {
  const norm = (value: string): string => {
    try {
      const url = new URL(value);
      return asciiLower(`${url.origin}${url.pathname.replace(/\/+$/, "")}`);
    } catch {
      return asciiLower(value);
    }
  };
  return norm(a) === norm(b);
}

/**
 * A knowledge-base address as typed: a global `<name>` or a tenant `<U…>/<name>`.
 * @lastreviewed null
 */
interface ParsedRef {
  tenant: string | null;
  name: string;
}

function requireAbsolute(value: string, what: string): void {
  if (!path.isAbsolute(value)) {
    throw new Err.GatewayInvalidArgumentError(`The ${what} "${value}" is not an absolute path.`);
  }
}

/**
 * `dir` as an absolute path: used as given when absolute, else resolved against the consumer's
 * `cwd`. Core never reads `process.cwd()`.
 * @lastreviewed null
 */
function absoluteDir(dir: string, cwd: string | undefined): string {
  if (path.isAbsolute(dir)) {
    return dir;
  }
  if (cwd === undefined) {
    throw new Err.GatewayInvalidArgumentError(
      `The folder "${dir}" is relative and no cwd was given to resolve it against.`
    );
  }
  requireAbsolute(cwd, "cwd");
  return path.resolve(cwd, dir);
}

/**
 * The statuses this version of core knows; any other string reads as `"unknown"` with `rawStatus`.
 * @lastreviewed null
 */
const KNOWN_STATUSES: ReadonlySet<string> = new Set([
  "ok",
  "branch-mismatch",
  "repo-only",
  "row-only",
  "unconfirmed",
  "undescribed",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Check one entry of the listing and return it typed. Throws `GatewayUnexpectedResponseError`,
 * naming the entry's position and field but never echoing a value.
 * @lastreviewed null
 */
function knowledgeBaseFrom(entry: unknown, index: number): GatewayKnowledgeBase {
  const bad = (field: string): Err.GatewayUnexpectedResponseError =>
    new Err.GatewayUnexpectedResponseError(
      `GET ${Gateway.Paths.KNOWLEDGE_BASES}: entry ${index} of the listing has a missing or malformed "${field}".`,
      200,
      null
    );
  if (!isRecord(entry)) {
    throw bad("entry");
  }
  const text = (field: string): string => {
    const value = entry[field];
    if (typeof value !== "string" || value.length === 0 || HIDDEN_CHARACTERS.test(value)) {
      throw bad(field);
    }
    return value;
  };
  const scope = entry.scope;
  if (scope !== "global" && scope !== "tenant") {
    throw bad("scope");
  }
  const tenantField = entry.tenant;
  let tenant: string | null;
  if (scope === "global" && tenantField === null) {
    tenant = null;
  } else if (
    scope === "tenant" &&
    typeof tenantField === "string" &&
    tenantField.length > 0 &&
    !HIDDEN_CHARACTERS.test(tenantField)
  ) {
    tenant = tenantField;
  } else {
    throw bad("tenant");
  }
  if (typeof entry.canPush !== "boolean") {
    throw bad("canPush");
  }
  const idField = entry.id;
  if (idField !== null && (typeof idField !== "string" || idField.length === 0 || HIDDEN_CHARACTERS.test(idField))) {
    throw bad("id");
  }
  const rawStatus = entry.status;
  if (typeof rawStatus !== "string" || rawStatus.length === 0 || HIDDEN_CHARACTERS.test(rawStatus)) {
    throw bad("status");
  }
  const known = KNOWN_STATUSES.has(rawStatus);
  const status: GatewayKnowledgeBaseStatus = known ? (rawStatus as GatewayKnowledgeBaseStatus) : "unknown";
  const access = entry.access === undefined ? undefined : accessFrom(entry.access);
  return {
    id: idField,
    status,
    ...(known ? {} : { rawStatus }),
    ref: text("ref"),
    scope,
    tenant,
    name: text("name"),
    title: text("title"),
    liveBranch: text("liveBranch"),
    canPush: entry.canPush,
    gitUrl: text("gitUrl"),
    ...(access === undefined ? {} : { access }),
  };
}

/**
 * Every access kind this version of core knows, exactly as it sends them. Only `public` is readable signed out;
 * `true-supers` (true-supers only) and `supers` (true-supers and reseller supers) are internal.
 * @lastreviewed null
 */
const KNOWN_ACCESS_KINDS: ReadonlySet<string> = new Set<GatewayKnowledgeBaseAccessKind>([
  "public",
  "private",
  "true-supers",
  "supers",
]);

/**
 * `true-supers` as every gateway answered it before the true-super rename (web-shared 6.51.0 reads both and still
 * writes this one). Read as `true-supers`, never sent.
 * @lastreviewed null
 */
const LEGACY_TRUE_SUPERS_KIND = "fleet-supers";

/**
 * The `kind` of `value` when it is a plain object (not an array) whose one and only own key (symbols included) is
 * `kind`, as an own data property; otherwise `undefined`. An inherited `kind` never counts.
 * @lastreviewed null
 */
function onlyOwnKind(value: unknown): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const keys = Reflect.ownKeys(value);
  if (keys.length !== 1 || keys[0] !== "kind") {
    return undefined;
  }
  const descriptor = Object.getOwnPropertyDescriptor(value, "kind");
  return descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
}

function isKnownAccessKind(kind: unknown): kind is GatewayKnowledgeBaseAccessKind {
  return typeof kind === "string" && KNOWN_ACCESS_KINDS.has(kind);
}

/**
 * Read an `access` value from the gateway. Exact match: only the strings `"public"`, `"private"`,
 * `"true-supers"`, `"fleet-supers"` (its old spelling, read as `true-supers`) and `"supers"` name those kinds, each
 * only as an object with no member but `kind`; anything else (another kind, another case or spelling such as
 * `"Supers"`, `"true_supers"` or `"fleet_supers"`, no kind, not an object) is `unknown`, which callers treat as
 * never public and as closed as the most closed kind. Never throws, so a newer gateway's kind cannot break a
 * listing.
 * @lastreviewed null
 */
function accessFrom(value: unknown): GatewayKnowledgeBaseAccess {
  // A member that carries more than its kind is a newer shape than this version knows: fail closed.
  const kind = onlyOwnKind(value);
  if (kind === LEGACY_TRUE_SUPERS_KIND) {
    return { kind: "true-supers" };
  }
  return isKnownAccessKind(kind) ? { kind } : unknownAccess(value);
}

function unknownAccess(value: unknown): GatewayKnowledgeBaseAccess {
  const rawKind = isRecord(value) && typeof value.kind === "string" ? value.kind : null;
  return { kind: "unknown", rawKind, raw: value as JsonValue };
}

/**
 * The detail of a global knowledge base from an admin route's body. Throws `GatewayUnexpectedResponseError`
 * naming the field, never echoing a value.
 * @lastreviewed null
 */
function detailFrom(body: unknown, what: string, status: number): GatewayKnowledgeBaseDetail {
  const bad = (field: string): Err.GatewayUnexpectedResponseError =>
    new Err.GatewayUnexpectedResponseError(`${what}: the answer has a missing or malformed "${field}".`, status, null);
  if (!isRecord(body)) {
    throw bad("body");
  }
  const text = (field: string): string => {
    const value = body[field];
    if (typeof value !== "string" || value.length === 0 || HIDDEN_CHARACTERS.test(value)) {
      throw bad(field);
    }
    return value;
  };
  return {
    id: text("id"),
    ref: text("ref"),
    name: text("name"),
    title: text("title"),
    liveBranch: text("liveBranch"),
    gitUrl: text("gitUrl"),
    ...(body.access === undefined ? {} : { access: accessFrom(body.access) }),
  };
}

/**
 * The access a caller may send: exactly `public`, `private`, `true-supers` or `supers`. An `unknown` one read from
 * the gateway, the old spelling `fleet-supers`, or anything else, is refused before anything is sent, so it can
 * never be written back.
 * @lastreviewed null
 */
function accessBody(access: GatewayKnowledgeBaseAccessInput): { kind: GatewayKnowledgeBaseAccessKind } {
  // Exactly one own key, `kind`: a permission object, any other member, or a `kind` only inherited from a
  // prototype is not something this version can send.
  const kind = onlyOwnKind(access);
  if (!isKnownAccessKind(kind)) {
    throw new Err.GatewayInvalidArgumentError(
      'A knowledge base\'s access to set must be exactly {kind: "public"}, {kind: "private"}, {kind: "true-supers"} or {kind: "supers"}.'
    );
  }
  return { kind };
}

function requireText(value: unknown, what: string): string {
  if (typeof value !== "string" || value.trim().length === 0 || HIDDEN_CHARACTERS.test(value)) {
    throw new Err.GatewayInvalidArgumentError(`The knowledge base ${what} must be non-empty text.`);
  }
  return value;
}

/**
 * Lower-case A–Z only, so name matching never depends on the locale.
 *
 * @lastreviewed null
 */
function asciiLower(value: string): string {
  return value.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
}

/**
 * Parse `<name>` (global) or `<tenant>/<name>` (tenant). A listing's own `ref` form
 * (`global/<name>`, `tenant/<tenant>/<name>`) is accepted too.
 * @lastreviewed null
 */
function parseRef(raw: string): ParsedRef {
  const bad = (): Err.GatewayKnowledgeBaseError =>
    new Err.GatewayKnowledgeBaseError(
      `"${raw}" is not a knowledge-base address: expected <name> or <tenant>/<name>.`,
      "bad-ref",
      raw
    );
  let parts = raw.split("/");
  if (parts[0] === "global" && parts.length === 2) {
    parts = [parts[1]];
  } else if (parts[0] === "tenant" && parts.length === 3) {
    parts = [parts[1], parts[2]];
  }
  if (parts.length > 2 || parts.some((part) => part.length === 0 || part !== part.trim())) {
    throw bad();
  }
  return parts.length === 1 ? { tenant: null, name: parts[0] } : { tenant: parts[0], name: parts[1] };
}

/**
 * Control characters and Unicode format or ignorable characters (zero-width, bidi, BOM, soft hyphen
 * and the like). Some file systems ignore them, so `<ZWNJ>.git` is `.git` there.
 * @lastreviewed null
 */
const HIDDEN_CHARACTERS = /[\p{Cc}\p{Cf}]/u;

/**
 * A folder name taken from a listing must be one plain path segment, so a hostile or odd name
 * cannot place a clone outside the folder the consumer chose.
 * @lastreviewed null
 */
function isPlainSegment(segment: string): boolean {
  if (segment.length === 0 || segment !== segment.trim()) {
    return false;
  }
  // Hidden names (".", "..", ".git" in any case), Windows trailing dots, and any path or reserved character.
  if (
    segment.startsWith(".") ||
    segment.endsWith(".") ||
    /[\\/:*?"<>|]/.test(segment) ||
    HIDDEN_CHARACTERS.test(segment)
  ) {
    return false;
  }
  // Windows 8.3 short name of ".git" (GIT~1) and reserved device names, with or without an extension
  // (superscript digits count: COM¹ is a device).
  const stem = segment.split(".")[0].trim();
  return (
    !/^git~\d+$/i.test(stem) && !/^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[0-9\u00b9\u00b2\u00b3])$/i.test(stem)
  );
}

/**
 * Compare two git URLs by what they address, ignoring a trailing slash.
 * @lastreviewed null
 */
function sameUrl(a: string, b: string): boolean {
  const norm = (value: string): string => {
    try {
      const url = new URL(value);
      return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
    } catch {
      return value;
    }
  };
  return norm(a) === norm(b);
}

/**
 * Knowledge bases on web-global's gateway: list what the caller may read, pull one into a local
 * folder, push local commits back. Built over the gateway's one {@link GatewayClient} and
 * {@link GatewayGit}, so its requests share their one-at-a-time queue.
 *
 * Nothing here prompts. A pull that would overwrite local changes throws
 * `GatewayDirtyWorkingTreeError` with the paths, and a push the caller may not make throws
 * `GatewayKnowledgeBasePushNotPermittedError`; the consumer decides what to tell the user.
 * @lastreviewed null
 */
export class GatewayKb {
  constructor(
    private readonly client: GatewayClient,
    private readonly git: GatewayGit
  ) {}

  /**
   * The knowledge bases the caller may read, global and tenant, optionally filtered.
   *
   * @throws {Err.GatewayUnexpectedResponseError} the body is not the promised list
   * @throws {Err.GatewayError} a subclass for any gateway failure
   * @lastreviewed null
   */
  async list(options: GatewayKbListOptions = {}): Promise<GatewayKnowledgeBase[]> {
    const body = await this.client.getJson(Gateway.Paths.KNOWLEDGE_BASES, {
      scope: options.scope,
      tenant: options.tenant,
    });
    if (!isRecord(body) || !Array.isArray(body.knowledgeBases)) {
      throw new Err.GatewayUnexpectedResponseError(
        `GET ${Gateway.Paths.KNOWLEDGE_BASES}: the body is not a listing of knowledge bases.`,
        200,
        null
      );
    }
    return body.knowledgeBases.map((entry: unknown, index: number) => knowledgeBaseFrom(entry, index));
  }

  /**
   * Find one knowledge base by address: `<name>` for a global one, `<U…>/<name>` for a tenant one.
   * Name and tenant match ASCII case-insensitively (A–Z mapped to a–z, no locale folding), because the
   * forge's repository names are case-insensitive; a tenant typed as `u<digits>` is sent to the
   * gateway as `U<digits>`. The result keeps the gateway's canonical spelling. Two rows that differ
   * only by case are `ambiguous`.
   *
   * @throws {Err.GatewayKnowledgeBaseError} `bad-ref`, `not-found` or `ambiguous`
   * @throws {Err.GatewayError} a subclass for any gateway failure
   * @lastreviewed null
   */
  async resolve(ref: string): Promise<GatewayKnowledgeBase> {
    const parsed = parseRef(ref);
    const listed =
      parsed.tenant === null
        ? await this.list({ scope: "global" })
        : await this.list({
            scope: "tenant",
            tenant: /^u\d+$/i.test(parsed.tenant) ? parsed.tenant.toUpperCase() : parsed.tenant,
          });
    const wantName = asciiLower(parsed.name);
    const wantTenant = parsed.tenant === null ? null : asciiLower(parsed.tenant);
    const matches = listed.filter(
      (kb) =>
        asciiLower(kb.name) === wantName &&
        (wantTenant === null ? kb.scope === "global" : kb.tenant !== null && asciiLower(kb.tenant) === wantTenant)
    );
    if (matches.length === 0) {
      throw new Err.GatewayKnowledgeBaseError(`No knowledge base "${ref}" is visible to this user.`, "not-found", ref);
    }
    if (matches.length > 1) {
      throw new Err.GatewayKnowledgeBaseError(
        `"${ref}" matches ${matches.length} knowledge bases.`,
        "ambiguous",
        ref,
        matches.map((kb) => kb.ref)
      );
    }
    return matches[0];
  }

  /**
   * Read one page of a knowledge base: from the gateway when it serves the knowledge base's pages, else (or when
   * it cannot answer) from a clone the caller names.
   *
   * **Where.** Docs (`docs`): `GET /support/docs/<page>.md` with no token at all, signed out as the site is. An
   * internal knowledge base (`true-supers` or `supers` access, found in the listing): `GET
   * /console/docs/<name>/<page>.md` with the stored token. Any other knowledge base (another public one, a
   * private or tenant one): no page route, so the clone only (`no-route`).
   *
   * **Which file.** See the page rules: `""` is the top README, `<folder>/` that folder's README, `<page>` is
   * `<page>.md` or, when that is a folder, `<page>/README.md` (the gateway's one same-origin redirect to it is
   * the only redirect followed).
   *
   * **Clone fallback** on `no-token`, `refused` (401, 403), `unavailable` (network, timeout, 5xx), `unexpected`
   * and `no-route`; **never on a 404**, nor on a knowledge base the listing does not show: hidden is missing.
   * The clone must be a clone of this knowledge base (its `origin` is the listing's `gitUrl`, or, with no
   * listing, the gateway's address for it). The page is read from the clone's head commit through git's
   * objects, so local edits are not seen, a symbolic link or submodule is refused rather than followed, and
   * no path can leave the repository. Nothing is fetched.
   *
   * @param ref `<name>` or `<tenant>/<name>`
   * @param page the page address; default the top README
   * @throws {Err.GatewayKbPageError} `bad-page`, `not-found`, `no-clone`, `no-fallback`, `not-a-clone`,
   *   `clone-mismatch` or `clone-refused` (with `gatewayReason` when the gateway did not answer)
   * @throws {Err.GatewayKnowledgeBaseError} `bad-ref` or `ambiguous`
   * @throws {Err.GatewayInvalidArgumentError} `ref` contains an access token, or `clone` is relative with no
   *   absolute `cwd`
   * @throws {Err.GatewayConfigError} the configured gateway URL is unusable
   * @lastreviewed null
   */
  async readPage(ref: string, page: string = "", options: GatewayKbReadPageOptions = {}): Promise<GatewayKbPage> {
    if (typeof ref !== "string" || containsTokenShape(ref)) {
      // Never quoted: it may be a pasted secret.
      throw new Err.GatewayInvalidArgumentError("A knowledge base address must be text without an access token.");
    }
    const parsed = parseRef(ref);
    // Held to the gateway's own rules before any URL is built from them (no `\\`, delimiters or dot segments).
    if (!KB_NAME.test(asciiLower(parsed.name)) || (parsed.tenant !== null && !TENANT_ID.test(parsed.tenant))) {
      throw new Err.GatewayKnowledgeBaseError(
        `"${ref}" is not a knowledge-base address: a name is lower-case letters, digits and -, a tenant U<digits>.`,
        "bad-ref",
        ref
      );
    }
    const target = pageTarget(page);
    const isDocs = parsed.tenant === null && asciiLower(parsed.name) === Gateway.PUBLIC_PAGES_KB;
    let kb: GatewayKnowledgeBase | null = null;
    let reason: GatewayKbPageFallbackReason;
    try {
      let base: string | null = null;
      let auth = false;
      if (isDocs) {
        base = Gateway.Paths.PUBLIC_PAGES;
      } else {
        kb = await this.resolve(ref);
        const kind = kb.access?.kind;
        if (kb.scope === "global" && (kind === "true-supers" || kind === "supers")) {
          base = `${Gateway.Paths.INTERNAL_PAGES}/${encodeURIComponent(kb.name)}`;
          auth = true;
        }
      }
      if (base === null) {
        reason = "no-route";
      } else {
        const first = `${base}/${encodePath(target.file)}`;
        const answer = await this.client.getText(first, {
          auth,
          redirectTo: target.folderReadme === null ? undefined : `${base}/${encodePath(target.folderReadme)}`,
        });
        return {
          ref: kb?.ref ?? `global/${Gateway.PUBLIC_PAGES_KB}`,
          page: answer.path === first ? target.file : (target.folderReadme ?? target.file),
          source: "gateway",
          commit: answer.commit,
          text: answer.text,
          clone: null,
          fallbackReason: null,
        };
      }
    } catch (error) {
      reason = fallbackReasonFor(error, ref);
    }
    return this.readPageFromClone(kb, parsed, target, reason, options);
  }

  /**
   * Bring a knowledge base into a local folder. A missing or empty folder gets a clone of the live
   * branch; an existing clone of the same repository is fast-forwarded. Never prompts, never
   * discards local changes.
   *
   * @throws {Err.GatewayKnowledgeBaseError} the address is bad, unknown or ambiguous, the listed
   *   name cannot be a folder name (`unsafe-name`), or an existing clone is not on the live branch
   *   or is detached (`wrong-branch`, refused before any fetch)
   * @throws {Err.GatewayWorkingCopyError} `wrong-repository` (the folder is a clone of another repo),
   *   `not-empty` (it has files but is not a clone), `diverged`, `detached` or `no-upstream`
   * @throws {Err.GatewayDirtyWorkingTreeError} the incoming commits change files with local changes
   * @throws {Err.GatewayError} a subclass for any gateway failure
   * @lastreviewed null
   */
  async pull(ref: string, options: GatewayKbPullOptions): Promise<GatewayKbPullResult> {
    requireAbsolute(options.cwd, "cwd");
    const kb = await this.resolve(ref);
    const folder = options.dir ?? (kb.tenant === null ? kb.name : `${kb.tenant}-${kb.name}`);
    if (options.dir === undefined && ![kb.name, kb.tenant ?? "x", folder].every(isPlainSegment)) {
      throw new Err.GatewayKnowledgeBaseError(
        `The knowledge base "${kb.ref}" has a name or tenant that cannot be used as a folder name.`,
        "unsafe-name",
        kb.ref
      );
    }
    const dir = path.resolve(options.cwd, folder);

    const exists = nodeFs.existsSync(dir);
    const empty = !exists || (nodeFs.statSync(dir).isDirectory() && nodeFs.readdirSync(dir).length === 0);
    if (empty) {
      const cloned = await this.git.clone(kb.gitUrl, dir, { ref: kb.liveBranch });
      return { kb, dir, outcome: "cloned", branch: cloned.branch, from: null, to: cloned.head };
    }

    if (nodeFs.existsSync(path.join(dir, ".git"))) {
      const origin = await this.git.originUrl(dir);
      if (origin === null || !sameUrl(origin, kb.gitUrl)) {
        throw new Err.GatewayWorkingCopyError(
          `${dir} is a clone of a different repository than knowledge base ${kb.ref}.`,
          "wrong-repository"
        );
      }
      await this.requireLiveBranch(dir, kb);
      const pulled = await this.git.pull(dir);
      return { kb, dir, outcome: pulled.outcome, branch: pulled.branch, from: pulled.from, to: pulled.to };
    }
    throw new Err.GatewayWorkingCopyError(`${dir} already has files, so nothing was cloned into it.`, "not-empty");
  }

  /**
   * Push the local commits of the clone in `dir` (a relative `dir` is resolved against `options.cwd`) to its knowledge base. The knowledge base is found
   * from the clone's remote in a fresh listing, and a clone whose `canPush` is `false` is refused
   * before anything is sent.
   *
   * @throws {Err.GatewayInvalidArgumentError} `dir` is relative and `options.cwd` is missing or not absolute
   * @throws {Err.GatewayKnowledgeBasePushNotPermittedError} the listing says this user cannot push there
   * @throws {Err.GatewayKnowledgeBaseError} `not-a-kb`: the clone's remote is not a knowledge base this user can see;
   *   `wrong-branch`: the clone is not on the live branch (or is detached), refused before any git request
   * @throws {Err.GatewayConflictError} the gateway's branch has moved on (not a fast-forward)
   * @throws {Err.GatewayWorkingCopyError} `not-a-clone`, `detached` or `no-upstream`
   * @throws {Err.GatewayError} a subclass for any other gateway failure
   * @lastreviewed null
   */
  async push(dir: string, options: GatewayKbPushOptions = {}): Promise<GatewayKbPushResult> {
    dir = absoluteDir(dir, options.cwd);
    const origin = await this.git.originUrl(dir);
    const listed = await this.list();
    const kb = origin === null ? undefined : listed.find((candidate) => sameUrl(candidate.gitUrl, origin));
    if (kb === undefined) {
      throw new Err.GatewayKnowledgeBaseError(
        `${dir} is not a clone of a knowledge base visible to this user.`,
        "not-a-kb",
        null
      );
    }
    if (!kb.canPush) {
      throw new Err.GatewayKnowledgeBasePushNotPermittedError(
        `This user may read knowledge base ${kb.ref} but not push to it.`,
        kb.ref
      );
    }
    await this.requireLiveBranch(dir, kb);
    const pushed = await this.git.push(dir);
    return { pushed: pushed.pushed, commit: pushed.head, ref: kb.ref };
  }

  /**
   * Register a global knowledge base (`POST /api/v1/knowledge-bases`, scope `kb:manage`), which creates its
   * repository too. Only the fields given are sent, so the gateway's defaults apply (title = name, live branch
   * `main`, private). Nothing prompts: making a knowledge base public is the caller's decision, and the
   * consumer should confirm it first (every commit reachable from the live branch, files since deleted
   * included, becomes readable by anyone).
   *
   * @throws {Err.GatewayInvalidArgumentError} a field is empty, or `access` is not `public`, `private`, `true-supers` or `supers`; nothing sent
   * @throws {Err.GatewayScopeError} the token lacks `kb:manage` (`scope`)
   * @throws {Err.GatewayAccessRefusedError} `400` on a request that named `access`
   * @throws {Err.GatewayConflictError} `409` (`code` `name-taken`)
   * @throws {Err.GatewayError} a subclass for any other gateway failure
   * @lastreviewed null
   */
  async create(request: GatewayKnowledgeBaseCreateRequest): Promise<GatewayKnowledgeBaseDetail> {
    const body: Record<string, JsonValue> = { name: requireText(request.name, "name") };
    if (request.title !== undefined) {
      body.title = requireText(request.title, "title");
    }
    if (request.liveBranch !== undefined) {
      body.liveBranch = requireText(request.liveBranch, "live branch");
    }
    if (request.access !== undefined) {
      body.access = accessBody(request.access);
    }
    const what = `POST ${Gateway.Paths.KNOWLEDGE_BASES}`;
    const answer = await this.sendAdmin(Http.Methods.POST, Gateway.Paths.KNOWLEDGE_BASES, body);
    return detailFrom(answer.body, what, answer.status);
  }

  /**
   * One global knowledge base by id (`GET /api/v1/knowledge-bases/{id}`, scope `kb:read`) with the `ETag`
   * a change to it must name.
   *
   * @throws {Err.GatewayInvalidArgumentError} `id` is empty or contains a token prefix (`b6p_g_`, `b6p_t_`, `b6pt_`, `b6p_o_`); nothing sent
   * @throws {Err.GatewayNotFoundError} no such knowledge base, or not visible to this user
   * @throws {Err.GatewayUnexpectedResponseError} the answer is not a knowledge base, or carries no `ETag`
   * @throws {Err.GatewayError} a subclass for any other gateway failure
   * @lastreviewed null
   */
  async detail(id: string): Promise<GatewayKnowledgeBaseVersion> {
    const path = this.pathOf(id);
    const answer = await this.sendAdmin(Http.Methods.GET, path);
    const what = `GET ${path}`;
    if (answer.etag === null || answer.etag.length === 0) {
      throw new Err.GatewayUnexpectedResponseError(
        `${what}: the answer carries no ETag to change it against.`,
        answer.status,
        null
      );
    }
    const kb = detailFrom(answer.body, what, answer.status);
    if (kb.id !== id) {
      throw new Err.GatewayUnexpectedResponseError(
        `${what}: the answer is for a different knowledge base.`,
        answer.status,
        null
      );
    }
    return { kb, etag: answer.etag };
  }

  /**
   * Find a global knowledge base by its name (`<name>` or `global/<name>`, case-insensitive like
   * {@link resolve}) and read it with its `ETag`: what an update needs, and the name and current access a
   * consumer words its confirmation from. Resolving uses the listing and the detail read, so the token needs `kb:read`
   * only (the change itself needs `kb:manage`). A ref containing a token prefix is refused before anything is built.
   *
   * @throws {Err.GatewayKnowledgeBaseError} `bad-ref`, `not-found` or `ambiguous`; a global name only
   * @throws {Err.GatewayError} a subclass for any gateway failure
   * @lastreviewed null
   */
  async read(ref: string): Promise<GatewayKnowledgeBaseVersion> {
    if (typeof ref === "string" && containsTokenShape(ref)) {
      // Never quoted: it may be a pasted secret.
      throw new Err.GatewayInvalidArgumentError("A knowledge base address must not contain an access token.");
    }
    const parsed = parseRef(ref);
    if (parsed.tenant !== null) {
      throw new Err.GatewayKnowledgeBaseError(
        `"${ref}" is a tenant knowledge base; only global knowledge bases are managed here.`,
        "bad-ref",
        ref
      );
    }
    const found = await this.resolve(ref);
    if (found.id === null) {
      throw new Err.GatewayKnowledgeBaseError(`Knowledge base "${ref}" has no record to manage.`, "not-found", ref);
    }
    return this.detail(found.id);
  }

  /**
   * Change a global knowledge base (`PATCH /api/v1/knowledge-bases/{id}`, scope `kb:manage`): every given field
   * in ONE request, made as of `etag` (the `If-Match`). `access` is sent only when given; an access read from
   * the gateway as `unknown` is refused, never written back.
   *
   * @param etag the `etag` of the {@link detail} or {@link read} this change is decided from
   * @throws {Err.GatewayInvalidArgumentError} nothing to change, a field is empty, `access` is not `public`,
   *   `private`, `true-supers` or `supers`, or `etag` is empty; nothing sent
   * @throws {Err.GatewayPreconditionFailedError} `412`: it changed since `etag`; read it again
   * @throws {Err.GatewayPreconditionRequiredError} `428`: the gateway did not get an `If-Match`
   * @throws {Err.GatewayScopeError} the token lacks `kb:manage` (`scope`)
   * @throws {Err.GatewayAccessRefusedError} `400` on a request that named `access`
   * @throws {Err.GatewayError} a subclass for any other gateway failure
   * @lastreviewed null
   */
  async update(id: string, etag: string, changes: GatewayKnowledgeBaseChanges): Promise<GatewayKnowledgeBaseDetail> {
    const path = this.pathOf(id);
    if (typeof etag !== "string" || etag.trim().length === 0) {
      throw new Err.GatewayInvalidArgumentError("A knowledge base change needs the ETag it was read at.");
    }
    const body: Record<string, JsonValue> = {};
    if (changes.title !== undefined) {
      body.title = requireText(changes.title, "title");
    }
    if (changes.liveBranch !== undefined) {
      body.liveBranch = requireText(changes.liveBranch, "live branch");
    }
    if (changes.access !== undefined) {
      body.access = accessBody(changes.access);
    }
    if (Object.keys(body).length === 0) {
      throw new Err.GatewayInvalidArgumentError("A knowledge base change names nothing to change.");
    }
    const answer = await this.sendAdmin(Http.Methods.PATCH, path, body, { "If-Match": etag });
    return detailFrom(answer.body, `PATCH ${path}`, answer.status);
  }

  private pathOf(id: string): string {
    if (typeof id !== "string" || id.length === 0 || HIDDEN_CHARACTERS.test(id)) {
      throw new Err.GatewayInvalidArgumentError("A knowledge base id must be non-empty text.");
    }
    if (containsTokenShape(id)) {
      // Never quoted, put in a path or logged: it may be a pasted secret.
      throw new Err.GatewayInvalidArgumentError("A knowledge base id must not contain an access token.");
    }
    return `${Gateway.Paths.KNOWLEDGE_BASES}/${encodeURIComponent(id)}`;
  }

  // One admin request. A plain 400 on a body that named `access` becomes GatewayAccessRefusedError.
  private async sendAdmin(
    method: string,
    path: string,
    body?: Record<string, JsonValue>,
    headers?: Record<string, string>
  ): Promise<GatewayResponse> {
    try {
      return await this.client.requestDetailed(method, path, { body, headers });
    } catch (error) {
      if (body?.access !== undefined && error instanceof Err.GatewayInvalidRequestError) {
        throw new Err.GatewayAccessRefusedError(error.message, error.code);
      }
      throw error;
    }
  }

  // The clone half of readPage: confirm the folder is a clone of the knowledge base, then read the page at its head.
  private async readPageFromClone(
    kb: GatewayKnowledgeBase | null,
    parsed: ParsedRef,
    target: PageTarget,
    reason: GatewayKbPageFallbackReason,
    options: GatewayKbReadPageOptions
  ): Promise<GatewayKbPage> {
    const ref =
      kb?.ref ?? (parsed.tenant === null ? `global/${parsed.name}` : `tenant/${parsed.tenant}/${parsed.name}`);
    const why = FALLBACK_WORDS[reason];
    if (options.fallback === false) {
      throw new Err.GatewayKbPageError(
        `Knowledge base ${ref}: ${why}, and no clone read was asked for.`,
        "no-fallback",
        reason
      );
    }
    if (options.clone === undefined || options.clone === "") {
      throw new Err.GatewayKbPageError(
        `Knowledge base ${ref}: ${why}, and no clone was given to read.`,
        "no-clone",
        reason
      );
    }
    let dir: string;
    try {
      dir = absoluteDir(options.clone, options.cwd);
    } catch (error) {
      // Its message quotes the folder or cwd, which may hold a pasted secret.
      throw error instanceof Err.GatewayInvalidArgumentError
        ? new Err.GatewayInvalidArgumentError(redactTokenShapes(error.message))
        : error;
    }
    // The folder is quoted only with anything token-shaped in it replaced.
    const shown = redactTokenShapes(dir);
    const notAClone = (error: unknown): never => {
      if (error instanceof Err.GatewayWorkingCopyError) {
        throw new Err.GatewayKbPageError(
          redactTokenShapes(`Knowledge base ${ref}: ${why}, and ${error.message}`),
          "not-a-clone",
          reason
        );
      }
      throw error;
    };
    // The clone's own .git only: a link anywhere in what is read would have config, refs or objects read elsewhere.
    try {
      this.git.requireOwnGitDir(dir);
    } catch (error) {
      notAClone(error);
    }
    const origin = await this.git
      .originUrl(dir)
      .catch((error: unknown) =>
        notAClone(
          error instanceof Err.GatewayError
            ? error
            : new Err.GatewayWorkingCopyError(`${shown} does not hold a usable git repository.`, "not-a-clone")
        )
      );
    const expected =
      kb?.gitUrl ??
      `${await this.client.origin()}${Gateway.Paths.GIT}/${parsed.tenant === null ? "knowledge-base" : `U${parsed.tenant.slice(1)}-system`}/kb-${asciiLower(parsed.name)}.git`;
    if (origin === null || !sameRepoUrl(origin, expected)) {
      throw new Err.GatewayKbPageError(
        `Knowledge base ${ref}: ${why}, and ${shown} is not a clone of it.`,
        "clone-mismatch",
        reason
      );
    }
    let found = await this.git
      .readFileAtHead(dir, target.file, { anyCaseName: isReadme(target.file) })
      .catch(notAClone);
    if (found.kind === "missing" && target.folderReadme !== null) {
      found = await this.git.readFileAtHead(dir, target.folderReadme, { anyCaseName: true }).catch(notAClone);
    }
    if (found.kind === "link") {
      throw new Err.GatewayKbPageError(
        `Knowledge base ${ref}: the page in ${shown} is a symbolic link or a submodule, which is never read.`,
        "clone-refused",
        reason
      );
    }
    if (found.kind === "missing") {
      throw new Err.GatewayKbPageError(
        `Knowledge base ${ref}: the clone ${shown} has no such page at its head commit.`,
        "not-found",
        reason,
        "clone"
      );
    }
    return {
      ref,
      page: found.path,
      source: "clone",
      commit: found.head,
      text: new TextDecoder("utf-8").decode(found.bytes),
      clone: dir,
      fallbackReason: reason,
    };
  }

  // Refuse, from what is on disk alone, a clone that is detached or not on the KB's current live branch.
  private async requireLiveBranch(dir: string, kb: GatewayKnowledgeBase): Promise<void> {
    const { branch, upstream } = await this.git.status(dir);
    if (branch !== kb.liveBranch || upstream !== `origin/${kb.liveBranch}`) {
      throw new Err.GatewayKnowledgeBaseError(
        branch === null
          ? `${dir} is on a detached head, but knowledge base ${kb.ref} is used only on its live branch ${kb.liveBranch}.`
          : branch !== kb.liveBranch
            ? `${dir} is on branch ${branch}, but knowledge base ${kb.ref} is used only on its live branch ${kb.liveBranch}.`
            : `${dir} is on branch ${branch}, which tracks ${upstream ?? "nothing"}, but knowledge base ${kb.ref} is used only on its live branch ${kb.liveBranch}.`,
        "wrong-branch",
        kb.ref,
        [],
        { branch, liveBranch: kb.liveBranch, upstream }
      );
    }
  }
}
