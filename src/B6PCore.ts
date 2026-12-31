import * as nodeFs from "node:fs";
import { AuthTypes } from "./constants";
import { BearerAuthProvider } from "./auth/BearerAuthProvider";
import { SessionManager } from "./session/SessionManager";
import type {
  AuthProvider,
  B6PProviders,
  FileSystem,
  Logger,
  Persistence,
  Progress,
  ProgressTask,
  Prompt,
} from "./providers";
import type { AuthParams } from "./types";
import { ScriptMetaDataStore } from "./cache/ScriptMetaDataStore";
import { OrgCache, type OrgCacheSettings } from "./cache/OrgCache";
import { GitCredentialHosts } from "./cache/GitCredentialHosts";
import { GitCredentialResets } from "./cache/GitCredentialResets";
import { exclusive } from "./persistence/lockedMutation";
import { PublicKeys } from "./persistence/PersistenceKeys";
import { GitCredentialService } from "./gitCredential/GitCredentialService";
import { gitConfigRunner } from "./gitCredential/GitConfigRunner";
import type { PlatformContext } from "./PlatformContext";
import { ScriptService } from "./script/ScriptService";
import { UpdateService } from "./update/UpdateService";
import { GatewayService } from "./gateway/GatewayService";
import { SchemaService } from "./schema/SchemaService";
import { ComponentService } from "./component/ComponentService";
import { GitSiteService } from "./gitsite/GitSiteService";
import { SecretsService } from "./secrets/SecretsService";
import { PersistedSecretsTokenStore, type SecretsTokenStore } from "./secrets/SecretsTokenStore";
import type { GatewaySignInStore, GatewayTokenSource, GatewayTokenStore } from "./providers";
import { Gateway } from "./constants/Gateway";
import { SettingsKeys } from "./constants/SettingsKeys";
import { SharedFilePersistence } from "./persistence/SharedFilePersistence";
import { writeRecoveryFile } from "./gateway/GatewaySecretRecovery";
import { clientHeaderValue, withClientHeader } from "./network/clientHeader";

const NOOP_ORG_CACHE_SETTINGS: OrgCacheSettings = {
  getParsedAnyDomainOverrideUrl: () => null,
};

/**
 * The gateway's token source: the `b6pt_` token the bearer provider already stores (ruling 22),
 * read without prompting. A consumer-supplied {@link AuthProvider} of some other scheme holds no
 * such token, so the gateway then has none and every request fails `token-missing` before sending.
 * @lastreviewed null
 */
function gatewayTokenFrom(auth: AuthProvider<AuthParams>): GatewayTokenSource {
  if (auth instanceof BearerAuthProvider) {
    return { token: () => auth.storedToken() };
  }
  return { token: async () => undefined };
}

/**
 * Where a rotated replacement of the stored token is written: {@link BearerAuthProvider.replaceStoredToken}.
 * Any other {@link AuthProvider} stores no `b6pt_` token, so the gateway never presented one and
 * there is nothing to replace; the write is refused.
 * @lastreviewed null
 */
function gatewayTokenStoreFrom(auth: AuthProvider<AuthParams>): GatewayTokenStore {
  if (auth instanceof BearerAuthProvider) {
    return { replace: (expected, next, minted) => auth.replaceStoredToken(expected, next, minted) };
  }
  return {
    replace: async () => {
      throw new Error("The configured auth provider stores no gateway token to replace.");
    },
  };
}

/**
 * The lock one device sign-in, renewal or sign-out at a time holds ({@link GatewaySignInStore.exclusive}).
 * @lastreviewed null
 */
const GATEWAY_SIGN_IN_LOCK = "b6p:gateway_sign_in";

/**
 * The store behind device sign-in ({@link GatewaySignInStore}): the bearer provider's one stored token and its
 * sign-in record, the renewal lock and the last renewal attempt (public state). Any other {@link AuthProvider}
 * stores no gateway token: nothing reads as stored, and storing is refused. The lifecycle lock
 * ({@link GATEWAY_SIGN_IN_LOCK}) is shared by login, renewal and sign-out.
 * @lastreviewed null
 */
function gatewaySignInStoreFrom(auth: AuthProvider<AuthParams>, persistence: Persistence): GatewaySignInStore {
  const renewal = {
    exclusive: <T>(work: () => Promise<T>): Promise<T> => exclusive(persistence, GATEWAY_SIGN_IN_LOCK, work),
    lastRenewAttempt: async (): Promise<string | undefined> => {
      const value = await persistence.get<unknown>(PublicKeys.GATEWAY_RENEWAL);
      return typeof value === "string" ? value : undefined;
    },
    recordRenewAttempt: (at: string): Promise<void> => persistence.set(PublicKeys.GATEWAY_RENEWAL, at),
    setGatewayUrl: (url: string): Promise<void> => persistence.set(`settings.${SettingsKeys.GATEWAY_URL}`, url),
  };
  if (auth instanceof BearerAuthProvider) {
    return {
      read: () => auth.storedSignIn(),
      store: (token, signIn) => auth.storeSignIn(token, signIn),
      forget: (expected) => auth.forget(expected),
      ...renewal,
    };
  }
  return {
    read: async () => undefined,
    store: async () => {
      throw new Error("The configured auth provider stores no gateway token; the signed-in token was not stored.");
    },
    forget: async () => true,
    ...renewal,
  };
}

/**
 * Result returned by the report command.
 */
export interface ReportResult {
  metadataEntries: number;
  orgCacheEntries: number;
  details: string;
}

/**
 * The logger a {@link B6PProviders.silent} session uses: every level writes nothing.
 * @lastreviewed null
 */
const SILENT_LOGGER: Logger = { info() {}, warn() {}, error() {}, debug() {} };

/**
 * The progress provider a {@link B6PProviders.silent} session uses: runs every task in order, as the contract
 * says, and shows nothing.
 * @lastreviewed null
 */
const SILENT_PROGRESS: Progress = {
  async withProgress<T>(tasks: ProgressTask<T>[]): Promise<T[]> {
    const results: T[] = [];
    for (const task of tasks) {
      results.push(await task.execute());
    }
    return results;
  },
};

/**
 * Headless SDK entry point for the BlueStep platform.
 *
 * Consumers (VS Code extension, CLI, tests) construct this with their own
 * {@link B6PProviders} implementations, then reach the platform through it.
 *
 * This class is a **composition root**: it owns the platform-facing singletons
 * (auth, session, caches) and assembles the subsystem services that use them.
 * Script management lives behind {@link B6PCore.script}, not on this class —
 * `core.script.push(...)`, `core.script.pull(...)` — leaving room for further
 * subsystems (forms, users, reporting) to sit beside it without turning this into
 * a flat bag of every operation the platform supports.
 *
 * The five raw providers are **private on purpose**, and the reason is not
 * stylistic. Re-publishing them bought a consumer nothing — it already holds the
 * objects it passed in — while costing two things. First, a subsystem could then
 * reach `core.persistence` instead of receiving a bundle, which is exactly the
 * accretion {@link ScriptContext} was cleaned up to stop. Second, and worse, an
 * earlier revision of this comment claimed the class "deliberately does not
 * implement any of the interfaces it hands out" while `const ctx: ScriptContext =
 * core` still type-checked: dropping the `implements` clause removed the
 * declaration, not the structural conformance, because these fields supplied every
 * member. TypeScript is structural — the same trap `CLAUDE.md` documents for
 * `AuthParams`. Making them private is what makes the claim true instead of
 * decorative. Do not widen them back to `readonly`.
 *
 * This class contains zero `vscode.*` imports — all platform-specific
 * behaviour is delegated to the providers.
 * @lastreviewed null
 */
export class B6PCore {
  private readonly fs: FileSystem;
  private readonly persistence: Persistence;
  private readonly prompt: Prompt;
  private readonly logger: Logger;
  private readonly progress: Progress;

  readonly auth: AuthProvider<AuthParams>;
  readonly sessionManager: SessionManager;
  readonly scriptMetadataStore: ScriptMetaDataStore;
  readonly orgCache: OrgCache;
  /**
   * The tenant hosts script pulls reached with the stored token.
   * @lastreviewed null
   */
  readonly gitCredentialHosts: GitCredentialHosts;
  readonly updateService: UpdateService | null = null;

  /**
   * Script management: push, pull, audit, deploy, and setup-URL resolution.
   * @lastreviewed null
   */
  readonly script: ScriptService;

  /**
   * Web-global's gateway: knowledge bases, marketplace repos and the caller's own tokens, over the
   * `b6pt_` token.
   * @lastreviewed null
   */
  readonly gateway: GatewayService;

  /**
   * Schema apply: generate, test and apply declarative manifests against one org (super users only).
   * @lastreviewed null
   */
  readonly schema: SchemaService;

  /**
   * Custom components over the org's `/gql`: create one, list them, change the catalog fields, submit a build, read
   * its state, publish the current draft.
   * @lastreviewed null
   */
  readonly component: ComponentService;

  /**
   * GitSite deploys over the org's `/gql`: queue a deploy of one site or of every site fed by a BlueStep Git
   * repository, read a site's deploy status, wait for it to end.
   * @lastreviewed null
   */
  readonly gitSite: GitSiteService;

  /**
   * Tenant secrets over a tenant's `/api/v1/secrets`: projects, secrets and grants, with the secrets-only token (a
   * second stored token, never the platform token) sent as the bearer on every request, never the session cookie, so
   * its `secrets:read` / `secrets:write` scopes are checked on each call.
   * @lastreviewed null
   */
  readonly secrets: SecretsService;

  /**
   * The secrets-only token's store, read only by {@link secrets}; kept here so {@link clearAll} forgets it too.
   * @lastreviewed null
   */
  private readonly secretsTokenStore: SecretsTokenStore;

  /**
   * b6p as git's credential helper: answer git for the gateway and the tenant hosts script pulls
   * reached, and set that up in (or take it out of) the user's global git config.
   * @lastreviewed null
   */
  readonly gitCredential: GitCredentialService;

  private readonly _isDebugMode: () => boolean;

  constructor(providers: B6PProviders) {
    this.fs = providers.fs;
    this.persistence = providers.persistence;
    this.prompt = providers.prompt;
    this.logger = providers.silent === true ? SILENT_LOGGER : providers.logger;
    this.progress = providers.silent === true ? SILENT_PROGRESS : providers.progress;
    this._isDebugMode = providers.isDebugMode ?? (() => false);

    // Every request to BlueStep names the client and version making it (`b6p-client`). The session and the org
    // cache add it themselves over the transport they were given (the org cache keeps `HttpClient` when no fetch is
    // provided); git and the gateway take this wrapped fetch. Only the update check (GitHub) goes without it.
    const clientHeader = clientHeaderValue(providers.client);
    const bluestepFetch = withClientHeader(providers.fetchFn ?? globalThis.fetch.bind(globalThis), clientHeader);

    this.auth = providers.auth ?? new BearerAuthProvider(this.persistence, this.prompt, this.logger);
    this.sessionManager = new SessionManager(
      this.persistence,
      this.logger,
      this.auth,
      this._isDebugMode,
      this.prompt,
      providers.fetchFn,
      clientHeader
    );
    this.scriptMetadataStore = new ScriptMetaDataStore(this.persistence);
    this.orgCache = new OrgCache(
      this.persistence,
      this.logger,
      providers.orgCacheSettings ?? NOOP_ORG_CACHE_SETTINGS,
      this._isDebugMode,
      this.prompt,
      providers.fetchFn,
      clientHeader
    );
    this.gitCredentialHosts = new GitCredentialHosts(this.persistence);

    // The shared half of every subsystem's dependency bundle, built once. A second
    // service spreads this same object and adds only what is specific to it, so the
    // members below have one construction site rather than one per subsystem.
    // Absent by design: `auth` (only SessionManager consumes it) and `persistence`
    // (subsystems reach storage through the typed stores above, never the raw key
    // space).
    const platform: PlatformContext = {
      fs: this.fs,
      sessionManager: this.sessionManager,
      logger: this.logger,
      prompt: this.prompt,
      progress: this.progress,
      isDebugMode: this._isDebugMode,
    };

    this.script = new ScriptService({
      ...platform,
      scriptMetadataStore: this.scriptMetadataStore,
      orgCache: this.orgCache,
      gitCredentialHosts: this.gitCredentialHosts,
      gitFs: providers.gitFs ?? nodeFs,
      gitToken: async () => {
        const header = await this.auth.authHeaderValue();
        return header.startsWith(AuthTypes.BEARER_PREFIX) ? header.slice(AuthTypes.BEARER_PREFIX.length) : header;
      },
      gitFetch: bluestepFetch,
      gitEnv: providers.gitEnv,
    });

    this.schema = new SchemaService(platform);

    // Components read no files and keep no store, so the shared half is the whole bundle.
    this.component = new ComponentService(platform);

    // GitSites read no files and keep no store either.
    this.gitSite = new GitSiteService(platform);

    // The gateway is a second origin that takes the same stored `b6pt_` token, but per request: it
    // reads it through a non-prompting accessor and never goes through `SessionManager`'s cookie
    // bootstrap or `auth.authHeaderValue()`. Its URL is read from core config on every
    // request (default gateway.bluestep.net) and validated by the client.
    const persistence = this.persistence;
    const gatewayUrl = async (): Promise<string> => {
      const configured = await persistence.get<unknown>(`settings.${SettingsKeys.GATEWAY_URL}`);
      return configured === undefined || configured === null || configured === ""
        ? Gateway.DEFAULT_URL
        : String(configured);
    };
    this.gateway = new GatewayService({
      ...platform,
      gatewayToken: gatewayTokenFrom(this.auth),
      gatewayTokenStore: gatewayTokenStoreFrom(this.auth),
      gatewaySignIn: gatewaySignInStoreFrom(this.auth, this.persistence),
      gatewayUrl,
      // A secret received but not stored is kept in a 0600 file beside the store, when the store is b6p's own files.
      recoverSecret:
        persistence instanceof SharedFilePersistence
          ? (secret: string) => writeRecoveryFile(persistence.directory, secret)
          : undefined,
      fetchFn: bluestepFetch,
    });

    // Tenant secrets take their own stored token (secrets scopes only) as the bearer on every request, never the
    // platform token: whatever holds the everyday token (the gateway, an MCP client, git) cannot read secrets. The
    // store is handed only to `core.secrets`; it compares a new value with the platform token (so that one is never
    // stored as the secrets token) without ever giving the platform token to the subsystem. Never `SessionManager`
    // (its cookie carries no scopes). The tenant origin is the caller's, per call, checked before the token is sent.
    const auth = this.auth;
    this.secretsTokenStore = new PersistedSecretsTokenStore(this.persistence, async (token) =>
      auth instanceof BearerAuthProvider ? (await auth.storedToken()) === token : false
    );
    this.secrets = new SecretsService({
      ...platform,
      secretsTokenStore: this.secretsTokenStore,
      fetchFn: bluestepFetch,
    });

    // git's credential helper reads the same stored token the gateway does (never prompting) and
    // answers only the gateway's host and the recorded tenant hosts: those a script pull reached, and
    // those the gateway vouched for when git first asked about a *.bluestep.net site.
    this.gitCredential = new GitCredentialService({
      ...platform,
      token: gatewayTokenFrom(this.auth),
      signIns: gatewaySignInStoreFrom(this.auth, this.persistence),
      gatewayUrl,
      hosts: this.gitCredentialHosts,
      siteHosts: this.gateway.siteHosts,
      resets: new GitCredentialResets(this.persistence),
      gitConfig: gitConfigRunner(),
    });

    // Initialize update service if configuration is provided
    if (providers.updateServiceConfig) {
      this.updateService = new UpdateService(
        this.persistence,
        this.logger,
        providers.updateServiceConfig,
        providers.fetchFn
      );
    }
  }

  isDebugMode(): boolean {
    return this._isDebugMode();
  }

  // ── Credentials ───────────────────────────────────────────────────

  async updateCredentials(): Promise<void> {
    await this.auth.update();
  }

  // ── Session Management ────────────────────────────────────────────

  async clearSessions(): Promise<void> {
    this.prompt.info("Clearing all sessions");
    await this.sessionManager.clearAll();
  }

  // ── Settings ──────────────────────────────────────────────────────

  async clearSettings(): Promise<void> {
    this.prompt.info("Reverting to default settings");
    await this.clearPublicState();
  }

  async clearAll(): Promise<void> {
    this.prompt.info("Clearing sessions, auth, and settings");
    await this.clearPublicState();
    await this.sessionManager.clearAll();
    await this.auth.clear();
    await this.secretsTokenStore.forget();
  }

  /**
   * Clear public state, all but the record of the resets b6p wrote into the user's git config
   * ({@link GitCredentialResets}): those entries stay in the git config until `removeGit` takes them
   * out, and without the record it could not tell them from the user's. One write when the
   * persistence has `clearPublicExcept` (`SharedFilePersistence` does); otherwise a clear and a
   * write-back, both under the record's lock, which every read of the record also takes.
   * @lastreviewed null
   */
  private async clearPublicState(): Promise<void> {
    const key = PublicKeys.GIT_CREDENTIAL_RESETS;
    await exclusive(this.persistence, key, async () => {
      if (this.persistence.clearPublicExcept) {
        await this.persistence.clearPublicExcept([key]);
        return;
      }
      const kept = await this.persistence.get<unknown>(key);
      await this.persistence.clearPublic();
      if (kept !== undefined) {
        await this.persistence.set(key, kept);
      }
    });
  }

  // ── State ─────────────────────────────────────────────────────────

  async report(): Promise<ReportResult> {
    // Note: This is a basic implementation. Full functionality requires
    // Persistence to support listing keys by prefix.
    this.logger.info("Generating state report...");

    const details = [
      "Script Metadata and Org Cache reporting requires persistence layer",
      "to support key enumeration. This feature is pending full implementation.",
      "",
      "In the CLI, persistence is stored in .b6p/ directory.",
      "Use file system tools to inspect the raw JSON files for now.",
    ].join("\n");

    this.prompt.info(details);

    return {
      metadataEntries: 0,
      orgCacheEntries: 0,
      details,
    };
  }

  // ── Updates ───────────────────────────────────────────────────────

  async checkForUpdates(): Promise<void> {
    if (!this.updateService) {
      this.prompt.error("Update service is not configured");
      return;
    }

    this.logger.info("Checking for updates...");

    try {
      const updateInfo = await this.updateService.checkForUpdates();

      if (updateInfo) {
        this.prompt.info(
          `A new version is available!\n` +
            `Current: v${this.updateService.getCurrentVersion()}\n` +
            `Latest:  v${updateInfo.version}\n\n` +
            `Download from: ${updateInfo.downloadUrl}`
        );
      } else {
        this.prompt.info(`You are running the latest version (v${this.updateService.getCurrentVersion()})`);
      }
    } catch (error) {
      this.prompt.error(`Error checking for updates: ${error instanceof Error ? error.message : error}`);
    }
  }

  // ── Config Toggles ────────────────────────────────────────────────

  async setConfig(key: string, value: unknown): Promise<void> {
    await this.persistence.set(`settings.${key}`, value);
    this.prompt.info(`Set ${key} = ${JSON.stringify(value)}`);
  }

  async getConfig<T>(key: string): Promise<T | undefined> {
    return this.persistence.get<T>(`settings.${key}`);
  }

  /**
   * Dispose resources (session cleanup timer, etc.).
   */
  dispose(): void {
    this.sessionManager.dispose();
    this.orgCache.dispose();
  }
}
