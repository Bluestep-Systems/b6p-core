// Behavioral spec for how ScriptService finds a script and the folder it lives in: pull, push and audit, from the
// platform names and addresses they are given to the local folder and the stored metadata.
//
// The platform is a stand-in: git is the bsjs-git package's GitProxyStub (real bare repos over loopback), and the
// GraphQL name lookup, `/appinfo/u` and the WebDAV listing of `declarations/` are answered here. The org cache and the
// metadata store are the real ones over an in-memory Persistence; the workspace is a real temp folder. Needs `git` on
// the PATH. Dependency-free node script over the COMPILED dist/ (run via `npm test`).
//
// What this pins:
//  - a script the account may not see is reported as such, not as broken data;
//  - a platform name becomes a folder name every system accepts, equal to the metadata's, and a folder pulled under
//    another name keeps it;
//  - a pull that names its host never asks BlueHQ for one, and a failed BlueHQ lookup carries BlueHQ's own words;
//  - a site with no git service is told before the switch to git is offered.
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createStub } = require("../packages/bsjs-git/test/support/GitProxyStub");
const { ScriptService } = require("../dist/script/ScriptService.js");
const { ScriptMetaDataStore } = require("../dist/cache/ScriptMetaDataStore.js");
const { OrgCache } = require("../dist/cache/OrgCache.js");
const { ScriptUrlParser } = require("../dist/data/ScriptUrlParser.js");
const { GitServiceMissingError } = require("../dist/script/GitSync.js");
const { Err } = require("../dist/Err.js");

const U = "U100001";
const noop = () => {};
const logger = { debug: noop, info: noop, warn: noop, error: noop };
const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const stub = createStub();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "b6p-core-pull-"));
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
 * @param o.name what the platform answers as the script's display name (`platform.name` changes it later)
 */
function setup(o = {}) {
  const seqnum = String(5000 + ++n);
  const repo = `654015___${seqnum}`;
  stub.addRepo(repo, o.repo);
  const platform = { name: "MyScript", grandparents: undefined, ...o };
  const said = { errors: [], warns: [], infos: [], questions: [], blueHq: [] };
  const prompt = {
    confirm: async (message, options) => {
      said.questions.push(message);
      return options[0];
    },
    inputBox: async (options) => {
      said.questions.push(options.prompt);
      return undefined;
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
    ["", "draft/", "declarations/lib.d.ts"]
      .map((p) => `<D:response><D:href>/files/${webdavId}/${p}</D:href></D:response>`)
      .join("") +
    `</D:multistatus>`;
  const sessionManager = {
    csrfFetch: async (_url, init) => {
      const id = /parents\(childId: "([^"]+)"\)/.exec(JSON.parse(init.body).query)[1];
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
    plainFetch: async () => new Response(U),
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
    logger,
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

// ── a script the account may not see ──────────────────────────────────

for (const [what, grandparents] of [
  ["a null name", [{ id: "654015___1", displayName: null }]],
  ["no parent at all", []],
  ["a FORBIDDEN answer", "FORBIDDEN"],
]) {
  test(`${what} from the platform is reported as a script the account may not see, not as broken data`, async () => {
    const e = await failure(setup({ grandparents }).parser().getScriptName());
    assert.ok(e instanceof Err.ScriptNotVisibleError, `${e.name}: ${e.message}`);
    assert.ok(e instanceof Err.ScriptUrlParserError, "callers that catch the parser's error still do");
    assert.match(e.message, /permission/);
    assert.doesNotMatch(e.message, /null or empty/);
  });
}

// ── folder names ──────────────────────────────────────────────────────

test("a name with characters Windows refuses is pulled into a folder every system accepts, and the metadata agrees", async () => {
  const s = setup({ name: "Setup: Scoring <Save>?" });
  await s.service.pull({ formulaUrl: s.url, workspacePath: s.workspace });
  assert.deepStrictEqual(s.folders(), ["Setup_ Scoring _Save__"]);
  assert.strictEqual(s.store.findByWebdavId(U, s.webdavId).scriptName, "Setup_ Scoring _Save__");
  const file = path.join(s.workspace, U, "Setup_ Scoring _Save__", "draft", "main.ts");
  assert.ok(fs.existsSync(file));
  assert.ok(fs.existsSync(path.join(s.workspace, U, "Setup_ Scoring _Save__", "declarations", "lib.d.ts")));
});

test("localFolderName: forbidden characters, trailing dots and spaces, and reserved names", async () => {
  const { localFolderName } = require("../dist/data/localFolderName.js");
  for (const [name, folder] of [
    ["Plain Name (v1.2)", "Plain Name (v1.2)"],
    ["a/b\\c", "a_b_c"],
    [`: * ? " < > |`, "_ _ _ _ _ _ _"],
    ["tab\there", "tab_here"],
    ["Ends with a dot.", "Ends with a dot_"],
    ["Ends with a space ", "Ends with a space_"],
    ["..", "__"],
    ["CON", "CON_"],
    ["nul.txt", "nul_.txt"],
    ["Com1", "Com1_"],
    ["Console", "Console"],
    ["COM10", "COM10"],
  ]) {
    assert.strictEqual(localFolderName(name), folder, JSON.stringify(name));
    assert.strictEqual(localFolderName(folder), folder, `${folder} is already safe`);
  }
});

if (process.platform !== "win32") {
  test("a folder an earlier version pulled as `Setup: X` is pulled and audited in place, not beside a new one", async () => {
    // The stand-in is plain http on a port, which the org cache does not keep, so the audit gets its host from settings.
    const s = setup({ name: "Setup: X", hostSetting: true });
    await s.store.whenReady();
    await s.store.upsert({ scriptName: "Setup: X", U, webdavId: s.webdavId, pushPullRecords: [] });
    fs.mkdirSync(path.join(s.workspace, U, "Setup: X"), { recursive: true });
    await s.service.pull({ formulaUrl: s.url, workspacePath: s.workspace });
    assert.deepStrictEqual(s.folders(), ["Setup: X"]);
    const audit = await s.service.audit({
      filePath: path.join(s.workspace, U, "Setup: X", "draft", "main.ts"),
      workspacePath: s.workspace,
    });
    assert.deepStrictEqual(audit.changedFiles, []);
  });

  test("the same folder is still used when its metadata is gone", async () => {
    const s = setup({ name: "Setup: X" });
    fs.mkdirSync(path.join(s.workspace, U, "Setup: X"), { recursive: true });
    await s.service.pull({ formulaUrl: s.url, workspacePath: s.workspace });
    assert.deepStrictEqual(s.folders(), ["Setup: X"]);
    assert.strictEqual(s.store.findByWebdavId(U, s.webdavId).scriptName, "Setup: X");
  });
}

if (process.platform !== "win32") {
  test("with its metadata gone, `A: B` goes back to its own folder, not to another script's `A_ B`", async () => {
    const s = setup({ name: "A: B" });
    fs.mkdirSync(path.join(s.workspace, U, "A: B"), { recursive: true });
    fs.mkdirSync(path.join(s.workspace, U, "A_ B"), { recursive: true });
    await s.service.pull({ formulaUrl: s.url, workspacePath: s.workspace });
    assert.ok(fs.existsSync(path.join(s.workspace, U, "A: B", "draft", "main.ts")));
    assert.deepStrictEqual(fs.readdirSync(path.join(s.workspace, U, "A_ B")), []);
  });
}

test("a script named like the folder of a renamed one is refused, with the folder's owner and the way out", async () => {
  const persistence = memoryPersistence();
  const first = setup({ name: "X", persistence });
  await first.service.pull({ formulaUrl: first.url, workspacePath: first.workspace });
  first.platform.name = "Y";
  const second = setup({ name: "X", persistence, workspace: first.workspace });
  assert.strictEqual(await second.service.pull({ formulaUrl: second.url, workspacePath: second.workspace }), null);
  const said = second.said.errors.join("\n");
  assert.match(said, new RegExp(`folder "X".*belongs to the script with webdavId ${first.webdavId}`));
  assert.match(said, /Rename this script on the platform/);
  assert.doesNotMatch(said, /report this issue|clearing/);
});

test("a script renamed on the platform is pulled into the folder it is already in, not a second one", async () => {
  const s = setup({ name: "Before" });
  await s.service.pull({ formulaUrl: s.url, workspacePath: s.workspace });
  s.platform.name = "After";
  await s.service.pull({ formulaUrl: s.url, workspacePath: s.workspace });
  assert.deepStrictEqual(s.folders(), ["Before"]);
  assert.strictEqual(s.store.findByWebdavId(U, s.webdavId).scriptName, "Before");
});

test("two platform names that become the same folder name: the second pull stops and names both", async () => {
  const persistence = memoryPersistence();
  const first = setup({ name: "A: B", persistence });
  await first.service.pull({ formulaUrl: first.url, workspacePath: first.workspace });
  const second = setup({ name: "A? B", persistence, workspace: first.workspace });
  assert.strictEqual(await second.service.pull({ formulaUrl: second.url, workspacePath: second.workspace }), null);
  assert.match(second.said.errors.join("\n"), /"A\? B".*"A_ B"/s);
  assert.deepStrictEqual(second.folders(), ["A_ B"]);
});

// ── the host ──────────────────────────────────────────────────────────

test("a pull by full URL reads declarations/ from the host the URL names and never asks BlueHQ", async () => {
  const s = setup();
  const result = await s.service.pull({ formulaUrl: s.url, workspacePath: s.workspace });
  assert.deepStrictEqual(result, { keptLocalPaths: [], switchedToGit: false });
  assert.deepStrictEqual(s.said.blueHq, []);
  assert.ok(fs.existsSync(path.join(s.workspace, U, "MyScript", "declarations", "lib.d.ts")));
});

test("rememberHost: an https host is kept for later lookups; a host with a port, or plain http, is not", async () => {
  const s = setup();
  await s.orgCache.rememberHost(U, new URL("http://127.0.0.1:8080/files/1/"));
  await s.orgCache.rememberHost(U, new URL("https://org.example.test:8443/files/1/"));
  assert.strictEqual(s.orgCache.map().has(U), false);
  await s.orgCache.rememberHost(U, new URL("https://org.example.test/files/1/"));
  assert.strictEqual((await s.orgCache.getAnyBaseUrl(U)).href, "https://org.example.test/");
  assert.deepStrictEqual(s.said.blueHq, []);
});

test("rememberHost: the host of the last pull is the one a lookup answers, before one kept earlier", async () => {
  const s = setup();
  await s.orgCache.rememberHost(U, new URL("https://copy.example.test/files/1/"));
  await s.orgCache.rememberHost(U, new URL("https://live.example.test/files/1/"));
  assert.strictEqual((await s.orgCache.getAnyBaseUrl(U)).href, "https://live.example.test/");
  await s.orgCache.rememberHost(U, new URL("https://copy.example.test/files/1/"));
  assert.strictEqual((await s.orgCache.getAnyBaseUrl(U)).href, "https://copy.example.test/");
  assert.strictEqual(s.orgCache.map().get(U).length, 2);
});

test("a kept host in use does not expire: each lookup renews it", async () => {
  const persistence = memoryPersistence();
  const s = setup({ persistence });
  const now = Date.now;
  const day = 24 * 60 * 60 * 1000;
  const start = now();
  try {
    await s.orgCache.rememberHost(U, new URL("https://org.example.test/files/1/"));
    for (const days of [2, 4, 6]) {
      Date.now = () => start + days * day;
      // Each command is a new process: the cache is loaded, and swept, again.
      const next = setup({ persistence });
      assert.strictEqual((await next.orgCache.getAnyBaseUrl(U)).href, "https://org.example.test/", `day ${days}`);
      assert.deepStrictEqual(next.said.blueHq, []);
    }
  } finally {
    Date.now = now;
  }
});

test("a BlueHQ lookup that fails carries BlueHQ's own message beside the status", async () => {
  const e = await failure(setup().orgCache.getAnyBaseUrl("U100009"));
  assert.ok(e instanceof Err.BlueHqHelperEndpointError);
  assert.match(e.message, /406/);
  assert.match(e.message, /returned 0 matches/);
  assert.match(e.message, /U100009/);
});

// ── a site with no git service ────────────────────────────────────────

/** `fetch` for a site whose platform has no forge: its whole `/git` surface answers 404. */
const withoutForge = (seen) => async (url, init) => {
  if (new URL(url).pathname.startsWith("/git/")) {
    seen.push(new Headers(init?.headers).get("authorization"));
    return new Response("", { status: 404 });
  }
  return fetch(url, init);
};

for (const enableGit of [undefined, true]) {
  test(`a WebDAV script on a site with no git service is refused before the switch is offered (enableGit: ${enableGit})`, async () => {
    const seen = [];
    const s = setup({ repo: { mode: "WEBDAV" }, gitFetch: withoutForge(seen) });
    const before = stub.state.enableCalls;
    const e = await failure(s.service.pull({ formulaUrl: s.url, workspacePath: s.workspace, enableGit }));
    assert.ok(e instanceof GitServiceMissingError, `${e.name}: ${e.message}`);
    assert.deepStrictEqual(s.said.questions, [], "nothing was offered");
    assert.strictEqual(stub.state.enableCalls, before, "nothing was switched");
    assert.deepStrictEqual(seen, [null], "one request, without the token");
    assert.deepStrictEqual(s.folders(), []);
  });
}

test("a push of a WebDAV script to a site with no git service is refused the same way", async () => {
  const seen = [];
  const s = setup({ repo: { mode: "WEBDAV" }, gitFetch: withoutForge(seen) });
  const rootPath = path.join(s.workspace, U, "MyScript");
  fs.mkdirSync(path.join(rootPath, "draft"), { recursive: true });
  fs.writeFileSync(path.join(rootPath, "draft", "main.ts"), "export {};\n");
  const before = stub.state.enableCalls;
  const author = { name: "A", email: "a@example.test" };
  const e = await failure(s.service.push({ targetUrl: s.url, rootPath, author }));
  assert.ok(e instanceof GitServiceMissingError, `${e.name}: ${e.message}`);
  assert.deepStrictEqual(s.said.questions, []);
  assert.strictEqual(stub.state.enableCalls, before);
  assert.deepStrictEqual(seen, [null], "one request, without the token");
});

test("a site that says it has no forge only when asked to switch gets the same error", async () => {
  const s = setup({ repo: { mode: "WEBDAV" } });
  stub.repos.get(s.repo).refuseEnable =
    "The git forge integration is not configured on this deployment (bluestep.forge.url).";
  const e = await failure(s.service.pull({ formulaUrl: s.url, workspacePath: s.workspace, enableGit: true }));
  assert.ok(e instanceof GitServiceMissingError, `${e.name}: ${e.message}`);
});

test("a WebDAV script on a site with a git service is still asked about, and a probe that fails does not stop it", async () => {
  const s = setup({ repo: { mode: "WEBDAV" } });
  assert.strictEqual(await s.service.pull({ formulaUrl: s.url, workspacePath: s.workspace }), null);
  assert.match(s.said.questions.join("\n"), /Switch it to git\?/);

  const flaky = setup({
    repo: { mode: "WEBDAV" },
    gitFetch: async (url, init) => {
      if (new URL(url).pathname.startsWith("/git/") && !new Headers(init?.headers).get("authorization")) {
        throw new TypeError("fetch failed");
      }
      return fetch(url, init);
    },
  });
  const result = await flaky.service.pull({ formulaUrl: flaky.url, workspacePath: flaky.workspace, enableGit: true });
  assert.strictEqual(result.switchedToGit, true);
});

(async () => {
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
  console.log("\nAll ScriptPull tests passed.");
  process.exit(0);
})();
