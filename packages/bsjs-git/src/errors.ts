/**
 * Discriminant carried by every {@link BsjsGitError}, so callers can branch without `instanceof`.
 *
 * The first group mirrors what the platform's git proxy answers; the rest are this package's own.
 * @lastreviewed null
 */
export type BsjsGitErrorCode =
  | "AUTH_REQUIRED"
  | "PERMISSION_DENIED"
  | "PUSH_NOT_ENABLED"
  | "CODE_LOCKED"
  | "REPO_NOT_FOUND"
  | "UNSUPPORTED_REQUEST"
  | "SERVER_ERROR"
  | "TRANSPORT"
  | "PUSH_REJECTED"
  | "NOT_FAST_FORWARD"
  | "IDENTITY_REQUIRED"
  | "UNPUSHED_CHANGES"
  | "PUBLISH_REFUSED"
  | "PUBLISH_FAILED"
  | "BUILD_FAILED"
  | "BUILD_FAST_FORWARD_BLOCKED"
  | "PUBLISH_PIN_MISMATCH"
  | "GIT_MODE_FAILED"
  | "UNKNOWN_SCRIPT_TYPE"
  | "LEGACY_HISTORY"
  | "BAD_SAVE_STATE"
  | "AUTOCRLF";

/**
 * Base class of every error this package throws deliberately.
 * @lastreviewed null
 */
export class BsjsGitError extends Error {
  constructor(
    readonly code: BsjsGitErrorCode,
    message: string,
    options?: { cause?: unknown }
  ) {
    super(message, options);
    this.name = new.target.name;
  }
}

/**
 * The proxy answered 401: no credentials, or a token it did not accept.
 * @lastreviewed null
 */
export class GitAuthError extends BsjsGitError {
  constructor(message = "The platform did not accept the token (HTTP 401)") {
    super("AUTH_REQUIRED", message);
  }
}

/**
 * The proxy answered 403. `reason` is the server's own sentence (it is empty for the row-gated lanes, which say nothing).
 * @lastreviewed null
 */
export class GitPermissionError extends BsjsGitError {
  constructor(
    readonly reason: string,
    code: "PERMISSION_DENIED" | "PUSH_NOT_ENABLED" | "CODE_LOCKED" = "PERMISSION_DENIED"
  ) {
    super(code, reason ? `Refused by the platform: ${reason}` : "Refused by the platform (HTTP 403)");
  }
}

/**
 * A push was refused because the script publishes over WebDAV, so its repo is a read-only mirror. Enabling git
 * publishing on the script is the platform's side of the fix, not this client's.
 * @lastreviewed null
 */
export class GitPushNotEnabledError extends GitPermissionError {
  constructor(reason: string) {
    super(reason, "PUSH_NOT_ENABLED");
  }
}

/**
 * A push was refused because the script's code is locked (carries a fixed id or is frozen).
 * @lastreviewed null
 */
export class GitCodeLockedError extends GitPermissionError {
  constructor(reason: string) {
    super(reason, "CODE_LOCKED");
  }
}

/**
 * The proxy answered 404: the script has no repo yet, the caller cannot see it, or git integration is off. The
 * platform deliberately does not say which.
 * @lastreviewed null
 */
export class GitRepoNotFoundError extends BsjsGitError {
  constructor() {
    super("REPO_NOT_FOUND", "The script's git repo was not found (HTTP 404): it has no repo yet, or is not visible");
  }
}

/**
 * The proxy answered 415: the request body's content type is one the platform has already consumed.
 * @lastreviewed null
 */
export class GitUnsupportedRequestError extends BsjsGitError {
  constructor() {
    super("UNSUPPORTED_REQUEST", "The platform refused the git request's content type (HTTP 415)");
  }
}

/**
 * The proxy answered 5xx (502 is the forge being unreachable or misconfigured).
 * @lastreviewed null
 */
export class GitServerError extends BsjsGitError {
  constructor(readonly status: number) {
    super("SERVER_ERROR", `The platform's git service failed (HTTP ${status})`);
  }
}

/**
 * The request never produced an HTTP answer (network down, aborted).
 * @lastreviewed null
 */
export class GitTransportError extends BsjsGitError {
  constructor(cause: unknown) {
    super("TRANSPORT", `Could not reach the platform: ${cause instanceof Error ? cause.message : String(cause)}`, {
      cause,
    });
  }
}

/**
 * The forge accepted the connection but refused the ref update, in git's own vocabulary. `protectedBranch` is true when
 * the ref is the published branch, which a proxied push can never move.
 * @lastreviewed null
 */
export class GitPushRejectedError extends BsjsGitError {
  constructor(
    readonly ref: string,
    readonly reason: string,
    readonly protectedBranch: boolean
  ) {
    super(
      "PUSH_REJECTED",
      protectedBranch
        ? `Push to ${ref} refused: the published branch can only be moved by a publish (${reason})`
        : `Push to ${ref} refused: ${reason}`
    );
  }
}

/**
 * The push would not be a fast-forward: fetch and integrate the remote draft first.
 * @lastreviewed null
 */
export class GitNotFastForwardError extends BsjsGitError {
  constructor(readonly ref: string) {
    super("NOT_FAST_FORWARD", `Push to ${ref} is not a fast-forward; fetch and integrate the remote branch first`);
  }
}

/**
 * Commits need a caller-supplied author; this package never invents one.
 * @lastreviewed null
 */
export class GitIdentityError extends BsjsGitError {
  constructor(message: string) {
    super("IDENTITY_REQUIRED", message);
  }
}

/**
 * A publish was attempted while the local draft has commits the platform's draft does not.
 * @lastreviewed null
 */
export class GitUnpushedChangesError extends BsjsGitError {
  constructor(
    readonly localSha: string,
    readonly remoteSha: string | undefined
  ) {
    super("UNPUSHED_CHANGES", "The local draft is not what the platform holds; push it before publishing");
  }
}

/**
 * The platform refused the publish (`PUBLISH_REFUSED`): nothing was written. `reason` is the server's
 * `extensions.reason` (for example `ENTRYPOINT_MISSING`) and `details` its `extensions.publish`.
 * @lastreviewed null
 */
export class PublishRefusedError extends BsjsGitError {
  constructor(
    readonly reason: string | undefined,
    readonly details: unknown,
    message: string
  ) {
    super("PUBLISH_REFUSED", `Publish refused${reason ? ` (${reason})` : ""}: ${message}`);
  }
}

/**
 * Any other publish failure (transport status, a GraphQL error that is not a refusal, an answer without a sha).
 * @lastreviewed null
 */
export class PublishFailedError extends BsjsGitError {
  constructor(message: string, options?: { cause?: unknown }) {
    super("PUBLISH_FAILED", `Publish failed: ${message}`, options);
  }
}

/**
 * Every `DraftBuildRefusalReason` the platform refuses a build with (`PRECONDITION`, `extensions.reason`; web
 * `errors.graphqls`): the draft moved after the push, the build's outcome is unknown, the draft is over the build's
 * size limit, the repo or its draft branch is missing. Nothing is retried on any of them.
 * @lastreviewed null
 */
export const DRAFT_BUILD_REFUSAL_REASONS = [
  "DRAFT_MOVED",
  "BUILD_OUTCOME_UNKNOWN",
  "DRAFT_TOO_LARGE",
  "REPO_MISSING",
  "DRAFT_BRANCH_MISSING",
] as const;

/**
 * One of {@link DRAFT_BUILD_REFUSAL_REASONS}.
 * @lastreviewed null
 */
export type DraftBuildRefusalReason = (typeof DRAFT_BUILD_REFUSAL_REASONS)[number];

/**
 * The reason text as a known {@link DraftBuildRefusalReason}, or `null`.
 * @lastreviewed null
 */
export function draftBuildRefusalReasonOf(raw: unknown): DraftBuildRefusalReason | null {
  return typeof raw === "string" && (DRAFT_BUILD_REFUSAL_REASONS as readonly string[]).includes(raw)
    ? (raw as DraftBuildRefusalReason)
    : null;
}

/**
 * The platform's build of the draft (`compileDraft`) failed without an outcome to report: a refusal (`reason`, one of
 * {@link DRAFT_BUILD_REFUSAL_REASONS}, with nothing built), another GraphQL error (for example the caller may not edit
 * the script; `reason` null, `rawReason` whatever the error carried), an unreadable answer, or a request that failed
 * twice (`networkFailure`: it may or may not have run). The pushed draft is on the platform either way.
 * @lastreviewed null
 */
export class DraftBuildFailedError extends BsjsGitError {
  /** The platform's refusal reason, when it is a known one. @lastreviewed null */
  readonly reason: DraftBuildRefusalReason | null;
  /** `extensions.reason` exactly as sent, `null` when none. @lastreviewed null */
  readonly rawReason: string | null;
  constructor(
    message: string,
    readonly messages: readonly string[] = [],
    readonly networkFailure = false,
    options?: { cause?: unknown; reason?: string | null }
  ) {
    super("BUILD_FAILED", `Draft build failed: ${message}`, options);
    this.rawReason = options?.reason ?? null;
    this.reason = draftBuildRefusalReasonOf(this.rawReason);
  }
}

/**
 * The build was refused because the platform's draft is no longer the commit this client pushed (`DRAFT_MOVED`):
 * someone pushed in between. Nothing was built; fetch the draft and check it again.
 * @lastreviewed null
 */
export class DraftBuildMovedError extends DraftBuildFailedError {
  constructor(
    readonly details: unknown,
    message: string
  ) {
    super(message, [message], false, { reason: "DRAFT_MOVED" });
  }
}

/**
 * The platform's `DraftBuildRefusalReason` for a build whose push to the forge it could not confirm: the build commit
 * may or may not be on the draft branch.
 * @lastreviewed null
 */
export const BUILD_OUTCOME_UNKNOWN_REASON = "BUILD_OUTCOME_UNKNOWN";

/**
 * The platform could not tell whether its build commit landed ({@link BUILD_OUTCOME_UNKNOWN_REASON}). Not retried: a
 * second request could build again. {@link ScriptRepo.compileDraft} turns it into `outcomeUnknown` after reading the
 * draft back; it reaches a caller only from a lower-level request.
 * @lastreviewed null
 */
export class DraftBuildOutcomeUnknownError extends DraftBuildFailedError {
  constructor(
    readonly details: unknown,
    message: string
  ) {
    super(message, [message], false, { reason: BUILD_OUTCOME_UNKNOWN_REASON });
  }
}

/**
 * A pinned publish ({@link ScriptRepo.publish} with `at`) was refused before asking the platform: the local draft is
 * neither the commit asked for nor a build of it (for example a later save moved it), so publishing it would publish
 * something other than what was built and checked. Nothing was sent.
 * @lastreviewed null
 */
export class PublishPinMismatchError extends BsjsGitError {
  constructor(
    readonly at: string,
    readonly local: string
  ) {
    super(
      "PUBLISH_PIN_MISMATCH",
      `The publish was pinned to ${at}, but the local draft is at ${local}, which is neither that commit nor a build of it`
    );
  }
}

/**
 * The platform built the draft, but the local draft could not be moved to its build commit because local files are in
 * the way: each path in `paths` is one the build changes whose local copy matches neither the pushed commit nor the
 * build (a local edit, or an untracked or ignored file). Nothing was changed here: the local draft branch, index and
 * working tree are as they were.
 * @lastreviewed null
 */
export class GitBuildFastForwardBlockedError extends BsjsGitError {
  constructor(
    readonly buildCommitSha: string,
    readonly paths: readonly string[]
  ) {
    super(
      "BUILD_FAST_FORWARD_BLOCKED",
      `The draft folder was not moved to the platform's build commit ${buildCommitSha}: ${paths.length} local ` +
        `file(s) the build changes differ from both the pushed commit and the build: ${paths.join(", ")}`
    );
  }
}

/**
 * The script's class id has no known publish mutation.
 * @lastreviewed null
 */
export class UnknownScriptTypeError extends BsjsGitError {
  constructor(classid: string) {
    super("UNKNOWN_SCRIPT_TYPE", `No script type is known for classid ${classid}`);
  }
}

/**
 * The legacy history endpoint answered with something other than the contract.
 * @lastreviewed null
 */
export class LegacyHistoryError extends BsjsGitError {
  constructor(
    message: string,
    readonly status?: number
  ) {
    super("LEGACY_HISTORY", message);
  }
}

/**
 * A stored saveState was not a version 0 or version 1 tree.
 * @lastreviewed null
 */
export class BadSaveStateError extends BsjsGitError {
  constructor(message: string) {
    super("BAD_SAVE_STATE", message);
  }
}

/**
 * Switching the script to git publishing failed, or left it without a clone URL.
 * @lastreviewed null
 */
export class GitModeError extends BsjsGitError {
  constructor(message: string, cause?: unknown) {
    super("GIT_MODE_FAILED", `Could not switch the script to git publishing: ${message}`, { cause });
  }
}

/**
 * The reason the platform gives (`PUBLISH_REFUSED`) when the draft it holds is no longer the commit the caller verified
 * and asked to publish (`expectedDraftSha`).
 * @lastreviewed null
 */
export const DRAFT_MOVED_REASON = "DRAFT_MOVED";

/**
 * The publish was refused because the platform's draft moved after this client verified it (someone pushed in between):
 * nothing was published, and the draft to publish must be fetched and checked again.
 * @lastreviewed null
 */
export class PublishDraftMovedError extends PublishRefusedError {
  constructor(details: unknown, message: string) {
    super(DRAFT_MOVED_REASON, details, message);
  }
}

/**
 * A publish refused by the build manifest check. `withheld` is the server's `extensions.publish.withheld`: the stale
 * paths for {@link PublishBuildStaleError}, the manifest's path for the other two.
 * @lastreviewed null
 */
export abstract class PublishBuildError extends PublishRefusedError {
  readonly withheld: string[];
  constructor(reason: string, details: unknown, message: string) {
    super(reason, details, message);
    const withheld = (details as { withheld?: unknown } | null | undefined)?.withheld;
    this.withheld = Array.isArray(withheld) ? withheld.filter((p): p is string => typeof p === "string") : [];
  }
}

/**
 * The draft's sources no longer match the build manifest (`BUILD_STALE`): rebuild and push. `withheld` lists the stale
 * paths.
 * @lastreviewed null
 */
export class PublishBuildStaleError extends PublishBuildError {
  constructor(details: unknown, message: string) {
    super("BUILD_STALE", details, message);
  }
}

/**
 * The draft has a `tsconfig.json` but no build manifest (`BUILD_MANIFEST_MISSING`): build and push. `withheld` holds the
 * manifest's path.
 * @lastreviewed null
 */
export class PublishBuildManifestMissingError extends PublishBuildError {
  constructor(details: unknown, message: string) {
    super("BUILD_MANIFEST_MISSING", details, message);
  }
}

/**
 * The build manifest cannot be read (`BUILD_MANIFEST_INVALID`): not a JSON object, a version other than 1, or a hash
 * that is not 40 hex digits. `withheld` holds the manifest's path.
 * @lastreviewed null
 */
export class PublishBuildManifestInvalidError extends PublishBuildError {
  constructor(details: unknown, message: string) {
    super("BUILD_MANIFEST_INVALID", details, message);
  }
}

/**
 * The clone's own git config turns `core.autocrlf` on (`true`, `input` or another true spelling). isomorphic-git then
 * reads CRLF working files as LF, so a local line-ending edit looks unchanged and a pull or checkout could overwrite
 * it, and a commit would store different bytes than the file holds. Nothing was read or changed. The message does not
 * quote `dir` (a folder name may hold a pasted secret); it is on the error.
 * @lastreviewed null
 */
export class GitAutocrlfError extends BsjsGitError {
  constructor(
    readonly dir: string,
    readonly value: string
  ) {
    super(
      "AUTOCRLF",
      `The git clone sets core.autocrlf to ${value} in its own config; git operations here keep file bytes exactly as ` +
        `they are and do not convert line endings, so it was not read.`
    );
  }
}
