import type { ScriptRepoOptions } from "@bluestep-systems/b6p-core-bsjs-git";
import type { B6PUri } from "./B6PUri";
import type { B6PClientIdentity } from "./network/clientHeader";
import type { OrgCacheSettings } from "./cache/OrgCache";
import type { AuthParams, GatewayMintedToken, GatewaySignInRecord } from "./types";

// ── File System ─────────────────────────────────────────────────────

export interface FileStat {
  type: "file" | "directory";
  mtime: number;
  size: number;
}

export interface FileSystem {
  readFile(uri: B6PUri): Promise<Uint8Array>;
  writeFile(uri: B6PUri, content: Uint8Array): Promise<void>;
  stat(uri: B6PUri): Promise<FileStat>;
  readDirectory(uri: B6PUri): Promise<[string, "file" | "directory"][]>;
  delete(uri: B6PUri, options?: { recursive?: boolean }): Promise<void>;
  createDirectory(uri: B6PUri): Promise<void>;
  exists(uri: B6PUri): Promise<boolean>;
  copy(source: B6PUri, target: B6PUri, options?: { overwrite?: boolean }): Promise<void>;
  rename(source: B6PUri, target: B6PUri, options?: { overwrite?: boolean }): Promise<void>;
  findFiles(base: B6PUri, include: string, exclude?: string): Promise<B6PUri[]>;

  /**
   * Walk up from `startUri` looking for a sibling file named `fileName`.
   * Returns the URI of the first match, or `null` if none found within `maxDepth` levels.
   */
  closest(startUri: B6PUri, fileName: string, maxDepth?: number): Promise<B6PUri | null>;

  /**
   * Check whether a URI scheme supports write operations.
   * Returns `true` if writable, `false` if read-only, `undefined` if unknown.
   */
  isWritableFileSystem(scheme: string): boolean | undefined;
}

// ── Persistence ─────────────────────────────────────────────────────

export interface Persistence {
  /** Read a value from public (workspace-scoped) state. */
  get<T>(key: string): Promise<T | undefined>;
  /** Write a value to public (workspace-scoped) state. */
  set<T>(key: string, value: T): Promise<void>;
  /** Delete a value from public state. */
  delete(key: string): Promise<void>;

  /** Read a value from secret (credential) storage. */
  getSecret(key: string): Promise<string | undefined>;
  /** Write a value to secret storage. */
  setSecret(key: string, value: string): Promise<void>;
  /** Delete a value from secret storage. */
  deleteSecret(key: string): Promise<void>;

  /** Clear all public state. */
  clearPublic(): Promise<void>;
  /**
   * Clear all public state but the keys in `keep`, as one write, so a reader never sees those keys
   * missing and a failure leaves them as they were. Optional: without it, core clears and writes
   * the kept keys back under their lock, which a crash between the two can lose.
   * @lastreviewed null
   */
  clearPublicExcept?(keep: readonly string[]): Promise<void>;
  /** Clear all secret state. */
  clearSecrets(): Promise<void>;

  /**
   * Run `work` while holding the exclusive lock called `name`, shared by every process using the
   * same store (for example a lockfile beside it), and kept for as long as `work` runs, however long. Optional: without it, core serializes the
   * read-modify-writes that need it within the process only, and across processes they stay
   * last-writer-wins.
   * @lastreviewed null
   */
  withLock?<T>(name: string, work: () => Promise<T>): Promise<T>;
}

// ── User Interaction ────────────────────────────────────────────────

/**
 * What a {@link Prompt.confirm} call is about, beyond its text, so an implementation can treat a
 * prompt that destroys data differently from one that doesn't, e.g. refuse to auto-answer it.
 * Every member is optional: an implementation that ignores this argument still behaves safely,
 * because of the ordering contract below.
 * @lastreviewed null
 */
export interface ConfirmOptions {
  /**
   * `true` when an option overwrites or deletes something the user may not get back: a file on
   * the platform, or a local edit. Core then always puts the safe option FIRST and names it in
   * {@link safeOption}. Implementations answer with `options[0]` on an empty answer and under
   * auto-confirm (the CLI's `--yes`), so the default declines. An auto-supplied answer is not a
   * human decision to destroy data (ClickUp 86bc2h3ef).
   * @lastreviewed null
   */
  destructive?: boolean;
  /**
   * The option that leaves everything as it is. On a destructive prompt it is always `options[0]`.
   * @lastreviewed null
   */
  safeOption?: string;
}

export interface Prompt {
  /** Show an input box and return the entered string, or undefined if cancelled. */
  inputBox(options: { prompt: string; password?: boolean; value?: string }): Promise<string | undefined>;

  /**
   * Prompt the user with a message and a set of options.
   * Returns the exact string of the selected option, or undefined if dismissed.
   *
   * Contract: `options[0]` is the default. For a prompt that overwrites or deletes, core puts the
   * safe option there and passes `{ destructive: true, safeOption }` in `opts`, so answering
   * `options[0]` without asking can never destroy data.
   * @param message The question
   * @param options The answers to offer, default first
   * @param opts What the prompt is about; see {@link ConfirmOptions}
   * @lastreviewed null
   */
  confirm(message: string, options: string[], opts?: ConfirmOptions): Promise<string | undefined>;

  /** Informational message (non-blocking). */
  info(message: string): void;
  /** Modal informational message (blocking until dismissed). */
  popup(message: string): Promise<void>;
  /** Warning message (non-blocking). */
  warn(message: string): void;
  /** Error message (non-blocking). */
  error(message: string): void;
}

// ── Authentication ─────────────────────────────────────────────────

/**
 * An authentication scheme: owns a credential's whole lifecycle and renders the
 * `Authorization` header from it. `T` is the scheme's credential shape, so a
 * consumer can substitute a different scheme without core knowing what it holds.
 *
 * `T` occurs only in return position, which makes the interface covariant in it:
 * an `AuthProvider<BearerAuthParams>` is assignable to `AuthProvider<AuthParams>`,
 * so core can hold the general type while a concrete scheme supplies the specific
 * one.
 * @lastreviewed null
 */
export interface AuthProvider<T extends AuthParams> {
  /** Returns the value for the HTTP Authorization header. */
  authHeaderValue(): Promise<string>;
  /**
   * Get the stored credentials, or prompt for and store them if absent.
   */
  getOrCreate(): Promise<T>;
  /** Prompt for fresh credentials and store them, replacing anything present. */
  createNew(): Promise<T>;
  /** Prompt to amend the stored credentials, keeping current values on empty input. */
  update(): Promise<T>;
  /** Discard the stored credentials. */
  clear(): Promise<void>;
  /** Whether credentials are currently stored. Never prompts. */
  hasCredentials(): Promise<boolean>;
}

// ── Gateway token ──────────────────────────────────────────────────

/**
 * Where the gateway client gets the global user's `b6pt_` access token. The client asks on every
 * request and sends what it gets as `Authorization: Bearer <token>`, with no session bootstrap.
 *
 * `B6PCore` backs it with the token the bearer auth provider already stores (the same token that
 * bootstraps the web session). It is an interface so the client and its specs depend only on
 * "something that yields the token", not on where it is kept.
 * @lastreviewed null
 */
export interface GatewayTokenSource {
  /**
   * The token, or `undefined` when there is none. Never prompts: a missing token surfaces as a
   * typed error from the client, and the consumer decides how to ask for one.
   * @lastreviewed null
   */
  token(): Promise<string | undefined>;
}

/**
 * Where a rotated replacement of the stored `b6pt_` token is written. There is still ONE stored
 * token: this replaces it in place and never adds a second.
 *
 * `B6PCore` backs it with {@link BearerAuthProvider.replaceStoredToken}. It is the narrowest write
 * the token-management service needs, and the only one: it cannot clear, prompt, or store a token
 * that is not replacing the one it was rotated from.
 * @lastreviewed null
 */
export interface GatewayTokenStore {
  /**
   * Store `next` in place of `expected`. `minted` is what the gateway said about `next`, when its answer was on
   * contract: a device sign-in's record then follows the token (its new id, expiry and scopes); without it the
   * record keeps all but the id, which becomes unknown. Rejects, leaving the stored token as it was, when the
   * stored token is no longer `expected` (something else replaced it meanwhile) or cannot be
   * written. The check is a compare-then-write, not atomic across processes. Neither value is
   * ever logged or put in an error message.
   * @lastreviewed null
   */
  replace(expected: string, next: string, minted?: GatewayMintedToken): Promise<void>;
}

/**
 * A stored token and, when a device sign-in made it, its record.
 * @lastreviewed null
 */
export interface GatewayStoredToken {
  /**
   * The secret. Never log it or put it in a message.
   * @lastreviewed null
   */
  token: string;
  /**
   * The sign-in's record, `null` for a pasted token.
   * @lastreviewed null
   */
  signIn: GatewaySignInRecord | null;
}

/**
 * The store behind `core.gateway.signIn` (device sign-in, sign-out, renewal): the same ONE stored token the rest of
 * the gateway reads, with the record a device sign-in keeps beside it, plus the lock and the timestamp renewal
 * needs. Nothing here prompts.
 *
 * `B6PCore` backs it with the bearer auth provider's secret (`BearerAuthProvider.storeSignIn` and `forget`) and the
 * persistence's lock ({@link Persistence.withLock}, shared across processes when the persistence has it).
 * @lastreviewed null
 */
export interface GatewaySignInStore {
  /**
   * The stored token and its record, `undefined` when none (or only a malformed one) is stored.
   * @lastreviewed null
   */
  read(): Promise<GatewayStoredToken | undefined>;
  /**
   * Store `token` with `signIn` in place of whatever is stored, under the store's lock, and read it back.
   * Resolves to what it replaced (read inside the lock), `undefined` when nothing was stored.
   * @throws {Error} the write failed or the read-back found something else; neither value is in the message
   * @lastreviewed null
   */
  store(token: string, signIn: GatewaySignInRecord): Promise<GatewayStoredToken | undefined>;
  /**
   * Forget the stored token when it is still `expected`, under the store's lock. Resolves `true` when it was
   * forgotten, `false` when something else is stored now (left as it is).
   * @lastreviewed null
   */
  forget(expected: string): Promise<boolean>;
  /**
   * Run `work` holding the sign-in lifecycle lock: one device sign-in's store, renewal or sign-out at a time
   * (across processes when the persistence can lock). Not re-entrant.
   * @lastreviewed null
   */
  exclusive<T>(work: () => Promise<T>): Promise<T>;
  /**
   * Make `url` the configured gateway (`gatewayUrl`). Called by a device sign-in to another gateway, under
   * {@link exclusive}, only after its token is stored. Optional: without it, a sign-in to a gateway other than the
   * configured one is refused before anything is sent.
   * @lastreviewed null
   */
  setGatewayUrl?(url: string): Promise<void>;
  /**
   * When a renewal was last attempted on this computer (ISO 8601), `undefined` when never.
   * @lastreviewed null
   */
  lastRenewAttempt(): Promise<string | undefined>;
  /**
   * Record a renewal attempt at `at` (ISO 8601).
   * @lastreviewed null
   */
  recordRenewAttempt(at: string): Promise<void>;
}

// ── Logging ─────────────────────────────────────────────────────────

export interface Logger {
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
  debug(...args: unknown[]): void;
}

// ── Progress ────────────────────────────────────────────────────────

export interface ProgressTask<T> {
  execute: () => Promise<T>;
  description?: string;
}

export interface Progress {
  /**
   * Execute a list of tasks sequentially with progress indication.
   * Returns the collected results.
   */
  withProgress<T>(
    tasks: ProgressTask<T>[],
    options: { title: string; showItemCount?: boolean; cleanupMessage?: string }
  ): Promise<T[]>;
}

// ── Lock diagnostics ────────────────────────────────────────────────

/**
 * A process holding an open handle on a file.
 * @lastreviewed null
 */
export interface LockHolder {
  name: string;
  pid: number;
}

export interface LockDiagnoser {
  /**
   * Best-effort: the processes holding an open handle on `fsPath`. Returns
   * `[]` if unknown or unsupported on this platform. MUST NEVER throw — the
   * core layer calls this only to annotate an already-failing write, and a
   * diagnoser error must never mask the underlying file-system error.
   *
   * NOTE: a "no holder" result (`[]`) does not prove the file is unlocked. A
   * kernel filesystem minifilter (e.g. real-time AV / ransomware protection)
   * holds no user-mode handle and is therefore invisible to a handle-based
   * implementation — so an empty result is itself a minifilter fingerprint.
   * @lastreviewed null
   */
  diagnose(fsPath: string): Promise<LockHolder[]>;
}

// ── Aggregate ───────────────────────────────────────────────────────

/**
 * The complete set of platform abstractions required by the core layer.
 * Each consumer (VS Code extension, CLI, tests) provides its own implementations.
 */
export interface B6PProviders {
  fs: FileSystem;
  persistence: Persistence;
  prompt: Prompt;
  logger: Logger;
  progress: Progress;
  /** Optional debug-mode flag callback. Defaults to `() => false` if not provided. */
  isDebugMode?: () => boolean;
  /**
   * `true` for a session that must write nothing of its own: core then uses a logger and a progress provider that
   * output nothing (progress still runs every task, in order) in place of `logger` and `progress`, for itself and
   * everything it builds (the default auth provider, caches, subsystems). For a caller whose output is consumed by
   * a program and whose stderr must carry only its own fixed lines, such as an MCP client's header helper
   * (`gateway.mcpHeaders`): a warning about a malformed cache entry or stored credential then never reaches it.
   * `prompt` is unchanged. Default `false`.
   * @lastreviewed null
   */
  silent?: boolean;
  /**
   * Optional authentication scheme. Defaults to `BearerAuthProvider` (this file
   * deliberately imports nothing from `auth/`, so that is a plain reference, not a
   * `{@link}`), built over the `persistence`, `prompt` and `logger` supplied above.
   *
   * Supply this to authenticate some other way — the core only ever asks for an
   * `Authorization` header value and drives the credential lifecycle through
   * {@link AuthProvider}, so the scheme itself is entirely the consumer's choice.
   */
  auth?: AuthProvider<AuthParams>;
  /**
   * Optional org-cache settings (provides override URLs for U values).
   * Defaults to a no-op implementation that returns `null` for all lookups.
   */
  orgCacheSettings?: OrgCacheSettings;
  /**
   * Optional low-level fetch function to use for the SessionManager. Defaults to
   * `globalThis.fetch`. Consumers (e.g. the VS Code extension) can pass a wrapped
   * fetch that adds proxy/cookie handling.
   */
  fetchFn?: (url: string | URL, init?: RequestInit) => Promise<Response>;
  /**
   * Optional name and version of the consumer, sent to BlueStep beside core's own version in the `b6p-client` header
   * of every request (`b6p-cli/1.9.0 b6p-core/1.10.0`). Without it the header names core alone.
   * @lastreviewed null
   */
  client?: B6PClientIdentity;
  /**
   * Optional Node-style file system (with `.promises`) the script git working trees live on. Defaults to `node:fs`.
   * Pass one only to run against something other than the real disk the `fs` provider also reads (tests).
   * @lastreviewed null
   */
  gitFs?: ScriptRepoOptions["fs"];
  /**
   * Optional environment commit authors are looked up in as a last resort (after an explicit author and `git config`).
   * Defaults to `process.env`.
   * @lastreviewed null
   */
  gitEnv?: Readonly<Record<string, string | undefined>>;
  /**
   * Optional update service configuration. If not provided, update checking is disabled.
   */
  updateServiceConfig?: {
    currentVersion: string;
    repoOwner: string;
    repoName: string;
    enabled: boolean;
    versionOverride?: string;
  };
}
