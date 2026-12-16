// Behavioral spec for reading a knowledge-base page (`core.gateway.kb.readPage`), the text request under it
// (`GatewayClient.getText`), and the MCP header helper's core (`core.gateway.mcpHeaders`, `mcpCheck`).
//
// Rules covered: Docs is read signed out (no token read, none sent); an internal knowledge base is read with the
// token on `/console/docs/<name>/<page>.md`; other knowledge bases have no route (clone only); a folder resolves
// to its README (client side for `<folder>/`, through the gateway's one same-origin redirect for `<folder>`); any
// other redirect is refused and nothing goes to another origin; a received 404 is final, even when its body then
// fails, and never followed by a clone read; 401/403/5xx/network/no token fall back to the clone; the clone must be
// a clone of that knowledge base, is read at its head through git's objects, and a symbolic link or submodule is
// refused; page addresses that leave the knowledge base are refused before anything is sent; the token never
// appears in a message or log line.
//
// Dependency-free node script (run via `npm test`) over the COMPILED output in dist/. The gateway is a stub
// `fetchFn` (no network); clones are real git repos built with the git CLI under os.tmpdir() (needs `git` on
// PATH). Symbolic links and submodules are written as tree entries with `git update-index --cacheinfo`, so the
// spec runs the same on Windows and POSIX.

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { Err, GatewayService, MockFileSystem } = require("../dist/index.js");

const TOKEN = "b6pt_spec_readpage_0123456789abcdef";
const ORIGIN = "https://gw.example";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

let failures = 0;
const pending = [];
function test(name, fn) {
  pending.push([name, fn]);
}

const logLines = [];
const thrownMessages = [];
const log = (...args) => logLines.push(args.map(String).join(" "));
const logger = { info: log, warn: log, error: log, debug: log };

const scratch = [];
function tmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "b6p-readpage-"));
  scratch.push(dir);
  return dir;
}

async function rejectsWith(promise, type, check) {
  try {
    await promise;
  } catch (error) {
    thrownMessages.push(error.message);
    assert.ok(error instanceof type, `expected ${type.name}, got ${error && error.name}: ${error && error.message}`);
    if (check) {
      check(error);
    }
    return error;
  }
  assert.fail(`expected ${type.name}, but it resolved`);
}

// ── A stub gateway ──────────────────────────────────────────────────────

const text = (body, init = {}) =>
  new Response(body, {
    status: 200,
    ...init,
    headers: { "content-type": "text/plain; charset=utf-8", ...init.headers },
  });
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const status = (code, body = "") => new Response(body, { status: code, headers: { "content-type": "text/plain" } });
/** A response whose status arrives and whose body then fails (a dropped connection mid-transfer). */
const brokenBody = (code) =>
  new Response(
    new ReadableStream({
      pull(controller) {
        controller.error(new TypeError("terminated"));
      },
    }),
    { status: code, headers: { "content-type": "text/plain", "content-length": "500" } }
  );

const kbEntry = (name, access) => ({
  id: null,
  status: "ok",
  ref: `global/${name}`,
  scope: "global",
  tenant: null,
  name,
  title: name.toUpperCase(),
  liveBranch: "main",
  canPush: false,
  gitUrl: `${ORIGIN}/api/v1/git/knowledge-base/kb-${name}.git`,
  ...(access === undefined ? {} : { access: { kind: access } }),
});
/** The caller's token list as the gateway answers it for `token`: its own row first, marked current. */
const tokenList = (token) =>
  json({
    tokens: [
      {
        id: "1",
        alias: token === TOKEN ? "laptop" : "replacement",
        scopes: token === TOKEN ? ["mcp", "kb:read", "tokens:self"] : ["kb:read", "tokens:self"],
        createdAt: null,
        expiresAt: "2027-01-01T00:00:00Z",
        lastUsedAt: null,
        current: true,
        refreshable: true,
      },
    ],
  });
const LISTING = {
  knowledgeBases: [
    kbEntry("fleet", "fleet-supers"),
    kbEntry("true-kb", "true-supers"),
    kbEntry("supers-kb", "supers"),
    kbEntry("releases-x", "public"),
  ],
};

/**
 * A service over a stub fetch. `routes` maps "METHOD path" (pathname as sent, percent-encoded) to a function
 * returning a Response (or throwing, for a network failure). Every request is recorded.
 */
function stub(routes, options = {}) {
  const requests = [];
  let tokenReads = 0;
  let token = "token" in options ? options.token : TOKEN;
  const fetchFn = async (url, init = {}) => {
    const u = new URL(url);
    requests.push({
      url: u.href,
      origin: u.origin,
      path: u.pathname,
      method: init.method,
      headers: { ...init.headers },
      body: init.body,
    });
    // Another origin's routes are keyed "<origin> METHOD path"; with none, it is unreachable.
    const key = u.origin === ORIGIN ? `${init.method} ${u.pathname}` : `${u.origin} ${init.method} ${u.pathname}`;
    if (u.origin !== ORIGIN && !routes[key]) {
      throw new Error("the spec's stub does not know that origin");
    }
    const sent = (init.headers?.Authorization ?? "").replace(/^Bearer /, "");
    const route =
      routes[key] ??
      (key === "GET /api/v1/knowledge-bases"
        ? () => json(LISTING)
        : key === "GET /api/v1/tokens"
          ? () => tokenList(sent)
          : undefined);
    if (!route) {
      return status(404, "no route");
    }
    return route({ url: u, init });
  };
  const service = new GatewayService({
    fs: new MockFileSystem(),
    sessionManager: null,
    logger,
    prompt: null,
    progress: null,
    isDebugMode: () => false,
    gatewayToken: {
      token: async () => {
        tokenReads++;
        const value = token;
        options.afterTokenRead?.((next) => {
          token = next;
        });
        return value;
      },
    },
    gatewayTokenStore: { replace: async () => {} },
    gatewayUrl: options.gatewayUrl ?? (async () => ORIGIN),
    fetchFn,
  });
  return {
    service,
    kb: service.kb,
    requests,
    tokenReads: () => tokenReads,
    setToken: (next) => {
      token = next;
    },
  };
}

// ── A clone on disk ─────────────────────────────────────────────────────

function git(cwd, ...args) {
  return execFileSync(
    "git",
    ["-c", "user.name=Spec", "-c", "user.email=spec@example.invalid", "-c", "core.autocrlf=false", ...args],
    { cwd, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }
  ).trim();
}

/** A committed clone of global KB `name` (origin = the gateway's address for it) holding `files`. */
function makeClone(name, files, originUrl = `${ORIGIN}/api/v1/git/knowledge-base/kb-${name}.git`) {
  const dir = tmp();
  git(dir, "init", "-b", "main", ".");
  for (const [file, content] of Object.entries(files)) {
    const full = path.join(dir, ...file.split("/"));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-m", "seed");
  git(dir, "remote", "add", "origin", originUrl);
  return dir;
}

/** Commit a tree entry of `mode` at `entryPath` (a symbolic link 120000 or a submodule 160000), platform-independently. */
function commitSpecialEntry(dir, entryPath, mode, content) {
  const oid =
    mode === "160000"
      ? git(dir, "rev-parse", "HEAD")
      : execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: dir, input: content, encoding: "utf8" }).trim();
  git(dir, "update-index", "--add", "--cacheinfo", `${mode},${oid},${entryPath}`);
  git(dir, "commit", "-m", `special ${entryPath}`);
  return git(dir, "rev-parse", "HEAD");
}

// ── Docs: signed out ────────────────────────────────────────────────────

test("docs is read from /support/docs/<page>.md with no token read and none sent", async () => {
  const gw = stub({
    "GET /support/docs/Building/AI%20Dev%20Kit/GraphQL.md": () =>
      text("# GraphQL\n", { headers: { "X-Knowledge-Base-Commit": COMMIT } }),
  });
  const page = await gw.kb.readPage("docs", "Building/AI Dev Kit/GraphQL");
  assert.deepStrictEqual(page, {
    ref: "global/docs",
    page: "Building/AI Dev Kit/GraphQL.md",
    source: "gateway",
    commit: COMMIT,
    text: "# GraphQL\n",
    clone: null,
    fallbackReason: null,
  });
  assert.strictEqual(gw.requests.length, 1);
  assert.strictEqual(gw.requests[0].headers.Authorization, undefined);
  assert.strictEqual(gw.tokenReads(), 0, "the token store is not read for a signed-out page");
});

test("docs with no page reads the top README; a <folder>/ reads that folder's README", async () => {
  const gw = stub({
    "GET /support/docs/README.md": () => text("top\n"),
    "GET /support/docs/Building/README.md": () => text("building\n"),
  });
  assert.strictEqual((await gw.kb.readPage("docs")).text, "top\n");
  const folder = await gw.kb.readPage("global/docs", "Building/");
  assert.strictEqual(folder.page, "Building/README.md");
  assert.strictEqual(folder.text, "building\n");
});

test("a <page> that is a folder follows the gateway's one 308 to <page>/README.md, still with no token", async () => {
  const gw = stub({
    "GET /support/docs/Building.md": () =>
      new Response(null, { status: 308, headers: { Location: "/support/docs/Building/README.md" } }),
    "GET /support/docs/Building/README.md": () => text("building\n"),
  });
  const page = await gw.kb.readPage("docs", "Building");
  assert.strictEqual(page.page, "Building/README.md");
  assert.strictEqual(page.text, "building\n");
  assert.deepStrictEqual(
    gw.requests.map((r) => [r.path, r.headers.Authorization]),
    [
      ["/support/docs/Building.md", undefined],
      ["/support/docs/Building/README.md", undefined],
    ]
  );
});

test("a redirect anywhere else is refused: nothing goes to another origin or path", async () => {
  for (const location of [
    "https://evil.example/support/docs/Building/README.md",
    "/support/docs/Other/README.md",
    "/support/docs/Building/README.md?x=1",
    "//evil.example/support/docs/Building/README.md",
  ]) {
    const gw = stub({
      "GET /support/docs/Building.md": () => new Response(null, { status: 308, headers: { Location: location } }),
    });
    await rejectsWith(gw.kb.readPage("docs", "Building"), Err.GatewayKbPageError, (e) => {
      assert.strictEqual(e.reason, "no-clone");
      assert.strictEqual(e.gatewayReason, "unexpected");
    });
    assert.strictEqual(gw.requests.length, 1, `only the first request for ${location}`);
  }
  // A <page>.md asked for directly has no redirect to follow at all.
  const gw = stub({
    "GET /support/docs/Building.md": () =>
      new Response(null, { status: 308, headers: { Location: "/support/docs/Building/README.md" } }),
  });
  await rejectsWith(gw.kb.readPage("docs", "Building.md"), Err.GatewayKbPageError, (e) =>
    assert.strictEqual(e.gatewayReason, "unexpected")
  );
  assert.strictEqual(gw.requests.length, 1);
});

test("an HTML answer is not taken as the page", async () => {
  const gw = stub({
    "GET /support/docs/x.md": () =>
      new Response("<html></html>", { status: 200, headers: { "content-type": "text/html" } }),
  });
  await rejectsWith(gw.kb.readPage("docs", "x"), Err.GatewayKbPageError, (e) =>
    assert.strictEqual(e.gatewayReason, "unexpected")
  );
});

// ── Internal knowledge bases: with the token ────────────────────────────

test("an internal knowledge base is read from /console/docs/<name>/<page>.md with the token", async () => {
  const gw = stub({
    "GET /console/docs/fleet/Deployment/README.md": () =>
      text("deploy\n", { headers: { "X-Knowledge-Base-Commit": COMMIT } }),
    "GET /console/docs/supers-kb/a.md": () => text("a\n"),
    "GET /console/docs/true-kb/b.md": () => text("b\n"),
  });
  const page = await gw.kb.readPage("fleet", "Deployment/");
  assert.strictEqual(page.ref, "global/fleet");
  assert.strictEqual(page.source, "gateway");
  assert.strictEqual(page.commit, COMMIT);
  const pageRequest = gw.requests.find((r) => r.path.startsWith("/console/docs/"));
  assert.strictEqual(pageRequest.headers.Authorization, `Bearer ${TOKEN}`);
  assert.strictEqual((await gw.kb.readPage("supers-kb", "a.md")).text, "a\n");
  // both spellings of true-supers ("fleet-supers" above, the old one) route the same way
  assert.strictEqual((await gw.kb.readPage("true-kb", "b")).text, "b\n");
});

test("the folder redirect of an internal page carries the token only to the same origin", async () => {
  const gw = stub({
    "GET /console/docs/fleet/Deployment.md": () =>
      new Response(null, { status: 308, headers: { Location: `${ORIGIN}/console/docs/fleet/Deployment/README.md` } }),
    "GET /console/docs/fleet/Deployment/README.md": () => text("deploy\n"),
  });
  const page = await gw.kb.readPage("fleet", "Deployment");
  assert.strictEqual(page.page, "Deployment/README.md");
  assert.ok(gw.requests.every((r) => r.origin === ORIGIN));
});

test("another public knowledge base has no page route: clone only, and no page request is sent", async () => {
  const gw = stub({});
  await rejectsWith(gw.kb.readPage("releases-x", "README.md"), Err.GatewayKbPageError, (e) => {
    assert.strictEqual(e.reason, "no-clone");
    assert.strictEqual(e.gatewayReason, "no-route");
  });
  assert.ok(gw.requests.every((r) => r.path === "/api/v1/knowledge-bases"));
  const clone = makeClone("releases-x", { "README.md": "from clone\n" });
  const page = await gw.kb.readPage("releases-x", "", { clone });
  assert.strictEqual(page.source, "clone");
  assert.strictEqual(page.fallbackReason, "no-route");
  assert.strictEqual(page.text, "from clone\n");
  assert.strictEqual(page.commit, git(clone, "rev-parse", "HEAD"));
  assert.strictEqual(page.clone, clone);
});

// ── 404 is final ────────────────────────────────────────────────────────

test("a 404 is final: the clone is not read, even when the 404's body then fails to arrive", async () => {
  const clone = makeClone("fleet", { "gone.md": "stale copy\n" });
  for (const answer of [() => status(404, "Not found. See README.md"), () => brokenBody(404)]) {
    const gw = stub({ "GET /console/docs/fleet/gone.md": answer });
    await rejectsWith(gw.kb.readPage("fleet", "gone", { clone }), Err.GatewayKbPageError, (e) => {
      assert.strictEqual(e.reason, "not-found");
      assert.strictEqual(e.source, "gateway");
      assert.strictEqual(e.status, 404);
    });
  }
  const docs = stub({ "GET /support/docs/gone.md": () => brokenBody(404) });
  await rejectsWith(
    docs.kb.readPage("docs", "gone", { clone: makeClone("docs", { "gone.md": "x" }) }),
    Err.GatewayKbPageError,
    (e) => assert.strictEqual(e.reason, "not-found")
  );
});

test("a knowledge base the listing does not show is missing, not a reason to read a clone", async () => {
  const clone = makeClone("secret", { "README.md": "x" });
  const gw = stub({});
  await rejectsWith(gw.kb.readPage("secret", "", { clone }), Err.GatewayKbPageError, (e) => {
    assert.strictEqual(e.reason, "not-found");
    assert.strictEqual(e.gatewayReason, null);
  });
});

// ── Fallback to the clone ───────────────────────────────────────────────

test("401, 403, 5xx, a network failure, a broken 200 body and no token each fall back to the clone", async () => {
  const clone = makeClone("fleet", { "Deployment/readme.md": "deploy from clone\n", "a.md": "a from clone\n" });
  const cases = [
    ["refused", { "GET /console/docs/fleet/a.md": () => json({ error: "token-invalid" }, 401) }],
    ["refused", { "GET /console/docs/fleet/a.md": () => json({ error: "scope-missing", scope: "kb:read" }, 403) }],
    ["refused", { "GET /api/v1/knowledge-bases": () => json({ error: "token-invalid" }, 401) }],
    ["unavailable", { "GET /console/docs/fleet/a.md": () => status(503) }],
    ["unavailable", { "GET /console/docs/fleet/a.md": () => status(502) }],
    [
      "unavailable",
      {
        "GET /api/v1/knowledge-bases": () => {
          throw new TypeError("fetch failed");
        },
      },
    ],
    ["unavailable", { "GET /console/docs/fleet/a.md": () => brokenBody(200) }],
    ["unexpected", { "GET /console/docs/fleet/a.md": () => status(500) }],
  ];
  for (const [reason, routes] of cases) {
    const gw = stub(routes);
    const page = await gw.kb.readPage("fleet", "a", { clone });
    assert.strictEqual(page.source, "clone");
    assert.strictEqual(page.fallbackReason, reason);
    assert.strictEqual(page.text, "a from clone\n");
  }
  const signedOut = stub({}, { token: undefined });
  const page = await signedOut.kb.readPage("fleet", "Deployment", { clone });
  assert.strictEqual(page.fallbackReason, "no-token");
  assert.strictEqual(page.page, "Deployment/readme.md", "a folder resolves to its README, in any case, in the clone");
  assert.strictEqual(signedOut.requests.length, 0, "with no token nothing is sent");
});

test("with no clone, or fallback off, the gateway's reason is in the error", async () => {
  const gw = stub({ "GET /console/docs/fleet/a.md": () => status(503) });
  await rejectsWith(gw.kb.readPage("fleet", "a"), Err.GatewayKbPageError, (e) => {
    assert.strictEqual(e.reason, "no-clone");
    assert.strictEqual(e.gatewayReason, "unavailable");
  });
  await rejectsWith(
    gw.kb.readPage("fleet", "a", { clone: makeClone("fleet", { "a.md": "a" }), fallback: false }),
    Err.GatewayKbPageError,
    (e) => assert.strictEqual(e.reason, "no-fallback")
  );
});

// ── The clone itself ────────────────────────────────────────────────────

test("a clone of another repository, or no clone at all, is refused", async () => {
  const gw = stub({}, { token: undefined });
  const other = makeClone("fleet", { "a.md": "a" }, `${ORIGIN}/api/v1/git/knowledge-base/kb-other.git`);
  await rejectsWith(gw.kb.readPage("fleet", "a", { clone: other }), Err.GatewayKbPageError, (e) =>
    assert.strictEqual(e.reason, "clone-mismatch")
  );
  const elsewhere = makeClone("fleet", { "a.md": "a" }, "https://evil.example/api/v1/git/knowledge-base/kb-fleet.git");
  await rejectsWith(gw.kb.readPage("fleet", "a", { clone: elsewhere }), Err.GatewayKbPageError, (e) =>
    assert.strictEqual(e.reason, "clone-mismatch")
  );
  await rejectsWith(gw.kb.readPage("fleet", "a", { clone: tmp() }), Err.GatewayKbPageError, (e) =>
    assert.strictEqual(e.reason, "not-a-clone")
  );
  // A .git that is a gitdir file pointing elsewhere is not read.
  const pointer = tmp();
  fs.writeFileSync(path.join(pointer, ".git"), `gitdir: ${path.join(makeClone("fleet", { "a.md": "a" }), ".git")}\n`);
  await rejectsWith(gw.kb.readPage("fleet", "a", { clone: pointer }), Err.GatewayKbPageError, (e) =>
    assert.strictEqual(e.reason, "not-a-clone")
  );
});

test("the listing's gitUrl decides which clone matches when the listing answered", async () => {
  const gw = stub({ "GET /console/docs/fleet/a.md": () => status(503) });
  const clone = makeClone("fleet", { "a.md": "a" }, `${ORIGIN}/api/v1/git/knowledge-base/KB-Fleet.git/`);
  const page = await gw.kb.readPage("fleet", "a", { clone });
  assert.strictEqual(page.text, "a");
});

test("the clone is read at its head commit, not the working tree", async () => {
  const gw = stub({}, { token: undefined });
  const clone = makeClone("fleet", { "a.md": "committed\n" });
  fs.writeFileSync(path.join(clone, "a.md"), "local edit\n");
  assert.strictEqual((await gw.kb.readPage("fleet", "a", { clone })).text, "committed\n");
  fs.rmSync(path.join(clone, "a.md"));
  assert.strictEqual((await gw.kb.readPage("fleet", "a", { clone })).text, "committed\n");
  await rejectsWith(gw.kb.readPage("fleet", "missing", { clone }), Err.GatewayKbPageError, (e) => {
    assert.strictEqual(e.reason, "not-found");
    assert.strictEqual(e.source, "clone");
    assert.strictEqual(e.gatewayReason, "no-token");
  });
});

test("a symbolic link or submodule in the clone is refused, at the page or on the way to it", async () => {
  const gw = stub({}, { token: undefined });
  const outside = path.join(tmp(), "secret.txt");
  fs.writeFileSync(outside, "outside the clone\n");
  const clone = makeClone("fleet", { "a.md": "a" });
  commitSpecialEntry(clone, "linked.md", "120000", outside);
  commitSpecialEntry(clone, "dirlink", "120000", path.dirname(outside));
  commitSpecialEntry(clone, "sub", "160000");
  for (const page of ["linked", "linked.md", "dirlink/secret.txt.md", "dirlink/", "sub/x"]) {
    await rejectsWith(gw.kb.readPage("fleet", page, { clone }), Err.GatewayKbPageError, (e) =>
      assert.strictEqual(e.reason, "clone-refused", page)
    );
  }
  assert.ok(!thrownMessages.some((m) => m.includes("outside the clone")));
});

// ── Page addresses ──────────────────────────────────────────────────────

test("page addresses that leave the knowledge base, or carry a token, are refused before anything is sent", async () => {
  const gw = stub({});
  for (const page of [
    "../x",
    "a/../../x",
    "/etc/passwd",
    "a//b",
    "./a",
    "C:/x",
    "a\\b",
    "a\u0000b",
    "a\u200bb",
    `x/${TOKEN}`,
    7,
  ]) {
    await rejectsWith(gw.kb.readPage("docs", page), Err.GatewayKbPageError, (e) =>
      assert.strictEqual(e.reason, "bad-page")
    );
  }
  await rejectsWith(gw.kb.readPage(`x${TOKEN}`, "a"), Err.GatewayInvalidArgumentError);
  assert.strictEqual(gw.requests.length, 0);
});

test("each page segment is percent-encoded", async () => {
  const gw = stub({ "GET /support/docs/a%3Fb/c%23d%25.md": () => text("ok") });
  assert.strictEqual((await gw.kb.readPage("docs", "a?b/c#d%")).text, "ok");
});

// ── MCP headers ─────────────────────────────────────────────────────────

test("mcpHeaders returns the stored token's header, reading the store each time, and sends nothing", async () => {
  const gw = stub({});
  assert.deepStrictEqual(await gw.service.mcpHeaders(), { Authorization: `Bearer ${TOKEN}` });
  gw.setToken(`${TOKEN}rotated`);
  assert.deepStrictEqual(await gw.service.mcpHeaders({ url: `${ORIGIN}/mcp` }), {
    Authorization: `Bearer ${TOKEN}rotated`,
  });
  assert.strictEqual(gw.requests.length, 0);
});

test("mcpHeaders gives the token only for a URL on the gateway's origin", async () => {
  const gw = stub({});
  for (const url of [
    "https://evil.example/mcp",
    "https://gw.example@evil.example/mcp",
    "https://evil.example\\@gw.example/mcp",
    "https://gw.example.evil.example/mcp",
    "http://gw.example/mcp",
    "https://gw.example:8443/mcp",
    "https://user:pass@gw.example/mcp",
    "not a url",
  ]) {
    await rejectsWith(gw.service.mcpHeaders({ url }), Err.GatewayConfigError, (e) => {
      assert.ok(!e.message.includes("evil"), "the URL is not quoted");
    });
  }
  assert.strictEqual(gw.tokenReads(), 0, "the token is not read for a refused URL");
});

test("mcpHeaders: signed out and malformed tokens are typed errors that never quote the value", async () => {
  await rejectsWith(stub({}, { token: undefined }).service.mcpHeaders(), Err.GatewayAuthError, (e) =>
    assert.strictEqual(e.reason, "token-missing")
  );
  await rejectsWith(stub({}, { token: "secret-but-not-b6pt" }).service.mcpHeaders(), Err.GatewayAuthError, (e) => {
    assert.strictEqual(e.reason, "token-malformed");
    assert.ok(!e.message.includes("secret-but-not-b6pt"));
  });
});

test("mcpCheck: accepted, with the token's own row, after the token list showed the token is live", async () => {
  const gw = stub({ "POST /mcp": () => json({ jsonrpc: "2.0", id: 1, result: {} }) });
  const check = await gw.service.mcpCheck();
  assert.deepStrictEqual(check, {
    accepted: true,
    problem: null,
    scope: null,
    status: 200,
    token: {
      alias: "laptop",
      scopes: ["mcp", "kb:read", "tokens:self"],
      expiresAt: "2027-01-01T00:00:00Z",
      refreshable: true,
    },
    scopes: { mcp: true, "kb:read": true },
  });
  assert.deepStrictEqual(
    gw.requests.map((r) => [r.method, r.path]),
    [
      ["GET", "/api/v1/tokens"],
      ["POST", "/mcp"],
    ]
  );
  const probe = gw.requests[1];
  assert.strictEqual(probe.headers.Authorization, `Bearer ${TOKEN}`);
  assert.strictEqual(JSON.parse(probe.body).method, "ping");
});

test("mcpCheck: a 200 ping is not acceptance when the token list says 401 token-invalid", async () => {
  // The gateway's mcp scope filter passes a token that is not live through, so ping answers 200 for it.
  const gw = stub({
    "POST /mcp": () => json({ jsonrpc: "2.0", id: 1, result: {} }),
    "GET /api/v1/tokens": () => json({ error: "token-invalid" }, 401),
  });
  const check = await gw.service.mcpCheck();
  assert.deepStrictEqual([check.accepted, check.problem, check.status], [false, "token-invalid", 401]);
});

test("mcpCheck: signed out, malformed, scope missing, not permitted, no tokens:self", async () => {
  const missing = stub({}, { token: undefined });
  assert.strictEqual((await missing.service.mcpCheck()).problem, "token-missing");
  assert.strictEqual(missing.requests.length, 0);
  assert.strictEqual((await stub({}, { token: "nope" }).service.mcpCheck()).problem, "token-malformed");
  const scope = await stub({
    "POST /mcp": () => json({ error: "scope-missing", scope: "mcp" }, 403),
  }).service.mcpCheck();
  assert.deepStrictEqual([scope.problem, scope.scope], ["scope-missing", "mcp"]);
  assert.strictEqual(
    (await stub({ "POST /mcp": () => json({ error: "not-permitted" }, 403) }).service.mcpCheck()).problem,
    "not-permitted"
  );
  const noSelf = await stub({
    "POST /mcp": () => json({ jsonrpc: "2.0", id: 1, result: {} }),
    "GET /api/v1/tokens": () => json({ error: "scope-missing", scope: "tokens:self" }, 403),
  }).service.mcpCheck();
  assert.deepStrictEqual([noSelf.accepted, noSelf.token], [true, null]);
});

test("mcpCheck: 404, 429, 5xx, the network or a redirect leave the verdict not established (thrown)", async () => {
  const ok = () => json({ jsonrpc: "2.0", id: 1, result: {} });
  for (const code of [404, 429, 500, 405]) {
    await rejectsWith(stub({ "POST /mcp": () => status(code) }).service.mcpCheck(), Err.GatewayError, (e) =>
      assert.strictEqual(e.status, code)
    );
    await rejectsWith(
      stub({ "POST /mcp": ok, "GET /api/v1/tokens": () => status(code) }).service.mcpCheck(),
      Err.GatewayError,
      (e) => assert.strictEqual(e.status, code)
    );
  }
  await rejectsWith(stub({ "POST /mcp": () => status(503) }).service.mcpCheck(), Err.GatewayUnavailableError);
  await rejectsWith(
    stub({ "POST /mcp": ok, "GET /api/v1/tokens": () => status(503) }).service.mcpCheck(),
    Err.GatewayUnavailableError
  );
  await rejectsWith(
    stub({
      "POST /mcp": () => {
        throw new TypeError(`fetch failed ${TOKEN}`);
      },
    }).service.mcpCheck(),
    Err.GatewayUnavailableError
  );
  await rejectsWith(
    stub({
      "POST /mcp": () => new Response(null, { status: 307, headers: { Location: "https://evil.example/mcp" } }),
    }).service.mcpCheck(),
    Err.GatewayUnexpectedResponseError,
    (e) => assert.strictEqual(e.code, "redirect-refused")
  );
});

test("mcpCheck: one token read serves both requests, even when the store changes in between", async () => {
  const gw = stub(
    { "POST /mcp": () => json({ jsonrpc: "2.0", id: 1, result: {} }) },
    { afterTokenRead: (set) => set(`${TOKEN}replacement`) }
  );
  const check = await gw.service.mcpCheck();
  assert.strictEqual(gw.tokenReads(), 1);
  assert.deepStrictEqual(
    gw.requests.map((r) => r.headers.Authorization),
    [`Bearer ${TOKEN}`, `Bearer ${TOKEN}`]
  );
  assert.strictEqual(check.token.alias, "laptop", "the row is the probed token's");
});

test("mcpCheck scopes: kb:read from the row; without one from a listing under the same token; null when not live", async () => {
  const ok = () => json({ jsonrpc: "2.0", id: 1, result: {} });
  const noSelf = () => json({ error: "scope-missing", scope: "tokens:self" }, 403);

  // No row: the listing answers, asked with the one token read even though the store changes after it.
  const swap = stub(
    { "POST /mcp": ok, "GET /api/v1/tokens": noSelf },
    { afterTokenRead: (set) => set(`${TOKEN}replacement`) }
  );
  const listed = await swap.service.mcpCheck();
  assert.deepStrictEqual(listed.scopes, { mcp: true, "kb:read": true });
  assert.deepStrictEqual(
    swap.requests.map((r) => [r.method, r.path, r.headers.Authorization]),
    [
      ["GET", "/api/v1/tokens", `Bearer ${TOKEN}`],
      ["GET", "/api/v1/knowledge-bases", `Bearer ${TOKEN}`],
      ["POST", "/mcp", `Bearer ${TOKEN}`],
    ]
  );
  assert.strictEqual(swap.tokenReads(), 1);

  // No row and the listing refused for its scope: kb:read false, still accepted by /mcp.
  const noKb = await stub({
    "POST /mcp": ok,
    "GET /api/v1/tokens": noSelf,
    "GET /api/v1/knowledge-bases": () => json({ error: "scope-missing", scope: "kb:read" }, 403),
  }).service.mcpCheck();
  assert.deepStrictEqual([noKb.accepted, noKb.scopes], [true, { mcp: true, "kb:read": false }]);

  // The row without kb:read: no listing asked.
  const rowOnly = stub({
    "POST /mcp": ok,
    "GET /api/v1/tokens": () =>
      json({
        tokens: [
          {
            id: "t1",
            alias: "mcp-only",
            owner: "me",
            scopes: ["mcp", "tokens:self"],
            createdAt: null,
            expiresAt: null,
            lastUsedAt: null,
            current: true,
            refreshable: false,
          },
        ],
      }),
  });
  const fromRow = await rowOnly.service.mcpCheck();
  assert.deepStrictEqual(fromRow.scopes, { mcp: true, "kb:read": false });
  assert.ok(!rowOnly.requests.some((r) => r.path === "/api/v1/knowledge-bases"));

  // /mcp refuses for its scope: mcp false, kb:read still told.
  const noMcp = await stub({
    "POST /mcp": () => json({ error: "scope-missing", scope: "mcp" }, 403),
  }).service.mcpCheck();
  assert.deepStrictEqual(noMcp.scopes, { mcp: false, "kb:read": true });

  // Not live, or nothing sent: both unknown.
  const dead = await stub({
    "POST /mcp": ok,
    "GET /api/v1/tokens": () => json({ error: "token-invalid" }, 401),
  }).service.mcpCheck();
  assert.deepStrictEqual(dead.scopes, { mcp: null, "kb:read": null });
  assert.deepStrictEqual((await stub({}, { token: undefined }).service.mcpCheck()).scopes, {
    mcp: null,
    "kb:read": null,
  });

  // A listing that is not a verdict (5xx) leaves the check not established.
  await rejectsWith(
    stub({
      "POST /mcp": ok,
      "GET /api/v1/tokens": noSelf,
      "GET /api/v1/knowledge-bases": () => status(503),
    }).service.mcpCheck(),
    Err.GatewayUnavailableError
  );
});

// ── Review round 1 ──────────────────────────────────────────────────────

const PASTED = "b6pt_pasted_secret_0123456789";
const leaked = () => [...thrownMessages, ...logLines].filter((line) => line.includes(PASTED));

test("a 404 listing is final even when its body breaks off: no clone read", async () => {
  const clone = makeClone("fleet", { "a.md": "a" });
  const gw = stub({ "GET /api/v1/knowledge-bases": () => brokenBody(404) });
  await rejectsWith(gw.kb.readPage("fleet", "a", { clone }), Err.GatewayKbPageError, (e) => {
    assert.strictEqual(e.reason, "not-found");
    assert.strictEqual(e.source, "gateway");
  });
  // A refusal with a broken body is still that refusal: here a 401, so the clone is read.
  const refused = stub({ "GET /api/v1/knowledge-bases": () => brokenBody(401) });
  assert.strictEqual((await refused.kb.readPage("fleet", "a", { clone })).fallbackReason, "refused");
  // And a 2xx listing whose body breaks off is unavailable.
  const broken = stub({ "GET /api/v1/knowledge-bases": () => brokenBody(200) });
  assert.strictEqual((await broken.kb.readPage("fleet", "a", { clone })).fallbackReason, "unavailable");
});

test("a token-shaped path, clone or cwd never reaches a message or a log line", async () => {
  const gw = stub({});
  await rejectsWith(gw.service.client.getText(`/x/${PASTED}.md`, { auth: true }), Err.GatewayNotFoundError);
  await rejectsWith(
    gw.service.client.getText(`/x/${PASTED.toUpperCase()}.md`, { auth: false }),
    Err.GatewayNotFoundError
  );
  await rejectsWith(gw.service.client.getJson(`/api/v1/${PASTED}`), Err.GatewayNotFoundError);
  const offline = stub({}, { token: undefined });
  await rejectsWith(offline.kb.readPage("fleet", "", { clone: PASTED }), Err.GatewayInvalidArgumentError);
  await rejectsWith(offline.kb.readPage("fleet", "", { clone: "x", cwd: PASTED }), Err.GatewayInvalidArgumentError);
  await rejectsWith(offline.kb.readPage("fleet", "", { clone: PASTED, cwd: tmp() }), Err.GatewayKbPageError, (e) =>
    assert.strictEqual(e.reason, "not-a-clone")
  );
  const parent = tmp();
  const wrong = makeClone("other", { "README.md": "x" });
  fs.renameSync(wrong, path.join(parent, PASTED));
  await rejectsWith(
    offline.kb.readPage("fleet", "", { clone: path.join(parent, PASTED) }),
    Err.GatewayKbPageError,
    (e) => assert.strictEqual(e.reason, "clone-mismatch")
  );
  const right = makeClone("fleet", { "README.md": "x" });
  fs.renameSync(right, path.join(parent, `${PASTED}2`));
  await rejectsWith(
    offline.kb.readPage("fleet", "missing", { clone: path.join(parent, `${PASTED}2`) }),
    Err.GatewayKbPageError,
    (e) => assert.strictEqual(e.reason, "not-found")
  );
  assert.deepStrictEqual(leaked(), []);
  assert.ok(!thrownMessages.some((m) => m.includes(PASTED.toUpperCase())));
});

test("a clone whose git data links outside its .git is refused before anything is read", async () => {
  const gw = stub({}, { token: undefined });
  const other = makeClone("other", { "secret.md": "another repository's secret\n" });
  const relink = (clone, sub, target) => {
    const at = path.join(clone, ".git", sub);
    fs.rmSync(at, { recursive: true, force: true });
    fs.symlinkSync(target, at, "junction"); // a junction on Windows (no privilege needed), a link elsewhere
  };
  // .git/objects pointing at another repository's objects, whose HEAD names the secret's commit.
  const viaObjects = makeClone("fleet", { "README.md": "fleet\n" });
  relink(viaObjects, "objects", path.join(other, ".git", "objects"));
  fs.writeFileSync(path.join(viaObjects, ".git", "HEAD"), `${git(other, "rev-parse", "HEAD")}\n`);
  // .git/refs pointing elsewhere, and one objects fan-out folder linked out.
  const viaRefs = makeClone("fleet", { "README.md": "fleet\n" });
  relink(viaRefs, "refs", path.join(other, ".git", "refs"));
  const viaFanOut = makeClone("fleet", { "README.md": "fleet\n" });
  const fan = fs.readdirSync(path.join(viaFanOut, ".git", "objects")).find((n) => /^[0-9a-f]{2}$/.test(n));
  relink(viaFanOut, path.join("objects", fan), path.join(other, ".git", "objects"));
  // Borrowed object stores.
  const viaAlternates = makeClone("fleet", { "README.md": "fleet\n" });
  fs.mkdirSync(path.join(viaAlternates, ".git", "objects", "info"), { recursive: true });
  fs.writeFileSync(
    path.join(viaAlternates, ".git", "objects", "info", "alternates"),
    path.join(other, ".git", "objects")
  );
  for (const clone of [viaObjects, viaRefs, viaFanOut, viaAlternates]) {
    for (const page of ["secret", ""]) {
      await rejectsWith(gw.kb.readPage("fleet", page, { clone }), Err.GatewayKbPageError, (e) =>
        assert.strictEqual(e.reason, "not-a-clone")
      );
    }
  }
  // A file link (HEAD), where the platform allows one without privilege.
  const viaHead = makeClone("fleet", { "README.md": "fleet\n" });
  const head = path.join(viaHead, ".git", "HEAD");
  fs.rmSync(head);
  try {
    fs.symlinkSync(path.join(other, ".git", "HEAD"), head, "file");
  } catch (error) {
    if (error.code !== "EPERM") throw error;
    return;
  }
  await rejectsWith(gw.kb.readPage("fleet", "", { clone: viaHead }), Err.GatewayKbPageError, (e) =>
    assert.strictEqual(e.reason, "not-a-clone")
  );
});

test("a ref with a backslash, URL delimiter, dot segment or bad tenant is refused before any URL is built", async () => {
  const gw = stub({}, { token: undefined });
  const marketplace = makeClone("x", { "README.md": "x" }, `${ORIGIN}/api/v1/git/marketplace/arbitrary.git`);
  for (const ref of [
    "x\\..\\..\\marketplace\\arbitrary",
    "..",
    "a.b",
    "a?b",
    "a#b",
    "a%2fb",
    "a b",
    "-a",
    "a-",
    "U1x/name",
    "U0/name",
    "U1%2f/name",
    `${"a".repeat(65)}`,
  ]) {
    await rejectsWith(gw.kb.readPage(ref, "", { clone: marketplace }), Err.GatewayKnowledgeBaseError, (e) =>
      assert.strictEqual(e.reason, "bad-ref", ref)
    );
  }
  assert.strictEqual(gw.requests.length, 0);
  // Upper case is the same name, and a tenant typed u<digits> is U<digits>.
  const clone = makeClone("fleet", { "README.md": "fleet\n" }, `${ORIGIN}/api/v1/git/U12-system/kb-fleet.git`);
  assert.strictEqual((await gw.kb.readPage("u12/Fleet", "", { clone })).text, "fleet\n");
});

test("a redirect is checked against, and sent to, the first request's origin, never a re-read configuration", async () => {
  const B = "https://gw-b.example";
  let reads = 0;
  const switching = async () => (reads++ === 0 ? ORIGIN : B);
  const toB = stub(
    {
      "GET /support/docs/Building.md": () =>
        new Response(null, { status: 308, headers: { Location: `${B}/support/docs/Building/README.md` } }),
      [`${B} GET /support/docs/Building/README.md`]: () => text("from B"),
    },
    { gatewayUrl: switching }
  );
  await rejectsWith(toB.kb.readPage("docs", "Building"), Err.GatewayKbPageError, (e) =>
    assert.strictEqual(e.gatewayReason, "unexpected")
  );
  assert.ok(
    toB.requests.every((r) => r.origin === ORIGIN),
    "nothing went to the second origin"
  );
  const pinned = stub(
    {
      "GET /x/Deployment.md": () =>
        new Response(null, { status: 308, headers: { Location: "/x/Deployment/README.md" } }),
      "GET /x/Deployment/README.md": () => text("deploy from the first origin"),
      [`${B} GET /x/Deployment/README.md`]: () => text("from B"),
    },
    { gatewayUrl: switching }
  );
  reads = 0;
  const followed = await pinned.service.client.getText("/x/Deployment.md", {
    auth: true,
    redirectTo: "/x/Deployment/README.md",
  });
  assert.strictEqual(followed.text, "deploy from the first origin");
  assert.ok(pinned.requests.every((r) => r.origin === ORIGIN));
});

// ── Run ─────────────────────────────────────────────────────────────────

(async () => {
  for (const [name, fn] of pending) {
    try {
      await fn();
      console.log(`  ✓ ${name}`);
    } catch (error) {
      failures++;
      console.error(`  ✗ ${name}\n    ${error && error.stack}`);
    }
  }

  const leaks = [...thrownMessages, ...logLines].filter((line) => line.includes(TOKEN) || line.includes(PASTED));
  if (thrownMessages.length === 0 || leaks.length > 0) {
    failures++;
    console.error(`  ✗ the token never appears in a thrown message or log line\n    ${leaks.join("\n    ")}`);
  } else {
    console.log(
      `  ✓ the token never appears in a thrown message or log line (${thrownMessages.length} errors, ${logLines.length} log lines)`
    );
  }

  for (const dir of scratch) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  if (failures > 0) {
    console.error(`\nGatewayKbReadPage: ${failures} failing`);
    process.exit(1);
  }
  console.log(`\nGatewayKbReadPage: all ${pending.length + 1} passing`);
})();
