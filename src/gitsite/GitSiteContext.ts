import type { PlatformContext } from "../PlatformContext";

/**
 * The dependency bundle of the GitSite subsystem ({@link GitSiteService}): the shared {@link PlatformContext} and
 * nothing more. The service talks to an org's `/gql` through `sessionManager` and reports deploy progress through
 * `logger`; it reads no files and keeps no store. It is a bundle that is held, never implemented; see
 * {@link PlatformContext}.
 * @lastreviewed null
 */
export interface GitSiteContext extends PlatformContext {}
