// ─── Top-level entry points ──────────────────────────────────────────
export { B6PCore } from "./B6PCore";
export type { ReportResult } from "./B6PCore";
export { B6PUri } from "./B6PUri";
export { Err } from "./Err";
export { describeBuildStatus, executePush, legacySyncRecords } from "./script/push";
export type { BuildIncomplete, PushResult } from "./script/push";
export { resolveGitIdentity } from "./script/GitIdentity";
export type { GitConfigReader, GitIdentitySources } from "./script/GitIdentity";
export {
  GitLineEndingsError,
  GitServiceMissingError,
  GitSwitchDeclinedError,
  GitWrongBranchError,
  GitStagedChangesError,
  GitSymlinkError,
  legacyIgnoreRulesForDraft,
  auditDraft,
  confirmOverwrittenFiles,
  pullDraft,
  pushDraft,
} from "./script/GitSync";
export type {
  DraftAudit,
  DraftBuildOutcome,
  DraftPullOutcome,
  DraftPullOptions,
  DraftPushOptions,
  DraftPushOutcome,
  LastSyncedLookup,
  PublishRefusal,
} from "./script/GitSync";
export type { PlatformContext } from "./PlatformContext";

// ─── Provider interfaces ─────────────────────────────────────────────
export type {
  AuthProvider,
  B6PProviders,
  ConfirmOptions,
  FileStat,
  FileSystem,
  GatewaySignInStore,
  GatewayStoredToken,
  GatewayTokenSource,
  GatewayTokenStore,
  LockDiagnoser,
  LockHolder,
  Logger,
  Persistence,
  Progress,
  ProgressTask,
  Prompt,
} from "./providers";

// ─── Pure data classes ───────────────────────────────────────────────
export { DownstairsPathParser } from "./data/DownstairsPathParser";
export { GlobMatcher } from "./data/GlobMatcher";
export { IdUtility } from "./data/IdUtility";
export { OrgWorker } from "./data/OrgWorker";
export { parseScriptRepoUrl, type ScriptRepoAddress } from "./data/ScriptAddress";
export { ScriptKey } from "./data/ScriptKey";
export { localFolderName } from "./data/localFolderName";
export { ScriptUrlParser } from "./data/ScriptUrlParser";
export type { PushRoute, SnapshotRefusal } from "./data/ServerVersion";
export {
  MIN_SERVER_VERSION,
  meetsMinimumVersion,
  parseReleaseTag,
  resolvePushRoute,
  snapshotRefusalFor,
} from "./data/ServerVersion";

// ─── Auth + sessions ─────────────────────────────────────────────────
export { BearerAuthProvider } from "./auth/BearerAuthProvider";
export { SessionManager } from "./session/SessionManager";

// ─── Network ─────────────────────────────────────────────────────────
export { HttpClient } from "./network/HttpClient";
export { CORE_VERSION, clientHeaderValue, withClientHeader } from "./network/clientHeader";
export type { B6PClientIdentity, ClientFetch } from "./network/clientHeader";
export { ResponseCodes } from "./network/StatusCodes";

// ─── Script tree ─────────────────────────────────────────────────────
export { ScriptFactory } from "./script/ScriptFactory";
export { ScriptNode } from "./script/ScriptNode";
export { ScriptRoot } from "./script/ScriptRoot";
export { ScriptFile } from "./script/ScriptFile";
export type { ScriptFolder } from "./script/ScriptFolder";
export type { ScriptContext } from "./script/ScriptContext";
export { ScriptService } from "./script/ScriptService";
export { isOwnSourceDiagnostic, typeCheckErrorsOf } from "./script/ServerCompile";
export type { TypeCheckError } from "./script/ServerCompile";
export type { AuditResult, DeployConfig, DeployTargetResult, PullResult } from "./script/ScriptService";

// ─── Components ──────────────────────────────────────────────────────
export { ComponentService } from "./component/ComponentService";
export type { ComponentContext } from "./component/ComponentContext";
export type {
  BuildDiagnostic,
  BuildState,
  ComponentBuildOptions,
  ComponentBuildStatus,
  ComponentCatalogFields,
  ComponentCreateOptions,
  ComponentRecord,
  ComponentRef,
  ComponentUpdateOptions,
} from "./component/ComponentService";

// ─── GitSites ────────────────────────────────────────────────────────
export { GitSiteService, isGitSiteDeployEnded } from "./gitsite/GitSiteService";
export type { GitSiteContext } from "./gitsite/GitSiteContext";
export type {
  GitSiteDeployState,
  GitSiteDeployStatus,
  GitSiteRepoRef,
  GitSiteWaitOptions,
} from "./gitsite/GitSiteService";

// ─── Schema apply ────────────────────────────────────────────────────
export { SchemaService } from "./schema/SchemaService";
export type { SchemaContext } from "./schema/SchemaContext";
export type { SchemaGenerateOptions, SchemaTestOptions, SchemaTestThenApplyResult } from "./schema/SchemaService";

// ─── Tenant secrets ──────────────────────────────────────────────────
export { SecretsService, isSecretName, parseSecretRef } from "./secrets/SecretsService";
export { SecretsClient, SecretsScopes, parseTenantOrigin, redactSent, secretsErrorFor } from "./secrets/SecretsClient";
export type { SecretsClientOptions, SecretsSubject } from "./secrets/SecretsClient";
export type { SecretsContext, SecretsFetch } from "./secrets/SecretsContext";
export { PersistedSecretsTokenStore, SECRETS_TOKEN_KEY } from "./secrets/SecretsTokenStore";
export type { SecretsTokenStatus, SecretsTokenStore } from "./secrets/SecretsTokenStore";
export { DEFAULT_SECRET_PROJECT } from "./secrets/SecretsTypes";
export type {
  ResolvedSecret,
  SecretAccess,
  SecretAddress,
  SecretGrant,
  SecretMetadata,
  SecretPrincipalType,
  SecretProject,
  SecretProjectCreateRequest,
  SecretSetRequest,
  SecretsErrorCode,
} from "./secrets/SecretsTypes";

// ─── Gateway (web-global) ────────────────────────────────────────────
export { GatewayService } from "./gateway/GatewayService";
export type { GatewayMcpCheck, GatewayMcpProblem, GatewayMcpTokenInfo } from "./gateway/GatewayService";
export { GatewayGit } from "./gateway/GatewayGit";
export type {
  GatewayCloneOptions,
  GatewayCloneResult,
  GatewayGitOptions,
  GatewayHeadFile,
  GatewayGitInspection,
  GatewayGitStatus,
  GatewayGitStatusOptions,
  GatewayPullResult,
  GatewayPushResult,
} from "./gateway/GatewayGit";
export { GatewayTokenService } from "./gateway/GatewayTokenService";
export { GatewaySiteHosts } from "./gateway/GatewaySiteHosts";
export type { GatewaySiteHost, GatewaySiteHostCheck, GatewaySiteHostVia } from "./gateway/GatewaySiteHosts";
export { GatewaySignInService } from "./gateway/GatewaySignIn";
export type {
  GatewayLoginOptions,
  GatewayLoginResult,
  GatewayLogoutResult,
  GatewayRenewReason,
  GatewayRenewResult,
  GatewayReplacedToken,
  GatewayRevokeProblem,
  GatewaySignInCode,
  GatewaySignInStatus,
} from "./gateway/GatewaySignIn";
export { GatewayMarketplace, isRolloutEnded } from "./gateway/GatewayMarketplace";
export type {
  GatewayMarketplacePullOptions,
  GatewayMarketplacePullResult,
  GatewayRolloutWaitOptions,
  GatewayRolloutWaitResult,
} from "./gateway/GatewayMarketplace";
export { GatewayKb } from "./gateway/GatewayKb";
export type {
  GatewayKbListOptions,
  GatewayKbPage,
  GatewayKbPageFallbackReason,
  GatewayKbReadPageOptions,
  GatewayKbPullOptions,
  GatewayKbPullResult,
  GatewayKbPushOptions,
  GatewayKbPushResult,
} from "./gateway/GatewayKb";
export { GatewayClient, gatewayErrorFor, parseGatewayOrigin } from "./gateway/GatewayClient";
export type {
  GatewayAnonymousResponse,
  GatewayPin,
  GatewayClientOptions,
  GatewayMcpProbe,
  GatewayRequestOptions,
  GatewayResponse,
  GatewaySequence,
  GatewayTextOptions,
  GatewayTextResponse,
} from "./gateway/GatewayClient";
export type { GatewayContext, GatewayFetch } from "./gateway/GatewayContext";
export {
  containsTokenShape,
  gatewayTokenPrefixOf,
  gatewayTokenProblem,
  redactToken,
  redactTokenShapes,
} from "./gateway/GatewayToken";

// ─── git's credential helper ─────────────────────────────────────────
export {
  GIT_MATCHING_FLOOR,
  GIT_SETUP_FLOOR,
  GitCredentialService,
  parseCredentialRequest,
  parseGitVersion,
} from "./gitCredential/GitCredentialService";
export type {
  GitCredentialCloneOptions,
  GitCredentialHelperOptions,
  GitCredentialHeldBack,
  GitCredentialHost,
  GitCredentialHostSource,
  GitCredentialHostStatus,
  GitCredentialKeptReset,
  GitCredentialKeptResetReason,
  GitCredentialRemoveOptions,
  GitCredentialRemoveResult,
  GitCredentialSetupOptions,
  GitCredentialSetupResult,
  GitCredentialSetupStatus,
  GitCredentialStatusScope,
} from "./gitCredential/GitCredentialService";
export type { GitCredentialContext } from "./gitCredential/GitCredentialContext";
export { editConfigFile, gitConfigRunner, resolveSymlink } from "./gitCredential/GitConfigRunner";
export type { GitConfigOutcome, GitConfigRunner, GitRunOptions } from "./gitCredential/GitConfigRunner";
export { appendPair, keepsEntries, pairsIn, parseConfigFile, removePair } from "./gitCredential/configFile";
export type { ConfigFileEntry } from "./gitCredential/configFile";
export { credentialHostOf, requestedCredentialHost } from "./gitCredential/hosts";
export { configPathKey, credentialContextMatch, patternApplies, patternIsHost } from "./gitCredential/credentialConfig";
export type {
  ConfigPathStyle,
  CredentialContextMatch,
  GitCredentialConfigEntry,
} from "./gitCredential/credentialConfig";

// ─── Constants ───────────────────────────────────────────────────────
export {
  ApiEndpoints,
  AuthTypes,
  BlueHQ,
  CryptoAlgorithms,
  ExtensionConfig,
  FileExtensions,
  FolderNames,
  Gateway,
  GitCredential,
  GitHubUrls,
  Http,
  MimeTypes,
  Numerical,
  OutputChannels,
  SettingsKeys,
  SpecialFiles,
  WebDAVElements,
} from "./constants";

// ─── Persistence ─────────────────────────────────────────────────────
export {
  PseudoMap,
  TypedMap,
  Persistable,
  registerSerializable,
  revive,
  PrivateKeys,
  PublicKeys,
  PersistablePseudoMap,
  PublicPersistanceMap,
  PrivateGenericMap,
  TypedPersistable,
  PrivateTypedPersistable,
} from "./persistence";
export type { SerializableClass, Serializable } from "./persistence";
export { SharedFilePersistence } from "./persistence/SharedFilePersistence";

// ─── Caches ──────────────────────────────────────────────────────────
export { OrgCache } from "./cache/OrgCache";
export { ScriptMetaDataStore } from "./cache/ScriptMetaDataStore";
export { GitCredentialHosts } from "./cache/GitCredentialHosts";
export type { GitCredentialHostProof, GitCredentialRecordedHost } from "./cache/GitCredentialHosts";
export { GIT_CONFIG_LOCK, GitCredentialResets } from "./cache/GitCredentialResets";
export type {
  GitCredentialResetRecord,
  GitCredentialResetState,
  GitCredentialResetsByFile,
} from "./cache/GitCredentialResets";

// ─── Update service ──────────────────────────────────────────────────
export { UpdateService } from "./update/UpdateService";
export type { UpdateInfo, GithubRelease, ClientInfo, UpdateServiceConfig } from "./update/types";

// ─── Test utilities (still in core because they're vscode-free) ──────
export { MockFileSystem } from "./testing/MockFileSystem";
export { FakeGateway } from "./testing/FakeGateway";
export { FakeSecretsTenant } from "./testing/FakeSecretsTenant";
export type { FakeSecretsRequest } from "./testing/FakeSecretsTenant";
export type {
  FakeGatewayDeviceApproval,
  FakeGatewayDeviceLogin,
  FakeGatewayFailure,
  FakeGatewayRequest,
  FakeGatewayRoute,
  FakeGatewayToken,
  FakeGatewayTokenOptions,
} from "./testing/FakeGateway";

// ─── Shared ambient-style types (formerly types/index.d.ts) ──────────
export type {
  ReadOnlyMap,
  JsonPrimitive,
  JsonArray,
  JsonObject,
  JsonValue,
  PrimitiveNestedObject,
  XMLResponse,
  SessionData,
  AuthParams,
  BearerAuthParams,
  GatewaySignInAccount,
  GatewaySignInRecord,
  MetaDataDotJsonContent,
  Settings,
  TsConfig,
  BlueHqAnyUrlResp,
  GqlParentNameResp,
  ScriptMetaData,
  SourceOps,
  OrgCacheElement,
  ScriptGqlResp,
  ScriptGQLGoodResp,
  ScriptGQLBadResp,
  SchemaRecipeName,
  SchemaRecipeFindingSeverity,
  SchemaRecipeFindingCode,
  SchemaRecipeFinding,
  SchemaRecipeResult,
  SchemaGateStage,
  SchemaRefusalCode,
  SchemaActionKind,
  SchemaDeltaKind,
  SchemaDelta,
  SchemaConflictReason,
  SchemaPlannedAction,
  SchemaMatchHit,
  SchemaRefusal,
  SchemaApplyRefusal,
  SchemaWarning,
  SchemaTestResult,
  SchemaAppliedObject,
  SchemaApplyResult,
  ConfigJsonContent,
  GatewayErrorCode,
  GatewayErrorBody,
  GatewayKnowledgeBase,
  GatewayKnowledgeBaseStatus,
  GatewayKnowledgeBaseList,
  GatewayKnowledgeBaseAccess,
  GatewayKnowledgeBaseAccessInput,
  GatewayKnowledgeBaseAccessKind,
  GatewayKnowledgeBaseDetail,
  GatewayKnowledgeBaseVersion,
  GatewayKnowledgeBaseCreateRequest,
  GatewayKnowledgeBaseChanges,
  GatewayMarketplaceRepo,
  GatewayMarketplaceRepoMetadata,
  GatewayMarketplaceCreateRequest,
  GatewayMarketplaceCreateResult,
  GatewayMarketplaceTombstone,
  GatewayMarketplaceRepoList,
  GatewayRollout,
  GatewayRolloutActor,
  GatewayRolloutPusher,
  GatewayRolloutCode,
  GatewayRolloutConsumer,
  GatewayRolloutConsumerStatus,
  GatewayRolloutCounts,
  GatewayRolloutKnownCode,
  GatewayRolloutStage,
  GatewayCreatedToken,
  GatewayExpiryCap,
  GatewayMintedToken,
  GatewayMintedTokenBody,
  GatewayTokenCreateRequest,
  GatewayTokenList,
  GatewayTokenRecord,
  GatewayTokenRevokeResult,
  GatewayTokenRotateResult,
  GatewayTokenRotateOptions,
  GatewayTokenRefreshableResult,
  GatewayTokenSummary,
} from "./types";

// ─── Browser-safe git client (separate package, re-exported for consumers of this one) ───
export * as bsjsGit from "@bluestep-systems/b6p-core-bsjs-git";
