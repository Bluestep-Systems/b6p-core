import { graphQlString, SCRIPT_PUBLISH_TYPES } from "@bluestep-systems/b6p-core-bsjs-git";
import { ApiEndpoints, Http, MimeTypes } from "../constants";
import { Err } from "../Err";
import type { SessionManager } from "../session/SessionManager";
import { ScriptKey } from "./ScriptKey";

/**
 * A script named by its git repo: the site it is on and its id there.
 * @lastreviewed null
 */
export interface ScriptRepoAddress {
  /**
   * The site's origin, such as `https://org.example.net` (no trailing slash, never a user name or token).
   * @lastreviewed null
   */
  readonly origin: string;
  readonly key: ScriptKey;
}

/**
 * The ways to name a script, for the errors about an address that is none of them.
 * @lastreviewed null
 */
const ADDRESS_FORMS =
  "a script's file folder (https://<site>/files/<number>/), its git clone URL (https://<site>/git/<id>) or its id " +
  "(<class>___<number>)";

const REPO_PATH = /^\/git\/(\d+___\d+)(?:\.git)?\/?$/;
const FILES_PATH = /^\/(files|public)\/\d/;

function scriptKeyOf(id: string): ScriptKey | null {
  if (!/^\d+___\d+$/.test(id)) {
    return null;
  }
  const key = ScriptKey.fromCompoundId(id);
  return key.classid in SCRIPT_PUBLISH_TYPES ? key : null;
}

/**
 * The script a git URL names (`https://<site>/git/<id>`, with or without `.git`), or `null` when it is not a script's
 * repo: another host's repo, a component's, or an id of something that is not a script.
 * @lastreviewed null
 */
export function parseScriptRepoUrl(url: string): ScriptRepoAddress | null {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return null;
  }
  const id = REPO_PATH.exec(parsed.pathname)?.[1];
  const key = id ? scriptKeyOf(id) : null;
  return key && /^https?:$/.test(parsed.protocol) ? { origin: parsed.origin, key } : null;
}

/**
 * {@link parseScriptRepoUrl} for the `origin` a clone holds. Nobody typed that address, and the stored token is sent to
 * its site, so only https is taken (or plain http on this machine).
 * @lastreviewed null
 */
export function parseCloneOrigin(url: string): ScriptRepoAddress | null {
  const repo = parseScriptRepoUrl(url);
  if (!repo) {
    return null;
  }
  const { protocol, hostname } = new URL(repo.origin);
  return protocol === "https:" || ["localhost", "127.0.0.1", "[::1]"].includes(hostname) ? repo : null;
}

/**
 * The clone URL of a script's repo, to name it in a message.
 * @lastreviewed null
 */
export function cloneUrlOf(repo: ScriptRepoAddress): string {
  return `${repo.origin}/git/${repo.key.toCompoundId()}`;
}

function originOf(site: string): string {
  try {
    const { origin, protocol } = new URL(site.trim());
    if (/^https?:$/.test(protocol)) {
      return origin;
    }
  } catch {
    // Reported below.
  }
  throw new Err.UrlParsingError("The site given for the script's id is not a web address (https://<site>)");
}

/**
 * What a typed script address names: a repo to look up, or `null` when it is a `files/` URL already (or no URL at all,
 * which `ScriptUrlParser` reports).
 * @param site The site an id alone is on
 * @throws an {@link Err.ScriptSiteMissingError} for an id with no `site`
 * @throws an {@link Err.UrlParsingError} for an address that names no script
 * @lastreviewed null
 */
export function parseScriptAddress(address: string, site?: string): ScriptRepoAddress | null {
  const text = address.trim();
  if (/^\d+___\d+$/.test(text)) {
    const key = scriptKeyOf(text);
    if (!key) {
      throw new Err.UrlParsingError(`${text} is not the id of a script. Expected ${ADDRESS_FORMS}`);
    }
    if (site === undefined) {
      throw new Err.ScriptSiteMissingError(text);
    }
    return { origin: originOf(site), key };
  }
  const repo = parseScriptRepoUrl(text);
  if (repo) {
    return repo;
  }
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return null;
  }
  if (!FILES_PATH.test(parsed.pathname)) {
    throw new Err.UrlParsingError(
      `${parsed.origin}${parsed.pathname} is not the address of a script. Expected ${ADDRESS_FORMS}`
    );
  }
  return null;
}

/**
 * The part of the answer about a script's folder that is read.
 * @lastreviewed null
 */
interface ScriptFolderAnswer {
  data?: { remoteObject?: { formulaFolder?: { id?: string } | null } | null } | null;
  errors?: { message?: string; extensions?: { code?: string } }[];
}

/**
 * The `files/` URL of a script known by its repo, read from its site with one query.
 * @throws an {@link Err.ScriptNotVisibleError} when the site does not give the folder
 * @throws an {@link Err.ScriptUrlParserError} when the lookup fails
 * @lastreviewed null
 */
export async function filesUrlOf(repo: ScriptRepoAddress, sessionManager: SessionManager): Promise<string> {
  const id = repo.key.toCompoundId();
  const { typeName } = SCRIPT_PUBLISH_TYPES[repo.key.classid as keyof typeof SCRIPT_PUBLISH_TYPES];
  // The id is a literal, not a variable: see `graphQlString`.
  const query = `query ScriptFolder { remoteObject(id: ${graphQlString(id)}) { ... on ${typeName} { formulaFolder { id } } } }`;
  const response = await sessionManager.csrfFetch(new URL("/gql", repo.origin), {
    method: Http.Methods.POST,
    headers: { [Http.Headers.CONTENT_TYPE]: MimeTypes.APPLICATION_JSON },
    body: JSON.stringify({ query, operationName: "ScriptFolder" }),
  });
  let answer: ScriptFolderAnswer | null = null;
  try {
    answer = response.ok ? ((await response.json()) as ScriptFolderAnswer) : null;
  } catch {
    // Not JSON: reported below, like a refused request.
  }
  if (!answer) {
    throw new Err.ScriptUrlParserError(`${repo.origin} could not look up script ${id}: HTTP ${response.status}`);
  }
  const folder = /^\d+___(\d+)$/.exec(answer.data?.remoteObject?.formulaFolder?.id ?? "")?.[1];
  if (folder) {
    return `${repo.origin}${ApiEndpoints.FILES}${folder}/`;
  }
  const errors = answer.errors ?? [];
  if (errors.length === 0 || errors.some((e) => ["FORBIDDEN", "NOT_FOUND"].includes(e.extensions?.code ?? ""))) {
    throw new Err.ScriptNotVisibleError(`script ${id}`);
  }
  // The platform answers an id that names nothing the way it answers a fault of its own.
  throw new Err.ScriptUrlParserError(
    `${repo.origin} could not look up script ${id} (${errors[0].message ?? "no reason given"}). There may be no script ` +
      `with that id on that site`
  );
}
