import type { BuildState } from "./component/ComponentService";
import type { GatewayMintedToken } from "./types";
import type { SecretsErrorCode } from "./secrets/SecretsTypes";

/**
 * Centralized error namespace containing all custom error types used throughout the application.
 * All error classes extend {@link Error} and have descriptive names that indicate why the error was thrown.
 * @lastreviewed 2025-10-01
 */
export namespace Err {
  // Base Infrastructure Errors

  /**
   * Base error for initialization failures in singleton managers.
   */
  export class InitializationError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "InitializationError";
    }
  }

  /**
   * Error thrown when a singleton manager is initialized more than once.
   */
  export class DuplicateInitializationError extends InitializationError {
    constructor(manager: string) {
      super(`Only one ${manager} may be initialized`);
      this.name = "DuplicateInitializationError";
    }
  }

  /**
   * Error thrown when accessing an uninitialized manager.
   */
  export class ManagerNotInitializedError extends InitializationError {
    constructor(manager: string) {
      super(`${manager} not initialized`);
      this.name = "ManagerNotInitializedError";
    }
  }

  /**
   * Error thrown when required VS Code context is missing.
   */
  export class ContextNotSetError extends Error {
    constructor(contextType: string) {
      super(`${contextType} is not set`);
      this.name = "ContextNotSetError";
    }
  }

  /**
   * Error thrown when VS Code context is already set and cannot be overridden.
   */
  export class ContextAlreadySetError extends Error {
    constructor(contextType: string) {
      super(`${contextType} is already set`);
      this.name = "ContextAlreadySetError";
    }
  }

  // File System Errors

  /**
   * Base class for file I/O related errors.
   */
  export class FileSystemError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "FileSystemError";
    }
  }

  /**
   * Error thrown when a file read operation fails.
   */
  export class FileReadError extends FileSystemError {
    constructor(message: string) {
      super(message);
      this.name = "FileReadError";
    }
  }

  /**
   * Error thrown when attempting to access a file that does not exist.
   */
  export class FileNotFoundError extends FileSystemError {
    constructor(filePath: string) {
      super(`File not found: ${filePath}`);
      this.name = "FileNotFoundError";
    }
  }

  /**
   * Error thrown when attempting to access a directory that does not exist.
   */
  export class DirectoryNotFoundError extends FileSystemError {
    constructor(dirPath: string) {
      super(`Directory not found: ${dirPath}`);
      this.name = "DirectoryNotFoundError";
    }
  }

  /**
   * Error thrown when attempting to overwrite an existing file.
   */
  export class FileAlreadyExistsError extends FileSystemError {
    constructor(filePath: string) {
      super(`File already exists: ${filePath}`);
      this.name = "FileAlreadyExistsError";
    }
  }

  /**
   * Error thrown when method is not implemented (placeholder methods).
   */
  export class MethodNotImplementedError extends Error {
    constructor() {
      super("Method not implemented");
      this.name = "MethodNotImplementedError";
    }
  }

  // Authentication Errors

  /**
   * Base class for authentication-related errors.
   */
  export class AuthenticationError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "AuthenticationError";
    }
  }

  /**
   * Error thrown when credentials are not found for a given flag.
   */
  export class CredentialsNotFoundError extends AuthenticationError {
    constructor(flag: string) {
      super(`No existing credentials found for flag: ${flag}`);
      this.name = "CredentialsNotFoundError";
    }
  }

  // Session Management Errors

  /**
   * Base class for session-related errors.
   */
  export class SessionError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "SessionError";
    }
  }

  /**
   * Error thrown when session is not found for an origin.
   */
  export class SessionNotFoundError extends SessionError {
    constructor(origin: string) {
      super(`Session not found for origin: ${origin}`);
      this.name = "SessionNotFoundError";
    }
  }

  /**
   * Error thrown when CSRF token is missing from response.
   */
  export class CsrfTokenNotFoundError extends SessionError {
    constructor() {
      super("CSRF token not found");
      this.name = "CsrfTokenNotFoundError";
    }
  }

  /**
   * Error thrown when request times out.
   */
  export class RequestTimeoutError extends SessionError {
    constructor() {
      super("Request timed out");
      this.name = "RequestTimeoutError";
    }
  }

  /**
   * Error thrown when retry attempts are exhausted.
   */
  export class RetryAttemptsExhaustedError extends SessionError {
    constructor(details: string) {
      super(`Retry attempts exhausted: ${details}`);
      this.name = "RetryAttemptsExhaustedError";
    }
  }

  /**
   * Error thrown for HTTP unauthorized (401/403) responses.
   */
  export class UnauthorizedError extends SessionError {
    constructor(message: string) {
      super(message);
      this.name = "UnauthorizedError";
    }
  }

  /**
   * Error thrown for general HTTP response errors.
   */
  export class HttpResponseError extends SessionError {
    constructor(message: string) {
      super(message);
      this.name = "HttpResponseError";
    }
  }

  /**
   * Error thrown when session data is missing.
   */
  export class SessionDataMissingError extends SessionError {
    constructor() {
      super("No existing session data found, and no cookies in response");
      this.name = "SessionDataMissingError";
    }
  }

  /**
   * Error thrown when required session ID is missing.
   */
  export class SessionIdMissingError extends SessionError {
    constructor() {
      super("Missing JSESSIONID");
      this.name = "SessionIdMissingError";
    }
  }

  // Data Parsing Errors

  /**
   * Base class for data parsing errors.
   */
  export class DataParsingError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "DataParsingError";
    }
  }

  /**
   * Error thrown when WebDAV response parsing fails.
   */
  export class ScriptKeyParsingError extends DataParsingError {
    constructor(message: string) {
      super(message);
      this.name = "ScriptKeyParsingError";
    }
  }

  /**
   * Error thrown when URL parsing fails.
   */
  export class UrlParsingError extends DataParsingError {
    constructor(
      message: string,
      public readonly input?: string
    ) {
      super(message);
      this.name = "UrlParsingError";
    }
  }

  /**
   * Error thrown when ID format is invalid.
   */
  export class InvalidIdFormatError extends DataParsingError {
    constructor(id: string, expectedFormat: string) {
      super(`Invalid ID format: expected ${expectedFormat} but got: ${id}`);
      this.name = "InvalidIdFormatError";
    }
  }

  /**
   * Error thrown when JSON metadata is malformed.
   */
  export class MalformedJsonError extends DataParsingError {
    constructor(fileName: string) {
      super(`Malformed JSON in ${fileName}`);
      this.name = "MalformedJsonError";
    }
  }

  /**
   * Error thrown when required metadata fields are missing.
   */
  export class MetadataFormatError extends DataParsingError {
    constructor(missingField: string) {
      super(`Invalid metadata.json format: missing ${missingField} field`);
      this.name = "MetadataFormatError";
    }
  }

  /**
   * Error thrown when URI structure doesn't match expected pattern.
   */
  export class InvalidUriStructureError extends DataParsingError {
    constructor(uri: string) {
      super(`The provided URI does not conform to expected structure: \`${uri}\``);
      this.name = "InvalidUriStructureError";
    }
  }

  // Script Operation Errors

  /**
   * Base class for script operation errors.
   */
  export class ScriptOperationError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "ScriptOperationError";
    }
  }

  /**
   * Error thrown when script is not in a valid state for operations.
   */
  export class ScriptNotCopaceticError extends ScriptOperationError {
    constructor() {
      super("Script is not in a copacetic state");
      this.name = "ScriptNotCopaceticError";
    }
  }

  /**
   * Error thrown when TypeScript compilation fails.
   */
  export class CompilationError extends ScriptOperationError {
    constructor(message: string) {
      super(message);
      this.name = "CompilationError";
    }
  }

  /**
   * Error thrown when no files are found to compile.
   */
  export class NoFilesToCompileError extends ScriptOperationError {
    constructor(tsConfigPath: string) {
      super(`No files to compile for tsconfig at: ${tsConfigPath}`);
      this.name = "NoFilesToCompileError";
    }
  }

  /**
   * Error thrown when attempting invalid operations on metadata files.
   */
  export class MetadataFileOperationError extends ScriptOperationError {
    constructor(operation: string) {
      super(`Cannot ${operation} metadata file`);
      this.name = "MetadataFileOperationError";
    }
  }

  /**
   * Error thrown when file type cannot be converted to upstairs URL.
   */
  export class InvalidFileTypeForUrlError extends ScriptOperationError {
    constructor(fileType: string) {
      super(`Unexpected type: \`${fileType}\`, cannot convert to upstairs URL`);
      this.name = "InvalidFileTypeForUrlError";
    }
  }

  /**
   * Error thrown when hash calculation fails.
   */
  export class HashCalculationError extends ScriptOperationError {
    constructor() {
      super("Could not compute hash of local file");
      this.name = "HashCalculationError";
    }
  }

  /**
   * Error thrown when file modification time cannot be determined.
   */
  export class ModificationTimeError extends ScriptOperationError {
    constructor() {
      super("Could not determine last modified time");
      this.name = "ModificationTimeError";
    }
  }

  /**
   * Error thrown when file integrity verification fails.
   */
  export class FileIntegrityError extends ScriptOperationError {
    constructor() {
      super("Downloaded file hash does not match upstairs hash, disk corruption detected");
      this.name = "FileIntegrityError";
    }
  }

  /**
   * Error thrown when ETag parsing fails.
   */
  export class EtagParsingError extends ScriptOperationError {
    constructor(etag: string) {
      super(`Could not parse upstairs etag; \`${etag}\`, cannot verify integrity`);
      this.name = "EtagParsingError";
    }
  }

  /**
   * Error thrown when node/file does not exist.
   */
  export class NodeNotFoundError extends ScriptOperationError {
    constructor() {
      super("Node does not exist");
      this.name = "NodeNotFoundError";
    }
  }

  /**
   * Error thrown when config file is not found or multiple are found.
   */
  export class ConfigFileError extends ScriptOperationError {
    constructor(fileName: string, foundCount: number) {
      super(`Could not find ${fileName} file, found: ${foundCount === 0 ? "none" : foundCount}`);
      this.name = "ConfigFileError";
    }
  }

  /**
   * Error thrown when target path cannot be determined.
   */
  export class DestinationPathError extends ScriptOperationError {
    constructor(uri: string) {
      super(`Failed to determine destination path for file: ${uri}`);
      this.name = "DestinationPathError";
    }
  }

  /**
   * Error thrown when file send operation fails.
   */
  export class FileSendError extends ScriptOperationError {
    constructor(details: string) {
      super(`Failed to send file${details}`);
      this.name = "FileSendError";
    }
  }

  /**
   * Error thrown when trying to operate on build folder files.
   */
  export class BuildFolderOperationError extends ScriptOperationError {
    constructor(operation: string, filename: string) {
      super(`Cannot ${operation} a file (${filename}) that is already in a build folder`);
      this.name = "BuildFolderOperationError";
    }
  }

  /**
   * Error thrown when trying to operate on snapshot files.
   */
  export class SnapshotOperationError extends ScriptOperationError {
    constructor(operation: string) {
      super(`Cannot ${operation} a file that is already in a build folder`);
      this.name = "SnapshotOperationError";
    }
  }

  /**
   * Error thrown when provided URI doesn't point to expected resource type.
   */
  export class InvalidResourceTypeError extends ScriptOperationError {
    constructor(resourceType: string) {
      super(`Provided URI does not point to a ${resourceType}`);
      this.name = "InvalidResourceTypeError";
    }
  }

  /**
   * Error thrown when required configuration is missing.
   */
  export class MissingConfigurationError extends ScriptOperationError {
    constructor(configName: string) {
      super(`${configName} not specified`);
      this.name = "MissingConfigurationError";
    }
  }

  // VS Code Integration Errors

  /**
   * Error thrown when no active editor is found.
   */
  export class NoActiveEditorError extends Error {
    constructor() {
      super("No active editor found");
      this.name = "NoActiveEditorError";
    }
  }

  /**
   * Error thrown when no active file is found.
   */
  export class NoActiveFileError extends Error {
    constructor() {
      super("No active file found");
      this.name = "NoActiveFileError";
    }
  }

  /**
   * Error thrown when multiple folders are found when one is expected.
   */
  export class MultipleFoldersFoundError extends Error {
    constructor(context: string) {
      super(`Multiple folders found for ${context}`);
      this.name = "MultipleFoldersFoundError";
    }
  }

  /**
   * Error thrown when no folder is found for the specified context.
   */
  export class NoFolderFoundError extends Error {
    constructor(context: string) {
      super(`No folder found for ${context}`);
      this.name = "NoFolderFoundError";
    }
  }

  /**
   * Error thrown when no matching file is found.
   */
  export class NoMatchingFileFoundError extends Error {
    constructor() {
      super("No matching file found");
      this.name = "NoMatchingFileFoundError";
    }
  }

  /**
   * Error thrown when package.json cannot be found.
   */
  export class PackageJsonNotFoundError extends Error {
    constructor() {
      super("Could not find extension package.json");
      this.name = "PackageJsonNotFoundError";
    }
  }

  // Update System Errors

  /**
   * Error thrown when GitHub token is not available.
   */
  export class GitHubTokenNotAvailableError extends Error {
    constructor() {
      super("No GitHub token available");
      this.name = "GitHubTokenNotAvailableError";
    }
  }

  /**
   * Error thrown when GitHub API returns an error status.
   */
  export class GitHubApiError extends Error {
    constructor(status: number) {
      super(`GitHub API returned status ${status}`);
      this.name = "GitHubApiError";
    }
  }

  /**
   * Error thrown when update check request times out.
   */
  export class UpdateCheckTimeoutError extends Error {
    constructor() {
      super("Update check request timed out");
      this.name = "UpdateCheckTimeoutError";
    }
  }

  /**
   * Error thrown when auto-install requires a direct download link.
   */
  export class AutoInstallRequiresDirectLinkError extends Error {
    constructor() {
      super("Auto-install requires a direct .vsix download link");
      this.name = "AutoInstallRequiresDirectLinkError";
    }
  }

  /**
   * Error thrown when extension download fails.
   */
  export class ExtensionDownloadError extends Error {
    constructor(status: number) {
      super(`Download failed with status ${status}`);
      this.name = "ExtensionDownloadError";
    }
  }

  /**
   * Error thrown when extension installation fails.
   */
  export class ExtensionInstallationError extends Error {
    constructor(message: string) {
      super(`Failed to install extension: ${message}`);
      this.name = "ExtensionInstallationError";
    }
  }

  // Data Access Errors

  /**
   * Error thrown when trying to delete a non-existent key from TypedMap.
   */
  export class KeyNotFoundInMapError extends Error {
    constructor(key: string) {
      super(`Key ${key} does not exist in TypedMap and cannot be deleted`);
      this.name = "KeyNotFoundInMapError";
    }
  }

  /**
   * Error thrown when persistence map is not fully initialized.
   */
  export class PersistenceNotInitializedError extends Error {
    constructor(mapType: string, key: string) {
      super(`${mapType} for ${key} not fully initialized`);
      this.name = "PersistenceNotInitializedError";
    }
  }

  // GraphQL Errors

  /**
   * Error thrown when GraphQL query fails.
   */
  export class GraphQLError extends Error {
    constructor(errors: unknown) {
      super(`GraphQL errors found: ${JSON.stringify(errors)}`);
      this.name = "GraphQLError";
    }
  }

  /**
   * Error thrown when GraphQL data fetching fails.
   */
  export class GraphQLFetchError extends Error {
    constructor(error: unknown) {
      super(`Error fetching GraphQL data: ${error}`);
      this.name = "GraphQLFetchError";
    }
  }

  /**
   * Error thrown when the server refuses a schema operation (`generateSchema`, `schemaRecipe`, `testSchema`,
   * `applySchema`) with `FORBIDDEN`: these operations are reserved to super users.
   * @lastreviewed null
   */
  export class SchemaForbiddenError extends Error {
    constructor(readonly operation: string) {
      super(`${operation} is reserved to super users; the signed-in user is not one`);
      this.name = "SchemaForbiddenError";
    }
  }

  /**
   * Error thrown when the org's server does not know a schema operation, or an argument of one (for example
   * `testSchema(verbose:)`): it predates the feature. `feature` names what was rejected.
   * @lastreviewed null
   */
  export class SchemaServerTooOldError extends Error {
    constructor(
      readonly feature: string,
      readonly serverMessage: string
    ) {
      super(`The org's server does not support ${feature}; it predates the schema apply feature (${serverMessage})`);
      this.name = "SchemaServerTooOldError";
    }
  }

  // General Utility Errors

  /**
   * Error thrown when required cleanup parameters are missing.
   */
  export class CleanupParametersError extends Error {
    constructor() {
      super("Both downstairsRootFolderUri and upstairsRootUrlString are required for cleanup");
      this.name = "CleanupParametersError";
    }
  }

  /**
   * Error thrown when getting script for cleanup fails.
   */
  export class CleanupScriptError extends Error {
    constructor() {
      super("Failed to get script for cleanup");
      this.name = "CleanupScriptError";
    }
  }

  /**
   * Error thrown when script cannot be found with specified parameters.
   */
  export class ScriptNotFoundError extends Error {
    constructor(origin: string, topId: string) {
      super(`Could not find script at ${origin} with topId ${topId}`);
      this.name = "ScriptNotFoundError";
    }
  }

  /**
   * Error thrown when no script root folder is found for topId.
   */
  export class ScriptRootFolderNotFoundError extends Error {
    constructor(topId: string) {
      super(`No script root folder found for topId: ${topId}`);
      this.name = "ScriptRootFolderNotFoundError";
    }
  }

  /**
   * Error thrown when fetching script WebDAV ID fails.
   */
  export class WebdavIdFetchError extends Error {
    constructor(origin: string, topId: string) {
      super(`Error fetching script WebDAV ID from ${origin} for topId ${topId}`);
      this.name = "WebdavIdFetchError";
    }
  }

  /**
   * Error thrown when fetching the metadata.json fails.
   */
  export class MetadataDotJsonFetchError extends Error {
    constructor(webDavId: string) {
      super(`Error fetching metadata.json for WebDAV ID ${webDavId}`);
      this.name = "MetadataDotJsonFetchError";
    }
  }

  // Stack trace utility errors

  /**
   * Error thrown when stack trace is not available.
   */
  export class NoStackTraceError extends Error {
    constructor() {
      super("no stack");
      this.name = "NoStackTraceError";
    }
  }

  /**
   * Error thrown when extracted value is not available.
   */
  export class NoExtractedValueError extends Error {
    constructor() {
      super("no extracted value");
      this.name = "NoExtractedValueError";
    }
  }

  /**
   * Error thrown when an operation is attempted in an invalid state.
   */
  export class InvalidStateError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "InvalidStateError";
    }
  }

  /**
   * Error thrown when an error has already been alerted to the user and we should know to not trigger another alert.
   */
  export class AlreadyAlertedError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "AlreadyHandledError";
    }
  }

  /**
   * Error thrown when user cancels an operation and we should know to not alert them again.
   */
  export class UserCancelledError extends AlreadyAlertedError {
    constructor(message: string) {
      super(message);
      this.name = "UserCancelledError";
    }
  }

  /**
   * Thrown when a push stops because overwriting a platform-side change was not confirmed,
   * including when it was declined without a human answer (an empty answer, or the CLI's `--yes`,
   * which take the safe default). A {@link UserCancelledError}, so existing handlers still match.
   * @lastreviewed null
   */
  export class OverwriteDeclinedError extends UserCancelledError {
    /**
     * Draft-relative, `/`-separated paths of the files that were not overwritten, for a consumer
     * that reports them in machine-readable output.
     * @lastreviewed null
     */
    readonly paths: string[];
    /**
     * True when this push had already switched the script from WebDAV to git (one-way) before it was declined: the
     * switch stands although nothing was pushed. Set by the push; false otherwise.
     * @lastreviewed null
     */
    switchedToGit = false;
    constructor(message: string, paths: string[]) {
      super(message);
      this.name = "OverwriteDeclinedError";
      this.paths = paths;
    }
  }

  /**
   * Error thrown when BlueHq helper endpoint has any sort of problem.
   */
  export class BlueHqHelperEndpointError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "BlueHqHelperEndpointError";
    }
  }

  /**
   * Error thrown when OrgWorker encounters an issue.
   */
  export class OrgWorkerError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "OrgWorkerError";
    }
  }

  export class OrgCacheError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "OrgCacheError";
    }
  }

  export class ScriptUrlParserError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "ScriptUrlParserError";
    }
  }

  /**
   * The platform did not say which script an address belongs to, or kept its name back: what it answers when the script
   * is not there or the account may not see it (the two are not told apart).
   * @lastreviewed null
   */
  export class ScriptNotVisibleError extends ScriptUrlParserError {
    /**
     * @param what What was asked for, such as `script 654015___12`
     * @lastreviewed null
     */
    constructor(readonly what: string) {
      super(
        `The platform did not give the name of ${what}. The account may not have permission to see the script, or it no ` +
          `longer exists.`
      );
      this.name = "ScriptNotVisibleError";
    }
  }

  /**
   * A script was named by its id alone, with nothing that says which site it is on.
   * @lastreviewed null
   */
  export class ScriptSiteMissingError extends UrlParsingError {
    constructor(readonly id: string) {
      super(`${id} is a script's id, which does not say which site the script is on`);
      this.name = "ScriptSiteMissingError";
    }
  }

  /**
   * A local path is in no script's folder. Nothing was sent or changed.
   * @lastreviewed null
   */
  export class ScriptFolderNotFoundError extends Error {
    constructor(readonly path: string) {
      super(
        `${path} is not in a script's folder. Expected a git clone of a script's draft, in any folder, or a path like ` +
          `U######/<script>/draft`
      );
      this.name = "ScriptFolderNotFoundError";
    }
  }

  /**
   * A script's folder holds a clone of another script than the folder is for: another id, or the same id in another
   * org. Nothing was sent or changed.
   * @lastreviewed null
   */
  export class ScriptMismatchError extends Error {
    /**
     * @param cloned The clone URL of the script the folder's git clone is of
     * @param recorded What the folder is for: the script pulled into it and its org, or the org alone
     * @lastreviewed null
     */
    constructor(
      readonly path: string,
      readonly cloned: string,
      readonly recorded: string
    ) {
      super(`The git clone in ${path} is of ${cloned}, but the folder is for ${recorded}. Nothing was changed`);
      this.name = "ScriptMismatchError";
    }
  }

  /**
   * The site a script's git clone names could not be read, so it cannot be told which org the clone is of: the site is
   * down, or its address changed. Nothing was sent to another address or changed.
   * @lastreviewed null
   */
  export class ScriptSiteUnreachableError extends Error {
    /**
     * @param path The clone
     * @param cloned The clone URL of the script it is of
     * @lastreviewed null
     */
    constructor(
      readonly path: string,
      readonly cloned: string,
      reason: string
    ) {
      super(`The site of the git clone in ${path} (${cloned}) could not be read. Nothing was changed. ${reason}`);
      this.name = "ScriptSiteUnreachableError";
    }
  }

  // Gateway (web-global) errors

  /**
   * Base of every error the gateway client throws. Messages say what happened, never how to
   * respond, and never contain the access token.
   * @lastreviewed null
   */
  export class GatewayError extends Error {
    /**
     * The HTTP status, or `null` when no response was received or the failure is local.
     * @lastreviewed null
     */
    readonly status: number | null;
    /**
     * The `error` code from the response body, a local code (`token-missing`, `token-malformed`),
     * or `null` when none was given.
     * @lastreviewed null
     */
    readonly code: string | null;
    constructor(message: string, status: number | null, code: string | null) {
      super(message);
      this.name = "GatewayError";
      this.status = status;
      this.code = code;
    }
  }

  /**
   * The request carried no usable access token: none is available (`token-missing`, also thrown
   * locally before any request is sent), the gateway refused it (`token-invalid`), or it is not
   * shaped like a gateway token (`token-malformed`, local, nothing sent).
   * @lastreviewed null
   */
  export class GatewayAuthError extends GatewayError {
    /**
     * Which of the three it was.
     * @lastreviewed null
     */
    readonly reason: "token-missing" | "token-invalid" | "token-malformed";
    constructor(message: string, reason: "token-missing" | "token-invalid" | "token-malformed", status: number | null) {
      super(message, status, reason);
      this.name = "GatewayAuthError";
      this.reason = reason;
    }
  }

  /**
   * `403 scope-missing`: the token is valid but lacks the scope the route needs.
   * @lastreviewed null
   */
  export class GatewayScopeError extends GatewayError {
    /**
     * The missing scope (e.g. `kb:push`), or `null` when the gateway did not name it.
     * @lastreviewed null
     */
    readonly scope: string | null;
    constructor(message: string, scope: string | null) {
      super(message, 403, "scope-missing");
      this.name = "GatewayScopeError";
      this.scope = scope;
    }
  }

  /**
   * `403 not-permitted` (or a `403` with no recognised body): the global user may not do this to
   * this target, whatever the token's scopes.
   * @lastreviewed null
   */
  export class GatewayNotPermittedError extends GatewayError {
    /**
     * The `reason` the response body gave (`expiry-exceeds-presenting`, `restricted-mints-disabled`,
     * `rewrite-not-permitted`, `not-refreshable`, `expiry-too-far`, or a
     * value this version does not know), or `null` when it gave none.
     * @lastreviewed null
     */
    readonly reason: string | null;
    /**
     * With reason `expiry-exceeds-presenting`: when the presenting token expires, ISO 8601; else `null`.
     * @lastreviewed null
     */
    readonly presentingExpiresAt: string | null;
    /**
     * With reason `rewrite-not-permitted`: the scope that was refused (`kb:rewrite`); else `null`. Only a
     * short scope-shaped value is kept.
     * @lastreviewed null
     */
    readonly scope: string | null;
    constructor(
      message: string,
      code: string | null,
      reason: string | null = null,
      presentingExpiresAt: string | null = null,
      scope: string | null = null
    ) {
      super(message, 403, code);
      this.name = "GatewayNotPermittedError";
      this.reason = reason;
      this.presentingExpiresAt = presentingExpiresAt;
      this.scope = scope;
    }
  }

  /**
   * `403 not-permitted` with reason `expiry-exceeds-presenting` on a token mint (`POST /api/v1/tokens`)
   * or rotate: the token asked for would outlive the token making the request, whose expiry caps
   * every new token's.
   * @lastreviewed null
   */
  export class GatewayTokenExpiryRefusedError extends GatewayNotPermittedError {
    /**
     * The expiry asked for, ISO 8601; `null` for a token that never expires; `undefined` when the
     * request named none (a rotate keeps the rotated token's own lifetime).
     * @lastreviewed null
     */
    readonly requestedExpiresAt: string | null | undefined;
    /**
     * When the presenting token expires, ISO 8601, as the gateway reported it.
     * @lastreviewed null
     */
    override readonly presentingExpiresAt: string;
    constructor(message: string, requestedExpiresAt: string | null | undefined, presentingExpiresAt: string) {
      super(message, "not-permitted", "expiry-exceeds-presenting", presentingExpiresAt);
      this.name = "GatewayTokenExpiryRefusedError";
      this.requestedExpiresAt = requestedExpiresAt;
      this.presentingExpiresAt = presentingExpiresAt;
    }
  }

  /**
   * `403 not-permitted` with reason `restricted-mints-disabled` on a token mint or rotate: the gateway
   * is not yet issuing tokens beyond the `mcp` scope (a rollout switch, not a property of the user).
   * @lastreviewed null
   */
  export class GatewayRestrictedMintsDisabledError extends GatewayNotPermittedError {
    constructor(message: string) {
      super(message, "not-permitted", "restricted-mints-disabled");
      this.name = "GatewayRestrictedMintsDisabledError";
    }
  }

  /**
   * `403 not-permitted` with reason `rewrite-not-permitted` on a token mint or rotate: this account may
   * not hold the `kb:rewrite` scope, whatever the presenting token holds.
   * @lastreviewed null
   */
  export class GatewayRewriteNotPermittedError extends GatewayNotPermittedError {
    constructor(message: string, scope: string) {
      super(message, "not-permitted", "rewrite-not-permitted", null, scope);
      this.name = "GatewayRewriteNotPermittedError";
    }
  }

  /**
   * `403 not-permitted` with reason `not-refreshable` on a token rotate that asked for a new expiry:
   * only a refreshable token's rotation may set one. Also thrown before anything is sent when the
   * caller's token list says the token is not refreshable (a gateway that predates refreshable
   * tokens lists none as refreshable). Nothing was rotated.
   * @lastreviewed null
   */
  export class GatewayTokenNotRefreshableError extends GatewayNotPermittedError {
    constructor(message: string) {
      super(message, "not-permitted", "not-refreshable");
      this.name = "GatewayTokenNotRefreshableError";
    }
  }

  /**
   * The gateway does not offer refreshable tokens (its web-global predates contract 6.24.0): the
   * caller's token list says nothing about `refreshable`. Thrown before anything is sent, for a
   * refreshable mint, a rotation with a new lifetime or a change of the flag. Local: `status` is
   * `null`, `code` `refreshable-unsupported`. Nothing was sent or changed.
   * @lastreviewed null
   */
  export class GatewayRefreshableUnsupportedError extends GatewayError {
    constructor(message: string) {
      super(message, null, "refreshable-unsupported");
      this.name = "GatewayRefreshableUnsupportedError";
    }
  }

  /**
   * `403 not-permitted` with reason `expiry-too-far` on a refreshable token's rotate: the new expiry is
   * more than 365 days on by the gateway's clock, which allows 5 minutes' grace (b6p computes it from
   * this machine's clock, so a clock running more than that ahead can cause it). Nothing was rotated.
   * @lastreviewed null
   */
  export class GatewayTokenExpiryTooFarError extends GatewayNotPermittedError {
    constructor(message: string) {
      super(message, "not-permitted", "expiry-too-far");
      this.name = "GatewayTokenExpiryTooFarError";
    }
  }

  /**
   * `404`: the target does not exist, or exists but is not visible to this user. The gateway
   * deliberately does not say which.
   * @lastreviewed null
   */
  export class GatewayNotFoundError extends GatewayError {
    constructor(message: string, code: string | null) {
      super(message, 404, code);
      this.name = "GatewayNotFoundError";
    }
  }

  /**
   * `400 invalid-request`: the gateway rejected the request itself (malformed body or query, bad
   * alias, an expiry in the past, no vocabulary scope, an unknown scope, a bad filter value). The
   * gateway's own message says which; `code` is `invalid-request` or `null`.
   * @lastreviewed null
   */
  export class GatewayInvalidRequestError extends GatewayError {
    constructor(message: string, code: string | null) {
      super(message, 400, code);
      this.name = "GatewayInvalidRequestError";
    }
  }

  /**
   * `400 invalid-request` with reason `token-expired`: the token has expired, so it cannot be rotated
   * (refreshable or not). Nothing was rotated.
   * @lastreviewed null
   */
  export class GatewayTokenExpiredError extends GatewayInvalidRequestError {
    constructor(message: string, code: string | null) {
      super(message, code);
      this.name = "GatewayTokenExpiredError";
    }
  }

  /**
   * `400` on a request that named an `access` (a knowledge-base create or update): the gateway refused it. A
   * gateway or web-global that predates public knowledge bases answers this way, but so does any other
   * malformed field, so the message and `code` are the gateway's. Nothing was changed.
   * @lastreviewed null
   */
  export class GatewayAccessRefusedError extends GatewayInvalidRequestError {
    constructor(message: string, code: string | null) {
      super(message, code);
      this.name = "GatewayAccessRefusedError";
    }
  }

  /**
   * `412 precondition-failed`: the `If-Match` named a version of the knowledge base that is no longer the
   * current one, so nothing was changed. Read it again and decide again.
   * @lastreviewed null
   */
  export class GatewayPreconditionFailedError extends GatewayError {
    constructor(message: string, code: string | null) {
      super(message, 412, code);
      this.name = "GatewayPreconditionFailedError";
    }
  }

  /**
   * `428 precondition-required`: the change carried no `If-Match`. Core always sends one, so this is a bug
   * or an `etag` that was empty.
   * @lastreviewed null
   */
  export class GatewayPreconditionRequiredError extends GatewayError {
    constructor(message: string, code: string | null) {
      super(message, 428, code);
      this.name = "GatewayPreconditionRequiredError";
    }
  }

  /**
   * `409 token-limit`: the user already holds the maximum number of live tokens.
   * @lastreviewed null
   */
  export class GatewayTokenLimitError extends GatewayError {
    /**
     * The maximum number of live tokens (50 at the time of writing) when the response states it,
     * else `null`.
     * @lastreviewed null
     */
    readonly limit: number | null;
    constructor(message: string, limit: number | null) {
      super(message, 409, "token-limit");
      this.name = "GatewayTokenLimitError";
      this.limit = limit;
    }
  }

  /**
   * A `409` conflict. `non-fast-forward` (or a code-less `409` from the git routes) means the push
   * does not build on the branch's current head; any other code is a different conflict (e.g.
   * `alias-taken`) and the message says only that the request conflicts with current state.
   * @lastreviewed null
   */
  export class GatewayConflictError extends GatewayError {
    constructor(message: string, code: string | null) {
      super(message, 409, code);
      this.name = "GatewayConflictError";
    }
  }

  /**
   * `409 live-branch-unprotected`: a push to a knowledge base's live branch was refused because the
   * forge's protection rule for that branch is missing or has drifted. Nothing was pushed.
   * @lastreviewed null
   */
  export class GatewayLiveBranchUnprotectedError extends GatewayConflictError {
    constructor(message: string) {
      super(message, "live-branch-unprotected");
      this.name = "GatewayLiveBranchUnprotectedError";
    }
  }

  /**
   * `409 repo-exists`: a marketplace repo of that name already exists with history, is archived, or differs
   * only in case. Nothing was changed.
   * @lastreviewed null
   */
  export class GatewayRepoExistsError extends GatewayConflictError {
    constructor(message: string) {
      super(message, "repo-exists");
      this.name = "GatewayRepoExistsError";
    }
  }

  /**
   * `409 repo-archived`: a marketplace repo is archived, so it cannot be pushed to, edited or renamed. It can
   * still be fetched, deleted and unarchived: unarchive it first. Nothing was changed.
   * @lastreviewed null
   */
  export class GatewayRepoArchivedError extends GatewayConflictError {
    constructor(message: string) {
      super(message, "repo-archived");
      this.name = "GatewayRepoArchivedError";
    }
  }

  /**
   * `409 not-archived`: a purge named a tombstone that is not archived, so it is not purged. Nothing was changed.
   * @lastreviewed null
   */
  export class GatewayNotArchivedError extends GatewayConflictError {
    constructor(message: string) {
      super(message, "not-archived");
      this.name = "GatewayNotArchivedError";
    }
  }

  /**
   * `409 rewrite-in-progress`: another change holds the repo (its lock is busy, or was lost mid-way). Nothing
   * is known to have changed; trying again shortly is safe.
   * @lastreviewed null
   */
  export class GatewayRewriteInProgressError extends GatewayConflictError {
    constructor(message: string) {
      super(message, "rewrite-in-progress");
      this.name = "GatewayRewriteInProgressError";
    }
  }

  /**
   * `409 rollout-not-behind`: a retry named a rollout that is not `BEHIND` (or is being driven), so there is no
   * organization left behind to apply again. Nothing was changed.
   * @lastreviewed null
   */
  export class GatewayRolloutNotBehindError extends GatewayConflictError {
    constructor(message: string) {
      super(message, "rollout-not-behind");
      this.name = "GatewayRolloutNotBehindError";
    }
  }

  /**
   * `422 consumers-unreadable`: a push to a marketplace repo was refused for good because an organization runs
   * the package from a set applied before package locks existed, so which organizations it reaches is unknown until
   * that set is applied again. The gateway names no organization.
   * @lastreviewed null
   */
  export class GatewayConsumersUnreadableError extends GatewayError {
    constructor(message: string) {
      super(message, 422, "consumers-unreadable");
      this.name = "GatewayConsumersUnreadableError";
    }
  }

  /**
   * `413 too-large`: the request body exceeds what the gateway accepts.
   * @lastreviewed null
   */
  export class GatewayTooLargeError extends GatewayError {
    constructor(message: string, code: string | null) {
      super(message, 413, code);
      this.name = "GatewayTooLargeError";
    }
  }

  /**
   * The gateway, or the forge behind it, could not be reached: `502 forge-unavailable`, `503`
   * (`registry-unavailable` means web-global, which holds the registry, could not answer), `504`, a network failure or a timeout (`status` is then `null`).
   * @lastreviewed null
   */
  export class GatewayUnavailableError extends GatewayError {
    constructor(message: string, status: number | null, code: string | null) {
      super(message, status, code);
      this.name = "GatewayUnavailableError";
    }
  }

  /**
   * `502 forge-unavailable`: the gateway answered, but the forge behind it failed (or a repo's protection could
   * not be confirmed). A repo create may have left an empty repo behind; calling it again adopts and finishes it.
   * @lastreviewed null
   */
  export class GatewayForgeUnavailableError extends GatewayUnavailableError {
    constructor(message: string) {
      super(message, 502, "forge-unavailable");
      this.name = "GatewayForgeUnavailableError";
    }
  }

  /**
   * Any other non-2xx status, a refused redirect (code `redirect-refused`; redirects are never
   * followed), or a 2xx whose body is not the JSON the route promises.
   * @lastreviewed null
   */
  export class GatewayUnexpectedResponseError extends GatewayError {
    constructor(message: string, status: number | null, code: string | null) {
      super(message, status, code);
      this.name = "GatewayUnexpectedResponseError";
    }
  }

  /**
   * The configured gateway URL is unusable (not a URL, not `https:` off loopback, or carrying
   * credentials, a query or a fragment), or a URL handed to the client is not on the gateway's
   * origin. Thrown before any request, so the token is never sent anywhere unintended.
   * @lastreviewed null
   */
  export class GatewayConfigError extends GatewayError {
    constructor(message: string) {
      super(message, null, null);
      this.name = "GatewayConfigError";
    }
  }

  /**
   * A pull would overwrite local changes: the files the incoming commits change are modified,
   * staged, deleted or untracked in the working copy. Nothing was changed.
   * @lastreviewed null
   */
  export class GatewayDirtyWorkingTreeError extends GatewayError {
    /**
     * Repo-relative, `/`-separated paths with local changes that the incoming commits also touch.
     * @lastreviewed null
     */
    readonly paths: string[];
    constructor(message: string, paths: string[]) {
      super(message, null, "dirty-working-tree");
      this.name = "GatewayDirtyWorkingTreeError";
      this.paths = paths;
    }
  }

  /**
   * The local folder is not in a state the git operation can use. `reason` is `not-empty` (a clone
   * target that has files), `not-a-clone` (no git repository there), `detached` (no current
   * branch), `no-upstream` (the branch tracks nothing), `diverged` (the branch and its upstream
   * each have commits the other lacks, so a fast-forward is impossible), `ref-not-found` (the
   * remote has no such branch or tag), `wrong-repository` (the folder is a clone of a different
   * repository than the one asked for), `unsafe-target` (a clone target with a `.git` or `git~N`
   * path component, which would put the clone's config inside a git directory) or `autocrlf` (the clone's own config
   * turns `core.autocrlf` on, so a line-ending edit would read as unchanged and could be overwritten).
   * @lastreviewed null
   */
  export class GatewayWorkingCopyError extends GatewayError {
    /**
     * Which of the states it was.
     * @lastreviewed null
     */
    readonly reason:
      | "not-empty"
      | "not-a-clone"
      | "detached"
      | "no-upstream"
      | "diverged"
      | "ref-not-found"
      | "wrong-repository"
      | "unsafe-target"
      | "autocrlf";
    constructor(
      message: string,
      reason:
        | "not-empty"
        | "not-a-clone"
        | "detached"
        | "no-upstream"
        | "diverged"
        | "ref-not-found"
        | "wrong-repository"
        | "unsafe-target"
        | "autocrlf"
    ) {
      super(message, null, reason);
      this.name = "GatewayWorkingCopyError";
      this.reason = reason;
    }
  }

  /**
   * A request that mints or rotates a token (code `outcome-unknown`) failed in a way that does
   * not say whether the gateway acted: the connection dropped, no answer came in time, or a
   * `502`/`503`/`504` came back. The token may have been minted (create) or rotated (rotate, in
   * which case the old one is revoked), and any new secret was never received. It extends
   * {@link GatewayUnavailableError}, so a generic handler still sees "unavailable", but it is a
   * distinct type so a consumer can tell it apart from a request that never reached the gateway.
   *
   * A rotation is retried once, with the same `Idempotency-Key` and the same presenting token,
   * before this is thrown (`retried: true`): when the retry is also unanswered, or when it is a
   * `401`/`404` for the stored token (the first attempt most likely rotated it, which revoked it).
   * A create is never retried.
   * @lastreviewed null
   */
  export class GatewayOutcomeUnknownError extends GatewayUnavailableError {
    /**
     * Which operation's outcome is unknown.
     * @lastreviewed null
     */
    readonly operation: "create" | "rotate";
    /**
     * `true` when the request was retried once (with the same idempotency key) before giving up.
     * @lastreviewed null
     */
    readonly retried: boolean;
    constructor(message: string, operation: "create" | "rotate", status: number | null, retried: boolean = false) {
      super(message, status, "outcome-unknown");
      this.name = "GatewayOutcomeUnknownError";
      this.operation = operation;
      this.retried = retried;
    }
  }

  /**
   * `403 scope-escalation`: a token was asked for with a scope the presenting token does not
   * hold. A new token's scopes never exceed the presenting token's.
   * @lastreviewed null
   */
  export class GatewayScopeEscalationError extends GatewayError {
    /**
     * The first scope the presenting token lacks, as the gateway's `scope` gave it; `null` when it gave
     * none. Only a short scope-shaped value is kept.
     * @lastreviewed null
     */
    readonly scope: string | null;
    constructor(message: string, scope: string | null = null) {
      super(message, 403, "scope-escalation");
      this.name = "GatewayScopeEscalationError";
      this.scope = scope;
    }
  }

  /**
   * `403 scope-escalation` on rotating one of the caller's tokens or turning its `refreshable` flag on:
   * the token making the request does not hold every scope of the token being changed ({@link scope} is
   * the first it lacks). Turning the flag off is never refused this way. Nothing was changed.
   * @lastreviewed null
   */
  export class GatewayTokenScopeNotCoveredError extends GatewayScopeEscalationError {
    constructor(message: string, scope: string | null) {
      super(message, scope);
      this.name = "GatewayTokenScopeNotCoveredError";
    }
  }

  /**
   * `409 alias-taken`: another of this user's tokens already has the alias.
   * @lastreviewed null
   */
  export class GatewayAliasTakenError extends GatewayError {
    constructor(message: string) {
      super(message, 409, "alias-taken");
      this.name = "GatewayAliasTakenError";
    }
  }

  /**
   * An argument to a gateway operation was refused before anything was sent (code
   * `invalid-argument`): an empty alias or scope list, an expiry that is not a date, or a value
   * shaped like a token secret where an id or alias belongs, or a relative path with no absolute
   * `cwd` to resolve it against (core never reads `process.cwd()`). The value is never quoted.
   * @lastreviewed null
   */
  export class GatewayInvalidArgumentError extends GatewayError {
    constructor(message: string) {
      super(message, null, "invalid-argument");
      this.name = "GatewayInvalidArgumentError";
    }
  }

  /**
   * An id-or-alias matched more than one of the caller's tokens (one by id, another by alias), so
   * nothing was revoked or rotated (code `ambiguous`).
   * @lastreviewed null
   */
  export class GatewayTokenAmbiguousError extends GatewayError {
    /**
     * The ids of the tokens it matched.
     * @lastreviewed null
     */
    readonly ids: readonly string[];
    constructor(message: string, ids: readonly string[]) {
      super(message, null, "ambiguous");
      this.name = "GatewayTokenAmbiguousError";
      this.ids = ids;
    }
  }

  /**
   * The gateway rotated the stored token, so the old one is already revoked, but storing the
   * replacement failed (code `store-failed`). The replacement's secret exists only here: it is
   * carried in {@link replacement} so the consumer can show it and the user is not locked out.
   *
   * `replacement` is non-enumerable, so a generic error logger or `JSON.stringify` does not print
   * the secret; read the property by name. The message never contains it.
   * @lastreviewed null
   */
  export class GatewayTokenStoreError extends GatewayError {
    /**
     * The minted replacement, secret included.
     * @lastreviewed null
     */
    declare readonly replacement: GatewayMintedToken;
    /**
     * Where b6p kept the replacement because it could not store it: a new `0600` file
     * (`~/.b6p/recovered-token-<timestamp>`) holding only the secret. `null` when none could be written (or the
     * thrower has no folder for it). Show this path, not the secret.
     * @lastreviewed null
     */
    recoveryFile: string | null = null;
    constructor(message: string, replacement: GatewayMintedToken) {
      super(message, null, "store-failed");
      this.name = "GatewayTokenStoreError";
      Object.defineProperty(this, "replacement", {
        value: replacement,
        enumerable: false,
        writable: false,
        configurable: false,
      });
    }
  }

  /**
   * The gateway minted or rotated a token (code `off-contract`), but its `2xx` answer about the
   * token was malformed (a field missing or of the wrong type). The answer did carry the secret,
   * which exists nowhere else, so this error carries it in {@link secret} rather than dropping it.
   *
   * For a rotation of the stored token, the old token is already revoked, and the secret was
   * still offered to the store; {@link stored} says whether that worked. `secret` is
   * non-enumerable, so a generic error logger or `JSON.stringify` does not print it; read the
   * property by name. The message never contains it.
   * @lastreviewed null
   */
  export class GatewayOffContractTokenError extends GatewayError {
    /**
     * The minted `b6pt_…` secret.
     * @lastreviewed null
     */
    declare readonly secret: string;
    /**
     * Which operation minted it (`login`: a device sign-in's approved answer).
     * @lastreviewed null
     */
    readonly operation: "create" | "rotate" | "login";
    /**
     * Whether the secret is now the stored token (only ever `true` for a rotation of the stored token).
     * @lastreviewed null
     */
    readonly stored: boolean;
    /**
     * When the secret was not stored: where b6p kept it, a new `0600` file (`~/.b6p/recovered-token-<timestamp>`)
     * holding only the secret. `null` when it was stored, or no file could be written. Show this path, not the
     * secret.
     * @lastreviewed null
     */
    recoveryFile: string | null = null;
    constructor(message: string, operation: "create" | "rotate" | "login", secret: string, stored: boolean) {
      super(message, null, "off-contract");
      this.name = "GatewayOffContractTokenError";
      this.operation = operation;
      this.stored = stored;
      Object.defineProperty(this, "secret", {
        value: secret,
        enumerable: false,
        writable: false,
        configurable: false,
      });
    }
  }

  /**
   * A marketplace pull found a clone it must not update. `reason` is `different-repo` (the
   * folder's `origin` is not this repo's `gitUrl`), `different-ref` (the clone is on another branch
   * or tag than the one asked for, or its branch tracks something other than that ref), `tag-moved`
   * (the tag checked out now points at another commit on the gateway) or `tag-gone` (the gateway
   * no longer has the tag). Nothing was changed.
   * @lastreviewed null
   */
  export class GatewayCloneMismatchError extends GatewayError {
    /**
     * Which of the four it was.
     * @lastreviewed null
     */
    readonly reason: "different-repo" | "different-ref" | "tag-moved" | "tag-gone";
    /**
     * The local folder.
     * @lastreviewed null
     */
    readonly dir: string;
    /**
     * The marketplace repo the pull was for.
     * @lastreviewed null
     */
    readonly repo: string;
    constructor(
      message: string,
      reason: "different-repo" | "different-ref" | "tag-moved" | "tag-gone",
      dir: string,
      repo: string
    ) {
      super(message, null, reason);
      this.name = "GatewayCloneMismatchError";
      this.reason = reason;
      this.dir = dir;
      this.repo = repo;
    }
  }

  /**
   * A knowledge base could not be settled on. `reason` is `bad-ref` (the address is not `<name>` or
   * `<U…>/<name>`), `not-found` (no knowledge base the caller may read has that address; the
   * gateway does not say whether it exists), `ambiguous` (the listing holds more than one match;
   * `candidates` are their refs), `unsafe-name` (the listed name cannot be a folder name),
   * `not-a-kb` (a clone's remote is not a knowledge base the caller can see) or `wrong-branch` (a pull or push
   * from a clone that is not on the knowledge base's live branch, does not track it, or is on a detached head).
   * @lastreviewed null
   */
  export class GatewayKnowledgeBaseError extends GatewayError {
    /**
     * Which of the situations it was.
     * @lastreviewed null
     */
    readonly reason: "bad-ref" | "not-found" | "ambiguous" | "unsafe-name" | "not-a-kb" | "wrong-branch";
    /**
     * The address that was asked for, or `null` when none applies (`not-a-kb`).
     * @lastreviewed null
     */
    readonly ref: string | null;
    /**
     * The `ref`s of the listed matches when `reason` is `ambiguous`, otherwise empty.
     * @lastreviewed null
     */
    readonly candidates: string[];
    /**
     * For `wrong-branch`: the clone's current branch, `null` on a detached head. Otherwise `null`.
     * @lastreviewed null
     */
    readonly branch: string | null;
    /**
     * For `wrong-branch`: the knowledge base's live branch. Otherwise `null`.
     * @lastreviewed null
     */
    readonly liveBranch: string | null;
    /**
     * For `wrong-branch`: what the clone's branch tracks, as `origin/<branch>`, or `null` when it
     * tracks nothing. Otherwise `null`.
     * @lastreviewed null
     */
    readonly upstream: string | null;
    constructor(
      message: string,
      reason: "bad-ref" | "not-found" | "ambiguous" | "unsafe-name" | "not-a-kb" | "wrong-branch",
      ref: string | null,
      candidates: string[] = [],
      branches: { branch: string | null; liveBranch: string; upstream: string | null } | null = null
    ) {
      super(message, null, reason);
      this.name = "GatewayKnowledgeBaseError";
      this.reason = reason;
      this.ref = ref;
      this.candidates = candidates;
      this.branch = branches?.branch ?? null;
      this.liveBranch = branches?.liveBranch ?? null;
      this.upstream = branches?.upstream ?? null;
    }
  }

  /**
   * The caller may read a knowledge base but not push to it (`canPush` was `false` in a fresh
   * listing). Thrown before anything is sent.
   * @lastreviewed null
   */
  export class GatewayKnowledgeBasePushNotPermittedError extends GatewayNotPermittedError {
    /**
     * The knowledge base's `ref` (e.g. `global/onboarding`).
     * @lastreviewed null
     */
    readonly ref: string;
    constructor(message: string, ref: string) {
      super(message, "not-permitted");
      this.name = "GatewayKnowledgeBasePushNotPermittedError";
      this.ref = ref;
    }
  }

  /**
   * A knowledge-base page could not be read (`core.gateway.kb.readPage`). `reason` says why:
   * - `bad-page`: the page address is not one this reads (an absolute path, `..`, a backslash, a
   *   control character, or an access token); nothing was sent;
   * - `not-found`: the gateway answered 404, or the clone has no such page. Final: a 404 is never
   *   followed by a clone read, because the gateway answers 404 for a page this user may not see too;
   * - `no-clone`: the gateway did not answer (see `gatewayReason`) and no clone was given;
   * - `no-fallback`: the gateway did not answer and the caller asked for no clone read;
   * - `not-a-clone`: the folder given is not a git clone (or its `.git` is a link or a file);
   * - `clone-mismatch`: the folder is a clone of another repository;
   * - `clone-refused`: the page in the clone is a symbolic link or a submodule, which is never read.
   * The message never quotes an access token.
   * @lastreviewed null
   */
  export class GatewayKbPageError extends GatewayError {
    /**
     * Which of the situations above it was.
     * @lastreviewed null
     */
    readonly reason:
      "bad-page" | "not-found" | "no-clone" | "no-fallback" | "not-a-clone" | "clone-mismatch" | "clone-refused";
    /**
     * Why the gateway did not answer with the page, when it did not (`no-token`, `refused`, `unavailable`,
     * `unexpected` or `no-route`); `null` when the gateway was not the problem.
     * @lastreviewed null
     */
    readonly gatewayReason: "no-token" | "refused" | "unavailable" | "unexpected" | "no-route" | null;
    /**
     * For `not-found`: where the answer came from (`gateway` or `clone`). Otherwise `null`.
     * @lastreviewed null
     */
    readonly source: "gateway" | "clone" | null;
    constructor(
      message: string,
      reason: GatewayKbPageError["reason"],
      gatewayReason: GatewayKbPageError["gatewayReason"] = null,
      source: GatewayKbPageError["source"] = null,
      status: number | null = null
    ) {
      super(message, status, reason);
      this.name = "GatewayKbPageError";
      this.reason = reason;
      this.gatewayReason = gatewayReason;
      this.source = source;
    }
  }

  /**
   * The caller's signal stopped a gateway operation (code `aborted`): before a queued request was sent, or while it
   * was under way (its answer, if any, was not read).
   * @lastreviewed null
   */
  export class GatewayAbortedError extends GatewayError {
    constructor(message: string) {
      super(message, null, "aborted");
      this.name = "GatewayAbortedError";
    }
  }

  /**
   * A device sign-in (`core.gateway.signIn.login`, `b6p auth login`) ended without a token. `reason` says why:
   * - `unavailable`: the gateway does not offer device sign-in (its switch is off, or it predates it: the start
   *   route answered 404, or the sign-in options say so); nothing was started;
   * - `denied`: the person chose Deny in the browser;
   * - `expired`: the code expired (10 minutes) before it was allowed, or the gateway no longer knows it;
   * - `rate-limited`: too many sign-ins were started from this network (`retryAfterSeconds` says how long to wait);
   * - `aborted`: the caller's signal stopped it (Ctrl-C); the code simply expires at the gateway. When the approval
   *   had already arrived, its token is stored anyway (`signedIn: true`) and the token it replaced is NOT revoked:
   *   the message says so, naming both.
   * The message never holds the device code, the user code or a token.
   * @lastreviewed null
   */
  export class GatewayDeviceLoginError extends GatewayError {
    /**
     * Which of the situations above it was.
     * @lastreviewed null
     */
    readonly reason: "unavailable" | "denied" | "expired" | "rate-limited" | "aborted";
    /**
     * For `rate-limited`: the gateway's `Retry-After`, in seconds, when it sent one. Otherwise `null`.
     * @lastreviewed null
     */
    readonly retryAfterSeconds: number | null;
    /**
     * `true` only for an `aborted` sign-in whose approval arrived first: its token is stored, and b6p is signed in.
     * @lastreviewed null
     */
    readonly signedIn: boolean;
    constructor(
      message: string,
      reason: GatewayDeviceLoginError["reason"],
      status: number | null,
      retryAfterSeconds: number | null = null,
      signedIn = false
    ) {
      super(message, status, reason);
      this.name = "GatewayDeviceLoginError";
      this.reason = reason;
      this.retryAfterSeconds = retryAfterSeconds;
      this.signedIn = signedIn;
    }
  }

  // Git credential helper errors

  /**
   * Setting b6p up as git's credential helper, taking it out, or reading its status failed: git
   * could not be run or is too old, `git config` refused, or a config file could not be locked,
   * parsed or written. The message never contains the token, which never reaches git's arguments
   * or a config file.
   * @lastreviewed null
   */
  export class GitCredentialSetupError extends Error {
    /**
     * git's exit code, or `null` when git could not be run or the request was refused before it.
     * @lastreviewed null
     */
    readonly exitCode: number | null;
    constructor(message: string, exitCode: number | null) {
      super(message);
      this.name = "GitCredentialSetupError";
      this.exitCode = exitCode;
    }
  }

  // Component Errors

  /**
   * Base class for custom-component operation failures (create, list, update, build, status, publish).
   * @lastreviewed null
   */
  export class ComponentError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "ComponentError";
    }
  }

  /**
   * Error thrown when a string is not a component git repo URL
   * (`https://<host>/git/component/<name>.git`).
   * @lastreviewed null
   */
  export class ComponentUrlError extends ComponentError {
    constructor(message: string) {
      super(message);
      this.name = "ComponentUrlError";
    }
  }

  /**
   * Error thrown when a repo name resolves to no row of the tenant's
   * custom-component catalog. Carries the names that do exist so the consumer
   * can show them.
   * @lastreviewed null
   */
  export class ComponentNotFoundError extends ComponentError {
    constructor(
      public readonly repoName: string,
      public readonly knownNames: string[]
    ) {
      super(
        `No custom component named "${repoName}" in this tenant's catalog` +
          (knownNames.length ? ` (it has: ${knownNames.join(", ")})` : " (its catalog is empty)")
      );
      this.name = "ComponentNotFoundError";
    }
  }

  /**
   * Error thrown when a waited-on build reaches the wait budget without
   * reporting a terminal state. Only the wait ends: the build is not cancelled.
   * `buildId` and `lastState` are those of the build last watched.
   * @lastreviewed null
   */
  export class ComponentBuildTimeoutError extends ComponentError {
    constructor(
      public readonly repoName: string,
      public readonly sha: string,
      public readonly buildId: string,
      public readonly lastState: BuildState,
      public readonly timeoutMs: number
    ) {
      const waited = timeoutMs < 1_000 ? `${timeoutMs}ms` : `${Math.round(timeoutMs / 1_000)}s`;
      super(
        `Build ${buildId} of ${repoName}@${sha} still ${lastState} after ${waited} — ` +
          `only this wait ended; the build was not cancelled`
      );
      this.name = "ComponentBuildTimeoutError";
    }
  }

  /**
   * Error thrown when a component GraphQL operation does not produce a result.
   *
   * With `fromPlatform` true the platform refused: `messages` carries its own GraphQL error messages verbatim (a
   * publish refusal says exactly what gate failed) and `codes` their `extensions.code` values (`FORBIDDEN`, for
   * one), without repeats. With `fromPlatform` false the answer was malformed (a non-JSON body, a non-object
   * envelope, `data: null`, a missing root field) and the message is this client's own diagnosis, which a consumer
   * must not present as the platform's: the outcome of a build or a publish is then unknown. A create or an update
   * whose outcome is unknown is {@link ComponentOutcomeUnknownError} instead.
   *
   * `nothingWritten` is set for a create or an update only, when the platform rolled it back or every error is a
   * refusal it makes before it commits (a code such as `FORBIDDEN` or `PRECONDITION`, about the operation and not
   * about one field of its result). It is false for every other operation and says nothing there: a publish can be
   * refused after it has moved the published branch.
   * @lastreviewed null
   */
  export class ComponentOperationError extends ComponentError {
    /** Whether the platform sent the messages; false for this client's own diagnosis. @lastreviewed null */
    readonly fromPlatform: boolean;
    /** The platform's error codes, without repeats; empty when it sent none. @lastreviewed null */
    readonly codes: readonly string[];
    /** Whether a create or an update is certain to have written nothing. @lastreviewed null */
    readonly nothingWritten: boolean;
    constructor(
      public readonly messages: string[],
      detail: { fromPlatform?: boolean; codes?: readonly string[]; nothingWritten?: boolean } = {}
    ) {
      super(messages.join("\n"));
      this.name = "ComponentOperationError";
      this.fromPlatform = detail.fromPlatform === true;
      this.codes = detail.codes ?? [];
      this.nothingWritten = detail.nothingWritten === true;
    }
  }

  /**
   * Error thrown when the platform refuses a create because another component already has the repo name, or one that
   * differs only in `.`, `-` and `_`. Nothing was created. `messages` are the platform's own.
   * @lastreviewed null
   */
  export class ComponentNameTakenError extends ComponentOperationError {
    constructor(
      public readonly repoName: string,
      messages: string[],
      codes: readonly string[] = []
    ) {
      super(messages, { fromPlatform: true, codes, nothingWritten: true });
      this.name = "ComponentNameTakenError";
      this.message = `The name "${repoName}" is taken: ${messages.join("\n")}`;
    }
  }

  /**
   * Error thrown when a create or an update was sent and its answer does not tell whether it took effect: the answer
   * never arrived, was not the platform's, was malformed, or was an error of the platform's that is no plain refusal.
   * The request is not sent again; `cause` is what went wrong.
   * @lastreviewed null
   */
  export class ComponentOutcomeUnknownError extends ComponentError {
    constructor(
      public readonly operation: "create" | "update",
      public readonly repoName: string,
      reason: string,
      cause: unknown
    ) {
      super(`It is not known whether the ${operation} of "${repoName}" took effect: ${reason}`);
      this.name = "ComponentOutcomeUnknownError";
      this.cause = cause;
    }
  }

  /**
   * Error thrown when a component operation's answer is a non-OK HTTP status with no GraphQL errors in it: a proxy
   * or gateway page, not the platform's answer. The outcome of the operation is unknown.
   * @lastreviewed null
   */
  export class ComponentHttpError extends ComponentError {
    constructor(
      public readonly status: number,
      bodyStart: string
    ) {
      super(`The platform answered HTTP ${status} with no GraphQL answer` + (bodyStart ? `: ${bodyStart}` : ""));
      this.name = "ComponentHttpError";
    }
  }

  // GitSite Errors

  /**
   * Base class for GitSite deploy operation failures (deploy, status).
   * @lastreviewed null
   */
  export class GitSiteError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "GitSiteError";
    }
  }

  /**
   * Error thrown when a string is not a general git repo URL (`https://<host>/git/general/<name>.git`) or an origin
   * is not an https origin.
   * @lastreviewed null
   */
  export class GitSiteUrlError extends GitSiteError {
    constructor(message: string) {
      super(message);
      this.name = "GitSiteUrlError";
    }
  }

  /**
   * Error thrown when a GitSite GraphQL operation does not produce a result.
   *
   * With `fromPlatform` true the platform refused: `messages` carries its own GraphQL error messages verbatim and
   * `codes` their `extensions.code` values without repeats (`NOT_FOUND`, `PRECONDITION` or `FORBIDDEN` for a
   * refusal of a deploy or status read; none of them names an id). With `fromPlatform` false the answer was
   * malformed and the message is this client's own diagnosis: the outcome of the operation is then unknown, and a
   * consumer must not present the message as the platform's.
   * @lastreviewed null
   */
  export class GitSiteOperationError extends GitSiteError {
    /** Whether the platform sent the messages; false for this client's own diagnosis. @lastreviewed null */
    readonly fromPlatform: boolean;
    /** The platform's error codes, without repeats; empty when it sent none. @lastreviewed null */
    readonly codes: readonly string[];
    constructor(
      public readonly messages: string[],
      detail: { fromPlatform?: boolean; codes?: readonly string[] } = {}
    ) {
      super(messages.join("\n"));
      this.name = "GitSiteOperationError";
      this.fromPlatform = detail.fromPlatform === true;
      this.codes = detail.codes ?? [];
    }
  }

  /**
   * Error thrown when a GitSite operation's answer is a non-OK HTTP status with no GraphQL errors in it: a proxy or
   * gateway page, not the platform's answer. The outcome of the operation is unknown.
   * @lastreviewed null
   */
  export class GitSiteHttpError extends GitSiteError {
    constructor(
      public readonly status: number,
      bodyStart: string
    ) {
      super(`The platform answered HTTP ${status} with no GraphQL answer` + (bodyStart ? `: ${bodyStart}` : ""));
      this.name = "GitSiteHttpError";
    }
  }

  // Tenant secrets Errors

  /**
   * What a {@link SecretsError} carries besides its message, for the consumer to build its own wording from.
   * @lastreviewed null
   */
  export interface SecretsErrorDetail {
    /** The HTTP status the tenant answered; `null` when nothing was answered (or the refusal is this client's). @lastreviewed null */
    status?: number | null;
    /** The contract's error code; `null` when the answer carried none this client knows. @lastreviewed null */
    code?: SecretsErrorCode | null;
    /** The project asked about, redacted of token shapes; `null` when none. @lastreviewed null */
    project?: string | null;
    /** The secret asked about, redacted of token shapes; `null` when none. @lastreviewed null */
    secretName?: string | null;
  }

  /**
   * Base class for failures of the tenant secrets surface (`core.secrets`). No message or field ever holds a secret
   * value or the stored token; a project or secret name is redacted of token shapes before it is put in either.
   * @lastreviewed null
   */
  export class SecretsError extends Error {
    /** The HTTP status, or `null`. @lastreviewed null */
    readonly status: number | null;
    /** The contract's error code, or `null`. @lastreviewed null */
    readonly code: SecretsErrorCode | null;
    /** The project asked about, or `null`. @lastreviewed null */
    readonly project: string | null;
    /** The secret asked about, or `null`. @lastreviewed null */
    readonly secretName: string | null;
    constructor(message: string, detail: SecretsErrorDetail = {}) {
      super(message);
      this.name = "SecretsError";
      this.status = detail.status ?? null;
      this.code = detail.code ?? null;
      this.project = detail.project ?? null;
      this.secretName = detail.secretName ?? null;
    }
  }

  /**
   * The tenant has not switched tenant secrets on (`NOT_ENABLED`).
   * @lastreviewed null
   */
  export class SecretsNotEnabledError extends SecretsError {
    constructor(message: string, detail: SecretsErrorDetail = {}) {
      super(message, detail);
      this.name = "SecretsNotEnabledError";
    }
  }

  /**
   * The project, secret or grant does not exist, or the caller may not see it (`NOT_FOUND`).
   * @lastreviewed null
   */
  export class SecretsNotFoundError extends SecretsError {
    constructor(message: string, detail: SecretsErrorDetail = {}) {
      super(message, detail);
      this.name = "SecretsNotFoundError";
    }
  }

  /**
   * The secret exists but holds no value here, as after an org copy, which carries structure only (`NOT_SET`).
   * @lastreviewed null
   */
  export class SecretsNotSetError extends SecretsError {
    constructor(message: string, detail: SecretsErrorDetail = {}) {
      super(message, detail);
      this.name = "SecretsNotSetError";
    }
  }

  /**
   * The caller's grants do not allow the operation (`FORBIDDEN`).
   * @lastreviewed null
   */
  export class SecretsForbiddenError extends SecretsError {
    constructor(message: string, detail: SecretsErrorDetail = {}) {
      super(message, detail);
      this.name = "SecretsForbiddenError";
    }
  }

  /**
   * The stored token lacks the scope the operation needs (`SCOPE_MISSING`): `secrets:read` to read,
   * `secrets:write` for anything else, even for a token that holds `mcp`.
   * @lastreviewed null
   */
  export class SecretsScopeMissingError extends SecretsError {
    constructor(
      message: string,
      /** The scope the operation needs. @lastreviewed null */
      public readonly scope: string,
      detail: SecretsErrorDetail = {}
    ) {
      super(message, detail);
      this.name = "SecretsScopeMissingError";
    }
  }

  /**
   * The tenant key a value was encrypted with is missing, retired past use or revoked (`KEY_MISSING`).
   * @lastreviewed null
   */
  export class SecretsKeyMissingError extends SecretsError {
    constructor(message: string, detail: SecretsErrorDetail = {}) {
      super(message, detail);
      this.name = "SecretsKeyMissingError";
    }
  }

  /**
   * The tenant refused the request as malformed (`INVALID`).
   * @lastreviewed null
   */
  export class SecretsInvalidError extends SecretsError {
    constructor(message: string, detail: SecretsErrorDetail = {}) {
      super(message, detail);
      this.name = "SecretsInvalidError";
    }
  }

  /**
   * The change conflicts with what is there, such as removing a project that still holds secrets (`CONFLICT`).
   * @lastreviewed null
   */
  export class SecretsConflictError extends SecretsError {
    constructor(message: string, detail: SecretsErrorDetail = {}) {
      super(message, detail);
      this.name = "SecretsConflictError";
    }
  }

  /**
   * The value is over the tenant's size limit (`TOO_LARGE`).
   * @lastreviewed null
   */
  export class SecretsTooLargeError extends SecretsError {
    constructor(message: string, detail: SecretsErrorDetail = {}) {
      super(message, detail);
      this.name = "SecretsTooLargeError";
    }
  }

  /**
   * No secrets-only token is stored (`secrets-token-missing`; nothing was sent), or the tenant did not accept it
   * (`token-invalid`, a 401). The platform token is never used in its place.
   * @lastreviewed null
   */
  export class SecretsAuthError extends SecretsError {
    constructor(
      message: string,
      /** Why. @lastreviewed null */
      public readonly reason: "secrets-token-missing" | "token-invalid",
      detail: SecretsErrorDetail = {}
    ) {
      super(message, detail);
      this.name = "SecretsAuthError";
    }
  }

  /**
   * An argument was refused before anything was sent: a project or secret name outside the contract's form, a
   * malformed reference, a value that is not UTF-8. The refused text is never quoted: it may be a pasted secret.
   * @lastreviewed null
   */
  export class SecretsArgumentError extends SecretsError {
    constructor(message: string, detail: SecretsErrorDetail = {}) {
      super(message, detail);
      this.name = "SecretsArgumentError";
    }
  }

  /**
   * The tenant origin is not one the token may be sent to (not https, plain http off loopback, credentials in the
   * URL, not a URL). Nothing was sent.
   * @lastreviewed null
   */
  export class SecretsConfigError extends SecretsError {
    constructor(message: string) {
      super(message);
      this.name = "SecretsConfigError";
    }
  }

  /**
   * The tenant could not be reached, did not answer in time, or answered a server error without a contract code.
   * The outcome of a change is then unknown.
   * @lastreviewed null
   */
  export class SecretsUnavailableError extends SecretsError {
    constructor(message: string, detail: SecretsErrorDetail = {}) {
      super(message, detail);
      this.name = "SecretsUnavailableError";
    }
  }

  /**
   * The tenant's answer is off the contract: a redirect (`redirect-refused`, never followed), a body that is not
   * the expected JSON (`off-contract`), or a refusal without a code this client knows (`unknown-refusal`, which a
   * server that predates tenant secrets answers too).
   * @lastreviewed null
   */
  export class SecretsUnexpectedResponseError extends SecretsError {
    constructor(
      message: string,
      /** Which way it is off the contract. @lastreviewed null */
      public readonly reason: "redirect-refused" | "off-contract" | "unknown-refusal",
      detail: SecretsErrorDetail = {}
    ) {
      super(message, detail);
      this.name = "SecretsUnexpectedResponseError";
    }
  }
}
