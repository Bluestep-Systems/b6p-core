import * as path from "path";
import { B6PUri } from "../B6PUri";
import { cloneUrlOf, filesUrlOf, parseScriptAddress, type ScriptRepoAddress } from "../data/ScriptAddress";
import { ScriptUrlParser } from "../data/ScriptUrlParser";
import type { BuildFastForward, DraftBuildRefusalReason, GitIdentity } from "@bluestep-systems/b6p-core-bsjs-git";
import { FolderNames, SpecialFiles } from "../constants";
import { OrgWorker } from "../data/OrgWorker";
import { Err } from "../Err";
import type { ScriptMetaData } from "../types";
import type { PublishRefusal } from "./GitSync";
import type { TypeCheckError } from "./ServerCompile";
import type { SnapshotRefusal } from "../data/ServerVersion";
import {
  auditDraft,
  clonedScriptAt,
  draftFolderOf,
  GitSwitchDeclinedError,
  pullDraft,
  type DraftTarget,
} from "./GitSync";
import { executePush, legacySyncRecords, type BuildIncomplete, type PushResult } from "./push";
import type { ScriptContext } from "./ScriptContext";
import { ScriptFactory } from "./ScriptFactory";
import { scriptPlaceOf, type ScriptPlace } from "./ScriptPlace";
import { shapeOf } from "./ScriptShape";

/**
 * Result returned by {@link ScriptService.audit}.
 * @lastreviewed null
 */
export interface AuditResult {
  changedFiles: string[];
  baseUrl: string;
}

/**
 * The folder a script is worked on in, once the script itself is known.
 * @lastreviewed null
 */
interface ScriptFolderTarget {
  readonly U: string;
  /**
   * The folder that holds `draft/` and `declarations/`; `null` for a clone of the draft alone.
   * @lastreviewed null
   */
  readonly rootPath: string | null;
  readonly draftPath: string;
  /**
   * Whether the folder is `<U######>/<script>`, where the stored metadata is looked up by the folder's name.
   * @lastreviewed null
   */
  readonly inShape: boolean;
}

/**
 * How the files of a folder's draft are listed to the user and named in `overwriteLocalPaths`.
 * @lastreviewed null
 */
function draftPrefixOf(folder: ScriptFolderTarget): string {
  return folder.rootPath === null
    ? `${path.basename(folder.draftPath)}/`
    : `${path.basename(folder.rootPath)}/${FolderNames.DRAFT}/`;
}

/**
 * Outcome of a pull, for callers that need more signal than the human-facing
 * messages — the pull-side counterpart of `PushResult`. A machine consumer
 * (CLI `--json`, the VS Code LM tool) that only sees "the promise resolved"
 * would otherwise report unqualified success for a pull that deliberately
 * left locally-edited files unsynced.
 * @lastreviewed null
 */
export interface PullResult {
  /**
   * Local file paths the divergence guard kept instead of overwriting —
   * files whose content differed from both the platform copy and the recorded
   * last-synced hash. Empty when everything synced.
   * @lastreviewed null
   */
  keptLocalPaths: string[];
  /**
   * True when this pull switched the script from WebDAV to git publishing, which cannot be undone: its draft and
   * snapshot no longer accept WebDAV writes.
   * @lastreviewed null
   */
  switchedToGit: boolean;
}

/**
 * Shape of the JSON config file consumed by {@link ScriptService.deploy}.
 * @lastreviewed null
 */
export interface DeployConfig {
  /** Local path to the script root whose `draft/` folder is pushed. */
  sourceRootPath: string;
  /** One entry per destination formula URL. */
  targets: Array<{
    url: string;
    snapshot?: boolean;
  }>;
  /**
   * Who the deploy's commits are by; default: the git config of the source draft folder, then the environment.
   * @lastreviewed null
   */
  author?: GitIdentity;
  /**
   * The commit message of each target's commit.
   * @lastreviewed null
   */
  message?: string;
  /**
   * The caller already confirmed switching WebDAV targets to git (one-way), so do not ask.
   * @lastreviewed null
   */
  enableGit?: boolean;
}

/**
 * What {@link ScriptService.deploy} did for one target. `error` carries the typed error (for example a
 * `GitIdentityError`) when the target failed before or during the push; the other fields are then empty.
 * @lastreviewed null
 */
export interface DeployTargetResult {
  target: string;
  pushed: boolean;
  commitSha: string | null;
  publishedSha: string | null;
  publishError: string | null;
  /**
   * The platform's structured refusal of the publish, when it refused.
   * @lastreviewed null
   */
  publishRefusal: PublishRefusal | null;
  /**
   * The build commit the platform made on the target, when it made one (see `PushResult.buildCommitSha`).
   * @lastreviewed null
   */
  buildCommitSha: string | null;
  /**
   * Whether the platform vouched for the target's build; `null` when no build ran (see `PushResult.buildVouched`).
   * @lastreviewed null
   */
  buildVouched: boolean | null;
  /**
   * Why the target's build request failed after its push, when it did.
   * @lastreviewed null
   */
  buildError: string | null;
  /**
   * What the target's `buildError` is (see `PushResult.buildErrorKind`).
   * @lastreviewed null
   */
  buildErrorKind: "not-requested" | "refused" | "request-failed" | null;
  /**
   * The target's build refusal reason (see `PushResult.buildErrorReason`).
   * @lastreviewed null
   */
  buildErrorReason: DraftBuildRefusalReason | null;
  /**
   * The target's build status after which it does not publish, when it had one (see `PushResult.buildIncomplete`).
   * @lastreviewed null
   */
  buildIncomplete: BuildIncomplete | null;
  /**
   * How the scratch clone was moved to the target's build commit (see `PushResult.buildFastForward`).
   * @lastreviewed null
   */
  buildFastForward: BuildFastForward | null;
  /**
   * Set when a snapshot was asked for but the target's server does not build git drafts (see `PushResult.snapshotRefused`).
   * @lastreviewed null
   */
  snapshotRefused: SnapshotRefusal | null;
  /**
   * The count of the platform build's diagnostics in the script's own sources (never a `.d.ts`); `null` when no build ran.
   * @lastreviewed null
   */
  typeCheckDiagnostics: number | null;
  /**
   * The diagnostics counted in `typeCheckDiagnostics`, located (`file` relative to the draft folder).
   * @lastreviewed null
   */
  typeCheckErrors: TypeCheckError[];
  switchedToGit: boolean;
  error?: unknown;
}

/**
 * Every script-management operation: moving a script tree between the local
 * filesystem and the BlueStep platform over WebDAV, and reasoning about the
 * difference between the two.
 *
 * Reached as `B6PCore.script`. It is one subsystem of the SDK, not the whole of
 * it — anything that is not about the script tree belongs beside it in its own
 * service, rather than being added here.
 *
 * Everything it needs arrives through the constructor as a {@link ScriptContext}.
 * It holds no reference to the orchestrator that built it, and this file must not
 * import `B6PCore` — not even `import type` for a JSDoc `{@link}`, which is what
 * previously created a source-level cycle here. Refer to it in plain backticks.
 * @lastreviewed null
 */
export class ScriptService {
  private factory: ScriptFactory | null = null;

  constructor(private readonly ctx: ScriptContext) {}

  /**
   * The lazily-created {@link ScriptFactory} bound to this service's context.
   *
   * Script-tree classes should not reach for this — a {@link ScriptRoot} mints its
   * own factory from the context it already holds. It is here for callers that
   * start from a bare path and need to enter the tree.
   * @lastreviewed null
   */
  getFactory(): ScriptFactory {
    return (this.factory ??= new ScriptFactory(this.ctx));
  }

  /**
   * Create a {@link ScriptUrlParser} wired to this service's session and logger.
   * @lastreviewed null
   */
  /**
   * Record the host a pull just reached with the stored token, so git's credential requests for it
   * are answered. A failure here never fails the pull.
   * @lastreviewed null
   */
  private async recordGitCredentialHost(url: URL): Promise<void> {
    try {
      await this.ctx.gitCredentialHosts.record(url);
    } catch {
      this.ctx.logger.warn("The pulled script's host could not be recorded for git's credential requests.");
    }
  }

  private createParser(url: string): ScriptUrlParser {
    return new ScriptUrlParser(url, this.ctx.sessionManager, this.ctx.logger, this.ctx.prompt);
  }

  /**
   * The name of the script's folder under `<workspace>/<U>`: the one made from its platform name, unless the script is
   * already in a folder of another name there. That is the folder the metadata links to it (the script was renamed on
   * the platform, or an earlier version named it differently), or the one the earlier naming rule gives (the metadata
   * is gone).
   * @lastreviewed null
   */
  private async folderNameOf(parser: ScriptUrlParser, U: string, workspacePath: string): Promise<string> {
    const name = await parser.getScriptName();
    await this.ctx.scriptMetadataStore.whenReady();
    const linked = this.ctx.scriptMetadataStore.findByWebdavId(U, parser.webDavId)?.scriptName;
    const earlierRule = (await parser.getPlatformName()).replace(/[/\\]/g, "_");
    for (const candidate of [linked, earlierRule, name]) {
      if (
        candidate &&
        !/^\.\.?$/.test(candidate) &&
        (await this.ctx.fs.exists(B6PUri.fromFsPath(path.join(workspacePath, U, candidate))))
      ) {
        return candidate;
      }
    }
    return name;
  }

  /**
   * The `files/` URL of what a caller typed: such a URL as it is, or a script's git clone URL or id looked up on its
   * site. A user name or token in it is dropped: the answer may be logged.
   * @param site The site an id alone is on
   * @lastreviewed null
   */
  private async filesUrlFrom(address: string, site?: string): Promise<string> {
    const repo = parseScriptAddress(address, site);
    return repo ? filesUrlOf(repo, this.ctx.sessionManager) : address.replace(/^(\s*https?:\/\/)[^/]*@/i, "$1");
  }

  /**
   * The org a site belongs to, from the org cache or asked of the site.
   * @lastreviewed null
   */
  private async orgAt(origin: string): Promise<string> {
    await this.ctx.orgCache.whenReady();
    const site = new URL(origin);
    return this.ctx.orgCache.findUCacheOnly(site) ?? (await this.askOrgOf(site));
  }

  private askOrgOf(site: URL): Promise<string> {
    return new OrgWorker(site, (url, init) => this.ctx.sessionManager.plainFetch(url, init)).getU();
  }

  /**
   * {@link orgAt} for the site a clone names.
   * @throws an {@link Err.ScriptSiteUnreachableError} when that site does not answer
   * @lastreviewed null
   */
  private async orgOfClone(repo: ScriptRepoAddress, draftPath: string): Promise<string> {
    try {
      return await this.orgAt(repo.origin);
    } catch (error) {
      throw new Err.ScriptSiteUnreachableError(draftPath, cloneUrlOf(repo), String(error));
    }
  }

  /**
   * The place a path belongs to.
   * @throws an {@link Err.ScriptFolderNotFoundError} when it is in no script's folder
   * @lastreviewed null
   */
  private async placeOf(filePath: string): Promise<ScriptPlace> {
    const place = await scriptPlaceOf(this.ctx, filePath);
    if (!place) {
      throw new Err.ScriptFolderNotFoundError(filePath);
    }
    return place;
  }

  /**
   * The stored metadata of a place in the `<U######>/<script>` folders.
   * @throws an {@link Err.ScriptMismatchError} when the place's clone is of another script, or of a script in another
   *   org (an id is only unique in its org)
   * @throws an {@link Err.ScriptSiteUnreachableError} when the clone's site cannot be asked for its org
   * @lastreviewed null
   */
  private async recordedAt(place: ScriptPlace): Promise<ScriptMetaData | undefined> {
    if (place.U === null || place.rootPath === null) {
      return undefined;
    }
    const store = this.ctx.scriptMetadataStore;
    await store.whenReady();
    const recorded = store.findByScriptName(place.U, path.basename(place.rootPath));
    if (place.repo) {
      const recordedId = recorded?.scriptKey?.toCompoundId();
      const clonedId = place.repo.key.toCompoundId();
      if ((recordedId && recordedId !== clonedId) || (await this.orgOfClone(place.repo, place.draftPath)) !== place.U) {
        throw new Err.ScriptMismatchError(
          place.draftPath,
          cloneUrlOf(place.repo),
          recordedId ? `script ${recordedId} of ${place.U}` : `a script of ${place.U}`
        );
      }
    }
    return recorded;
  }

  /**
   * The `files/` URL of the script at a place, or `null` when neither its clone nor the stored metadata names one. A
   * clone's site is asked for the folder of its script: the metadata's folder number is never put on the clone's site.
   * When that site does not answer, the org's other addresses are not tried: a push meant for a test site that is down
   * must not land on the live one.
   * @throws an {@link Err.ScriptSiteUnreachableError} when the clone's site does not answer
   * @lastreviewed null
   */
  private async filesUrlAt(place: ScriptPlace): Promise<string | null> {
    const recorded = await this.recordedAt(place);
    if (place.repo) {
      try {
        return await filesUrlOf(place.repo, this.ctx.sessionManager);
      } catch (error) {
        // The org may have come from the cache. A site that answers has a reason of its own: a refusal, no sign-in.
        try {
          await this.askOrgOf(new URL(place.repo.origin));
        } catch {
          throw new Err.ScriptSiteUnreachableError(place.draftPath, cloneUrlOf(place.repo), String(error));
        }
        throw error;
      }
    }
    if (!recorded) {
      return null;
    }
    const site = await this.ctx.orgCache.getAnyBaseUrl(recorded.U);
    return `${site.toString()}files/${recorded.webdavId}/`;
  }

  /**
   * {@link filesUrlAt}, asking for an address when nothing names the script.
   * @returns `null`, reported, when none is given
   * @lastreviewed null
   */
  private async filesUrlAtOrAsk(place: ScriptPlace, question: string): Promise<string | null> {
    const known = await this.filesUrlAt(place);
    if (known) {
      return known;
    }
    const typed = await this.ctx.prompt.inputBox({ prompt: question });
    if (!typed) {
      this.ctx.prompt.error("No formula URL provided");
      return null;
    }
    return this.filesUrlFrom(typed);
  }

  /**
   * The folder a command on a local path works in: the script's own when it is in the workspace, else the one it has,
   * or would get, in that workspace. The folder is the script's own when the clone in it or the stored metadata says so.
   * Being in the script's org is not enough: a pull into it would replace files that are nobody's copy of the script.
   * @lastreviewed null
   */
  private async folderFor(
    place: ScriptPlace,
    parser: ScriptUrlParser,
    workspacePath: string
  ): Promise<ScriptFolderTarget> {
    const U = await parser.getU();
    const within = path.relative(path.resolve(workspacePath), place.draftPath);
    const isTheScripts =
      place.repo !== null || (place.U === U && (await this.recordedAt(place))?.webdavId === parser.webDavId);
    if (isTheScripts && within.split(path.sep)[0] !== ".." && !path.isAbsolute(within)) {
      return { U, rootPath: place.rootPath, draftPath: place.draftPath, inShape: place.U === U };
    }
    return this.workspaceFolder(parser, U, workspacePath);
  }

  private async workspaceFolder(
    parser: ScriptUrlParser,
    U: string,
    workspacePath: string
  ): Promise<ScriptFolderTarget> {
    const rootPath = path.join(workspacePath, U, await this.folderNameOf(parser, U, workspacePath));
    return { U, rootPath, draftPath: draftFolderOf(rootPath), inShape: true };
  }

  /**
   * Derive the workspace folder (parent of the org folder) from a file path
   * inside a script root. Returns null if the path can't be parsed. Goes by the path's shape alone; {@link workspaceOf}
   * also finds a script in other folders.
   * @lastreviewed null
   */
  deriveWorkspacePath(filePath: string): string | null {
    const shape = shapeOf(filePath);
    return shape ? path.dirname(path.dirname(shape.rootPath)) : null;
  }

  /**
   * The workspace to give a command on a local path so that it works in the script's own folder: the parent of the
   * org folder, or the folder around the script when it is in no org folder.
   * @returns `null` when the path is in no script's folder, or in one that only has a `draft/` no script is known for
   * @lastreviewed null
   */
  async workspaceOf(filePath: string): Promise<string | null> {
    const place = await scriptPlaceOf(this.ctx, filePath);
    if (!place || (place.repo === null && place.U === null)) {
      return null;
    }
    const around = path.dirname(place.rootPath ?? place.draftPath);
    return place.U === null ? around : path.dirname(around);
  }

  // ── Push / Pull ───────────────────────────────────────────────────

  /**
   * Pushes the script at `rootPath` to its target (asked for when `targetUrl` is missing). `rootPath` is any folder with
   * a `draft/` in it, or a git clone of a script's draft.
   * @param opts.targetUrl The target's `files/` URL, git clone URL, or id. An id is looked up on `host`, or on the site
   *   of the clone in `rootPath`
   * @param opts.overwrite Draft-relative paths whose overwrite the caller confirms up front, so
   *   the push doesn't ask about them; see {@link executePush}
   * @returns The push's outcome, or `null` when no target was given
   * @throws an {@link Err.OverwriteDeclinedError} when an overwrite is not confirmed
   * @lastreviewed null
   */
  async push(opts: {
    targetUrl?: string;
    rootPath: string;
    host?: string;
    snapshot?: boolean;
    message?: string;
    overwrite?: string[];
    author?: GitIdentity;
    adoptUnbound?: boolean;
    enableGit?: boolean;
  }): Promise<PushResult | null> {
    const targetUrl = opts.targetUrl ?? (await this.ctx.prompt.inputBox({ prompt: "Paste in the target formula URI" }));
    if (targetUrl === undefined) {
      this.ctx.prompt.error("No target formula URI provided");
      return null;
    }
    const itself = await clonedScriptAt(this.ctx, opts.rootPath);
    const inside = itself ? null : await clonedScriptAt(this.ctx, draftFolderOf(opts.rootPath));
    return await this.pushTo(await this.filesUrlFrom(targetUrl, opts.host ?? (itself ?? inside)?.origin), {
      ...opts,
      ...(itself ? { draftPath: opts.rootPath } : {}),
    });
  }

  private async pushTo(
    targetUrl: string,
    opts: {
      rootPath: string;
      draftPath?: string;
      snapshot?: boolean;
      message?: string;
      overwrite?: string[];
      author?: GitIdentity;
      adoptUnbound?: boolean;
      enableGit?: boolean;
    }
  ): Promise<PushResult> {
    this.ctx.logger.info(`Pushing script from ${opts.rootPath} to ${targetUrl}${opts.snapshot ? " (snapshot)" : ""}`);
    return await executePush({
      ctx: this.ctx,
      targetUrl,
      rootPath: opts.rootPath,
      draftPath: opts.draftPath,
      snapshot: opts.snapshot ?? false,
      message: opts.message,
      overwrite: opts.overwrite,
      author: opts.author,
      adoptUnbound: opts.adoptUnbound,
      enableGit: opts.enableGit,
    });
  }

  /**
   * Pushes the script a local path belongs to: the one its git clone is of, else the one the stored metadata has for
   * its folder, else the one whose address is typed when asked.
   * @returns The push's outcome, or `null` when no address was given
   * @throws an {@link Err.ScriptFolderNotFoundError} when the path is in no script's folder
   * @throws an {@link Err.ScriptMismatchError} when the clone and the metadata name different scripts
   * @lastreviewed null
   */
  async pushCurrent(opts: {
    filePath: string;
    snapshot?: boolean;
    message?: string;
    overwrite?: string[];
    author?: GitIdentity;
    enableGit?: boolean;
  }): Promise<PushResult | null> {
    this.ctx.logger.info(`Push current for file: ${opts.filePath}`);
    const place = await this.placeOf(opts.filePath);
    const targetUrl = await this.filesUrlAtOrAsk(
      place,
      "Could not determine script URL. Paste the target formula URI:"
    );
    if (!targetUrl) {
      return null;
    }
    return await this.pushTo(targetUrl, {
      rootPath: place.rootPath ?? place.draftPath,
      draftPath: place.draftPath,
      snapshot: opts.snapshot,
      message: opts.message,
      overwrite: opts.overwrite,
      author: opts.author,
      enableGit: opts.enableGit,
    });
  }

  /**
   * Pull a script from the platform into the workspace.
   *
   * The draft is the script's git draft branch: a first pull clones it into `<U>/<script>/draft` (a script still
   * publishing over WebDAV is switched to git first, which cannot be undone, after a confirmation), a later one
   * fetches and fast-forwards it. The generated `declarations/` folder is still read over WebDAV.
   *
   * @param opts.formulaUrl The script's `files/` URL, its git clone URL, or its id
   * @param opts.host The site an id alone is on
   * @param opts.overwriteLocalPaths `downstairsPath` entries (as returned by {@link audit}) for which the platform
   *   copy may overwrite even a locally-edited file. Scoped per file — never the whole tree — so a confirmation shown
   *   to the user covers exactly the files that can be force-overwritten and nothing more.
   * @param opts.enableGit The caller already confirmed switching a WebDAV script to git; don't ask.
   * @returns The kept-files outcome, or `null` when the pull aborted before
   *   fetching (no URL, unreadable listing, the wrong-directory guard, or a declined switch to git).
   * @lastreviewed null
   */
  async pull(opts: {
    formulaUrl?: string;
    host?: string;
    workspacePath: string;
    overwriteLocalPaths?: string[];
    enableGit?: boolean;
  }): Promise<PullResult | null> {
    const formulaUrl =
      opts.formulaUrl ?? (await this.ctx.prompt.inputBox({ prompt: "Paste in the desired formula URL" }));
    if (formulaUrl === undefined) {
      this.ctx.prompt.error("No formula URL provided");
      return null;
    }
    const filesUrl = await this.filesUrlFrom(formulaUrl, opts.host);
    this.ctx.logger.info(`Pulling script from ${filesUrl} into ${opts.workspacePath}`);

    const parser = this.createParser(filesUrl);
    return this.pullInto(await this.workspaceFolder(parser, await parser.getU(), opts.workspacePath), parser, opts);
  }

  /**
   * {@link pull} into a folder that is already chosen. A clone of the draft alone gets its draft only: `declarations/`
   * would land in a folder that is not the script's.
   * @lastreviewed null
   */
  private async pullInto(
    folder: ScriptFolderTarget,
    parser: ScriptUrlParser,
    opts: { overwriteLocalPaths?: string[]; enableGit?: boolean }
  ): Promise<PullResult | null> {
    const { U, rootPath, draftPath } = folder;
    const scriptName = path.basename(rootPath ?? draftPath);
    const fetchedScriptObject = rootPath === null ? [] : await parser.getScript(scriptName);
    if (!fetchedScriptObject) {
      this.ctx.logger.warn("fetchedScriptObject is null");
      return null;
    }
    this.ctx.logger.info(`Resolved script name: "${scriptName}" (webdavId: ${parser.webDavId})`);

    // Guard against a known bug where getScriptName() returns the name of a
    // recently-pulled script instead of the correct one (observed when two
    // merge reports share a common name prefix, e.g. "Test_Green" and
    // "Test_bp6_CLI"). If the resolved name is already linked to a *different*
    // webdavId in local metadata, aborting here prevents overwriting the wrong
    // directory and corrupting both scripts.
    await this.ctx.scriptMetadataStore.whenReady();
    const conflictingEntry = folder.inShape ? this.ctx.scriptMetadataStore.findByScriptName(U, scriptName) : undefined;
    const script = await parser.getScriptBaseKey();
    if (conflictingEntry && conflictingEntry.webdavId !== parser.webDavId) {
      this.ctx.prompt.error(
        `Pull aborted: the script "${await parser.getPlatformName()}" (webdavId ${parser.webDavId}) goes into the ` +
          `folder "${scriptName}", which already belongs to the script with webdavId ${conflictingEntry.webdavId}. ` +
          `Nothing was changed. Rename this script on the platform, then pull it again.`
      );
      return null;
    }
    const cloned = await clonedScriptAt(this.ctx, draftPath);
    // The metadata has this very script for the folder, so a clone of the same id is of it when its site is gone.
    const orgOfClone = (repo: ScriptRepoAddress) =>
      this.orgOfClone(repo, draftPath).catch((error: unknown) => {
        if (conflictingEntry && error instanceof Err.ScriptSiteUnreachableError) {
          return U;
        }
        throw error;
      });
    if (cloned && (cloned.key.toCompoundId() !== script.toCompoundId() || (await orgOfClone(cloned)) !== U)) {
      this.ctx.prompt.error(
        `Pull aborted: the script "${await parser.getPlatformName()}" (${script.toCompoundId()}) goes into the folder ` +
          `"${scriptName}", which holds a git clone of ${cloneUrlOf(cloned)}. Nothing was changed. ` +
          `Move that folder, then pull again.`
      );
      return null;
    }

    const factory = this.getFactory();
    const known = folder.inShape || rootPath === null ? undefined : { rootPath, U, webdavId: parser.webDavId };
    const draftPrefix = draftPrefixOf(folder);
    const draftOverwrite = (opts.overwriteLocalPaths ?? [])
      .filter((p) => p.startsWith(draftPrefix))
      .map((p) => p.slice(draftPrefix.length));
    // Locally-edited files the divergence guard kept instead of overwriting;
    // reported as one summary after the loop rather than one warning per file.
    const keptLocalPaths: string[] = [];
    let switchedToGit = false;

    // The script's metadata (what `push`, `audit` and `getSetupUrl` resolve a script by) is written here, since the git
    // pull no longer touches it file by file.
    const scriptRoot =
      rootPath === null ? null : factory.createScriptRoot(B6PUri.fromFsPath(rootPath).asDirectory(), known);
    scriptRoot?.withParser(parser);
    const target: DraftTarget = {
      ctx: this.ctx,
      script,
      baseUrl: `${parser.url.origin}/`,
      draftPath,
    };
    try {
      const drafted = await pullDraft(target, {
        enableGit: opts.enableGit,
        overwrite: draftOverwrite,
        lastSynced: await legacySyncRecords(scriptRoot, draftPath),
      });
      keptLocalPaths.push(...drafted.keptLocalPaths);
      switchedToGit = drafted.switchedToGit;
      await this.recordGitCredentialHost(parser.url);
      await this.ctx.orgCache.rememberHost(U, parser.url);
    } catch (error) {
      if (error instanceof GitSwitchDeclinedError) {
        this.ctx.prompt.error(`Pull aborted: ${error.message}.`);
        return null;
      }
      throw error;
    }
    if (switchedToGit) {
      this.ctx.prompt.warn(
        "This script now publishes through git. The switch cannot be undone: its draft and snapshot no longer " +
          "accept WebDAV writes, and its history is the git history from here on."
      );
    }

    const pullTasks = fetchedScriptObject.map((entry) => ({
      execute: async () => {
        const ultimatePath = path.join(path.dirname(rootPath ?? draftPath), entry.downstairsPath);
        const isDirectory = ultimatePath.endsWith("/") || entry.downstairsPath.endsWith("/");

        if (isDirectory) {
          const uri = B6PUri.fromFsPath(ultimatePath);
          if (!(await this.ctx.fs.exists(uri))) {
            await this.ctx.fs.createDirectory(uri);
          }
        } else {
          // Use ScriptFile.download() so that we get gitignore filtering, ETag-based
          // integrity verification, and `lastPulled` metadata tracking — all the
          // behaviour the previous inline fetch+writeFile loop was missing.
          const fileUri = B6PUri.fromFsPath(ultimatePath);
          const fileRoot = factory.createScriptRoot(fileUri, known);
          fileRoot.withParser(parser);
          const file = factory.createFile(fileUri, fileRoot);
          // Make sure the parent directory exists before download writes the file.
          const parentUri = fileUri.dirname;
          if (!(await this.ctx.fs.exists(parentUri))) {
            await this.ctx.fs.createDirectory(parentUri);
          }
          await file.download(parser, {
            overwriteLocal: opts.overwriteLocalPaths?.includes(entry.downstairsPath) ?? false,
            // Outside the folders a pull makes, a `.gitignore` nothing is recorded about may be the user's own.
            keepUnrecorded: !folder.inShape && path.basename(ultimatePath) === SpecialFiles.GITIGNORE,
            onLocalKept: (fsPath) => keptLocalPaths.push(fsPath),
          });
        }
        return ultimatePath;
      },
      description: "scripts",
    }));

    // Coalesce the per-script metadata writes into a single atomic write at the
    // end of the pull. Each task's upsert would otherwise rewrite state.json in
    // a rapid burst, which trips AV / ransomware heuristics on Windows (see the
    // retry logic in SharedFilePersistence). On a failed pull the finally still
    // makes a best-effort flush of what was pulled so far; if that flush also
    // fails it is logged (not thrown) so the pull's own error is what surfaces.
    await this.ctx.scriptMetadataStore.beginBatch();
    let pullSucceeded = false;
    try {
      await scriptRoot?.modifyMetaData();
      await this.ctx.progress.withProgress(pullTasks, {
        title: "Pulling Script...",
        cleanupMessage: "Cleaning up the downstairs folder...",
      });
      pullSucceeded = true;
    } finally {
      // The kept-files report is emitted here — not after the try/finally — so
      // it survives a pull that throws mid-loop. onLocalKept suppressed the
      // per-file warnings on the promise that this aggregate would be shown;
      // parking it after the block would break that promise on exactly the
      // runs where files were already overwritten before the error.
      if (keptLocalPaths.length > 0) {
        const shown = keptLocalPaths.slice(0, 10);
        const more = keptLocalPaths.length - shown.length;
        this.ctx.prompt.warn(
          `Kept ${keptLocalPaths.length} file(s) that differ from what was last synced ` +
            `(local edits, or a previously interrupted pull) — NOT synced:\n\n${shown.join("\n")}` +
            `${more > 0 ? `\n…and ${more} more` : ""}\n\n` +
            `Sync via an audit pull to take the platform versions, or delete a file and pull again.`
        );
      }
      try {
        await this.ctx.scriptMetadataStore.flush();
      } catch (flushError) {
        // If the pull itself failed, that error is the useful one — keep it and
        // don't let a failed metadata flush mask it. Only surface the flush
        // error when the pull otherwise succeeded.
        if (pullSucceeded) {
          throw flushError;
        }
        this.ctx.logger.error(`Failed to flush script metadata after a failed pull: ${String(flushError)}`);
      }
    }

    this.ctx.prompt.info("Pull complete!");
    return { keptLocalPaths, switchedToGit };
  }

  /**
   * Pulls the script a local path belongs to (found as {@link pushCurrent} finds it) into its own folder, or into
   * `workspacePath` when that folder is not in it.
   * @throws an {@link Err.ScriptFolderNotFoundError} when the path is in no script's folder
   * @throws an {@link Err.ScriptMismatchError} when the clone and the metadata name different scripts
   * @lastreviewed null
   */
  async pullCurrent(opts: {
    filePath: string;
    workspacePath: string;
    enableGit?: boolean;
  }): Promise<PullResult | null> {
    const found = await this.currentScript(opts);
    return found && this.pullInto(found.folder, found.parser, { enableGit: opts.enableGit });
  }

  /**
   * The script a local path belongs to and the folder a pull or audit of it works in.
   * @lastreviewed null
   */
  private async currentScript(opts: {
    filePath: string;
    workspacePath: string;
  }): Promise<{ parser: ScriptUrlParser; folder: ScriptFolderTarget; baseUrl: string } | null> {
    const place = await this.placeOf(opts.filePath);
    const baseUrl = await this.filesUrlAtOrAsk(place, "Could not determine script URL. Paste the formula URL:");
    if (!baseUrl) {
      return null;
    }
    const parser = this.createParser(baseUrl);
    return { parser, folder: await this.folderFor(place, parser, opts.workspacePath), baseUrl };
  }

  // ── Audit ─────────────────────────────────────────────────────────

  /**
   * Compares the draft of the script a local path belongs to (found as {@link pushCurrent} finds it) with the
   * platform's.
   * @throws an {@link Err.ScriptFolderNotFoundError} when the path is in no script's folder
   * @throws an {@link Err.ScriptMismatchError} when the clone and the metadata name different scripts
   * @lastreviewed null
   */
  async audit(opts: { filePath: string; workspacePath: string }): Promise<AuditResult | null> {
    this.ctx.logger.info(`Auditing file: ${opts.filePath}`);
    const found = await this.currentScript(opts);
    return found && this.auditFolder(found);
  }

  private async auditFolder(found: {
    parser: ScriptUrlParser;
    folder: ScriptFolderTarget;
    baseUrl: string;
  }): Promise<AuditResult | null> {
    const { parser, folder, baseUrl } = found;
    const audit = await auditDraft({
      ctx: this.ctx,
      script: await parser.getScriptBaseKey(),
      baseUrl: `${parser.url.origin}/`,
      draftPath: folder.draftPath,
    });
    if (!audit) {
      this.ctx.prompt.error(
        `The draft of "${path.basename(folder.rootPath ?? folder.draftPath)}" is not a git working copy yet, so there ` +
          `is nothing to compare it against. Pull the script first.`
      );
      return null;
    }

    const draftPrefix = draftPrefixOf(folder);
    const changedFiles = [
      ...audit.changed.map((p) => draftPrefix + p),
      ...audit.missingLocally.map((p) => `${draftPrefix}${p} (new)`),
    ];

    if (changedFiles.length === 0) {
      this.ctx.prompt.info("No differences detected. Local script is in sync with the server.");
    } else {
      this.ctx.prompt.info(`Detected ${changedFiles.length} file(s) with differences:\n\n${changedFiles.join("\n")}`);
    }

    return { changedFiles, baseUrl };
  }

  async auditPull(opts: { filePath: string; workspacePath: string }): Promise<void> {
    this.ctx.logger.info(`Auditing file: ${opts.filePath}`);
    const found = await this.currentScript(opts);
    const result = found && (await this.auditFolder(found));
    if (!result || result.changedFiles.length === 0) {
      return;
    }

    // "Cancel" is deliberately FIRST: prompt implementations answer with
    // options[0] on an empty answer and under non-interactive auto-confirm
    // (the CLI's --yes), and this prompt authorizes overwriting locally-edited
    // files. An auto-supplied answer is not a human decision, so the default
    // must be the safe branch; syncing requires typing "Sync" (or clicking it).
    // The ConfirmOptions say the same to implementations that read them.
    const SYNC = "Sync";
    const CANCEL = "Cancel";
    const response = await this.ctx.prompt.confirm(
      `Detected ${result.changedFiles.length} file(s) with differences:\n\n${result.changedFiles.join("\n")}\n\n` +
        `Sync local copy with the server? Locally-edited files in this list will be OVERWRITTEN ` +
        `with the platform copy.`,
      [CANCEL, SYNC],
      { destructive: true, safeOption: CANCEL }
    );

    if (response !== SYNC) {
      this.ctx.logger.info("User declined audit-pull sync");
      return;
    }

    // The user confirmed "Sync" over the explicit changed-file list, so the
    // platform copy wins over local edits — but only for the files that were
    // actually in that list. Scoping the overwrite to the confirmed set keeps
    // the confirmation honest: files audit could not compare (no server content
    // hash) were never disclosed, so they stay protected by the download-side
    // divergence guard. "(new)" entries have no local file to overwrite.
    const NEW_SUFFIX = " (new)";
    const confirmedPaths = result.changedFiles.filter((f) => !f.endsWith(NEW_SUFFIX));
    await this.pullInto(found.folder, found.parser, { overwriteLocalPaths: confirmedPaths });
  }

  // ── Deploy ────────────────────────────────────────────────────────

  async deploy(opts: { configPath: string }): Promise<DeployTargetResult[] | null> {
    this.ctx.logger.info(`Quick deploy from config: ${opts.configPath}`);

    // Read config file
    const configUri = B6PUri.fromFsPath(opts.configPath);
    if (!(await this.ctx.fs.exists(configUri))) {
      this.ctx.prompt.error(`Config file not found: ${opts.configPath}`);
      return null;
    }

    const configContent = await this.ctx.fs.readFile(configUri);
    const configText = Buffer.from(configContent).toString("utf-8");

    let config: DeployConfig;
    try {
      config = JSON.parse(configText) as DeployConfig;
    } catch (error) {
      this.ctx.prompt.error(`Failed to parse config file: ${error instanceof Error ? error.message : error}`);
      return null;
    }

    if (!config.sourceRootPath || !config.targets || config.targets.length === 0) {
      this.ctx.prompt.error("Invalid config file. Required fields: sourceRootPath, targets[]");
      return null;
    }

    this.ctx.logger.info(`Deploying to ${config.targets.length} target(s)`);

    const results: DeployTargetResult[] = [];
    for (const target of config.targets) {
      this.ctx.logger.info(`Deploying to: ${target.url}`);
      try {
        const pushed = await this.push({
          targetUrl: target.url,
          rootPath: config.sourceRootPath,
          snapshot: target.snapshot ?? false,
          message: config.message,
          author: config.author,
          adoptUnbound: false,
          enableGit: config.enableGit,
        });
        results.push({
          target: target.url,
          pushed: pushed?.pushed ?? false,
          commitSha: pushed?.commitSha ?? null,
          publishedSha: pushed?.publishedSha ?? null,
          publishError: pushed?.publishError ?? null,
          publishRefusal: pushed?.publishRefusal ?? null,
          buildCommitSha: pushed?.buildCommitSha ?? null,
          buildVouched: pushed?.buildVouched ?? null,
          buildError: pushed?.buildError ?? null,
          buildErrorKind: pushed?.buildErrorKind ?? null,
          buildErrorReason: pushed?.buildErrorReason ?? null,
          buildIncomplete: pushed?.buildIncomplete ?? null,
          buildFastForward: pushed?.buildFastForward ?? null,
          snapshotRefused: pushed?.snapshotRefused ?? null,
          typeCheckDiagnostics: pushed?.typeCheckDiagnostics ?? null,
          typeCheckErrors: pushed?.typeCheckErrors ?? [],
          switchedToGit: pushed?.switchedToGit ?? false,
        });
      } catch (error) {
        this.ctx.logger.error(`Failed to deploy to ${target.url}: ${error instanceof Error ? error.message : error}`);
        results.push({
          target: target.url,
          pushed: false,
          commitSha: null,
          publishedSha: null,
          publishError: null,
          publishRefusal: null,
          buildCommitSha: null,
          buildVouched: null,
          buildError: null,
          buildErrorKind: null,
          buildErrorReason: null,
          buildIncomplete: null,
          buildFastForward: null,
          snapshotRefused: null,
          typeCheckDiagnostics: null,
          typeCheckErrors: [],
          switchedToGit: (error as { switchedToGit?: boolean } | null)?.switchedToGit === true,
          error,
        });
      }
    }

    // One result per target, in order.
    const failed = results.filter(
      (r, i) =>
        r.error !== undefined ||
        !r.pushed ||
        r.publishError !== null ||
        r.buildError !== null ||
        r.buildIncomplete !== null ||
        (r.buildFastForward !== null &&
          r.buildFastForward.state !== "fast-forwarded" &&
          r.buildFastForward.state !== "unchanged") ||
        r.snapshotRefused !== null ||
        // A snapshot that published nothing failed, whatever else is set.
        (config.targets[i].snapshot === true && r.publishedSha === null)
    );
    if (failed.length === 0) {
      this.ctx.prompt.info("Deploy complete!");
    } else {
      this.ctx.prompt.error(
        `Deploy finished with ${failed.length} of ${results.length} target(s) failed:\n\n` +
          failed
            .map(
              (r) =>
                `${r.target}: ${
                  r.error instanceof Error
                    ? r.error.message
                    : (r.publishError ??
                      r.buildError ??
                      (r.buildIncomplete ? `pushed, but ${r.buildIncomplete.description}` : null) ??
                      (r.buildFastForward?.state === "blocked"
                        ? `pushed and built, but local files are in the way: ${r.buildFastForward.blockedPaths.join(", ")}`
                        : null) ??
                      (r.buildFastForward?.state === "failed"
                        ? `pushed and built, but not taken in: ${r.buildFastForward.error}`
                        : null) ??
                      (r.snapshotRefused
                        ? "pushed, but the server does not build git drafts"
                        : r.pushed
                          ? "pushed, but nothing was published"
                          : "not pushed"))
                }`
            )
            .join("\n")
      );
    }
    return results;
  }

  // ── Setup URL ─────────────────────────────────────────────────────

  /**
   * Builds the web-UI setup URL for a local script, found as `audit` and `push` find it: by its git clone, else by the
   * stored metadata (org, classid, seqnum).
   * @param opts.filePath Absolute path to any file inside the pulled script root.
   * @returns The setup URL, or `null` if no metadata is stored for the script
   *   (not yet pulled) or its script type has no known setup page.
   * @lastreviewed null
   */
  async getSetupUrl(opts: { filePath: string }): Promise<string | null> {
    try {
      const place = await scriptPlaceOf(this.ctx, opts.filePath);
      if (!place) {
        this.ctx.prompt.error(new Err.ScriptFolderNotFoundError(opts.filePath).message);
        return null;
      }
      if (place.repo) {
        await this.recordedAt(place);
        return place.repo.key.buildSetupUrl(`${place.repo.origin}/`);
      }
      if (!(await this.recordedAt(place)) || place.rootPath === null) {
        const scriptName = path.basename(place.rootPath ?? place.draftPath);
        this.ctx.prompt.error(`No stored metadata found for script "${scriptName}". Pull the script first.`);
        return null;
      }
      const root = this.getFactory().createScriptRoot(B6PUri.fromFsPath(place.rootPath).asDirectory());

      // The ScriptKey (classid + seqnum) knows its own setup page and can build
      // the setup URL against the org's origin.
      const scriptKey = await root.getScriptKey();
      if (!scriptKey.setupPage) {
        this.ctx.prompt.error(`Unknown script type (classid: ${scriptKey.classid}). Cannot generate setup URL.`);
        return null;
      }

      const origin = await root.anyOrigin();
      return scriptKey.buildSetupUrl(origin);
    } catch (error) {
      if (error instanceof Err.ScriptMismatchError || error instanceof Err.ScriptSiteUnreachableError) {
        throw error;
      }
      this.ctx.logger.error(`Error generating setup URL: ${error instanceof Error ? error.message : error}`);
      return null;
    }
  }
}
