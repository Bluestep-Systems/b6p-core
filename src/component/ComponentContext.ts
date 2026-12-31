import type { PlatformContext } from "../PlatformContext";

/**
 * The dependency bundle of the component subsystem ({@link ComponentService}): the shared {@link PlatformContext} and
 * nothing more. The service talks to an org's `/gql` through `sessionManager` and reports build progress through
 * `logger`; it reads no files and keeps no store, so there is nothing to add to the shared half. It is a bundle that
 * is held, never implemented; see {@link PlatformContext}.
 * @lastreviewed null
 */
export interface ComponentContext extends PlatformContext {}
