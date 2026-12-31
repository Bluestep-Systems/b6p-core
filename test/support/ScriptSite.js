// A ScriptService over a stand-in platform, for the specs of how a script is found and where its folder is.
//
// Git is the bsjs-git package's GitProxyStub (real bare repos over loopback); the GraphQL lookups, `/appinfo/u` and the
// WebDAV listing of `declarations/` are answered here. The org cache and the metadata store are the real ones over an
// in-memory Persistence; the workspace is a real temp folder. Needs `git` on the PATH.
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createStub } = require("../../packages/bsjs-git/test/support/GitProxyStub");
const { ScriptService } = require("../../dist/script/ScriptService.js");
const { ScriptMetaDataStore } = require("../../dist/cache/ScriptMetaDataStore.js");
const { OrgCache } = require("../../dist/cache/OrgCache.js");
const { ScriptUrlParser } = require("../../dist/data/ScriptUrlParser.js");

const U = "U100001";
const OTHER_U = "U200002";
const noop = () => {};
const logger = { debug: noop, info: noop, warn: noop, error: noop };
const stub = createStub();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "b6p-core-script-"));
let baseUrl;
let n = 0;

function memoryPersistence() {
  const store = new Map();
  return {
    get: async (k) => (store.has(k) ? JSON.parse(store.get(k)) : undefined),
    set: async (k, v) => void store.set(k, JSON.stringify(v)),
    delete: async (k) => void store.delete(k),
    getSecret: async () => undefined,
    setSecret: async () => {},
    deleteSecret: async () => {},
    clearPublic: async () => store.clear(),
    clearSecrets: async () => {},
  };
}

/** The FileSystem provider over the real disk, for the calls a pull makes. */
const diskFs = {
  exists: async (uri) => fs.existsSync(uri.fsPath),
  createDirectory: async (uri) => void fs.mkdirSync(uri.fsPath, { recursive: true }),
  readFile: async (uri) => new Uint8Array(fs.readFileSync(uri.fsPath)),
  writeFile: async (uri, bytes) => fs.writeFileSync(uri.fsPath, bytes),
  rename: async (from, to) => fs.renameSync(from.fsPath, to.fsPath),
  delete: async (uri) => fs.rmSync(uri.fsPath, { recursive: true, force: true }),
  readDirectory: async (uri) =>
    fs.readdirSync(uri.fsPath, { withFileTypes: true }).map((e) => [e.name, e.isDirectory() ? "directory" : "file"]),
  findFiles: async () => [],
  stat: async (uri) => {
    const s = fs.statSync(uri.fsPath);
    return { type: s.isDirectory() ? "directory" : "file", mtime: s.mtimeMs, size: s.size };
  },
};

/**
 * A workspace and a ScriptService over one stand-in script.
 * @param o.answer picks the answer to a question with options (default: the first, as --yes does)
 * @param o.gitignore whether the script has a root `.gitignore` on the platform
 * @param o.typed the answer to every question for a text
 * @param o.name what the platform answers as the script's display name (`platform.name` changes it later)
 */
function setup(o = {}) {
  const seqnum = String(5000 + ++n);
  const repo = `654015___${seqnum}`;
  stub.addRepo(repo, o.repo);
  const platform = { name: "MyScript", grandparents: undefined, ...o };
  const said = {
    logs: [],
    asked: [],
    errors: [],
    warns: [],
    infos: [],
    questions: [],
    confirms: [],
    blueHq: [],
    lookups: [],
  };
  const prompt = {
    confirm: async (message, options, how) => {
      said.questions.push(message);
      said.confirms.push({ options, how });
      return (o.answer ?? ((all) => all[0]))(options);
    },
    inputBox: async (options) => {
      said.questions.push(options.prompt);
      return o.typed;
    },
    error: (m) => said.errors.push(m),
    warn: (m) => said.warns.push(m),
    info: (m) => said.infos.push(m),
    popup: async () => {},
  };
  const persistence = o.persistence ?? memoryPersistence();
  const webdavId = o.webdavId ?? String(100_000 + n);
  const listing =
    `<D:multistatus xmlns:D="DAV:">` +
    ["", "draft/", "declarations/lib.d.ts", ...(o.gitignore ? [".gitignore"] : [])]
      .map((p) => `<D:response><D:href>/files/${webdavId}/${p}</D:href></D:response>`)
      .join("") +
    `</D:multistatus>`;
  /** A site under `.invalid` does not answer. */
  const reach = (url) => {
    said.asked.push(new URL(url).hostname);
    if (new URL(url).hostname.endsWith(".invalid")) {
      throw new TypeError("fetch failed");
    }
  };
  const sessionManager = {
    csrfFetch: async (url, init) => {
      reach(url);
      const { query } = JSON.parse(init.body);
      if (query.includes("formulaFolder")) {
        said.lookups.push(query);
        const known = query.includes(`"${repo}"`) && !platform.hidden;
        return new Response(
          JSON.stringify({ data: { remoteObject: known ? { formulaFolder: { id: `530001___${webdavId}` } } : {} } })
        );
      }
      const id = /parents\(childId: "([^"]+)"\)/.exec(query)[1];
      const parents = id.startsWith("530001___")
        ? [{ id: "media-library", displayName: "Site Files" }]
        : (platform.grandparents ?? [{ id: repo, displayName: platform.name }]);
      return new Response(
        JSON.stringify(
          typeof parents === "string"
            ? { data: null, errors: [{ message: "refused", extensions: { code: parents } }] }
            : { data: { parents } }
        )
      );
    },
    // The stand-in is two orgs' sites: 127.0.0.1 is U's, localhost another org's with the same ids.
    plainFetch: async (url) => {
      reach(url);
      return new Response(new URL(url).hostname === "localhost" ? OTHER_U : U);
    },
    fetch: async (url, init) => {
      if (init?.method === "PROPFIND") {
        return new Response(listing);
      }
      if (String(url).endsWith("/appinfo/version")) {
        return new Response("dev");
      }
      return new Response("declare const x: number;\n", { headers: { etag: `"1700000000000-1"` } });
    },
  };
  const orgCache = new OrgCache(
    persistence,
    logger,
    { getParsedAnyDomainOverrideUrl: () => (o.hostSetting ? new URL(baseUrl) : null) },
    () => false,
    prompt,
    async (url) => {
      said.blueHq.push(String(url));
      return new Response(`given U: (${U}) returned 0 matches`, { status: 406 });
    }
  );
  const store = new ScriptMetaDataStore(persistence);
  const ctx = {
    fs: diskFs,
    gitFs: fs,
    gitToken: async () => stub.TOKEN,
    gitEnv: {},
    ...(o.gitFetch ? { gitFetch: o.gitFetch } : {}),
    prompt,
    logger: { ...logger, info: (m) => said.logs.push(m), warn: (m) => said.logs.push(m) },
    progress: { withProgress: async (tasks) => Promise.all(tasks.map((t) => t.execute())) },
    sessionManager,
    scriptMetadataStore: store,
    orgCache,
    gitCredentialHosts: { record: async () => {} },
    isDebugMode: () => false,
  };
  const workspace = o.workspace ?? path.join(tmp, `ws${n}`);
  fs.mkdirSync(workspace, { recursive: true });
  const url = `${baseUrl}files/${webdavId}/`;
  return {
    ctx,
    platform,
    said,
    store,
    orgCache,
    workspace,
    url,
    repo,
    webdavId,
    service: new ScriptService(ctx),
    folders: () => (fs.existsSync(path.join(workspace, U)) ? fs.readdirSync(path.join(workspace, U)).sort() : []),
    parser: () => new ScriptUrlParser(url, sessionManager, logger, prompt),
  };
}

async function failure(promise) {
  try {
    await promise;
  } catch (e) {
    return e;
  }
  return assert.fail("expected the call to fail");
}

/** Runs the specs in order and exits with the verdict. */
async function run(suite, tests) {
  let failures = 0;
  baseUrl = await stub.listen();
  for (const { name, fn } of tests) {
    try {
      await fn();
      console.log("ok   -", name);
    } catch (e) {
      failures++;
      console.error("FAIL -", name, "\n     ", e && e.stack ? e.stack.split("\n").slice(0, 5).join("\n      ") : e);
    }
  }
  await stub.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  if (failures > 0) {
    console.error(`\n${failures} test(s) failed.`);
    process.exit(1);
  }
  console.log(`\nAll ${suite} tests passed.`);
  process.exit(0);
}

module.exports = { U, failure, memoryPersistence, run, setup, stub, site: () => baseUrl };
