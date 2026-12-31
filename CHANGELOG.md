# Changelog

All notable changes to `@bluestep-systems/b6p-core` are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `core.component` creates, lists and updates custom components (ClickUp 1k5g91bvqmz). `create({ origin, repoName,
  displayName, summary, description, useCases })` makes the component and its git repo and returns its catalog row
  (`ComponentRecord`, with the id and the clone URL); `list({ origin, name? })` reads the catalog; `update({ repoUrl,
  … })` changes the catalog fields a publish does not copy, and is refused when someone else wrote the row in between.
  A create and an update are sent once. New errors: `Err.ComponentNameTakenError` (no other name is tried) and
  `Err.ComponentOutcomeUnknownError` (the answer does not tell whether the write took effect);
  `ComponentOperationError.nothingWritten` says when a refused create or update is certain to have written nothing. New
  exported types:
  `ComponentRecord`, `ComponentCatalogFields`, `ComponentCreateOptions`, `ComponentUpdateOptions`.
- **A script is found by its git clone, in any folder layout** (bluestep-ai#67, b6p-cli#52): `pushCurrent`,
  `pullCurrent`, `audit`, `auditPull` and `getSetupUrl` read which script and site a path belongs to from the `origin`
  of the clone it is in. The `U######/<script>` folders with stored metadata work as before and are no longer needed: a
  script's folder can be moved or renamed, and a clone of the draft made with git alone works where it is (nothing is
  written beside it). An origin is used only when it is a script's repo over https. When the clone is of another script
  than its folder is for (another id, or another org), `Err.ScriptMismatchError` stops the command; when the clone's site
  does not answer, `Err.ScriptSiteUnreachableError` does, and no other address is tried. A clone above a
  `U######/<script>` folder, at the root of a drive or of another user of the computer is not used.
- **`pullCurrent` never replaces files in a folder that nothing says is the script's** (no clone of it, no stored
  metadata): the script goes into its own folder in the workspace.
- **`pull` and `push` take a script's git clone URL or its id** (b6p-cli#52), besides its `files/` URL. An id needs the
  new `host` option, or for a push the clone in `rootPath`; without either, `Err.ScriptSiteMissingError`.
- `ScriptService.workspaceOf`, `parseScriptRepoUrl` and `executePush`'s `draftPath` option.

### Changed

- A path in no script's folder is `Err.ScriptFolderNotFoundError`, which says what is expected, from `pushCurrent`,
  `pullCurrent` and `audit`. They asked for a URL first, and a push then failed on the same path anyway. A folder whose
  script is not known still gets the question, and the answer now works.
- `push` works with a `rootPath` that is not under `U######/<script>`.
- A pull into a folder that holds a clone of another script stops before anything is changed.
- A git clone made by hand whose files have converted line endings (by git's `core.autocrlf`, on by default in Git for
  Windows, or by an editor) is refused with `GitLineEndingsError`: a push would store the converted files.

### Fixed

- **A script the account may not see is reported as that** (b6p-cli#30): when the platform gives no parent or no name
  for a script, `ScriptUrlParser` throws the new `Err.ScriptNotVisibleError` (a `ScriptUrlParserError`) instead of
  "Script displayName is null or empty".
- **A script name Windows refuses as a folder name can be pulled** (b6p-cli#31): the new `localFolderName` turns
  `< > : " / \ | ? *`, control characters, trailing dots and spaces into `_` and puts `_` after a reserved device name
  (`CON`, `NUL`, …), on every system. `ScriptUrlParser.getScriptName()` returns that name, the new `getPlatformName()`
  the one the platform shows, and the stored metadata has the folder's name. A script already in a folder of another
  name keeps it, so nothing pulled before moves, and a script renamed on the platform no longer gets a second folder.
- **A pull that is given a URL uses the site in it** (b6p-cli#48): reading `declarations/` no longer asks BlueHQ for a
  site address, and the pull keeps the site for later (`OrgCache.rememberHost`): the site of the last pull is the one
  used, and it does not expire while it is in use. When a lookup is needed and fails,
  `Err.BlueHqHelperEndpointError` carries BlueHQ's own message, not only the status.
- **A site with no git service is found before the switch to git is offered** (b6p-cli#49): a pull or push of a script
  still on WebDAV first asks the site's `/git` address, without credentials. A 404 (no git forge configured there) throws
  the new `GitServiceMissingError` with nothing asked, switched or changed.

## [1.16.0] - 2026-12-18

### Added

- Tenant secrets (ClickUp 1k5g91bw19a): `core.secrets` (`SecretsService`) over a tenant's `/api/v1/secrets`: projects
  (`listProjects`, `createProject`, `removeProject`), secrets (`list`, `names`, `set`, `getValue`, `remove`), grants
  (`listGrants`, `setGrant`, `removeGrant`) and `resolve` (a list of `NAME` / `PROJECT/NAME` references to values, a
  bare name meaning the `default` project). Secrets use their own stored token, holding only the new
  `secrets:read` / `secrets:write` scopes, apart from the platform token (`setToken`, `tokenStatus`, `forgetToken`;
  `clearAll` forgets it): it is sent as the bearer on every secrets request, never the session cookie, only to the
  tenant origin named and never through a redirect; the platform token is never sent there, and the gateway,
  `mcpHeaders` and git's credential helper never send the secrets token. With none stored, secrets calls fail
  `SecretsAuthError` `secrets-token-missing`. Values are never cached, logged or quoted, and a server's error text is
  scrubbed of the value just sent. Changing a secret's `valueReadable` or `allowedHosts` takes `admin` on its
  project (the tenant answers `FORBIDDEN` to `write` alone, which sets and clears values only). Principal ids `.`, `..` or holding `/` or `\` are refused. New errors under
  `Err.SecretsError`; `parseSecretRef`, `parseTenantOrigin`, `isSecretName`, `secretsErrorFor`, `redactSent`,
  `SecretsScopes`, `DEFAULT_SECRET_PROJECT`, `PersistedSecretsTokenStore`, `SECRETS_TOKEN_KEY`, the
  `SecretsTokenStore` / `SecretsTokenStatus` types and the `Secret*` types; `FakeSecretsTenant` for specs. Needs a web
  release that serves `/api/v1/secrets`.
- `Gateway.Scopes.SECRETS_READ` and `SECRETS_WRITE`, also in `Gateway.Scopes.KNOWN`, so a device sign-in whose
  approval includes them is on contract.

## [1.15.0] - 2026-12-17

### Added

- **git's credential helper answers BlueStep sites the gateway vouches for** (ClickUp 1k5g91bw241), so a GitSite's
  repository on a site no script pull has reached no longer asks for a password. `core.gateway.siteHosts`
  (`GatewaySiteHosts`) asks `GET /api/v1/git-credential/hosts/{host}` (scope `mcp`) whether a host is a site the
  token's account can sign in to (`GatewaySiteHost`: `host`, `via` `fleet`, `reseller` or `vouched`; `null` on a
  `404`; `GatewayUnexpectedResponseError` for a `200` off contract). `GitCredentialContext.siteHosts` (optional;
  `B6PCore` wires it) brings a `*.bluestep.net` row into `allowedHosts()` and `setupStatus()` (source
  `site-domain`, only when the gateway is under `bluestep.net`), and `setupGit()` writes its reset-then-b6p pair, so
  git asks b6p about every BlueStep site; hosts the pair covers get no pair of their own. Because that reset would cut
  off a helper that answers the sites b6p does not (every site while the gateway cannot say), setup writes the row
  only when no other helper in the system or global config answers BlueStep sites (an `includeIf` counts; b6p's own
  older command does not; checked again under git's lock on the file written), or when the caller passes
  `replaceSiteHelpers: true` (`GitCredentialSetupOptions`); otherwise it leaves the row, and the vouched sites under
  it, alone and lists them in `GitCredentialSetupResult.heldBack` (`GitCredentialHeldBack`: the row and the helpers
  git asks there now), for the consumer to ask about. `get` answers such a host
  (one label, no port) only after the gateway vouches, then records it (`GitCredentialHosts.record(url, "gateway")`,
  source `gateway-vouched`, with `vouchedFor`, a SHA-256 fingerprint of the gateway origin and the token, so the
  vouch holds only for that token on that gateway); a no or an unreachable gateway is an empty answer and records
  nothing. The token is read once: the gateway is asked about (`GatewaySiteHostCheck.check(host, token)`, presented
  through `sequenceAs`) exactly the token git is handed. For status, an entry naming one site under the row is
  `maybe` for it (`credentialContextMatch`), so a helper set for one site after b6p's pair leaves the row not
  configured, and setup puts b6p's pair back after it only with `replaceSiteHelpers`.
  `GitCredentialHosts.recorded()` lists hosts with their proof (`GitCredentialHostProof`); a record from before keeps
  reading as a script pull, which a vouch never downgrades. `GitCredential.SITE_DOMAIN`,
  `Gateway.Paths.GIT_CREDENTIAL_HOSTS`, and `FakeGateway.siteHosts` for specs.
  **The route is this package's proposal and web-global does not serve it yet**: until it does, every check answers
  `404` and such a site still asks for a password.

### Changed

- **Breaking (type):** `GatewayRollout.pusher` is now `GatewayRolloutPusher` (ClickUp 1k5g91bw26z), a union on `kind`:
  `{ kind: "global-user", classid, seqnum }` or `{ kind: "crash-recovery" }`, a rollout the gateway recorded itself after
  a restart, which has no person to name. A rollout read used to fail with "no usable pusher" on such a rollout. It is
  read from `pusherKind` and `pusher` (web-global 26.12.17.00): `global-user` with a usable actor, or `crash-recovery`
  with a null `pusher`; no `pusherKind` (an older gateway) with a usable actor reads as `global-user`; anything else
  is `GatewayUnexpectedResponseError`. `GatewayRolloutActor` stays for `retriedBy`, a person always. `FakeGateway` serves a rollout fixture's
  `pusher` as the gateway's `pusherKind` plus `pusher`.

- `GitCredentialHostSource` gains `site-domain` and `gateway-vouched`; a consumer switching over it exhaustively
  needs the two cases. A `B6PCore`'s `setupGit()` now also writes the `*.bluestep.net` pair when no other helper
  answers BlueStep sites (or when asked to replace them), and `removeGit()` takes it out with b6p's other entries.
  `GitCredentialSetupResult` gains `heldBack`.

### Fixed

- **A stored session the server no longer knows is signed in again, instead of failing every script command** (ClickUp 1k5g91bw5v5) with
  `Expected exactly 1 parent for scriptRoot …, got 0 … "You are not signed in. Sign in and try again."`. When a site
  loses a session (a pod restart, a token-bound session it signed out), it answers the stored cookie with a new,
  anonymous session; `SessionManager` stored that cookie and kept it fresh on every use, and `/gql` answers an
  anonymous request with HTTP 200 and `extensions.code` `UNAUTHENTICATED`, which nothing read. So `script push`,
  `pull` and `audit` on that site failed until `b6p sessions clear`, or 30 minutes without a b6p command there.
  `SessionManager.csrfFetch` now reads a `/gql` answer for that code, drops the session and sends the request once
  more over a fresh sign-in with the stored token. If that answer is anonymous too, it is returned unchanged, so the
  caller reports the server's own message. Every `/gql` caller gets this (`core.schema`, `core.component`,
  `core.gitSite` and a consumer's own `csrfFetch`), a request sent with `retries` 0 included, but only when nothing in it
  ran: every error is `UNAUTHENTICATED` (web refuses an anonymous caller per field, before running it) and no top-level
  field answered (`data` null, or every field in it null); an answer where a field ran is returned as it is. A body
  read once (a stream, an async iterable) is never sent again. An answer that carries `extensions.sessionRefusal` (a signed-in session the
  server's access gate refused: a locked organization, an address filter, a credential to renew) is returned as it
  is, with no new sign-in, so the caller still reports the server's reason. Other paths and other GraphQL errors are
  untouched, and `csrfFetch`'s signature is unchanged.

## [1.14.0] - 2026-12-16

### Changed

- **Breaking:** the knowledge-base access kind `fleet-supers` is now `true-supers` (ClickUp 1k5g91bvqp2, the
  true-super rename). `GatewayKnowledgeBaseAccess`, `GatewayKnowledgeBaseAccessInput` and
  `GatewayKnowledgeBaseAccessKind` name `{ kind: "true-supers" }` in its place. An answer of `{"kind":"fleet-supers"}`
  (what every gateway sends today) or `{"kind":"true-supers"}` reads as `true-supers`; anything else is still
  `unknown`. Setting it sends `{"kind":"true-supers"}`, which a gateway reads from web-global 26.12.15.03
  (web-shared 6.51.0); an older one refuses it (`GatewayAccessRefusedError`). `{ kind: "fleet-supers" }` is no
  longer accepted to set (`GatewayInvalidArgumentError`, nothing sent). `FakeGateway` accepts either spelling on a
  create or change, and answers `fleet-supers` unless `answersFleetSupers` is set to `false`.
- **Breaking (testing):** `FakeGateway.fleetSuper` is now `FakeGateway.trueSuper`. "Fleet super" is "true-super" in
  every message and doc comment, including the purge refusal's hint.

## [1.13.0] - 2026-12-14

### Added

- GitSite deploys (ClickUp 1k5g91bvg53): `core.gitSite` (`GitSiteService`) queues a deploy of one GitSite (`deploy(origin, siteId)`) or of
  every GitSite fed by a BlueStep Git repository (`deployFromRepo(origin, repoName)`), reads a site's deploy status
  (`status`), and waits for it to end (`waitForDeploy`, `waitForDeploys`; a timeout returns the last status). The mutations
  are sent once, never repeated. `GitSiteService.parseRepoUrl` reads `https://<host>/git/general/<name>.git`. Typed results:
  `GitSiteDeployStatus`, `GitSiteDeployState`, `GitSiteRepoRef`, `GitSiteWaitOptions`; `isGitSiteDeployEnded`. New errors
  `GitSiteError`, `GitSiteUrlError`, `GitSiteOperationError` (`codes`: `NOT_FOUND`, `PRECONDITION`, `FORBIDDEN`) and
  `GitSiteHttpError`. Needs a web release that has `deployGitSite`.

### Changed

- CI's Windows job runs only after the Linux jobs pass, and is skipped on draft PRs (ClickUp 1k5g91bvezv). It still runs
  on pushes to master and when a PR is marked ready for review, so every PR still gets a Windows run before it can merge.

## [1.12.0] - 2026-12-14

### Added

- Marketplace package rollouts (ClickUp 1k5g91bvcce): `core.gateway.marketplace.rollouts(name)`, `rollout(name, id)`,
  `retryRollout(name, id)` and `waitForRollout(name, id, options)` read and re-drive what the gateway does after a push to a
  marketplace repo (it tests the push against every organization that runs the package, moves the repo, and applies it
  to each as the pusher). Typed results: `GatewayRollout` (stage, per-organization status and code, counts, `retriedBy`),
  `GatewayRolloutStage`, `GatewayRolloutConsumerStatus`, `GatewayRolloutCode`; `isRolloutEnded`. New errors
  `GatewayRolloutNotBehindError` (`409 rollout-not-behind`) and `GatewayConsumersUnreadableError`
  (`422 consumers-unreadable`). `FakeGateway` simulates the three routes (`rollouts`, `fleetSuper`).

## [1.11.0] - 2026-12-11

### Added

- Every request core makes to BlueStep carries a `b6p-client` header naming the client and versions that made it
  (`b6p-cli/1.9.0 b6p-core/1.10.0`), for tracing requests in server logs (ClickUp 1k5g91bv41j). Consumers name themselves with the new
  optional `B6PProviders.client` (`B6PClientIdentity`); without it the header names core alone. It covers tenant
  sessions (`SessionManager`), the script git proxy, the org lookups (`OrgCache`, `ScriptUrlParser`'s `OrgWorker`)
  and the gateway; the update check against GitHub does not get it. A `SessionManager` or `OrgCache` built without
  `B6PCore` sends the core-only value (both take an optional header value as their last constructor argument), and
  the org cache keeps its transport: the consumer's `fetchFn` when given, else `HttpClient`. New exports:
  `CORE_VERSION`, `clientHeaderValue`, `withClientHeader`, `B6PClientIdentity`, `ClientFetch`; new
  `SessionManager.plainFetch` for a request outside the session, and `OrgCache` takes an optional `fetchFn`.

### Changed

- One isomorphic-git for both packages: core and `@bluestep-systems/b6p-core-bsjs-git` now pin 1.45.7 (core was on
  1.44.11 and bsjs-git on 1.44.13, so `GatewayGit` and `ScriptRepo` ran different git code). The versions between
  carry upstream security fixes: credentials dropped when a redirect changes origin, no writes through symbolic links
  in checkout, cherry-pick and stash apply, and bounded pack parsing (ClickUp 1k5g91bv41k). bsjs-git 0.3.3 ships the
  same pin, and core depends on it.
- A git clone whose own config turns `core.autocrlf` on is now refused before its working tree is read:
  `core.gateway.git` throws `Err.GatewayWorkingCopyError` with the new reason `autocrlf`, and bsjs-git's `ScriptRepo`
  (`status`, `stagedOnlyChanges`, `commit`, `checkout`, `resetDraft`, `pull`) throws the new `GitAutocrlfError`
  (code `AUTOCRLF`; also `clone` into a folder that already holds a repository, and the new `requireByteExact()`).
  Script push and pull check it before any prompt or file write. The messages never quote the folder. From 1.45.2, isomorphic-git reads CRLF files as LF under that setting, so a local line-ending edit
  would look unchanged and a pull would overwrite it, and a commit would store bytes the file does not hold. bsjs-git
  exports `requireNoAutocrlf` and `autocrlfConverts`.
- bsjs-git type-checks against `@types/node` 24, matching the `node >=24` floor (it was on 22). fast-xml-parser
  5.12.1, prettier 3.10.2.

## [1.10.0] - 2026-12-09

### Added

- `core.component` (`ComponentService`): build and publish a BlueStep One custom component without a browser, over the
  org's `/gql` and the session core already holds (ClickUp 86bcd80mx). `build({ repoUrl, ref?, wait? })` queues a build
  (`buildCustomComponent`) and can wait for its end state; `status({ repoUrl, sha? })` reads a build
  (`customComponentBuild`); `publish({ repoUrl })` publishes the current draft (`publishCustomComponent`), which the
  platform refuses unless that exact commit has a `SUCCEEDED` build. A component is named by its git URL
  (`https://<host>/git/component/<name>.git`); its id is looked up in the `customComponents` catalog. Ids are written
  into each document as string literals, which web 26.12.07.00 (`TopId`) and the servers before it both take.
  While waiting, `build` follows a newer build of the same commit, reads again after a status read that failed in
  transport (up to five in a row) and ends early on its `signal`. `publish` is sent once, never repeated. A refusal
  carries the platform's messages and codes (`ComponentOperationError.fromPlatform`, `.codes`), also when it comes
  with a non-200 status. No error message quotes a URL's user name, password, query or fragment.
  New errors: `Err.ComponentError`, `ComponentUrlError`, `ComponentNotFoundError`, `ComponentBuildTimeoutError`,
  `ComponentOperationError`, `ComponentHttpError`. New exported types: `ComponentContext`, `ComponentRef`,
  `ComponentBuildOptions`, `ComponentBuildStatus`, `BuildState`, `BuildDiagnostic`.

## [1.9.2] - 2026-12-08

### Fixed

- Script push and pull, the script URL lookup and `core.schema.generate` work against web 26.12.07.00, which types
  every GraphQL id slot as the new `TopId` scalar and refuses an id variable declared `String!` or `ID!`. The git-mode
  read (`ScriptRepo.gitMode`, before every push and pull) and the script URL lookup now write their ids into the query
  as string literals, which servers before and after that change both accept. `generate` declares `[TopId!]!` and asks
  once more with `[ID!]!` when the server has no `TopId` type (servers before 26.12.07.00, while the rings roll out).
- `@bluestep-systems/b6p-core-bsjs-git` 0.3.2: the `gitMode` fix above, and a new `graphQlString` (a string as a
  GraphQL literal).

## [1.9.1] - 2026-12-05

### Added

- `signIn.login({ gateway })` signs in to a gateway other than the configured one (`b6p auth login --hostname`): the
  sign-in is pinned to it (anonymous requests only), the configuration is untouched while it waits, and once the
  token is stored, under the sign-in lock, that gateway becomes the configured `gatewayUrl`. The result's
  `gatewayChanged` says so. New optional `GatewaySignInStore.setGatewayUrl`; `GatewayPin.target`.
- Recovery files: a secret received but not stored (`GatewayTokenStoreError`, `GatewayOffContractTokenError` with
  `stored: false`) is written to a new `0600` file `~/.b6p/recovered-token-<timestamp>` (`O_EXCL`), and the error's
  new `recoveryFile` names it (never the secret). Only when the store is b6p's own files
  (`SharedFilePersistence`, whose folder is now `directory`). New optional `GatewayContext.recoverSecret`.
- `Gateway.Scopes.KB_REWRITE` and `Gateway.Scopes.KNOWN`.

### Changed

- The stored token is never presented to a gateway other than the one its sign-in record names: requests, git
  headers and MCP headers are refused unsent (`GatewayConfigError`), and git's credential helper answers the
  configured gateway's host with a sign-in's token only when its record names that gateway (tenant hosts and pasted
  tokens as before). New optional `GitCredentialContext.signIns`.
- A rotation (renewal, `tokens.rotate`) and a sign-in's store hold SIGINT, SIGTERM and SIGHUP until the replacement
  is stored, then raise them again.

### Fixed

- A device sign-in's `verificationUri` must be exactly `<the pinned gateway>/device`, with no query, fragment or
  credentials; anything else is an off-contract start, never shown.
- An approval whose token id, scopes or other metadata carry a token shape, or whose scopes are not known scope
  names, is off-contract (`GatewayOffContractTokenError`, the secret kept, not stored).

## [1.9.0] - 2026-12-05

### Added

- **Device sign-in, `b6p auth login`'s core** (ClickUp CU-1k5g91btxw2): `core.gateway.signIn`
  (`GatewaySignInService`), modelled on `gh auth login`, over the gateway's device sign-in routes.
  - `login({ onCode, clientVersion?, host?, platform?, signal?, sleep? })` starts a sign-in
    (`POST /api/v1/device-logins`, no token), hands the code and the `/device` page to `onCode`, polls at the
    gateway's interval (longer after `slow-down` or a `429`; an unanswered poll is retried until the code expires),
    stores the approved token with its record, and revokes the token it replaced when a sign-in on the same gateway
    made it, presenting that token's own `tokens:self`. A pasted token is never revoked, and a token is never sent
    to a gateway other than the one that made it. The gateway fixes the scopes (`mcp, kb:read, kb:push,
registry:read, tokens:self`), the 90-day refreshable lifetime and the name (`b6p on <host> <yyyy-MM-dd HH:mm>`).
  - `logout({ revokePasted? })` revokes a sign-in's token (a pasted one only when asked) and forgets it; offline it
    forgets it and says the token stays live.
  - `renewIfDue({ force?, now? })` rotates a sign-in's refreshable token to 90 days from now once 30 days or fewer
    are left: at most one attempt a day per computer, one at a time under a lock, never throwing for the gateway.
    For ordinary commands; the MCP header helper never renews.
  - `status()` describes the stored token offline (`login` or `pasted`, prefix, alias, account, scopes, expiry,
    days left, renewal due); `available()` reads the gateway's sign-in options (`deviceLogin`).
  - New `Err.GatewayDeviceLoginError` (`unavailable` for a 404 start: the gateway's switch is off or it predates
    the routes; `denied`, `expired`, `rate-limited` with `retryAfterSeconds`, `aborted`).
    `GatewayOffContractTokenError.operation` gains `login`.
  - Stored with the token: `BearerAuthParams.signIn` (`GatewaySignInRecord`: gateway, token id, alias, account,
    scopes, expiry, refreshable). A token without one reads as pasted, as everything stored before 1.9.0 does.
    A rotation of the stored token carries the record forward (new id and expiry). `auth update` keeping the
    current token keeps its record.
  - New provider interface `GatewaySignInStore` on `GatewayContext.gatewaySignIn`, backed by
    `BearerAuthProvider.storedSignIn`, `storeSignIn` and `forget`; `GatewayTokenStore.replace` takes the minted
    answer as an optional third argument.
  - `GatewayClient.anonymous` (a queued JSON request with no token, for anonymous routes) and
    `GatewayClient.sequenceAs` (a sequence presenting a given token).
  - `FakeGateway` serves device sign-in and `GET /api/v1/auth/options`: `approveDeviceLogin`, `denyDeviceLogin`,
    `expireDeviceLogin`, `slowDownPolls`, `deviceLoginEnabled`, `deviceLogins`; a canned failure can carry
    `headers` (a `Retry-After`).
- **New token prefixes** (web-shared `TokenPrefix`): `Gateway.TOKEN_PREFIXES` is `b6p_g_` (global), `b6p_t_`
  (tenant user) and the legacy `b6pt_`, all accepted, stored and sent. `b6p_o_` (OAuth) is reserved
  (`Gateway.RESERVED_TOKEN_PREFIXES`): never accepted as a platform token (`token-malformed`), but redacted.
  `Gateway.SECRET_PREFIXES` is all four. `gatewayTokenPrefixOf`, `containsTokenShape`; `redactTokenShapes` is now
  exported.

- **Review round 1 (Codex, nine findings)**:
  - Login and logout pin one gateway origin for the whole operation (`GatewayPin`); a `gatewayUrl` changed
    mid-operation is refused (`GatewayConfigError`), nothing sent to the new origin, and the record names the pinned
    one.
  - One sign-in lifecycle lock (`GatewaySignInStore.exclusive`, `b6p:gateway_sign_in`) is shared by login's store,
    renewal and logout. Renewal rotates with `tokens.rotate(id, { days, expectedToken, origin })`: it presents exactly
    the token it read, refuses unsent when the store holds another (`GatewayConflictError` `stored-token-changed`) or
    when the id names another token. A replacement that is received but not stored comes back in
    `GatewayTokenStoreError`.
  - The approved answer's alias must be the contract's `b6p on <host> <yyyy-MM-dd HH:mm>` (64 code points, printable,
    no token prefix), the token id, scopes and account are shape-checked, and every log line and message with
    server-sent text goes through `redactTokenShapes`.
  - Only the device sign-in contract's error codes reach a message or an error's `code`; `GatewayClient.anonymous`
    drops an `error` member that is not code-shaped.
  - `BearerAuthProvider.createNew` and `update` refuse anything that is not a platform token (the reserved `b6p_o_`
    included), unstored and unquoted; `authHeaderValue` never renders one.
  - The abort signal reaches queued and in-flight requests (`Err.GatewayAbortedError` in the client). An approval
    that arrives after the stop is stored, the token it replaced is not revoked, and `GatewayDeviceLoginError`
    `aborted` with `signedIn: true` says both plainly.
  - `Retry-After` and `slow-down` are honoured in full (no 60-second cap); a wait that would outlast the code expires
    the sign-in locally.
  - The code's lifetime and the waits use a monotonic clock.
  - A token in any poll answer is stored (an approval missing its `status`) or handed back in
    `GatewayOffContractTokenError`, never dropped.

### Changed

- Redaction (`redactTokenShapes`, the debug lines, every message built from a path, folder or server text) and
  every "looks like a pasted secret" refusal (a token id or alias, a knowledge-base id or ref, a page address) cover
  all four prefixes in any letter case, not only `b6pt_`. A redacted token reads `<its prefix>…`.
- `gatewayTokenProblem` accepts any of the three prefixes and names the reserved one.
- `BearerAuthProvider.replaceStoredToken` runs under the secret's lock (shared with sign-in's store and forget).

### Deprecated

- `Gateway.TOKEN_PREFIX` (`b6pt_` alone): use `TOKEN_PREFIXES` to accept and `SECRET_PREFIXES` to recognise.
  Core no longer reads it.

## [1.8.1] - 2026-12-05

### Added

- **Silent sessions** (ClickUp CU-1k5g91btxkt): `B6PProviders.silent: true` makes core use a logger and a progress
  provider that write nothing (progress still runs every task, in order), for itself and everything it builds. For
  a consumer whose stderr must carry only its own lines, such as b6p's MCP header helper: a warning about a
  malformed cache entry or stored credential never reaches it.
- **`mcpCheck` reports the token's scopes**: `scopes: { mcp, "kb:read" }`, established on the same single token read
  as the verdict and the row. `kb:read` comes from the token's own row, or, without `tokens:self`, from a
  knowledge-base listing (a 403 for the scope is `false`; a 401 is `token-invalid`; any other answer leaves the
  check not established and is thrown). A consumer no longer reads the store a second time to tell `kb:read`.

### Fixed

- **No unhandled rejection from a stored entry that does not revive.** A malformed tagged value in the org cache or
  the script-metadata store (a `ScriptKey` with an empty part) threw from the background load at construction, an
  unhandled rejection that Node prints, error text included, under `--unhandled-rejections=warn`. The map is now
  left empty, as on a failed read.
- The org cache's startup and scheduled-cleanup warnings, and its debug dumps, have token shapes (`b6pt_…`)
  replaced.

## [1.8.0] - 2026-12-05

### Changed

- **Every gateway request is classified by status before its body.** A refusal (say a 404) whose body breaks off
  is now that refusal, not `GatewayUnavailableError`; only a 2xx whose body breaks off is unavailable, as before.
  Request paths in messages and debug lines have token-shaped text replaced.

### Added

- **MCP header helper core** (ClickUp CU-1k5g91btxeu): `core.gateway.mcpHeaders({ url? })` returns
  `{ Authorization: "Bearer <stored token>" }` for an MCP client's header helper (Claude Code `headersHelper`,
  Codex `http_headers_helper`), so the gateway's MCP needs no `B6PT_TOKEN` environment variable. Offline and
  uncached: the store is read on every call, so a rotated token is used at the client's next connect or 401
  retry. A `url` off the gateway's origin is refused (`GatewayConfigError`, not quoted); signed out is
  `GatewayAuthError` `token-missing`, a malformed value `token-malformed`, neither quoting it.
  `core.gateway.mcpCheck()` asks `/mcp` whether it takes the token and says why not (`token-missing`,
  `token-malformed`, `token-invalid`, `scope-missing`, `not-permitted`), with the token's own row (expiry,
  refreshable) when it holds `tokens:self`. `GatewayClient.mcpHeaders`, `mcpProbe`.
- **Reading a knowledge-base page**: `core.gateway.kb.readPage(ref, page, { clone, cwd, fallback })`. Docs from
  `/support/docs/<page>.md` with no token read or sent; an internal knowledge base (`fleet-supers`, `supers`) from
  `/console/docs/<name>/<page>.md` with the token; any other knowledge base from the clone only. A folder reads its
  README (`<folder>/` directly, `<folder>` through the gateway's one same-origin redirect). Falls back to the given
  clone on no token, 401/403, network/timeout/5xx, a broken body or an unexpected answer, never on a 404. The clone
  must be a clone of that knowledge base and is read at its head through git's objects: symbolic links and
  submodules are refused, and no path leaves the repository. The result says which source answered, the commit and
  why it fell back. New `Err.GatewayKbPageError`; types `GatewayKbPage`, `GatewayKbReadPageOptions`,
  `GatewayKbPageFallbackReason`.
- Review round 1 (Codex): `mcpCheck` establishes liveness from the token list before the `/mcp` ping (whose
  scope filter passes non-live tokens through), accepts only a 2xx, throws for 404/429/5xx, and runs both
  requests on one token read; the clone read refuses git data linked outside `.git`; `readPage` holds ref names
  and tenants to the gateway's rule; request paths, folders and `cwd` are quoted only with token-shaped text
  replaced (`redactTokenShapes`); a redirect is pinned to the first request's origin.
- `GatewayClient.getText(path, { auth, redirectTo })`: a text `GET` whose status decides first (a received 404
  stays a 404 even when its body then fails), that follows only the one named same-origin redirect, refuses an
  HTML answer (`not-text`) and, with `auth: false`, never reads the token. `GatewayGit.readFileAtHead(dir, path)`.
  Constants `Gateway.Paths.MCP`, `PUBLIC_PAGES`, `INTERNAL_PAGES`, `Gateway.PUBLIC_PAGES_KB`,
  `Gateway.Headers.KNOWLEDGE_BASE_COMMIT`.

## [1.7.0] - 2026-12-04

### Added

- **Knowledge-base access kinds `fleet-supers` and `supers`** (ClickUp CU-1k5g91btrwx; web-global contract 6.26.0,
  web-shared `dto.knowledgebase.Access`, enforced by web-global CU-1k5g91btrrn). `GatewayKnowledgeBaseAccess` gains
  `{ kind: "fleet-supers" }` (fleet supers only: enabled supers not restricted to a reseller) and
  `{ kind: "supers" }` (fleet supers and reseller supers), and `GatewayKnowledgeBaseAccessInput` accepts both, so
  `core.gateway.kb.create` and `update` can set them. New exported type `GatewayKnowledgeBaseAccessKind`, the four
  kinds core knows. Reading is an exact match: the lower-case string and no other member; anything else (`"Supers"`,
  `"fleet_supers"`, a missing kind, an extra member) stays `unknown`. Neither kind is ever public. `FakeGateway`
  accepts them (`internalAccessUnsupported` simulates a gateway that predates them, answering `400`, which core
  reports as `GatewayAccessRefusedError`). A gateway that knows them on a web-global before 6.26.0 refuses with
  `503 registry-unavailable` (`GatewayUnavailableError`), nothing changed.
  **Do not set either kind on any knowledge base until every gateway enforces them** (web-global CU-1k5g91btrrn
  deployed): an older gateway refuses them or, worse, lets any signed-in user read a kind it does not know.

### Changed

- **An `unknown` access is no longer described as "treat as private"**: with internal kinds, private is not the most
  closed kind, so an unknown kind must be treated as never public and never more open than `fleet-supers`.

## [1.6.0] - 2026-12-04

### Added

- **Refreshable tokens on `core.gateway.tokens`** (ClickUp CU-1k5g91btqvt; the gateway routes are web-global's,
  CU-1k5g91btqvr). `rotate(idOrAlias, { days })` gives a refreshable token's replacement a new expiry that many
  days from now (a whole number from 1 to `Gateway.MAX_REFRESH_DAYS`, 365; `Gateway.REFRESH_DAYS` lists the usual
  choices, 30/60/90/180/365), sent as `expiresAt` on the same idempotent,
  once-retried request; without `days` the end date is kept, as before. `setRefreshable(idOrAlias, on)` turns a
  token's `refreshable` flag on or off (`PATCH /api/v1/tokens/{id}`) and returns
  `GatewayTokenRefreshableResult` (`refreshable`, `was`, `current`). `create({ …, refreshable: true })` mints a
  refreshable token. New typed errors:
  `Err.GatewayTokenNotRefreshableError` (`403 not-permitted` reason `not-refreshable`, also thrown unsent when the
  list says the token is not refreshable) and `Err.GatewayTokenExpiredError` (`400 invalid-request` reason
  `token-expired`, a `GatewayInvalidRequestError`) and `Err.GatewayTokenExpiryTooFarError` (`403 not-permitted`
  reason `expiry-too-far`: past the 365-day cap by the gateway's clock, with 5 minutes' grace),
  `Err.GatewayTokenScopeNotCoveredError` (`403 scope-escalation` on turning the flag on, or rotating, through a
  token that lacks some of the target's scopes; a `GatewayScopeEscalationError`) and `Err.GatewayRefreshableUnsupportedError`
  (local: the token list carries no `refreshable`, so the gateway's web-global predates contract 6.24.0; a
  refreshable mint, a rotation with `days` and `setRefreshable` are refused before anything is sent, where that
  web-global would answer `503 registry-unavailable`). Needs web-global contract 6.24.0.
  `FakeGateway` serves all of it (`refreshableServed` simulates a
  gateway without them).

### Changed

- **`GatewayScopeEscalationError` gains `scope`**: the first scope the presenting token lacks, as the gateway's
  `403 scope-escalation` names it (`null` when it does not).
- **`GatewayTokenSummary` (and `GatewayTokenRecord`) and `GatewayMintedToken` (so `create` and `rotate` results)
  gain `refreshable: boolean`.** A gateway that leaves it out
  gets `false`; a non-boolean makes the entry malformed. Code that builds a `GatewayTokenRecord` itself must now
  give it.

## [1.5.0] - 2026-11-20

### Added

- **The marketplace repo lifecycle on `core.gateway.marketplace`** (ClickUp CU-1k5g91bqyr1, umbrella
  CU-1k5g91bqxwf; needs the gateway routes of web-global #126, live after its next release). `edit(name, metadata)`
  (`PATCH`, only the members given change; an edit naming none, or any member but `description`, `website` and
  `topics`, fails on the client with `GatewayInvalidArgumentError`), `archive(name)`, `unarchive(name)` (both
  idempotent), `rename(name, newName)` (the new name is checked as `create` checks a name, reserved names included),
  `delete(name)` (tombstones the repo and returns the tombstone's name, `_deleted-<id>-<name>`), `tombstones()`
  (`GatewayMarketplaceTombstone[]`) and `purge(tombstone)` (destroys a tombstone for good; needs the
  history-manager grant, and its argument is checked against the tombstone rule, not the repo name rule). Every
  write needs `registry:push` and a fleet super. New typed errors, both `GatewayConflictError`s:
  `Err.GatewayRepoArchivedError` (`409 repo-archived`) and `Err.GatewayNotArchivedError` (`409 not-archived`).
  `FakeGateway` serves every route (`tombstones`, `historyManager`).

### Changed

- **`GatewayMarketplaceRepo` gains `website`, `topics` and `archived`**, on `list`, `get`, `create` and every write.
  A gateway that sends none of them gets `""`, `[]` and `false`; one that sends a member of the wrong shape makes
  the entry malformed. Code that builds a `GatewayMarketplaceRepo` itself must now give the three members. Against a
  gateway older than web-global 26.11.20.02, `archived: false` is a default, not the repo's state.
- **`get(name)` now calls `GET /api/v1/registry/repos/{name}`** instead of filtering the listing: its signature is
  unchanged, and it finds an empty repo (one just created) the listing does not show. A name no marketplace repo
  can have (`KB`, `a/b`, a name the forge reserves) is `GatewayNotFoundError` without a request. `pull` still looks
  the name up in the listing, so an empty repo is still not pulled.

## [1.4.0] - 2026-11-20

### Added

- **`core.gateway.marketplace.create(request)`: create a marketplace repo** (ClickUp CU-1k5g91bqxwh, needs the
  gateway's `POST /api/v1/registry/repos`, web-global CU-1k5g91bqxwg). Scope `registry:push`, a fleet super. Takes
  `{ name, description?, website?, topics? }` (`GatewayMarketplaceCreateRequest`; the optional part is
  `GatewayMarketplaceRepoMetadata`, which a later edit will reuse), sends only what is given, and checks it as the
  gateway does before sending (`GatewayInvalidArgumentError`), including the names Forgejo reserves (`.`, `..`, `-`, and
  any ending `.git`, `.wiki`, `.rss` or `.atom`, ignoring case). The first push of the new repo is `main` alone; its tags follow in a second push. Returns `{ repo, created }`: `created` is `true` for
  `201` and `false` when an existing empty repo was adopted (`200`). The new repo is not in `list()` until its first
  push, so the result carries it. New typed errors: `Err.GatewayRepoExistsError` (`409 repo-exists`) and
  `Err.GatewayRewriteInProgressError` (`409 rewrite-in-progress`), both `GatewayConflictError`s, and
  `Err.GatewayForgeUnavailableError` (`502 forge-unavailable`, a `GatewayUnavailableError`). `FakeGateway` serves the
  route (`emptyRepos`).

### Changed

- A marketplace repo's `description` may contain tab, CR and LF (the create contract allows them); the listing
  used to treat one as a malformed entry.

## [1.3.0] - 2026-11-19

### Added

- **`core.gitCredential`: b6p as git's credential helper** (ClickUp CU-1k5g91bqjd7). Plain `git pull` and `git push`
  work in knowledge bases and script drafts with the stored token. A plain push in a draft lands the commit but does
  not build or publish it; that still takes `b6p script push` or publish (`core.script.push`, unchanged).
  `answer(action, input)` speaks git's credential-helper protocol: `get` answers `username=b6p` and the stored token
  as `password` only for an https request whose host is exactly on the allowlist (the configured gateway's host when
  it is https, and the tenant hosts script pulls reached), and nothing otherwise; `store` and `erase` do nothing (one
  401 must not delete the token every b6p operation shares). `setupGit()` appends, per allowed host, a section holding
  an empty `credential.https://<host>.helper` (a reset, like gh) followed by `!b6p auth git-credential`, as one edit
  of the file git reports `--global` writes (`git var GIT_CONFIG_GLOBAL`), under git's own `<file>.lock` (bytes kept
  exactly, the file's mode kept from the start, symlinks followed as git does), never doubling either; `setupStatus({ cwd })` reports per host whether git certainly asks b6p alone, reading the config in
  effect there (system, global, command line and `GIT_CONFIG_COUNT`, and a repository's local and worktree config;
  `scope: "global" | "global+here"`, never another repository's), matching entries exactly as git 2.53's credential
  contexts do (`credentialContextMatch`: urlmatch normalization of case, ports and escapes, `*` labels, path
  prefixes, and the partial-URL fallback, so `https://` and `[credential ""]` apply to every https host; in doubt a
  foreign helper or an `includeIf` counts as asked and a reset or b6p's entry as not), with the other helpers and the
  entries responsible; `cloneStatus(dir, { remote })` answers the same for one clone's remote host; `removeGit()`
  takes out b6p's entries (any URL spelling) and only the pairs that are certainly b6p's (`GitCredentialResets`,
  public state `b6p:git_credential_resets`), both lines in one edit under git's lock, so an interruption never leaves
  b6p's helper without its reset and a reset another writer adds meanwhile is never swept in; one whose ownership is
  ambiguous is kept and reported (`keptResets: [{ url, file, reason }]`). Each setup and removal holds one git config
  lock throughout. The reset record survives `clearSettings()` and `clearAll()`, kept in the same write. Needs git
  2.27.0 or later (the partial-URL fallback), and 2.42.0 for setup (`GIT_MATCHING_FLOOR`, `GIT_SETUP_FLOOR`). Exports
  `GitCredentialService`, `GitCredentialHosts`, `GitCredentialResets`, `GIT_CONFIG_LOCK`, `GitCredential`,
  `gitConfigRunner`, `editConfigFile`, `resolveSymlink`, `parseConfigFile`, `appendPair`, `pairsIn`, `removePair`,
  `keepsEntries`, `parseGitVersion`,
  `credentialContextMatch`, `patternApplies`, `patternIsHost`, `configPathKey`, `parseCredentialRequest`,
  `credentialHostOf`, `requestedCredentialHost`, `Err.GitCredentialSetupError` and the result types.
- **`Persistence.withLock(name, work)`** (optional): an exclusive lock across every process using the same store,
  held for as long as `work` runs. `SharedFilePersistence` implements it with a lockfile in its directory that works
  as git's `<file>.lock` does: never removed by another process; released only while it holds its own token (a
  refused release stays pending and is finished by the same process); created, stamped and tracked in one synchronous
  step, and removed on exit, on a fatal uncaught exception, and on SIGINT, SIGTERM or SIGHUP when the host has no
  handler for them, while it is still the same file holding its stamp; a 10 s wait while another holds it (any other
  refusal fails at once) that ends naming the lockfile and its holder. A deleted directory is created again. Core uses it for the git-credential host list, reset records and git
  config changes; without it those are serialized within the process only.
- **`Persistence.clearPublicExcept(keep)`** (optional): clear public state but the named keys in one write.
  `SharedFilePersistence` implements it.

### Fixed

- **`SharedFilePersistence` no longer loses one process's write to another's.** Every write of the state file
  (`set`, `delete`, `clearPublic`, a seed) holds one cross-process lock (`state.json.lock`), re-reads the file under it
  and changes only its own key, so a setting or cache entry written by the CLI is no longer undone by the extension
  writing another key at the same moment, or the other way round. The secrets file is unchanged.
- **A script pull records its tenant host** (`core.gitCredentialHosts`, public state `b6p:git_credential_hosts`)
  once the git half of the pull succeeded with the stored token, as a locked read-modify-write, so two processes or
  instances lose nothing. A failure to record never fails the pull.

## [1.2.0] - 2026-11-18

### Added

- **`core.gateway.kb`: manage global knowledge bases** (ClickUp CU-1k5g91bqj91). `create({ name, title?, liveBranch?,
access? })`, `detail(id)` and `read(name)` (each returning `{ kb, etag }`) and `update(id, etag, { title?,
liveBranch?, access? })`, one `PATCH` with `If-Match`. Nothing prompts. Types `GatewayKnowledgeBaseDetail`,
  `GatewayKnowledgeBaseVersion`, `GatewayKnowledgeBaseCreateRequest`, `GatewayKnowledgeBaseChanges`.
- **`GatewayKnowledgeBaseAccess`**: `{ kind: "public" } | { kind: "private" } | { kind: "unknown", rawKind, raw }`,
  matched exactly. Unknown is never public and is refused when set (`GatewayKnowledgeBaseAccessInput` is public or
  private only). Listing entries carry `access` when the gateway reports it.
- `GatewayClient.requestDetailed` (and `GatewaySequence.requestDetailed`): the status and `ETag` with the body.
  `request` is unchanged.
- Errors: `GatewayPreconditionFailedError` (`412`), `GatewayPreconditionRequiredError` (`428`) and
  `GatewayAccessRefusedError` (`400` on a request naming `access`; a `GatewayInvalidRequestError`). Before, `gatewayErrorFor`
  answered 412 and 428 with `GatewayUnexpectedResponseError`.
- `Gateway.Scopes.KB_MANAGE`; `FakeGateway` serves the admin routes (`accessUnsupported` simulates an older gateway)
  and records `If-Match`.

## [1.1.0] - 2026-11-17

### Added

- **`core.schema`: schema apply against one org** (ClickUp CU-1k5g91bqb7p). `SchemaService` over the org's GraphQL
  `generateSchema`, `schemaRecipe`, `testSchema` and `applySchema`, which are reserved to super users:
  `generate(org, topIds, { closure?, portable? })`, `recipe(org, name)`, `test(org, manifest, { verbose? })`,
  `apply(org, manifest, key)` and `testThenApply(org, manifest, confirm, { verbose? })`, which tests, asks
  `confirm` with the plan, and applies the same manifest string with the key the test minted. Typed results
  (`SchemaTestResult`, `SchemaPlannedAction`, `SchemaApplyResult`, `SchemaRecipeResult`, and the rest, mirroring the
  server's schema) and string-literal unions for its enums are exported. `verbose` is sent only when asked for. A
  `FORBIDDEN` answer is `Err.SchemaForbiddenError`; a server that rejects a schema operation or `verbose` is
  `Err.SchemaServerTooOldError`; other failures are `Err.GraphQLError` / `Err.GraphQLFetchError`. `apply` is never
  retried (a retry after a lost answer would find the key spent).

## [1.0.0] - 2026-11-17

### BREAKING

- **Node 18 through 22 are no longer supported; `engines.node` is now `>=24`.** CI runs on Node 24 and
  26, and `@types/node` is `^24`. (ClickUp 86bczx7f0)

### Changed

- **BREAKING: nothing compiles in core or in `bsjs-git`; the platform builds every git push** (ClickUp CU-86bczwj62,
  rulings 59-66). The in-process TypeScript compiler is gone: `typescript` is no longer a runtime dependency of either
  package (a 7.0.2 devDependency builds them), and nothing in `src/` imports it. A push commits and pushes the draft
  over git as before, then asks the platform to build the pushed commit (GraphQL `compileDraft` with
  `expectedDraftSha`, web CU-1k5g91bq6u2): the platform compiles the draft branch against its siblings' snapshots and
  commits the output, plus the build manifest only when it vouches for the build, as one build commit authored by the
  pushing user. The draft folder is fast-forwarded to that commit, and a snapshot push publishes it. Every push builds,
  plain ones too. An unclean build commits its output without a manifest, so its publish is refused by the platform
  (`BUILD_MANIFEST_MISSING` / `BUILD_STALE`) while the push stands; a tripped gate or withheld emit publishes nothing.
  - **A push checks the org's server version first** (`GET /appinfo/version`) and picks a route
    (`PushResult.route`: `mode` `server-build` | `push-only`, `reason`, `serverVersion`, `required`). A `dev` or
    `latest` build, or a release at or above `MIN_SERVER_VERSION`, builds. Anything else (below the floor, an
    unreadable version, the floor unset) gets the git push alone, and a snapshot push takes no snapshot:
    `PushResult.snapshotRefused` (`too-old` | `unknown` | `floor-unset`) says so, a result and not an error.
    `MIN_SERVER_VERSION` is `26.11.16.00`: web releases are dated, so every release cut from that day on has the
    git build (web#2022), and every earlier release line, backports included, sorts below it. New exports: `resolvePushRoute`, `snapshotRefusalFor`, `meetsMinimumVersion`, `parseReleaseTag`,
    `MIN_SERVER_VERSION`, `PushRoute`, `SnapshotRefusal`.
  - `PushResult` gains `route`, `snapshotRefused`, `build` (the platform's `DraftCompileOutcome`), `buildCommitSha`,
    `buildVouched` and `buildError`; `DeployTargetResult` gains `buildCommitSha`, `buildVouched`, `buildError` and
    `snapshotRefused`. `typeCheckDiagnostics` / `typeCheckErrors` now come from the platform's build: its `ERROR` and
    `WARNING` diagnostics in the script's own sources (never a `.d.ts`, nothing outside the tree), and
    `TypeCheckError` gains `severity`. New exports `typeCheckErrorsOf`, `isOwnSourceDiagnostic`; `TypeCheckError` now
    comes from `script/ServerCompile`. A build that fails after the push is `buildError`; nothing throws once the push
    succeeded. Deploy builds on each target. A build that ends in a status that does not publish is
    `PushResult.buildIncomplete` (`{ status, rawStatus, description }`, `BuildIncomplete`, `describeBuildStatus`),
    said in words, and no push reports itself complete over it; `buildErrorKind` tells a build `not-requested` from a
    `request-failed` one. `typeCheckDiagnostics` is the platform's whole `ERROR` + `WARNING` count; `typeCheckErrors`
    lists at most 20. A deploy target with `snapshot: true` that published nothing is a failure.
  - **The folder is moved to the build commit without losing a local edit**: the working tree and index first, for
    exactly the paths the build changed, then the branch. A local file in the way is `PushResult.buildFastForward`
    (`state` `blocked`, `blockedPaths`), with nothing changed and nothing published, and a later push stops on it
    (`GitBuildFastForwardBlockedError`). A build whose answer was lost is taken in by the next push as a
    fast-forward instead of being asked about as a platform edit: a commit counts as a build only with the
    platform's `Bluestep-Build-Of: <pushed sha>` trailer (exact case, one space, a 40- or 64-hex id, the only such
    line of the last paragraph, CRLF read as LF), one parent, and every changed path under the output folder of some build
    project at the parent (each `tsconfig.json` at any depth, plus the root `jsconfig.json` without a root
    `tsconfig.json`; `buildConfigPaths`, `buildOutputFolders`), as web's rule; a rebuild chain of at most 16 too.
    The subject never counts. Commit ids may be 64 hex throughout. A whitespace-only line separates paragraphs, and the
    tree comparison covers mode and gitlinks (ruling 67).
  - **A snapshot publishes exactly what was built**: `ScriptRepo.publish({ at })` refuses
    (`PublishPinMismatchError`, nothing sent) unless the local draft is that commit or a build of it, and the push chain
    pins every publish to its build commit (`PublishOptions`).
  - **Build refusals are typed**: `DraftBuildFailedError.reason` (`DRAFT_BUILD_REFUSAL_REASONS`,
    `DraftBuildRefusalReason`, `draftBuildRefusalReasonOf`; `rawReason`), none retried, including the new
    `DRAFT_TOO_LARGE`. A push reports them as `buildErrorKind: "refused"` with `buildErrorReason`; deploy too.
  - **An unknown build outcome** (the platform's `BUILD_OUTCOME_UNKNOWN` refusal) is never retried:
    the draft is read back, a build of the push found there is taken in, and the push reports `buildIncomplete`
    (`UNKNOWN`, raw status the code) and publishes nothing (`DraftBuildResult.outcomeUnknown`,
    `DraftBuildOutcomeUnknownError`, `BUILD_OUTCOME_UNKNOWN_REASON`). An unclean build's manifest deletion reaches the folder.
  - Removed: `ScriptTranspiler` (`TranspileOutcome`, `ProjectBuildReport`, `buildUncleanReasons`), `TsLibResolver`,
    `checkEmittedEntrypoint` / `EmittedEntrypointCheck` (the platform refuses a missing entrypoint,
    `ENTRYPOINT_MISSING`), the stale client bundle warning, `B6PProviders.typescriptLibDirs` and its `ScriptContext`
    member, `ScriptRoot.compileDraftFolder` and the build-folder helpers, and the `externallyBuilt` option of `push`,
    `pushCurrent` and `DeployConfig` (the platform reads the script's own flag). `DraftPushOptions.buildManifest` is
    replaced by `build` (and `sleep`); `DraftPushOutcome` gains `build` (`DraftBuildOutcome`).
- **`@bluestep-systems/b6p-core-bsjs-git` 0.3.0**: `ScriptRepo.compileDraft()` asks the platform to build the pushed
  draft and moves the local draft to the build commit (`{ compile, buildCommitSha, vouched, head, fastForward }`;
  `fastForwardToBuild`, `isBuildCommitOf`, `changesOnlyBuildOutput`, `buildSourceOf`, `BUILD_OF_TRAILER`,
  `BUILD_COMMIT_SUBJECT`, `GitBuildFastForwardBlockedError`,
  the types `BuildFastForward`, `BuildFastForwardState`), with the
  `COMPILE_RETRY` policy, `DraftBuildFailedError` and `DraftBuildMovedError` (`DRAFT_MOVED`). New exports
  `parseDraftCompileOutcome`, `parseDraftBuildCommit`, `compileAllowsPublish`, `KNOWN_DRAFT_COMPILE_STATUSES`,
  `PUBLISHABLE_COMPILE_STATUSES`, and the types `DraftBuildResult`, `CompileDraftOptions`, `DraftCompileOutcome`,
  `DraftCompileStatus`, `DraftBuildCommit`, `CompileDiagnostic`, `GateReport`, `GateProblem`, `RetryPolicy`. Its
  `typescript` devDependency moves to 7.0.2. **BREAKING there:** the client manifest writer is
  removed (`commit({ buildManifest })` / `CommitOptions.buildManifest`, `planBuildManifest`, `formatBuildManifest`,
  `gitBlobSha1`, `BUILD_MANIFEST_BUILDER`, `BuildManifestPlan`): the platform writes the manifest. The layout readers
  (`buildOutputFolder`, `buildManifestPath`, `isBuildSource`, `isTypeScriptSource`, `hasNoTsconfig`, `parseJsonc`)
  stay. `bluestepBuild` shas may be 40 or 64 hex.
- **`core.gateway.kb.resolve` (and so `pull` / `push`) match names and tenants ASCII case-insensitively**: the gateway lists a
  forge repo in any case under its canonical name, so `u5/KB-Notes` finds `U5/kb-notes`. A tenant typed `u<digits>` is
  queried as `U<digits>`; the result and the default local folder keep the canonical spelling. Rows differing only by
  case stay `ambiguous`.

### Added

- **Idempotent token rotation.** `core.gateway.tokens.rotate()` sends an `Idempotency-Key` (a fresh UUID per call)
  on the rotate request. When that request goes unanswered (dropped connection, timeout, `502`/`503`/`504`) it is
  retried once, at once, with the same key and presenting token; the gateway replays the first attempt's result and
  never rotates twice, so a replayed replacement of the stored token is stored as usual. An unanswered retry, or a
  `401`/`404` retry for the stored token (the first attempt most likely rotated and so revoked it), is
  `GatewayOutcomeUnknownError` with the new `retried: true`; the store is left untouched. Other retry errors pass
  through. A rotated token keeps its absolute end date, and an expired target is `400 invalid-request`
  (`GatewayInvalidRequestError`). `GatewayRequestOptions.headers` carries extra request headers; `Authorization`,
  `Cookie`, `Proxy-Authorization`, `Accept` and `Content-Type` are refused unsent. `Gateway.Headers.IDEMPOTENCY_KEY`.
  `FakeGateway` replays a rotation per presenting token and key for 10 minutes, refuses a malformed or reused key
  (`400`), counts `rotations`, can lose the next rotation's answer after acting (`loseNextRotateAnswer`), and with
  `selfRotationRetryRefused` simulates the gateway's pre-fix `401` on a self-rotation retry.
- **`Err.GatewayRewriteNotPermittedError { scope }`**: a `403 not-permitted` with reason `rewrite-not-permitted` on a token
  mint or rotate (this account may not hold `kb:rewrite`). `FakeGateway.rewriteNotPermitted` switches the refusal on.
  A reason web-global does not know, or an off-contract refusal, arrives as `503 registry-unavailable` (already
  `GatewayUnavailableError`), never as `400`; nothing here assumes otherwise.
- **`GatewayKnowledgeBase.id` and `.status`**: the listing's rows now carry the tenant record's `id` (`string | null`)
  and a `status` (`ok`, `branch-mismatch`, `repo-only`, `row-only`, `unconfirmed`, `undescribed`; any other value reads
  as `"unknown"` with `rawStatus`). A row without a `status` or with a malformed `id` is an invalid listing. Pulling a
  `row-only` knowledge base stays a `GatewayNotFoundError` (its repository does not exist yet).
- **`Err.GatewayLiveBranchUnprotectedError`** (extends `GatewayConflictError`): `409 live-branch-unprotected`, a push to a
  knowledge base's live branch refused because its forge protection rule is missing or drifted; nothing was pushed.
- **`GatewayNotPermittedError.scope`**: the `scope` a `403 not-permitted` body names (kept only when it is a short
  scope-shaped value), used with the reason `rewrite-not-permitted`; `reason` documents the full list.
- **`core.gateway`: a client for web-global's gateway** (`gateway.bluestep.net`), the origin for
  knowledge bases and marketplace repos (ClickUp 86bczwmwa). `GatewayService` holds a
  `GatewayClient` that sends the `b6pt_` token `BearerAuthProvider` already stores as
  `Authorization: Bearer` on every request, with no session bootstrap, one request at a time. The
  origin comes from the `gatewayUrl` config value (default `https://gateway.bluestep.net`; plain
  http only on loopback). Failures are typed `Err.Gateway*` errors (auth, scope, not permitted, not
  found, non-fast-forward, too large, unavailable, unexpected, config), also available to a git
  layer through `gatewayErrorFor`. `authHeadersFor(url)` hands the header to a git client, for
  gateway URLs only. A request path that resolves off the gateway origin is refused unsent, and a
  redirect is never followed (`redirect-refused`). The token never appears in an error message or a log
  line.
- **`core.gateway.git`: pure-JS git over the gateway** (ClickUp 86bczx1wd). `GatewayGit` clones a
  knowledge base or marketplace repo from its listing's `gitUrl` (optionally at a branch or tag),
  reports `status` (dirty paths, ahead/behind), fast-forwards with `pull`, and `push`es the
  current branch to its upstream. It uses isomorphic-git (MIT, exact-pinned; no git install needed,
  bundles into single-file builds) and the stored `b6pt_` token on every request. Pushes are
  fast-forward only: never forced, never a ref deletion, never tags; a non-fast-forward is
  `GatewayConflictError`. A pull that would overwrite local changes throws
  `GatewayDirtyWorkingTreeError` (with the `paths`) and changes nothing; other unusable folders
  are `GatewayWorkingCopyError` (`reason`). File contents are never rewritten. A git request
  that stalls (no response headers in 30 s, or a body silent for 60 s) fails as
  `GatewayUnavailableError` and releases the queue; a pull checks the files out before it moves
  the branch, so an interrupted pull never leaves HEAD ahead of the tree, and the next pull
  finishes it. A pull refuses when anything is staged (`GatewayDirtyWorkingTreeError`, with the
  staged paths), because the checkout would drop it. Server push-rejection text is redacted,
  isomorphic-git's protocol errors surface as `GatewayUnexpectedResponseError` (no body quoted), and a
  failed clone removes every folder it created. A clone target with a `.git` or `git~N` path
  component (any case, and the NTFS/HFS+ aliases: trailing dots or spaces, Unicode-ignorable
  characters) is refused before any request (`GatewayWorkingCopyError`, reason
  `unsafe-target`).
- **`core.gateway.marketplace`: list and pull marketplace repos** (ClickUp 86bczx3r8).
  `list()` reads `GET /api/v1/registry/repos` (name, description, default branch, tags, `gitUrl`;
  a body of the wrong shape is `GatewayUnexpectedResponseError`), `get(name)` throws
  `GatewayNotFoundError` for an absent repo, and `pull(name, { cwd, dir?, ref? })` (core never reads `process.cwd()`) makes a plain working
  clone of a branch or tag (default branch, `./<name>`), or fast-forwards an existing clone of the
  same repo. A malformed listing entry is skipped, and a name is checked as a folder name (no separators, drive or reserved characters, device names) only when `dir` is omitted. A clone of another repo, on another ref, or on a tag that moved on the gateway is `GatewayCloneMismatchError` and is left
  untouched; a refused tag is `tag-moved` or `tag-gone`. A listing name with a leading dot (`.git`), `git~N`, control characters a Windows device name (`CONIN$`, `COM0`, `CON .txt`) or an invisible Unicode character is never used as a folder, and such characters make a listing entry malformed. A relative folder without an absolute `cwd` is `GatewayConfigError`. `ref` accepts `refs/heads/x` / `refs/tags/x`. It never reads or changes script sources or pins, and there is no push. `GatewayGit` gained `inspect(dir, tag?)` and `remoteTagCommit(gitUrl, tag)` for it.
- **`core.gateway.kb`: knowledge bases** (ClickUp 86bczx3r4). `GatewayKb.list({ scope?, tenant? })` returns
  the typed entries of `GET /api/v1/knowledge-bases` (a malformed body is
  `GatewayUnexpectedResponseError`); `resolve(ref)` takes `<name>` (global) or `<U…>/<name>` (tenant)
  and throws `GatewayKnowledgeBaseError` for a bad, unknown or ambiguous address; `pull(ref, { cwd,
dir? })` clones the live branch or fast-forwards an existing clone of the same repository (a clone
  not on the live branch, not tracking it, or detached, is `GatewayKnowledgeBaseError` `wrong-branch` before any fetch; a clone
  of another repository is `GatewayWorkingCopyError` `wrong-repository`; local changes in the way are
  `GatewayDirtyWorkingTreeError`; it never prompts and never discards local changes; a listed name or tenant that is not a safe folder name, such as `.git`, `GIT~1` or a Windows device name, is `unsafe-name` before any clone request; control and format characters in a listing's text fields make it an invalid listing); `push(dir, { cwd? })`
  (a relative `dir` needs an absolute `cwd`, else `GatewayInvalidArgumentError`; core never reads `process.cwd()`)
  requires `canPush` from a fresh listing (else `GatewayKnowledgeBasePushNotPermittedError` with the
  `ref`, before anything is sent; a clone off the live branch or detached is `GatewayKnowledgeBaseError`
  `wrong-branch` with `branch` and `liveBranch`) and returns `{ pushed, commit, ref }`. `GatewayGit.originUrl(dir)`
  is added for finding a clone's remote.
- **Gateway contract delta (2026-11-10)**: `400 invalid-request` → `Err.GatewayInvalidRequestError`;
  `409 token-limit` → `Err.GatewayTokenLimitError` (`limit`, 50 when the body says so, else `null`);
  `503 registry-unavailable` is a `GatewayUnavailableError` naming web-global as the one that could
  not answer. A `409` other than `non-fast-forward` no longer claims the update misses the branch head.
- **`Err.GatewayNotPermittedError` carries `reason` and `presentingExpiresAt`** from a `403 not-permitted`
  body (`GatewayErrorBody` gained both), so a consumer can tell why.
- **`BearerAuthProvider.storedToken()`**: the stored token without prompting, which the gateway
  reads instead of `authHeaderValue()`.
- **`core.gateway.tokens`: self-service management of the caller's own gateway tokens**
  (ClickUp 86bczx1wj): `list()`, `create({ alias, scopes, expiresAt? })` (the secret is returned
  once; `expiresAt: null` never expires, reported as `neverExpires`), `revoke(idOrAlias)` and
  `rotate(idOrAlias)`. An id or alias is trimmed and resolved through `list()` first; no match is
  `GatewayNotFoundError`, an id/alias clash is `GatewayTokenAmbiguousError`, and a value containing
  `b6pt_` is refused unsent; nothing is revoked, and the value is never quoted. Rotating the stored
  token stores its replacement in place (still one stored token), with list, rotate and store as
  one queue entry over one token read; if that store fails after the gateway rotated,
  `GatewayTokenStoreError` carries the new token so it is not lost. An answer that carries the
  secret but is otherwise off-contract throws `GatewayOffContractTokenError` carrying it (and the
  stored token's replacement is still stored); the store reads the token back and reports another
  writer's overwrite as `GatewayTokenStoreError`. A dropped connection, timeout or `502`/`503`/`504`
  on the create or rotate request is `GatewayOutcomeUnknownError` (the token may have been minted
  or rotated). `expiresAt` must be a strict ISO 8601 date-time with a time zone. Revoking the stored token is allowed, reported as `revokedCurrent: true`, and leaves
  the stored token in place. Needs the `tokens:self` scope (`Gateway.Scopes.TOKENS_SELF`). New
  errors `GatewayScopeEscalationError` (`403 scope-escalation`), `GatewayAliasTakenError`
  (`409 alias-taken`), `GatewayInvalidArgumentError`, `GatewayTokenAmbiguousError`,
  `GatewayTokenStoreError`, `GatewayOffContractTokenError` and `GatewayOutcomeUnknownError`. `GatewayClient.sequence((seq) => …)`
  is the client's one queue primitive (the git layer's whole-operation hold uses it too); `seq`
  sends requests over one token read. No secret is logged or put in an error message.
- **Token expiry follows the gateway's contract delta (2026-11-10)**: `create` with no `expiresAt`
  sends none; the gateway mints for the sooner of 90 days and the stored token's own expiry, and the
  result's `expiryCapped: { cappedTo, requested: "90d" } | null` (new `GatewayCreatedToken`) is derived
  from the returned `expiresAt`, set only when the cut exceeds 24 hours. An explicit expiry or `null` is
  sent as given. A `403 not-permitted` on a mint or rotate is typed by its `reason`:
  `Err.GatewayTokenExpiryRefusedError` (`expiry-exceeds-presenting`, `presentingExpiresAt` from the
  body) or `Err.GatewayRestrictedMintsDisabledError` (`restricted-mints-disabled`); any other reason
  stays `GatewayNotPermittedError`. Listed tokens carry `expired` (derived) and a nullable `createdAt`;
  `lastUsedAt` is approximate. `kb:rewrite` can be minted and rotated. `FakeGateway` caps an absent
  expiry, sends both reasons, enforces the 50-live-token limit and has a `restrictedMintsDisabled` switch.
- **`BearerAuthProvider.replaceStoredToken(expected, next)`**: replaces the stored token only while
  it is still `expected` (an in-process compare-then-write, not atomic across processes); the write
  behind rotating it. Never prompts or logs either value.
- **`FakeGateway`** (testing): an in-process gateway on `127.0.0.1` answering the contract's REST
  shapes and error codes, with hooks for git routes, and the self-service token routes
  (`grantToken` takes an optional id, alias, owner and expiry, and an expired token is refused;
  `issuedTokens()` lists what it accepts; `issuedSecrets` every secret it ever accepted).
- CI runs the suite on `windows-latest` (Node 24) as well.

### Fixed

- **`bsjs-git` 0.3.1: a bearer client's first `/gql` call no longer fails on its CSRF token** (ClickUp 1k5g91bq9ef). The
  token was read from `/csrf-token` in a session that was not signed in yet. The first bearer request then signed the
  session in, and the sign-in renewed it and dropped the token. On releases that check the token after that renewal
  (bkplayground on 26.11.09.00), that request got a 403 with no refreshed token, and `CsrfFetch` retried only a cached
  token or a 403 that carried a new one. So b6p 0.9.0 could not pull or publish: a pull stopped at "Could not switch the
  script to git publishing: HTTP 403". `CsrfFetch` now retries any 403 once, with a token read afresh from the
  signed-in session.

- **Overlapping persistence writes no longer drop each other** (ClickUp 86bczx1wj). Each
  `SharedFilePersistence.setSecret` / `deleteSecret` / `clearSecrets` loads the whole `secrets.enc`,
  changes one key and saves the whole file, and `set` / `delete` / `clearPublic` do the same with
  `state.json`. Two that overlapped in one process each loaded the same file, and the later save
  undid the earlier change: `SessionManager` re-saving `sessions` after a web response could write
  back a stale `bearerAuth`, and concurrent public writes could lose a key. They now run one at a
  time per file, each re-loading first. The file format and the atomic write-and-rename are unchanged. Across
  processes (the CLI beside the extension) writes are still last-writer-wins.

## [0.9.0] - 2026-11-12

### Added

- **Two packages in one repo** (npm workspaces, ClickUp CU-86bd2nrue). `packages/bsjs-git` is the new
  `@bluestep-systems/b6p-core-bsjs-git`: a browser- and Node-safe git client for BSJS scripts (isomorphic-git, file
  system injected, no Node built-ins). It clones, commits and pushes a script's draft branch through the platform git
  proxy, publishes via the existing `takeSnapshot` mutation, lists git history, reads trees and diffs, and reads the
  legacy script-history archive (`/api/v1/legacy-script-history`, saveState v0 and v1 parsed into one tree). This
  package, `@bluestep-systems/b6p-core`, keeps its name and now depends on it, re-exporting it as `bsjsGit`.
  Publishing sends the CSRF token and session cookie `/gql` requires; a browser bundle needs no polyfill (the package
  installs a `Buffer` shim).
- `GitSync` (`pullDraft`, `pushDraft`, `auditDraft`) and `resolveGitIdentity`, exported for consumers that drive git
  themselves.

### Changed

- **BREAKING: scripts are git-only** (ClickUp CU-86bd2nruw, stacked on CU-86bd2nrue). A script's draft folder is now
  the working tree of its git repo (`draft/` with its `.git`), and push, pull, audit and deploy run on
  `@bluestep-systems/b6p-core-bsjs-git` against the platform's git proxy. No `draft/` or `snapshot/` file is read or
  written over WebDAV any more (PROPFIND, PUT, ETag read-back and the platform-only cleanup are gone); only
  `declarations/` and the root `.gitignore` still come over WebDAV. Needs a server with the git proxy and publish
  (works on a server that has `enableGitPublishing`; the release that carries the legacy-history work also rejects
  WebDAV writes outright, so clients older than this one stop working against it).
  - `pull` clones the draft branch, or fetches and fast-forwards it. A local edit to a file the platform also changed is
    kept and reported in `keptLocalPaths`. A folder pulled before git (files, no repository) is bound to the repo as it
    stands.
  - `push` commits the working tree and pushes the draft branch; a snapshot push then publishes it and reads back that
    `master` is at the published commit. The platform's changes since the last sync are never overwritten without the
    one confirmation (as before), and a confirmed overwrite is a merge commit, so the platform's history stays.
  - `deploy` pushes the source draft to each target through a scratch clone; the source folder is never bound to a
    target.
  - **A script still publishing over WebDAV is switched to git on its first write, one way.** `PushResult.switchedToGit`
    and a warning say so. A pull asks first (safe answer first, so auto-confirm declines and the pull returns `null`)
    unless `enableGit: true` is passed; `PullResult.switchedToGit` reports it.
- **`PushResult` changed**: `historyRecorded` is removed; `commitSha` (the draft head on the platform), `publishedSha`
  (the published commit, snapshot only), `publishError` and `switchedToGit` are added. `liveVerified` now means the
  platform's `master` is at `publishedSha`, and `liveMismatches` lists the paths that differ when it is not. A caller that
  asks for a snapshot must treat `publishedSha === null` as a failure. `typeCheckDiagnostics`, `keptPlatformOnly`, `pushed`
  and the overwrite-declined error (`Err.OverwriteDeclinedError`, with `paths`) keep their meaning.
- **The commit author is never invented**: the `author` option of `push`, `pushCurrent` and `deploy`, else `git config
user.name`/`user.email` for the draft folder, else `GIT_AUTHOR_*`/`GIT_COMMITTER_*` from the environment, else a
  `GitIdentityError`, thrown before the compile and before the platform is touched.
- `PullResult` gains `switchedToGit`; `DeployConfig` gains optional `author` and `message`; `ScriptService.pull` gains
  `enableGit`; `B6PProviders` gains optional `gitFs` (default `node:fs`) and `gitEnv`.
- The classid-to-mutation registry in `ScriptKey` is the one in `bsjs-git` (only the JSP setup pages are kept here).

- Consents come before changes: a WebDAV script is switched (confirmed, or `enableGit`) before anything else, for a push as for a pull, and a folder is bound to the repo only after the overwrite confirmation, so a cancel leaves the folder and the script as they were. The mode is read first and decides the path (a read-only mirror of a WebDAV script is not a git script). `enableGit` is accepted by `push`, `pushCurrent`, `pull`, `pullCurrent` and `deploy` (config).
- A push refuses when the draft folder has another branch checked out, and only ever reports a commit that was pushed. The old script-root `.gitignore` rules that reached into `draft/` are carried into the repo's `info/exclude`, so files the old tool never uploaded are not committed. Symbolic links are never followed out of the draft folder (skipped with a warning; a pull whose incoming file would go through one is refused). A pull refuses to discard index-only changes and keeps ignored local files at paths the platform started tracking. A file the platform deleted is not brought back by a push without the overwrite confirmation. A confirmed audit-pull overwrite reads the fetched platform draft. Anything after a successful push (a malformed publish answer) comes back as `publishError` with the commit, never a throw. Deploy follows git's ignore rules (negations included).
- `bsjs-git` 0.2.0: `publish()` sends `expectedDraftSha` (the platform refuses with `DRAFT_MOVED`, `PublishDraftMovedError`); `commit(..., { force })`; `clone({ depth, singleBranch, ref })` with `deepen()`, `isShallow()` and `logPage()` (`shallowBoundary`); `gitMode()`, `currentBranch()`, `stagedOnlyChanges()`.

- `PushResult.publishRefusal` and `DeployTargetResult.publishRefusal` (`{ reason, withheld }`, from the server's `PUBLISH_REFUSED` extensions, every reason) beside the `publishError` message.
- A draft with no TypeScript source (a `.d.ts` declaration does not count) is exempt from the build manifest, on the client (none written) and in the stub's check.
- Fully clean (revised): only syntax errors, emit errors and global or option errors in the script's own sources make a build unclean; a semantic type error is a warning and does not block the manifest. Diagnostics in any `.d.ts` are ignored entirely, and `typeCheckDiagnostics` counts the script's own sources only. `PushResult` and `DeployTargetResult` gain `typeCheckErrors: { file, line, column, code, message }[]` (and the deploy result `typeCheckDiagnostics`).
- A snapshot push writes the build manifest only when the build is fully clean (spec §6): no error diagnostic in any project (a type error counts although `noEmitOnError` is off), no tsconfig configuration diagnostic, no `noEmit`, nothing skipped or withheld, nothing emitted outside the tree, and every project emitted something (`TranspileOutcome.fullyClean`, `uncleanReasons`, `buildUncleanReasons`). Otherwise an existing manifest is left exactly as it was (it is put back after the compile wipes the build folder), so a publish of the stale draft is refused.
- **Build manifest** (contract v1): a snapshot push (and deploy) writes `<outDir>/.b6p-build.json` in the same commit as the compiled output, after a successful build only (`PushOptions.externallyBuilt`/`DeployConfig.externallyBuilt` suppress it); `bsjs-git` `commit({ buildManifest })`, the manifest helpers and `PublishBuildStaleError`, `PublishBuildManifestMissingError`, `PublishBuildManifestInvalidError` (each with `withheld`).

### Removed

- `SnapshotHistoryRecorder` and the `addMapObjectEntries` history writes, which recorded every snapshot under the author
  `"unknown"`. The platform's legacy history archive is read through `bsjsGit.LegacyHistoryClient`; the git history is
  the history from here on.
- `verifyLiveSnapshot`, `cleanupUnusedUpstairsPaths`, `collectOverwriteCandidates`, `confirmOverwrites` and the types
  `LiveSnapshotCheck` and `OverwriteCandidate` from the exports, and the WebDAV upload and read-back methods of
  `ScriptFile` (`upload`, `putTo`, `readBackStatus`, `platformChangeAtRisk`, `getReasonToNotPush`, `snapshotUrl`).

### Fixed

- `tsconfig.tsbuildinfo` files are no longer tracked (a stale one stopped `tsc` from emitting `dist/` in a fresh checkout).

## [0.8.1] - 2026-10-20

### Fixed

- **A pull no longer stops at a file served with a weak numeric ETag**
  ([b6p-cli#35](https://github.com/Bluestep-Systems/b6p-cli/issues/35), ClickUp 86bcn314g). The
  platform sends files last saved before about May 2026 with `W/"<ms>-<id>"`, which matched none of
  the ETag patterns, so `ScriptFile.download()` threw `Err.EtagParsingError` (`Could not parse
upstairs etag`) and the pull ended there, before `declarations/` was refreshed. A weak numeric
  ETag is now handled like a strong one: it carries no content hash, so the integrity check is
  skipped (logged at debug), the file is written and its sync record kept. `getUpstairsHash()`
  already returned `null` for it and still does; audit and push read it as indeterminate, as before.
  SHA-512 ETags are checked exactly as before, and an ETag of any other shape still throws.

## [0.8.0] - 2026-09-25

### Fixed

- **A snapshot push no longer reports success while the previous version stays live.** Four gaps,
  each measured on a test org (ClickUp 86bbqnrtp, 86bb94f3j):
  - `ScriptFile.upload()` checked the `draft/` PUT but ignored the `snapshot/` PUT — the copy the
    runtime serves. A refused snapshot write now throws `Err.FileSendError` naming the URL. The sync
    record is written as soon as `draft/` lands, so the next push doesn't mistake that failure for
    a platform-side edit.
  - After a failed `snapshot/` write, a re-push uploaded nothing: the skip check compared `draft/`
    only, which already held the new bytes. A snapshot push now skips a file only when **both**
    copies match local, so re-pushing repairs a stale snapshot. `ScriptRoot.getPushableNodes(true)`
    follows the same rule.
  - The platform can accept a write (2xx) and still serve different bytes (an empty or cut-off
    `app.js` went live with exit 0). A snapshot push now reads every `snapshot/` copy it wrote back
    by ETag, re-sends a mismatch once, and if one is still wrong stops before cleanup and history
    with `liveVerified: false`. A copy that is missing (`404`) or can't be read back (another
    non-2xx) counts as wrong, not as unknown.
  - A compile that left `<build>/scripts/app.js` missing, or with no code, was published anyway. A
    blank or types-only `app.ts` compiles to just a source-map comment (and `export {};`), which
    went live as an empty `200`. The push now stops before any upload with `pushed: false`.
- **Declining an overwrite no longer leaves a push half done** (ClickUp 86bbjennm). The overwrite
  prompt came per file, mid-upload, so the files before the declined one were already written. The
  push now checks every file first and asks once, listing them all, before anything is uploaded.
- **The overwrite prompt no longer fires when nothing is at risk.** A missing sync record counted as
  a platform change on its own, so every new file, and every file never synced from this machine,
  asked "the upstairs file has changed". It now asks only when the platform has a `draft/` copy that
  differs from local and from the last sync here (or was never synced here). Files the push won't
  upload (ignored, declarations, already in sync) are never asked about.

### Changed

- **Prompts that overwrite or delete now put the safe option first — an empty answer or the CLI's
  `--yes` declines them** (ClickUp 86bc2h3ef). Implementations answer `options[0]` without a human
  choice, and two prompts put the destructive option there, so `--yes` overwrote platform edits and
  deleted platform-only files. Now: overwrite `[Cancel, Overwrite all]`, delete `[No, Yes]`
  (audit-pull already had `[Cancel, Sync]`). **Behaviour change:** a caller that relied on `--yes`
  or Enter to overwrite or delete now gets a declined push; overwriting takes an explicit answer or
  the new `overwrite` option.
- **Declines say what was kept and why, not how to go on.** A declined overwrite throws
  `Err.OverwriteDeclinedError` (a `UserCancelledError`) naming the files, instead of
  `User cancelled push due to upstairs file change`. Kept platform-only files are listed in a
  `prompt.warn` (was `info`, which machine-readable modes hide). How to confirm is the consumer's to
  say, so core's text names no flag or answer.
- **Request cost.** The up-front overwrite check adds one `HEAD` per uploaded file and saves one
  per file already in sync; a snapshot push adds one more per file (the `snapshot/` skip check or
  the read-back). For 3 changed and 7 unchanged files: a plain push makes 16 `HEAD`s (0.7.0: 20), a
  snapshot push 26 (0.7.0: 20). They run one at a time: `SessionManager` shares no login between
  concurrent requests, and each response re-saves the session to disk.

### Added

- **`PushResult.liveVerified: boolean | null`, `liveMismatches: string[]` and
  `keptPlatformOnly: string[]`.** `liveVerified` is `null` when no read-back ran (plain push, early
  abort), and also when a copy was served without a content hash, so `true` always means every
  copy was compared. `keptPlatformOnly` also lists files kept because the delete prompt threw with
  no answer (end of input, a dismissed dialog); such a throw no longer counts as a failed cleanup.
  The fields are required, so a consumer that builds a `PushResult` itself (a test double) must add
  them; code that only reads it is unaffected.
- **`ConfirmOptions { destructive?, safeOption? }`**, an optional third argument to
  `Prompt.confirm`. Existing `Prompt` implementations still compile.
- **`overwrite?: string[]` on `ScriptService.push` / `pushCurrent` / `executePush`**: draft-relative
  paths whose overwrite the caller confirms up front, so the push doesn't ask about them (e.g. from a
  consumer's flag, after the user approved the `paths` a declined push listed).
- **`Err.OverwriteDeclinedError`** with `paths`.
- On `ScriptFile`: `platformChangeAtRisk()`, `putTo(url)`, `readBackStatus(url)`,
  `static snapshotUrl(draftUrl)`, and an `overwriteConfirmed` option on `upload()`.
- Push helpers, exported for consumers and tests: `verifyLiveSnapshot` / `LiveSnapshotCheck`,
  `checkEmittedEntrypoint` / `EmittedEntrypointCheck`, `collectOverwriteCandidates` /
  `confirmOverwrites` / `OverwriteCandidate`, `cleanupUnusedUpstairsPaths`.

## [0.7.0] - 2026-08-24

### Fixed

- **`push --snapshot` now type-checks against the component's declarations instead of shipping
  un-type-checked JavaScript while reporting success.** The pre-publish transpile compiled
  `draft/scripts/app.ts` in isolation — it built its own file list from `draft/` and parsed the
  tsconfig with a stubbed `readDirectory`, discarding the `include` list. A draft tsconfig's `include`
  points at `../declarations/index.d.ts` (outside `draft/`), so every platform global (`B`, `console`,
  generated `MEFR_*`/`Record_*`, the `Bluestep` namespace, imported query globals) resolved to
  "Cannot find name"; the JS emitted anyway and the push reported success having checked only syntax.
  Since local `tsc` is forbidden, this push was the only type-check, so the failure was invisible.
  `ScriptTranspiler` now resolves the tsconfig's ambient `.d.ts` (`resolveDeclarationRootFiles`) and
  adds them to the program — the automatic equivalent of a hand-written `/// <reference … />`. Ambient
  `.d.ts` emit nothing, so the emitted-file set is unchanged.

### Added

- **`PushResult.typeCheckDiagnostics: number | null`** — the pre-publish type-check result for the
  platform-compiled draft-root code: `0` = clean, `> 0` = published with diagnostics (JS emitted and
  live, but not type-clean), `null` = no draft-root type-check ran (plain push, or a component whose TS
  all lives under nested client bundles). Diagnostics never block emit (the platform runs the emitted
  JS on GraalVM regardless, and local declarations may be incomplete); a snapshot with `> 0` prints the
  diagnostics loudly instead of "Snapshot complete!". Client-bundle (`static/`) diagnostics stay
  advisory and are excluded from the count, so a benign browser-global wall never fails a push.
- **`ScriptRoot.getDraftTsConfigPath()`** — the single source of truth for the draft-root tsconfig
  path, shared by `transpile` (which gates on it) and `findStaleClientBundles` (which excludes it).

### Changed

- **BREAKING (internal API):** `ScriptTranspiler.transpile()` and `ScriptRoot.compileDraftFolder()` now
  return a `TranspileOutcome` (exported from the package root) instead of `string[]` / `void`. No
  external consumer calls these directly — b6p-cli and the VS Code extension go through `executePush` —
  but the signatures changed.

## [0.6.1] - 2026-08-21

### Changed

- **Rolled back the TypeScript 7 type-checker; this package now builds and runs on one exact-pinned
  compiler, `typescript` 5.9.2.** The `typescript-7` alias (`npm:typescript@7.0.2`) and the `tsc7`
  script indirection are gone; `compile`, `watch` and `check-types` call `tsc` directly. No source
  changed — the tree type-checks clean on 5.9.2, 6.0.0-beta and 7.0.2 alike — so this is a toolchain
  change only. The published `dist/` is now emitted by 5.9.2; the suite runs against `dist/`, so that
  is covered.

  **Why.** This library compiles TypeScript _at runtime_: `push --snapshot` transpiles
  `draft/scripts/*.ts` in-process through `ScriptTranspiler`, so it needs the compiler as a library.
  TypeScript 7 cannot serve that. Its `typescript` entry point is only a version stub, the classic API
  (`createProgram`, `transpileModule`, `parseJsonConfigFileContent`, `sys`) is absent, and the
  replacement `typescript/unstable/sync` drives a per-platform native Go binary over JSON-RPC — 20
  optional dependencies located at runtime by `lib/getExePath.js`, unbundleable into the CLI's single
  `dist/cli.js` and its Node SEA binaries. TypeScript 7 additionally ships **zero** `lib.*.d.ts` files
  (the Go port embeds them) while the transpiler needs real lib files on disk.

  So type-checking with 7 while compiling with 5.9 at runtime bought build-time speed in exchange for
  a permanent two-compiler split, and it is the split — not the speed — that shaped the code: the
  `tsc7` indirection existed only because both packages declared a `tsc` bin, and the CLI's
  `copy-ts-libs` step had to resolve `typescript` from _this_ package's directory so the shipped libs
  matched the compiler that reads them.

  Going forward again needs a TypeScript that can compile **in-process**. The decision, the
  alternatives (including why not the 6.0 beta — there is no stable 6.x, and its 107 lib files against
  this runtime's 99 re-arm the mismatch hazard) and the trigger to revisit are recorded in
  `b6p-cli/docs/adr/0002-typescript-version-strategy.md`.

## [0.6.0] - 2026-08-21

### Fixed

- **`pull` no longer overwrites a locally-edited file it has previously synced** (ClickUp
  86bbdr4r0, reported against `draft/README.md`). `ScriptFile.download()` wrote the fetched bytes
  unconditionally; nothing between the gitignore check and the write looked at the local file, so
  local edits — including content the tooling itself scaffolded — were destroyed without a word.
  It now hashes the fetched bytes first and, when the local file has been edited since the last
  push/pull (its content hash no longer matches the recorded `lastVerifiedHash`) and the platform
  copy differs, **keeps the local copy** and reports it — one aggregated warning (capped at ten
  listed paths) emitted from the pull's `finally`, so it survives a pull that throws mid-loop. A
  kept file's metadata is left untouched, so `audit` keeps reporting the divergence; to take the
  platform copy, sync via an audit pull or delete the file and pull again.

  The guard deliberately does **not** prompt: `download()` runs once per file inside the pull
  loop, where a blocking stdin read can never complete non-interactively (a piped `pull` would
  hang and then exit 0 with a half-written tree and its deferred metadata batch unflushed), and a
  dismissed or mistyped answer would be indistinguishable from a deliberate choice.

  The protection is scoped, not absolute — the qualifier matters: a file with differing content
  but **no** metadata record still overwrites, as before. The record store is machine-local and
  routinely empty (fresh clone, new machine, cleared state), so guarding that case would make a
  first pull on such a machine write nothing at all. Files that are absent, identical, or
  unmodified-since-last-sync download exactly as before. Covered by
  `test/PullDivergenceGuard.test.js`.

  The ETag integrity check also moved **before** the write (it compares the fetched bytes rather
  than the just-written file), so a failed integrity check no longer leaves the local file already
  clobbered by the bad download. And the write itself is now **atomic** (temp sibling + rename,
  with a direct-write fallback if the rename fails): an interrupted pull can no longer leave a
  truncated file that the guard would misread as a local edit and keep forever — pre-guard, a
  re-pull repaired such a file, and atomicity preserves that property.

- **`pull` reports its outcome to machine consumers, and `auditPull` cannot silently authorize
  overwrites.** `ScriptService.pull`/`pullCurrent` now return a `PullResult`
  (`{ keptLocalPaths }`, exported from the package root; `null` when the pull aborted before
  fetching), so a CLI `--json` or an agent-facing tool can see that files were deliberately left
  unsynced instead of reporting unqualified success.

  `auditPull`'s confirmation puts **"Cancel" first**: prompt implementations answer with the first
  option on an empty answer and under non-interactive auto-confirm (the CLI's `--yes`), and this
  prompt authorizes overwriting locally-edited files — an auto-supplied answer is not a human
  decision. Non-interactive audit-pulls therefore decline the sync (delete-and-pull remains the
  non-interactive path to a platform copy). On a real confirmation, the overwrite is **scoped to
  exactly the files the user saw**: `pull`'s option is now `overwriteLocalPaths: string[]` (was
  `overwriteLocal: boolean`, never released) and `auditPull` passes the confirmed changed-file
  list — files audit could not compare (numeric/complex-ETag declarations, which it never listed)
  stay protected by the guard instead of being force-overwritten undisclosed.

- **Snapshot history survives the platform's post-upload version settling** (ClickUp 86bbed9wu).
  The second consecutive snapshot push to the same component failed to record its history entry
  with a server-side optimistic-locking rejection ("Unable to update BaseTable because of version
  mismatch: expected ver. N, actual ver. N+1") — the upload that just finished bumps the script
  object's version, and the bump can still be settling when the history mutation lands. The client
  sends no version anywhere, so there is nothing to refresh locally; waiting is the fix (running
  `b6p audit` between pushes "worked" purely as a delay). `SnapshotHistoryRecorder.record()` now
  retries the mutation with backoff (1s/2s/4s by default, injectable via a new `retryDelaysMs`
  option) when — and only when — the GraphQL error is a version mismatch, anchored on the
  optimistic-lock wording (`because of version mismatch` or a numbered `expected ver. N` clause) so
  an unrelated fatal error that merely contains the phrase "version mismatch" fails fast instead of
  burning the backoff; every other failure, including a non-2xx HTTP response, still throws on the
  first attempt. Covered by `test/SnapshotHistoryRetry.test.js`.

- **A snapshot push whose history step fails no longer claims "Snapshot complete!".** `executePush`
  swallowed the recorder error into a `[WARN]` line and printed the success message anyway, so the
  operator had no signal that no restore point exists for that snapshot. It now ends with an
  explicit warning saying the files were uploaded but the history entry was not recorded, and how
  to retry. For machine consumers, `executePush` (and `ScriptService.push`/`pushCurrent`) now
  returns a `PushResult` (`{ pushed, historyRecorded }`, exported from the package root; the
  service methods return `null` when the target-URL prompt was cancelled) so a CLI can exit
  non-zero or emit the failure in `--json` instead of relying on a human reading stderr. `pushed`
  is false — and must be checked first — when the push aborted before uploading anything (draft
  folder missing or empty): those paths print an error/notice but previously had no
  machine-readable signal at all, so a wrapper could mark a deploy green on a `--root` typo.

## [0.5.0] - 2026-08-12

### Fixed

- **`OrgCache` dropped its `store()` promises on the floor.** Both `cleanupOldEntries` and
  `cleanDuplicates` issued the write without awaiting it, so a rejected write surfaced as an
  unhandled rejection — from construction, and from the 1-day timer, which sat in no promise chain
  at all. The `catch` on the readiness promise did **not** cover this: it only ever saw a
  _synchronous_ throw. Both methods are now `async` and await the write, `whenReady()` consequently
  waits for the first cleanup write to land rather than resolving while it is in flight, and the
  timer path has its own handler so a failed scheduled sweep cannot end the process.

  The spec that was supposed to cover this used a synchronous throw and so passed against the
  leaking code; it now drives both failure shapes and asserts no `unhandledRejection` fires.

- **`B6PUri.stripDirectoryMarker` mishandled roots, backslashes and query strings.** As first
  written it trimmed trailing characters matching `path.sep` or `/`, which meant three things: it
  recognised `\` only when _running on Windows_, making every comparison built on it
  host-dependent — untenable in a repo whose specs drive Windows paths from POSIX hosts; it trimmed
  roots into different locations (`C:\` → `C:`, the drive-relative path; `file:///C:/` →
  `file:///C:`); and it could not see a marker that sat before a query or fragment, so
  `https://h/a/?x=1` and `https://h/a?x=1` — one directory, since `asDirectory()` preserves the
  query — keyed apart.

  It now treats `/` and `\` alike on every host, preserves roots, and for a hierarchical URL strips
  the marker from the _pathname_ so query and fragment survive.

- **The integrity check threw `crypto is not defined` on Node 18.** `ScriptFile.getHash()` called the
  ambient `crypto.subtle`, which Node only exposes unflagged from 19 — so on Node 18 every
  ETag comparison behind `push` and `audit` threw, while `package.json` declared `engines: >=18`.
  Pre-existing; it surfaced only because this release makes CI run the full suite instead of one
  spec file, and it failed on the first PR that did.

  Two changes: `getHash()` now imports `webcrypto` from `node:crypto` explicitly, so it no longer
  depends on which runtime exposes which global; and the **engines floor moves to `>=20`**, with
  Node 18 dropped from the CI matrix. Node 18 reached end-of-life in April 2025, so the old floor
  was claiming support that was neither tested nor working.

- **`b6p push` silently stopped warning about stale compiled client bundles.** Caught in review
  before merge; never released. An intermediate revision of this branch made `B6PUri.dirname` return
  a folder-marked URI. `TsConfig.folder()` is built from `rawUri.dirname`, so
  `ScriptRoot.findStaleClientBundles` began pushing a marker-terminated `sourceRoot`, and
  `selectStaleBundles`'s containment test — which uses `path.normalize`, and `path.normalize`
  **preserves** a trailing separator — compared every draft file against `"…/static" + sep + sep`.
  Nothing matched, so `newestSource` stayed `-Infinity`, every bundle was skipped, and the warning at
  `push.ts` never fired for either a plain or a snapshot push.

  `dirname` no longer marks. Both sides of the containment test additionally go through the new
  `B6PUri.stripDirectoryMarker`, so the comparison is correct regardless of which spelling reaches
  it. `test/StaleClientBundles.test.js` fed the pure helper hand-written unmarked roots, which is
  exactly why it could not see this; it now also drives a marked root.

- **`BearerAuthProvider.createNew()` accepted an empty token it would then reject.** `createNew`
  rejected only `undefined` (cancel), so an empty entry was stored and logged as "Token stored" —
  but `isBearerAuthParams` requires a non-empty token, so `hasCredentials()` immediately returned
  false and the next `authHeaderValue()` re-prompted. A user pressing Enter on the token box got an
  unbounded prompt loop with a success message each time. Empty is now treated as cancellation, the
  same as `undefined`. (`update()` still reads empty as "keep the current token" — there it has one
  to keep.) New in this release; the old `BasicAuthProvider` had no validator.

- **`OrgCache.dispose()` before the initial load leaked a self-rearming timer.** Introduced by the
  readiness fix below: deferring the first sweep onto the load meant `_cleanupTimer` was still null
  during the construction tick, so a `dispose()` in that window cleared nothing and the deferred
  sweep then armed a 1-day timer that re-armed itself forever. Bites a CLI path that constructs the
  core and hits `finally { core.dispose() }` immediately, or a fast extension deactivation.
  `dispose()` now sets a flag the sweep checks before arming.

- **Constructing `B6PCore` wiped the persisted org cache.** `OrgCache`'s constructor ran its
  expiry sweep synchronously, but `PublicPersistanceMap` loads asynchronously and _reassigns_ its
  backing object when the load lands. The sweep therefore iterated a still-empty map and `store()`d
  that emptiness over the real file. Reproduced against the compiled output: a cache holding one U
  became `{}` on disk after nothing but `new OrgCache(...)`.

  The damage was invisible. The in-memory copy arrived a moment later and looked correct for the
  rest of the session, so the cost only showed up as a later run paying a BlueHQ round trip for a U
  it had already resolved. Any local-only command (`b6p setup-url`) was enough to trigger it.

  The same reassignment discarded writes issued before the load: `getAnyBaseUrl` could miss, hit
  BlueHQ, `set()` the result, and have it dropped when the load replaced the object.

  `OrgCache` now exposes `whenReady()` and every public method awaits it before touching the map;
  the first sweep is chained onto the load rather than racing it. `findUCacheOnly` is synchronous
  and cannot await, so it now reports a miss (with a warning) rather than silently answering from
  an unloaded cache — callers should `await orgCache.whenReady()` first. Covered by
  `test/OrgCacheReadiness.test.js`.

- **`OrgCache` no longer rewrites the whole cache file when nothing expired.** The sweep's
  `store()` was unconditional, so every construction issued a full write. It now writes only when
  an entry actually aged out — one fewer rapid-fire write on the path that `SharedFilePersistence`
  already carries Windows lock-retry logic for. The partial-expiry path additionally passed
  `update: false` to `set()`, which otherwise stores on the spot and made the single write below it
  a second, redundant one.

- **`OrgCache`'s readiness promise can no longer reject.** Its own doc promised it "resolves — never
  rejects", but the chain had no `catch`. `whenReady()` genuinely never rejects; the sweep chained
  onto it reaches `Persistence.set`, and a consumer implementation that throws synchronously would
  have produced an unhandled rejection at construction — and left `ready` permanently rejected, so
  every gated method would reject for the rest of the process's life.

### Changed (breaking)

- **Script commands moved from `B6PCore` to `B6PCore.script`.** `B6PCore` is now a composition root
  for a headless SDK rather than a flat bag of script commands, so that further areas of platform
  functionality can be added as sibling services instead of accreting onto one class. Every
  script-management operation moved verbatim onto the new `ScriptService` (`src/script/ScriptService.ts`),
  reached as `core.script`:

  | Was                              | Now                                            |
  | -------------------------------- | ---------------------------------------------- |
  | `core.push` / `core.pushCurrent` | `core.script.push` / `core.script.pushCurrent` |
  | `core.pull` / `core.pullCurrent` | `core.script.pull` / `core.script.pullCurrent` |
  | `core.audit` / `core.auditPull`  | `core.script.audit` / `core.script.auditPull`  |
  | `core.deploy`                    | `core.script.deploy`                           |
  | `core.getSetupUrl`               | `core.script.getSetupUrl`                      |
  | `core.deriveWorkspacePath`       | `core.script.deriveWorkspacePath`              |
  | `core.getScriptFactory()`        | `core.script.getFactory()`                     |

  Behaviour is unchanged in every case; the call sites move and nothing else. `AuditResult` is now
  exported from `ScriptService` rather than `B6PCore` (the re-export from the package root is
  unchanged, so `import type { AuditResult } from "@bluestep-systems/b6p-core"` still resolves).
  Remaining on `B6PCore`: `updateCredentials`, `clearSessions`, `clearSettings`, `clearAll`, `report`,
  `getConfig`/`setConfig`, `checkForUpdates`, `dispose`, and the platform singletons it owns.

- **`B6PCore` no longer implements `ScriptContext`** — it _builds_ one and holds it as
  passes it to `ScriptService`, and does not expose it. Consumers that passed a `B6PCore` where a
  `ScriptContext` was expected (e.g. `new ScriptFactory(core)`) must construct their own bundle from
  the providers they already hold — core deliberately offers no accessor, since publishing one would
  restore the service-locator this change removes. `core.script.getFactory()` covers the common case
  of wanting a `ScriptFactory`.

  The `implements` relation was the defect. `ScriptContext` is a dependency bundle for the script
  tree, but making the orchestrator satisfy it meant the interface tracked _B6PCore's_ growth rather
  than the tree's needs — every field added to the orchestrator became a candidate for leaking in.
  Holding the bundle instead of inheriting its shape also severs the construction cycle in which
  `B6PCore` both assembled the script tree and was a member of it.

- **`ScriptContext.auth` and `ScriptContext.getScriptFactory()` removed.** Both had zero readers under
  `src/script/` — measured, not assumed. `auth` is consumed only by `SessionManager`, which holds the
  provider directly; it lost its last script-tree reader when `SnapshotHistoryRecorder` stopped
  deriving an author from the credentials. `getScriptFactory()` was never called through the interface
  at all: `ScriptRoot` mints its own factory from the context it already holds, because asking the
  bundle to return something that closes over the bundle is circular. Both were on the interface only
  because `B6PCore` happened to expose them.

  A consumer supplying its own `ScriptContext` adapter loses these two obligations. It does **not**
  come out strictly smaller overall, though: `progress` was added to the bundle in the same release
  (see the `PlatformContext` entry below), so the net change is −2/+1 and an existing adapter needs
  `progress` added.

- **`ScriptContext` now extends the new `PlatformContext`, and absorbs `progress`.** The bundle had
  mixed two categories that scale differently: platform-generic members (`fs`, `sessionManager`,
  `logger`, `prompt`, `isDebugMode()`) and script-specific ones (`scriptMetadataStore`, `orgCache`,
  `typescriptLibDirs`). With one flat interface per subsystem, a second service would restate five
  of the eight, `B6PCore`'s constructor would grow a second literal repeating them, and adding a
  provider would mean editing every one.

  `PlatformContext` (`src/PlatformContext.ts`, exported from the package root) is now the shared
  half, built once in `B6PCore` and spread into each subsystem's bundle. `ScriptContext` extends it
  with the three script-specific members. The member set a consumer must supply is unchanged apart
  from `progress`.

  `progress` moved **into** the bundle. It had a reader under `src/script/` (`push.ts`), which is
  the stated membership test, yet was threaded separately — so the rule and the code disagreed.
  `ScriptService`'s constructor is now `(ctx: ScriptContext)` rather than `(ctx, progress)`, and
  `executePush` no longer takes a `progress` option.

- **`B6PCore.fs`, `.persistence`, `.prompt`, `.logger` and `.progress` are private.** They were
  verbatim re-publications of objects the consumer had just passed in, and they made the class a
  service locator: a subsystem could reach `core.persistence` instead of receiving a bundle.

  They also falsified this class's own documentation. The 0.5.0 work removed `implements
ScriptContext` and the doc comment claimed the class "deliberately does not implement any of the
  interfaces it hands out" — but `const ctx: ScriptContext = core` still type-checked, because
  these fields supplied every member. TypeScript is structural: dropping the clause removed the
  declaration, not the conformance. Making them private is what makes the claim true, and it is
  now verified rather than asserted. Still public: `auth`, `sessionManager`, `scriptMetadataStore`,
  `orgCache`, `updateService`, `script` — the objects core _builds_, which a consumer cannot reach
  any other way.

- **Basic auth replaced by bearer auth.** `BasicAuthProvider` and `BasicAuthParams` are gone,
  superseded by `BearerAuthProvider` and `BearerAuthParams` (`{ scheme: "bearer"; token: string }`). The
  provider holds a single opaque access token, prompted from the user and kept in secret storage under
  the key `bearerAuth`, and renders `Authorization: Bearer <token>`.

  The method surface carries over unchanged — `authHeaderValue`, `getOrCreate`, `createNew`, `update`,
  `clear` and `hasCredentials`. `B6PCore.updateCredentials()` and `clearAll()` keep their signatures.
  `SessionManager` is untouched: it consumes only `AuthProvider.authHeaderValue()`, so the bearer token
  bootstraps the cookie session exactly where the basic credentials used to.

  `BearerAuthProvider.getOrCreate()` now parses and validates what it reads out of secret storage
  instead of asserting it. A value that is not well-formed `"bearer"` params is logged, discarded and
  treated as absent, so the caller is re-prompted rather than sending a header of `"Bearer undefined"`.
  `hasCredentials()` shares that check, so it never reports credentials that `getOrCreate()` would
  immediately throw away.

  **There is no migration path, by construction** — a bearer token cannot be derived from a stored
  username and password. On first use after upgrading, the user is prompted for a token. To avoid
  leaving the old credential pair sitting in secret storage indefinitely, `BearerAuthProvider.clear()`
  also deletes the legacy `basicAuth` key, so `B6PCore.clearAll()` purges it.

  Removed with it: `AuthTypes.BASIC_PREFIX` (already dead — `BasicAuthProvider` hardcoded its own
  `"Basic "` literal and never referenced the constant) and the unreferenced `PrivateKeys.BASIC_AUTH`
  enum member.

- **`Auth` renamed to `AuthProvider`, made generic, and widened to the whole credential lifecycle.**
  It was `Auth { authHeaderValue() }`; it is now `AuthProvider<T extends AuthParams>` and additionally
  declares `getOrCreate`, `createNew`, `update`, `clear` and `hasCredentials`. `T` is the scheme's
  credential shape and occurs only in return position, so the interface is covariant in it — an
  `AuthProvider<BearerAuthParams>` is assignable to `AuthProvider<AuthParams>`, which is how core holds
  the general type while a concrete scheme supplies the specific one.

  It is also now actually exported from the package root. Every other provider interface was already in
  `index.ts`'s `export type { … } from "./providers"` block; `Auth` was omitted, which made it awkward
  for a consumer to type its own implementation. Type-only.

- **`B6PCore.auth` is typed `AuthProvider<AuthParams>`**, not the concrete provider class. Consumers
  reaching for bearer-specific members through that field must now hold a `BearerAuthProvider`
  reference of their own. (`ScriptContext.auth` was likewise retyped, then removed outright — see
  above.)

- **`B6PUri.fromUrl` is renamed `B6PUri.fromString`**, and it now **parses and canonicalizes** its
  argument (`new URL(url).href`) instead of storing the string verbatim. Two consequences for
  consumers:

  - A malformed URI now throws `TypeError` (`ERR_INVALID_URL`) at the `fromString` call rather than at
    the first `fsPath` / `scheme` / `joinPath` access an arbitrary distance downstream.
  - Distinct spellings of one resource now converge. `fromString("file:///a b")`,
    `fromString("file://localhost/a%20b")` and `fromFsPath("/a b")` previously produced three unequal
    `B6PUri`s that `equals` reported as different and that keyed apart in any `Map` over `toString()`
    (as `MockFileSystem` uses). They are now one value.

  Canonicality is what makes `equals` equality-of-denotation rather than equality-of-spelling; it was
  previously an invariant of `fromFsPath` only, though the class doc claimed it for both.

  Note that the trailing-separator **folder marker** survives canonicalization and remains
  significant: `file:///a/b` and `file:///a/b/` denote a file and a folder respectively, and are
  still — correctly — unequal. See `B6PUri.isDirectoryMarked` below.

### Added

- **`B6PUri.isDirectoryMarked` and `B6PUri.asDirectory()`** — first-class handling of the
  trailing-separator folder marker that `ScriptFactory.createNode` uses as its _only_ folder signal
  (it cannot touch the filesystem, so a path is classified by shape alone).

  `isDirectoryMarked` tests the URL pathname, which matches `createNode`'s `fsPath.endsWith(path.sep)`
  for `file://` URIs but also works on the WebDAV / HTTP URIs whose `fsPath` would throw.
  `asDirectory()` applies the marker, is idempotent, returns `this` when the marker is already present,
  and preserves query and fragment (appending to the href would not).

  Together they replace the hand-rolled `joinPath("/")` / `path.join(p, "/")` idiom that four sites
  used to re-establish the marker after `joinPath` drops it. All four are migrated: `ScriptRoot`
  (the `rootUri` constructor and `getAsFolder`), `ScriptFolder.flattenDirectory`, and `push.ts`.
  Behaviour at those sites is unchanged — `asDirectory()` is asserted equal to the `joinPath("/")`
  idiom it replaces — but the intent is now stated rather than spelled out in path arithmetic.

- **`ScriptService`** (`src/script/ScriptService.ts`), exported from the package root, holding the
  script-management command surface listed above. Its constructor takes a single `ScriptContext`
  (which now carries `progress` — see below) and it holds no reference to the orchestrator, so a
  consumer can construct one directly against its own context.

- **`DeployConfig`**, the JSON shape consumed by `deploy`, is now a named exported interface rather
  than being declared inline inside the method body.

- **`PlatformContext`**, the shared half of every subsystem's dependency bundle. See the
  `ScriptContext` entry above.

- **`OrgCache.whenReady()`**, so a caller can await the initial load before using the synchronous
  `findUCacheOnly`.

- **The auth scheme is injectable**: `B6PProviders` gains an optional `auth?: AuthProvider<AuthParams>`.
  When absent, `B6PCore` constructs a `BearerAuthProvider` over the supplied `persistence`, `prompt`
  and `logger` exactly as before, so existing consumers need no change. Supplying it lets a consumer
  authenticate by any scheme it likes — core only ever asks for an `Authorization` header value and
  drives the lifecycle through the interface, and never inspects the credentials themselves.

- **`AuthParams`**, the base every scheme's credential shape extends, carrying a `readonly scheme:
string` discriminant. The discriminant is what makes the base load-bearing: TypeScript is structural,
  so an empty base would be the top object type and `T extends AuthParams` would admit every non-nullish
  type, including `string` and `() => void`. With `scheme` present the constraint binds, concrete params
  form a discriminated union, and a provider can verify what it read back out of storage.

### Changed

- The push implementation module moved from `src/push.ts` to `src/script/push.ts`, joining the rest of
  the script subsystem. `executePush` is still exported from the package root, so the import path
  consumers use is unchanged.

- `ScriptFactory.createNode` no longer branches on whether the basename contains a `.`. Both arms of
  that test returned `new ScriptFile(uri, sr)`, so it decided nothing. A trailing separator is now
  documented as the only folder signal. The branch was deleted rather than completed — classifying an
  extensionless path as a `ScriptFolder` would be a real behaviour change, and this method cannot
  touch the filesystem to find out. No behaviour change.

- **Snapshot history no longer records an author.** `SnapshotHistoryRecorder` derived the `author`
  field from the stored basic-auth username; a bearer token is opaque and exposes no client-readable
  identity, so the field is now the literal `"unknown"`. This is a data-fidelity regression, not a
  cosmetic one: `author` lives inside the client-composed `historyKey` blob rather than a schema field,
  so the server cannot backfill it. Restoring it needs an identity source — a `/whoami`-style lookup
  against the token, or the login response carrying the principal into `SessionData`.

- **Provider interfaces lost their `I` prefix**: `IFileSystem`, `IPersistence`, `IPrompt`, `ILogger`,
  `IProgress` and `ILockDiagnoser` are now `FileSystem`, `Persistence`, `Prompt`, `Logger`, `Progress`
  and `LockDiagnoser`. `LockHolder`, `FileStat`, `ProgressTask` and `B6PProviders` were already
  unprefixed and are unchanged; `Auth` was renamed separately (see below). These are type-only exports,
  so a consumer's fix is limited to its `import type` lines and `implements` clauses — no runtime
  behaviour changed.

  The prefix existed only to satisfy a `naming-convention` rule from the typescript-eslint stack
  removed below; with the rule gone the convention no longer had anything holding it up, and it was
  inconsistent with the rest of the exported surface. `LockDiagnoser` shipped as `ILockDiagnoser` in
  0.4.0 and is renamed here in the same sweep rather than being left as the sole `I`-prefixed name.

- The CI and publish `Lint` step is replaced by **`Format check`** (`npm run format-check`), and
  `prepublishOnly` now runs `format-check` in place of `lint`. Prettier was previously not gated
  anywhere, so this is a net increase in enforcement: the removed step could not fail, the new one can.

- **`noImplicitOverride` is now on** (in `tsconfig.base.json`, alongside the other strictness flags).
  A member that overrides a base-class member must say `override`, so a base-class rename can no
  longer silently orphan an intended override into a new, never-called method. Four existing sites
  were annotated: `ScriptFile.delete`, and `ScriptFolder`'s `equals` / `path` / `uri`.

- **CI now runs the whole test suite, and the publish workflow runs it at all.** `ci.yml`'s `Test`
  step invoked `node test/DownstairsPathParser.test.js` directly, so seven of the eight specs — every
  one added in 0.3.1 and 0.4.0, including the `SharedFilePersistence` rename-retry and
  `ScriptMetaDataStore` write-coalescing coverage — never ran on a pull request. `publish.yml` had no
  `Test` step whatsoever, so a tagged release could reach npm with zero specs executed. Both now run
  `npm test`. Note the suite is **not** globbed: a new `test/*.test.js` runs only once it is added by
  hand to the `test` script in `package.json`.

- The repo now builds and type-checks with **TypeScript 7** (`tsc` from the native Go compiler),
  installed as the aliased devDependency `typescript-7` (`npm:typescript@7.0.2`). Emitted `.js` and
  `.d.ts` are byte-identical to the 5.9 output; only `.js.map` mappings differ. Full-project
  `check-types` drops from ~1.3s to ~0.13s.
- **`typescript` is now a runtime `dependency`, pinned exactly to `5.9.2`** (previously a floating
  `^5.9.2` devDependency). `ScriptTranspiler` and `TsLibResolver` import the TypeScript compiler API
  (`ts.createProgram`, `ts.parseJsonConfigFileContent`, `ts.sys`) at runtime, so it was never really a
  dev-only dependency. TypeScript 7 does **not** expose that API — its `typescript` entry point resolves
  to a version stub, and the replacement `typescript/unstable/sync` API drives a native Go child process
  over JSON-RPC, which cannot be bundled into the CLI's SEA binary. The transpiler therefore stays on
  the classic 5.9 API, pinned so a consumer's own TypeScript upgrade cannot move it: npm nests
  `typescript@5.9.2` under `node_modules/@bluestep-systems/b6p-core/` when the consumer's top-level
  `typescript` differs.

- **`ScriptFolder.contains()` returned `false` for genuine children of a directory-marked folder**,
  which made every `createFamilial()` call throw `"not a sibling within the same script root"`.

  The comparison built its prefix as `thisPath + path.sep`. On a marked path that doubles the
  separator — `/a/b/` + `/` = `/a/b//` — and no child path starts with that. The receiver in both
  `ScriptFile.createFamilial` and `ScriptFolder.createFamilial` is `ScriptRoot.getAsFolder()`, whose
  URI is marked, so the guard rejected every sibling it was asked about. Both sides of the comparison
  now have the trailing marker removed first, so a marked and an unmarked spelling of one directory
  compare equal. A filesystem root (`/`, `C:\`) is left alone rather than stripped to nothing.

  This predates the `B6PUri.dirname` change below and was reachable from consumers only —
  `createFamilial` has no callers inside core, which is why the suite never caught it.

- **`B6PUri.stripDirectoryMarker(p)`** — the one definition behind every marker-insensitive
  comparison: `ScriptFolder.contains`/`equals`, `ScriptRoot.selectStaleBundles`'s containment test,
  and `MockFileSystem`'s entry keys. It sits beside `isDirectoryMarked` / `asDirectory` on purpose:
  a comparison rule that disagrees with the API producing the marker is how the regression below
  happened. A filesystem root (`/`, `C:\`) is left alone.

  `B6PUri.dirname` **does not** carry the folder marker. An intermediate revision of this branch made
  it `.asDirectory()`-marked, on the reasoning that its result is a directory in every case by
  construction. That broke `b6p push`'s stale-client-bundle warning outright — see **Fixed** above —
  and the misclassification it was guarding against (`ScriptFactory.createNode` treating a parent
  directory as a `ScriptFile`) is unreachable from any of the six call sites, every one of which
  either calls `createFolder` explicitly or takes `.fsPath`. A caller that wants the marked spelling
  asks for it with `.asDirectory()`.

### Security

- Raised the `fast-xml-parser` floor from `^5.5.6` to `^5.10.1`, above the range affected by
  [GHSA-8r6m-32jq-jx6q](https://github.com/advisories/GHSA-8r6m-32jq-jx6q) (high; repeated `DOCTYPE`
  declarations reset entity-expansion limits). Versions `5.9.3`–`5.10.0` are affected, and the old
  `^5.5.6` floor let a consumer's existing lockfile stay pinned inside that window. b6p-core reaches
  `XMLParser.parse` on server-controlled WebDAV `PROPFIND` responses in [src/script/push.ts](src/script/push.ts) and
  [src/data/ScriptUrlParser.ts](src/data/ScriptUrlParser.ts), both with default options
  (`processEntities: true`).

  Practical impact here looks low: on the affected 5.9.3, nested entity definitions are not expanded at
  all (an entity whose value references another entity is left literal at every depth), so the usual
  billion-laughs amplification did not reproduce in local testing. That is not a clearance — it only
  means no exploit path was demonstrated from these two call sites — so the floor was raised anyway,
  which costs nothing. On 5.10.1 a repeated-`DOCTYPE` document is rejected outright with
  "Multiple DOCTYPE declarations found."

### Removed

- **`B6PCore.typescriptLibDirs`**, the public field. It was a pass-through with no reader: core copied
  `providers.typescriptLibDirs` onto itself and then only ever read it back out to build the script
  context. It is now read straight from `providers` into that context. The provider option
  `B6PProviders.typescriptLibDirs` is unchanged and still the way a consumer supplies lib directories;
  only the redundant mirror on the instance is gone.

  For the record on what that option does, since the chain is long: it is consumed at exactly one
  place, `ScriptTranspiler.createProgram`, which hands it to `TsLibResolver.resolveLibDir` as
  `explicitDirs` and overrides the compiler host's `getDefaultLibLocation` / `getDefaultLibFileName`.
  It is reached only from `ScriptRoot.compileDraftFolder()` — i.e. **snapshot pushes only**. It exists
  because TypeScript's default host finds `lib.*.d.ts` via `dirname(__filename)`, which points inside
  the consumer's bundle once b6p-core is bundled, where no libs live.

- **`ScriptFactory.setDefaultContext()` and the five `static` `create*` shims**
  (`ScriptFactory.createNode` / `createFolder` / `createFile` / `createScriptRoot` / `createTsConfig`),
  along with the module-scoped mutable `_defaultCtx` they read through. Nothing in this package called
  any of them.

  It was a service locator sitting on top of the one `ScriptContext` just stopped being: the factory's
  behaviour depended on whether some unrelated code had called the registration method first, so a
  static `createFile(...)` either worked or threw at runtime depending on process-global state, and two
  contexts alive at once (a test double alongside a live core) could not be kept apart. Its stated
  purpose — "backwards compatibility with callers that don't have direct access to a `ScriptContext`" —
  no longer describes anything: a caller that needs a factory asks `core.script.getFactory()`, and
  one building its own script tree constructs a `ScriptContext` from the providers it already holds.

  Callers construct a bound factory instead: `core.script.getFactory()`, `scriptRoot.factory`, or
  `new ScriptFactory(ctx)`.

- **ESLint** (`eslint`, `@typescript-eslint/eslint-plugin`, `@typescript-eslint/parser`, and
  `eslint.config.mjs`). All five configured rules were severity `"warn"` with no `--max-warnings`, so
  `npm run lint` exited 0 regardless of violations — the `Lint` step in `ci.yml`, `publish.yml`, and
  `prepublishOnly` could never fail, and `src/` carried zero `eslint-disable` comments because the
  config had never refused anything. The config was also not type-aware (no `parserOptions.project`),
  so the typescript-eslint stack contributed exactly one cosmetic rule (`naming-convention` on
  imports). Of the rest, `semi` duplicated Prettier's `"semi": true`, and `curly` / `eqeqeq` /
  `no-throw-literal` were advisory-only. Cost: 79 of 93 installed packages (85%) and 22MB.
  Dev install is now 14 packages / 67MB.

## [0.4.0] - 2026-07-23

### Fixed

- `SharedFilePersistence.atomicWrite` now retries `fs.rename` on transient Windows lock errors
  (`EPERM`/`EBUSY`/`EACCES`) with exponential backoff (up to 7 attempts, ~2.55s) instead of failing on
  the first error. This is the race that killed `pull` near the end (~21/23) when real-time AV /
  ransomware protection, file sync, an editor, or a second `b6p` process momentarily held `state.json`
  open. The temp file is best-effort cleaned up on failure exits, so failed writes no longer leave `.tmp`
  residue behind. Non-lock errno values are still thrown immediately.
  ([#8](https://github.com/Bluestep-Systems/b6p-core/issues/8))

### Added

- New injectable `ILockDiagnoser` provider (with `LockHolder`), injected via the
  `SharedFilePersistence` constructor. When rename retries are exhausted, core calls the diagnoser
  (best-effort, never throws) to annotate the error with the processes holding the file — or, when no
  user-mode process holds it, a hint that a filesystem minifilter (e.g. Sophos CryptoGuard) is likely
  intercepting the rename. The OS-specific implementation lives in the consumer (CLI / extension).

### Changed

- `pull` now coalesces the per-script metadata writes into a single atomic write at the end of the run
  instead of rewriting `state.json` once per script. This reduces the rapid write burst that trips
  antivirus/ransomware heuristics in the first place, while keeping atomic temp-file + rename semantics
  (no partial-write risk) and without any blocking write debounce. Backed by a new `update` flag on
  `PersistablePseudoMap.set` and `beginBatch()` / `flush()` on `ScriptMetaDataStore`.

## [0.3.1] - 2026-07-21

Fixes two `push` bugs around freshly-pulled MergeReport components that ship a `static/` bundle
([b6p-cli#9](https://github.com/Bluestep-Systems/b6p-cli/issues/9)).

### Fixed

- `push` no longer aborts on a `static/` sub-project whose `tsconfig.json` has an empty (`""`) or
  missing `outDir`. `TsConfig.getBuildFolder()` treated an empty string as "not specified" and threw
  `MissingConfigurationError`, aborting the whole pre-push build with a bare `outDir not specified`. It
  now falls back to the transpiler's own default build folder (`.build`) via the new
  `TsConfig.resolveOutDir()`. `.build` (not `.`) is deliberate: it keeps a source `.ts` out of "its
  respective build folder", so the file stays eligible for transpile and the collision-prompt logic is
  unaffected. Normalizing on pull was rejected — it would rewrite platform-served content and make
  `audit` report the file as changed on every run. A fresh MergeReport static bundle can arrive with an
  empty `outDir` from the platform's creation scaffold, which previously blocked every push.

### Added

- Loud stale-client-bundle warning on `push`. `b6p push` does not transpile client TypeScript, and the
  platform serves a MergeReport `static/` bundle's compiled `static/.build/script.js` verbatim rather
  than recompiling `static/script.ts` server-side (verified against a live org). Editing only the source
  therefore silently shipped stale client JS. `ScriptRoot.findStaleClientBundles()` (with the pure,
  unit-tested `ScriptRoot.selectStaleBundles()`) now flags any nested tsconfig sub-project whose newest
  source `.ts`/`.tsx` is newer than the newest compiled `.js` in its build folder, and `executePush`
  emits a loud warning for each — on both plain and snapshot pushes. The draft-root tsconfig (which
  governs platform-compiled `scripts/*.ts`) is excluded, so it never false-fires.
- `deleteBuildFolder()` routes its "build folder doesn't exist yet" note through the logger instead of
  `console.log`, keeping `--json` stdout clean.
- Regression tests: `test/TsConfigBuildFolder.test.js` and `test/StaleClientBundles.test.js`.

## [0.3.0] - 2026-07-08

### Fixed

- `audit` no longer reports declaration/library files (`declarations/index.d.ts`,
  `console.graal.d.ts`, `scriptlibrary.d.ts`, …) as changed on every run, even right after a clean
  pull ([#4](https://github.com/Bluestep-Systems/b6p-core/issues/4)). Those files are served with
  numeric/complex ("memory document") ETags rather than SHA-512 content hashes, so `getUpstairsHash`
  returns `null` and the old comparison (`localHash === null`) was always a mismatch. Audit now uses
  the new `ScriptFile.currentIntegrityStatus`, which reports such files as `"indeterminate"` and skips
  them (mirroring `download`, which already skips integrity verification for those ETag classes)
  instead of flagging a difference it cannot substantiate. Push behavior is unchanged.
- `getSetupUrl` (the `b6p setup` command) always failed with "No stored metadata found … Pull the script
  first", even immediately after a successful pull and even when `audit`/`push` worked on the same file.
  Two stacked defects: (1) it read metadata from a raw `scriptMeta.<name>` persistence key that nothing
  writes, instead of the `ScriptMetaDataStore` (keyed by `U` + `scriptName`) that `pull` populates and
  `audit`/`push` consume; and (2) the persistence-backed maps load from `state.json` asynchronously, so a
  synchronous read before that load lands sees an empty store — `getSetupUrl` was the first command to
  read metadata without a prior `await` to mask it. `getSetupUrl` now resolves via the shared store and
  `ScriptKey.buildSetupUrl`, and the store load is awaited before lookups.

### Added

- `ScriptFile.currentIntegrityStatus` — tri-state integrity check (`"match"` / `"mismatch"` /
  `"indeterminate"`) distinguishing a genuine content difference from the absence of a comparable
  upstairs content hash. `currentIntegrityMatches` now delegates to it.
- Regression tests for audit integrity status (`test/AuditIntegrity.test.js`).
- `PublicPersistanceMap.whenReady()` / `ScriptMetaDataStore.whenReady()` — await completion of the
  asynchronous initial load from persistence before reading the map synchronously. Awaited by
  `ScriptRoot.getMetaData` / `modifyMetaData` and the pull conflict-check, hardening `audit`/`push`
  (previously correct only by timing) alongside the `setup` fix.
- Regression test for `getSetupUrl` covering URL resolution from stored metadata and the no-metadata
  error path, exercising the readiness await.

## [0.2.0] - 2026-07-07

### Fixed

- Bundled-TypeScript library resolution: when b6p-core is bundled into a consumer (the CLI's single
  `dist/cli.js` or its SEA binary), TypeScript's default host resolved `lib.*.d.ts` via
  `dirname(__filename)` — the bundle directory, where those files don't exist — so the snapshot-push
  transpile failed on every project with "File 'lib.esnext.d.ts' not found" cascading into "Cannot find
  global type 'Array'". `ScriptTranspiler` now supplies a `CompilerHost` that resolves the lib directory
  independently of `__filename` (via the new `TsLibResolver`).
- `skipLibCheck` was silently dropped when parsing a project's `tsconfig.json`, so a legitimate
  `lib: ["dom", "WebWorker"]` config produced spurious lib-vs-lib conflicts. Transpile invariants
  (`skipLibCheck`, `listEmittedFiles`, `noEmitOnError: false`) are now forced onto the parsed options.
- The transpile step is now an enforced emit gate: type diagnostics are advisory (logged as warnings and
  no longer block the push), but a genuine emit failure throws so a push cannot proceed with missing
  JavaScript.

### Added

- `TsLibResolver` (public export) — locates TypeScript's `lib.*.d.ts` directory from consumer-supplied
  directories or the project-local `node_modules/typescript/lib`, without relying on `__filename`.
- `B6PProviders.typescriptLibDirs` — optional directories the consumer ships/extracts its `lib.*.d.ts`
  to, searched before the project-local typescript install (needed for bundled CLI / SEA runs).
- Regression tests for lib-directory resolution and the bundled "broken vs fixed" host behavior.

## [0.1.1] - 2026-06-24

### Fixed

- Windows drive-letter paths (`C:\…`) were mangled by `DownstairsPathParser`: the parser prepended a
  bogus separator before the drive letter, corrupting every path derived from the script root. Now uses
  `path.parse().root` to preserve the real filesystem root on all platforms.

### Added

- Unit tests for `DownstairsPathParser` covering Windows drive-letter paths, POSIX absolute paths,
  relative paths, and `getShavedName()` / `equals()` behaviour.

## [0.1.0] - 2026-06-23

Initial standalone release. Extracted (with history) from the former
`bsjs-push-pull` monorepo into its own repository and published to the public npm registry.

### Added

- Self-contained build, lint, type-check, and format tooling (`tsconfig.base.json`, `eslint.config.mjs`,
  `.prettierrc`) so the package builds independently of the old monorepo root.
- CI workflow (`.github/workflows/ci.yml`) validating type-check, lint, and compile on PRs and pushes.
- Publish workflow (`.github/workflows/publish.yml`) — tag `v*.*.*` → `npm publish --provenance
--access public` to the public npm registry.
- Committed `.npmrc` pinning the `@bluestep-systems` scope to `registry.npmjs.org`.

### Changed

- Decoupled from VS Code's ambient `Thenable<T>` global (previously available only via the monorepo's
  hoisted `@types/vscode`); persistence APIs now use the standard `PromiseLike<void>`. Type-only change,
  no runtime impact.
- Dropped `declarationMap` from the build (kept `.d.ts` declarations) to avoid published source-map
  references to `src/`, which is not shipped.
- `package.json` prepared for public publishing: removed `private`, added `publishConfig.access: public`,
  `repository`, `engines`, and a `prepublishOnly` build gate.
