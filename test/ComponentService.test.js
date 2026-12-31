// Behavioural specs for ComponentService (ClickUp 86bcd80mx): repo-URL parsing,
// repoName → catalog-id resolution with its cache, create, list and update of a
// component, build submit + wait loop, status reads, and publish refusals
// surfacing the platform's own message.
//
// b6p-core has no test framework; this is a minimal, dependency-free node
// script (run via `npm test`). It exercises the COMPILED classes from dist/
// with a fake PlatformContext so no network is touched.
const assert = require("node:assert");
const { ComponentService } = require("../dist/component/ComponentService.js");
const { Err } = require("../dist/Err.js");

let failures = 0;
const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

const REPO_URL = "https://config.example.net/git/component/revenue-tile.git";

/**
 * Build a ComponentService over a fake context whose csrfFetch answers from
 * `bodies` in order (each entry is the parsed JSON the GraphQL endpoint
 * returns; the last entry repeats). Returns { service, calls } where each call
 * records { url, query, variables, retries }. An entry can also be
 * { __throw: error } (csrfFetch throws it), { __httpStatus, __text | __json }
 * (a non-OK answer) or { __rawBody } (a 200 with that text). `warmups` lists the
 * plain fetches (the CSRF warm-up), `logs` the logger's info and warn lines.
 * Like web 26.12.07.00, it refuses a document that declares an id variable as
 * String or ID.
 */
function makeService(bodies) {
  const calls = [];
  const warmups = [];
  const logs = [];
  const noop = () => {};
  const ctx = {
    logger: {
      debug: noop,
      info: (m) => logs.push(`info ${m}`),
      warn: (m) => logs.push(`warn ${m}`),
      error: noop,
    },
    prompt: { info: noop, error: noop },
    progress: { withProgress: async (tasks) => Promise.all(tasks.map((t) => t())) },
    fs: {},
    sessionManager: {
      // The CSRF warm-up a request sent with retries 0 makes first.
      fetch: async (url) => {
        warmups.push(String(url));
        return new Response("csrf", { status: 200 });
      },
      csrfFetch: async (url, init, retries) => {
        const parsed = JSON.parse(init.body);
        calls.push({ url: String(url), query: parsed.query, variables: parsed.variables, retries });
        // Web 26.12.07.00 types id slots TopId and refuses an id variable declared String or ID.
        if (/\$\w*[iI]d\w*\s*:\s*\[?\s*(String|ID)\b/.test(parsed.query)) {
          return new Response(
            JSON.stringify({ errors: [{ message: "Variable type 'String!' doesn't match expected type 'TopId!'" }] }),
            { status: 200 }
          );
        }
        const body = bodies[Math.min(calls.length - 1, bodies.length - 1)];
        if (body.__throw) {
          throw body.__throw;
        }
        if (body.__httpStatus) {
          const text = body.__json !== undefined ? JSON.stringify(body.__json) : (body.__text ?? "server error");
          return new Response(text, { status: body.__httpStatus });
        }
        if (body.__rawBody !== undefined) {
          return new Response(body.__rawBody, { status: 200 });
        }
        return new Response(JSON.stringify(body), { status: 200 });
      },
    },
    isDebugMode: () => false,
  };
  return { service: new ComponentService(ctx), calls, warmups, logs };
}

function buildStatus(overrides) {
  return {
    buildId: "b-1",
    ref: "draft",
    sha: "abc123",
    state: "QUEUED",
    diagnostics: [],
    log: null,
    entryUrl: null,
    queuedAt: "2026-10-07T00:00:00Z",
    finishedAt: null,
    componentRowVersion: null,
    ...overrides,
  };
}

const CATALOG = { data: { customComponents: [{ topId: "120190___4", repoName: "revenue-tile" }] } };

// ── parseRepoUrl ─────────────────────────────────────────────────────

test("parseRepoUrl accepts the .git form and strips the suffix", () => {
  const ref = ComponentService.parseRepoUrl(REPO_URL);
  assert.deepStrictEqual(ref, { origin: "https://config.example.net", repoName: "revenue-tile" });
});

test("parseRepoUrl accepts the suffixless form", () => {
  const ref = ComponentService.parseRepoUrl("https://config.example.net/git/component/revenue-tile");
  assert.strictEqual(ref.repoName, "revenue-tile");
});

test("parseRepoUrl keeps a non-default port in the origin", () => {
  const ref = ComponentService.parseRepoUrl("https://localhost:8443/git/component/x.git");
  assert.strictEqual(ref.origin, "https://localhost:8443");
});

test("parseRepoUrl refuses a script repo URL", () => {
  assert.throws(
    () => ComponentService.parseRepoUrl("https://config.example.net/git/script/thing.git"),
    Err.ComponentUrlError
  );
});

test("parseRepoUrl refuses a bare origin and a non-URL", () => {
  assert.throws(() => ComponentService.parseRepoUrl("https://config.example.net"), Err.ComponentUrlError);
  assert.throws(() => ComponentService.parseRepoUrl("revenue-tile"), Err.ComponentUrlError);
});

test("parseRepoUrl refuses a nested path under the component route", () => {
  assert.throws(
    () => ComponentService.parseRepoUrl("https://config.example.net/git/component/a/b.git"),
    Err.ComponentUrlError
  );
});

test("parseRepoUrl refuses non-https schemes with ComponentUrlError", () => {
  // http would send the session token in the clear; ssh/git/file URLs have
  // origin "null" and used to surface later as a raw TypeError on new URL().
  for (const bad of [
    "http://config.example.net/git/component/x.git",
    "ssh://git@config.example.net/git/component/x.git",
    "git://config.example.net/git/component/x.git",
    "file:///git/component/x.git",
  ]) {
    assert.throws(() => ComponentService.parseRepoUrl(bad), Err.ComponentUrlError, bad);
  }
});

test("parseRepoUrl accepts a trailing slash", () => {
  const ref = ComponentService.parseRepoUrl("https://config.example.net/git/component/revenue-tile.git/");
  assert.strictEqual(ref.repoName, "revenue-tile");
});

test("parseRepoUrl refuses an empty repo name spelled as .git", () => {
  assert.throws(() => ComponentService.parseRepoUrl("https://config.example.net/git/component/.git"), Err.ComponentUrlError);
});

// ── resolveComponentId ───────────────────────────────────────────────

test("resolveComponentId finds the catalog row by repoName", async () => {
  const { service, calls } = makeService([CATALOG]);
  const id = await service.resolveComponentId({ origin: "https://config.example.net", repoName: "revenue-tile" });
  assert.strictEqual(id, "120190___4");
  assert.strictEqual(calls.length, 1);
  assert.ok(calls[0].url.endsWith("/gql"), `gql endpoint, got ${calls[0].url}`);
  assert.match(calls[0].query, /customComponents/);
});

test("resolveComponentId caches per origin+name", async () => {
  const { service, calls } = makeService([CATALOG]);
  const ref = { origin: "https://config.example.net", repoName: "revenue-tile" };
  await service.resolveComponentId(ref);
  await service.resolveComponentId(ref);
  assert.strictEqual(calls.length, 1, "second resolution must not refetch the catalog");
});

test("resolveComponentId keys the cache by origin, not by name alone", async () => {
  const otherCatalog = { data: { customComponents: [{ topId: "999___1", repoName: "revenue-tile" }] } };
  const { service, calls } = makeService([CATALOG, otherCatalog]);
  const idA = await service.resolveComponentId({ origin: "https://a.example.net", repoName: "revenue-tile" });
  const idB = await service.resolveComponentId({ origin: "https://b.example.net", repoName: "revenue-tile" });
  assert.strictEqual(calls.length, 2, "a second origin must fetch its own catalog");
  assert.strictEqual(idA, "120190___4");
  assert.strictEqual(idB, "999___1");
});

test("resolveComponentId does not cache a miss", async () => {
  const empty = { data: { customComponents: [] } };
  const { service, calls } = makeService([empty, CATALOG]);
  const ref = { origin: "https://config.example.net", repoName: "revenue-tile" };
  await assert.rejects(service.resolveComponentId(ref), Err.ComponentNotFoundError);
  const id = await service.resolveComponentId(ref);
  assert.strictEqual(id, "120190___4", "a component created after the first fetch must be found");
  assert.strictEqual(calls.length, 2);
});

test("resolveComponentId refuses a non-https origin before any request", async () => {
  // Public entry point that takes the ref directly: the https guarantee
  // parseRepoUrl gives the other operations must hold here too, or the bearer
  // token goes over plaintext.
  const { service, calls } = makeService([CATALOG]);
  await assert.rejects(
    service.resolveComponentId({ origin: "http://config.example.net", repoName: "revenue-tile" }),
    Err.ComponentUrlError
  );
  assert.strictEqual(calls.length, 0, "nothing may be sent to a non-https origin");
});

test("a catalog answer missing its root field throws, never a raw TypeError", async () => {
  const { service } = makeService([{ data: {} }]);
  await assert.rejects(
    service.resolveComponentId({ origin: "https://config.example.net", repoName: "revenue-tile" }),
    (e) => e instanceof Err.ComponentOperationError && /customComponents/.test(e.message)
  );
});

test("a status answer missing its root field throws rather than reading as never-built", async () => {
  const { service } = makeService([CATALOG, { data: {} }]);
  await assert.rejects(
    service.status({ repoUrl: REPO_URL }),
    (e) => e instanceof Err.ComponentOperationError && /customComponentBuild/.test(e.message)
  );
});

test("a 200 whose body is the JSON literal null throws ComponentOperationError", async () => {
  const { service } = makeService([CATALOG, { __rawBody: "null" }]);
  await assert.rejects(
    service.status({ repoUrl: REPO_URL }),
    (e) => e instanceof Err.ComponentOperationError && /not a GraphQL envelope/.test(e.message)
  );
});

test("resolveComponentId names the known components when the name misses", async () => {
  const { service } = makeService([CATALOG]);
  await assert.rejects(
    service.resolveComponentId({ origin: "https://config.example.net", repoName: "nope" }),
    (e) => e instanceof Err.ComponentNotFoundError && e.knownNames.includes("revenue-tile")
  );
});

// ── build ────────────────────────────────────────────────────────────

test("build submits the mutation with the resolved id and the given ref", async () => {
  const { service, calls } = makeService([CATALOG, { data: { buildCustomComponent: buildStatus() } }]);
  const result = await service.build({ repoUrl: REPO_URL, ref: "draft" });
  assert.strictEqual(result.state, "QUEUED");
  assert.match(calls[1].query, /buildCustomComponent\(id: "120190___4", ref: \$ref\)/);
  assert.deepStrictEqual(calls[1].variables, { ref: "draft" });
});

test("build sends ref: null when none is given, so the platform defaults it to draft", async () => {
  const { service, calls } = makeService([CATALOG, { data: { buildCustomComponent: buildStatus() } }]);
  await service.build({ repoUrl: REPO_URL });
  assert.strictEqual(calls[1].variables.ref, null);
});

test("build with wait polls until the build succeeds", async () => {
  const { service, calls } = makeService([
    CATALOG,
    { data: { buildCustomComponent: buildStatus({ state: "QUEUED" }) } },
    { data: { customComponentBuild: buildStatus({ state: "RUNNING" }) } },
    { data: { customComponentBuild: buildStatus({ state: "SUCCEEDED", entryUrl: "/component/revenue-tile/abc123/remoteEntry.js" }) } },
  ]);
  const result = await service.build({ repoUrl: REPO_URL, wait: true, pollIntervalMs: 0, timeoutMs: 5_000 });
  assert.strictEqual(result.state, "SUCCEEDED");
  assert.strictEqual(result.entryUrl, "/component/revenue-tile/abc123/remoteEntry.js");
  assert.match(calls[2].query, /customComponentBuild\(id: "120190___4", sha: \$sha\)/);
  assert.deepStrictEqual(calls[2].variables, { sha: "abc123" });
});

test("build with wait returns a FAILED build rather than throwing", async () => {
  const failed = buildStatus({
    state: "FAILED",
    diagnostics: [{ severity: "ERROR", file: "src/Component.tsx", line: 3, column: 1, message: "boom" }],
  });
  const { service } = makeService([
    CATALOG,
    { data: { buildCustomComponent: buildStatus({ state: "QUEUED" }) } },
    { data: { customComponentBuild: failed } },
  ]);
  const result = await service.build({ repoUrl: REPO_URL, wait: true, pollIntervalMs: 0, timeoutMs: 5_000 });
  assert.strictEqual(result.state, "FAILED");
  assert.strictEqual(result.diagnostics[0].message, "boom");
});

test("build with wait returns a terminal submit answer without polling", async () => {
  // Idempotent resubmit of an already-succeeded commit answers SUCCEEDED directly.
  const { service, calls } = makeService([
    CATALOG,
    { data: { buildCustomComponent: buildStatus({ state: "SUCCEEDED" }) } },
  ]);
  const result = await service.build({ repoUrl: REPO_URL, wait: true, pollIntervalMs: 0, timeoutMs: 5_000 });
  assert.strictEqual(result.state, "SUCCEEDED");
  assert.strictEqual(calls.length, 2, "a terminal submit answer must not start the poll loop");
});

test("build with wait throws ComponentBuildTimeoutError when the budget elapses", async () => {
  const { service } = makeService([
    CATALOG,
    { data: { buildCustomComponent: buildStatus({ state: "QUEUED" }) } },
    { data: { customComponentBuild: buildStatus({ state: "RUNNING" }) } },
  ]);
  // A positive budget so the loop actually polls: the error must carry the
  // last state the polls observed, not the submit answer's.
  await assert.rejects(
    service.build({ repoUrl: REPO_URL, wait: true, pollIntervalMs: 0, timeoutMs: 50 }),
    (e) => e instanceof Err.ComponentBuildTimeoutError && e.lastState === "RUNNING" && e.buildId === "b-1"
  );
});

test("build with wait follows a newer build of the same commit instead of waiting on the replaced one", async () => {
  // The platform answers the newest build of the sha. After a resubmit every read names the new
  // build; the wait must move to it, not poll for the old id until the budget runs out.
  const { service, calls, logs } = makeService([
    CATALOG,
    { data: { buildCustomComponent: buildStatus({ buildId: "b-1", state: "QUEUED" }) } },
    { data: { customComponentBuild: buildStatus({ buildId: "b-2", state: "RUNNING" }) } },
    { data: { customComponentBuild: buildStatus({ buildId: "b-2", state: "SUCCEEDED" }) } },
  ]);
  const result = await service.build({ repoUrl: REPO_URL, wait: true, pollIntervalMs: 0, timeoutMs: 5_000 });
  assert.strictEqual(result.buildId, "b-2");
  assert.strictEqual(result.state, "SUCCEEDED");
  assert.strictEqual(calls.length, 4, "no extra polls");
  assert.ok(
    logs.some((l) => /Build b-1 .* was replaced by build b-2/.test(l)),
    logs.join(" | ")
  );
});

test("build with wait returns the newer build even when it already failed", async () => {
  const { service } = makeService([
    CATALOG,
    { data: { buildCustomComponent: buildStatus({ buildId: "b-1", state: "RUNNING" }) } },
    { data: { customComponentBuild: buildStatus({ buildId: "b-2", state: "FAILED" }) } },
  ]);
  const result = await service.build({ repoUrl: REPO_URL, wait: true, pollIntervalMs: 0, timeoutMs: 5_000 });
  assert.strictEqual(result.buildId, "b-2");
  assert.strictEqual(result.state, "FAILED");
});

test("build with wait reads again after a 5xx, a used-up retry or a timeout on a status read", async () => {
  const { service, calls, logs } = makeService([
    CATALOG,
    { data: { buildCustomComponent: buildStatus({ state: "QUEUED" }) } },
    { __httpStatus: 502, __text: "<html>bad gateway</html>" },
    { __throw: new Err.RetryAttemptsExhaustedError("fetch failed\n    at stack line") },
    { __throw: new Err.RequestTimeoutError() },
    { data: { customComponentBuild: buildStatus({ state: "SUCCEEDED" }) } },
  ]);
  const result = await service.build({ repoUrl: REPO_URL, wait: true, pollIntervalMs: 0, timeoutMs: 5_000 });
  assert.strictEqual(result.state, "SUCCEEDED");
  assert.strictEqual(calls.length, 6);
  const warnings = logs.filter((l) => l.startsWith("warn "));
  assert.strictEqual(warnings.length, 3);
  assert.ok(!warnings.join("\n").includes("stack line"), "only the first line of a session error is logged");
});

test("build with wait gives up after six failed status reads in a row, with the last error", async () => {
  const { service, calls } = makeService([
    CATALOG,
    { data: { buildCustomComponent: buildStatus({ state: "QUEUED" }) } },
    { __httpStatus: 503, __text: "unavailable" },
  ]);
  await assert.rejects(
    service.build({ repoUrl: REPO_URL, wait: true, pollIntervalMs: 0, timeoutMs: 5_000 }),
    (e) => e instanceof Err.ComponentHttpError && e.status === 503
  );
  assert.strictEqual(calls.length, 2 + 6, "five retried reads, the sixth ends the wait");
});

test("build with wait does not read again after a refusal or a 4xx", async () => {
  const refused = makeService([
    CATALOG,
    { data: { buildCustomComponent: buildStatus({ state: "QUEUED" }) } },
    { errors: [{ message: "id names no custom component.", extensions: { code: "NOT_FOUND" } }] },
  ]);
  await assert.rejects(
    refused.service.build({ repoUrl: REPO_URL, wait: true, pollIntervalMs: 0, timeoutMs: 5_000 }),
    Err.ComponentOperationError
  );
  assert.strictEqual(refused.calls.length, 3);
  const notFound = makeService([
    CATALOG,
    { data: { buildCustomComponent: buildStatus({ state: "QUEUED" }) } },
    { __httpStatus: 404, __text: "nope" },
  ]);
  await assert.rejects(
    notFound.service.build({ repoUrl: REPO_URL, wait: true, pollIntervalMs: 0, timeoutMs: 5_000 }),
    (e) => e instanceof Err.ComponentHttpError && e.status === 404
  );
  assert.strictEqual(notFound.calls.length, 3);
});

test("build with wait: an aborted signal ends the wait with the signal's reason and leaves no timer", async () => {
  const { service, calls } = makeService([
    CATALOG,
    { data: { buildCustomComponent: buildStatus({ state: "QUEUED" }) } },
    { data: { customComponentBuild: buildStatus({ state: "RUNNING" }) } },
  ]);
  const controller = new AbortController();
  const reason = new Error("user gave up");
  const waiting = service.build({
    repoUrl: REPO_URL,
    wait: true,
    pollIntervalMs: 60_000,
    timeoutMs: 600_000,
    signal: controller.signal,
  });
  setTimeout(() => controller.abort(reason), 20);
  await assert.rejects(waiting, (e) => e === reason);
  assert.strictEqual(calls.length, 2, "aborted during the first sleep: no status read");
});

test("build with wait: a poll interval longer than a timer can hold does not poll flat out", async () => {
  const { service, calls } = makeService([
    CATALOG,
    { data: { buildCustomComponent: buildStatus({ state: "QUEUED" }) } },
    { data: { customComponentBuild: buildStatus({ state: "RUNNING" }) } },
  ]);
  const controller = new AbortController();
  const waiting = service.build({
    repoUrl: REPO_URL,
    wait: true,
    pollIntervalMs: 3_000_000_000,
    timeoutMs: 4_000_000_000,
    signal: controller.signal,
  });
  await new Promise((resolve) => setTimeout(resolve, 60));
  controller.abort(new Error("stop"));
  await assert.rejects(waiting, /stop/);
  assert.strictEqual(calls.length, 2, "no status read in 60 ms: the sleep was clamped, not cut to 1 ms");
});

test("build with wait: timeoutMs 0 ends the wait before the first read; a NaN budget falls back to the default", async () => {
  const zero = makeService([CATALOG, { data: { buildCustomComponent: buildStatus({ state: "QUEUED" }) } }]);
  await assert.rejects(
    zero.service.build({ repoUrl: REPO_URL, wait: true, pollIntervalMs: 0, timeoutMs: 0 }),
    (e) => e instanceof Err.ComponentBuildTimeoutError && e.lastState === "QUEUED" && /after 0ms/.test(e.message)
  );
  assert.strictEqual(zero.calls.length, 2);
  const nan = makeService([
    CATALOG,
    { data: { buildCustomComponent: buildStatus({ state: "QUEUED" }) } },
    { data: { customComponentBuild: buildStatus({ state: "SUCCEEDED" }) } },
  ]);
  const result = await nan.service.build({ repoUrl: REPO_URL, wait: true, pollIntervalMs: Number.NaN, timeoutMs: Number.NaN, signal: AbortSignal.timeout(10_000) });
  assert.strictEqual(result.state, "SUCCEEDED");
});

test("the timeout message gives short budgets in milliseconds and says the build was not cancelled", () => {
  const short = new Err.ComponentBuildTimeoutError("revenue-tile", "abc123", "b-1", "RUNNING", 400);
  assert.match(short.message, /still RUNNING after 400ms/);
  assert.match(short.message, /the build was not cancelled/);
  const long = new Err.ComponentBuildTimeoutError("revenue-tile", "abc123", "b-1", "RUNNING", 900_000);
  assert.match(long.message, /after 900s/);
});

test("build with wait keeps polling through a null status read", async () => {
  const { service } = makeService([
    CATALOG,
    { data: { buildCustomComponent: buildStatus({ state: "QUEUED" }) } },
    { data: { customComponentBuild: null } },
    { data: { customComponentBuild: buildStatus({ state: "SUCCEEDED" }) } },
  ]);
  const result = await service.build({ repoUrl: REPO_URL, wait: true, pollIntervalMs: 0, timeoutMs: 5_000 });
  assert.strictEqual(result.state, "SUCCEEDED");
});

// ── status ───────────────────────────────────────────────────────────

test("status passes the sha through and returns the platform's answer", async () => {
  const { service, calls } = makeService([CATALOG, { data: { customComponentBuild: buildStatus() } }]);
  const result = await service.status({ repoUrl: REPO_URL, sha: "abc123" });
  assert.strictEqual(result.buildId, "b-1");
  assert.match(calls[1].query, /customComponentBuild\(id: "120190___4", sha: \$sha\)/);
  assert.deepStrictEqual(calls[1].variables, { sha: "abc123" });
});

test("status answers null when nothing was ever built", async () => {
  const { service } = makeService([CATALOG, { data: { customComponentBuild: null } }]);
  const result = await service.status({ repoUrl: REPO_URL });
  assert.strictEqual(result, null);
});

// ── publish ──────────────────────────────────────────────────────────

test("publish returns the published build with the new componentRowVersion", async () => {
  const published = buildStatus({ state: "SUCCEEDED", componentRowVersion: 7 });
  const { service, calls } = makeService([CATALOG, { data: { publishCustomComponent: published } }]);
  const result = await service.publish({ repoUrl: REPO_URL });
  assert.strictEqual(result.componentRowVersion, 7);
  assert.match(calls[1].query, /publishCustomComponent\(id: "120190___4"\)/);
  assert.deepStrictEqual(calls[1].variables, {});
});

test("no document declares an id variable: the id is a string literal, which TopId, ID and String slots all take", async () => {
  const { service, calls } = makeService([
    CATALOG,
    { data: { buildCustomComponent: buildStatus() } },
    { data: { customComponentBuild: buildStatus() } },
    { data: { publishCustomComponent: buildStatus({ state: "SUCCEEDED" }) } },
  ]);
  await service.build({ repoUrl: REPO_URL });
  await service.status({ repoUrl: REPO_URL });
  await service.publish({ repoUrl: REPO_URL });
  assert.strictEqual(calls.length, 4);
  for (const call of calls) {
    assert.doesNotMatch(call.query, /\$id\b/, call.query);
    assert.ok(!("id" in call.variables), "the id is not sent as a variable");
  }
});

test("an id is escaped as a GraphQL string literal", async () => {
  const odd = { data: { customComponents: [{ topId: 'a"b\\c', repoName: "revenue-tile" }] } };
  const { service, calls } = makeService([odd, { data: { customComponentBuild: null } }]);
  await service.status({ repoUrl: REPO_URL });
  assert.ok(calls[1].query.includes('customComponentBuild(id: "a\\"b\\\\c", sha: $sha)'), calls[1].query);
});

test("publish surfaces the platform's refusal text verbatim", async () => {
  const refusal =
    "No SUCCEEDED build of draft's current commit — run buildCustomComponent for this component and re-run publish once it reports SUCCEEDED";
  const { service } = makeService([CATALOG, { errors: [{ message: refusal }] }]);
  await assert.rejects(
    service.publish({ repoUrl: REPO_URL }),
    (e) => e instanceof Err.ComponentOperationError && e.fromPlatform === true && e.messages[0] === refusal
  );
});

test("a non-OK answer with no GraphQL errors throws ComponentHttpError with the status and a short body start", async () => {
  const { service } = makeService([CATALOG, { __httpStatus: 502, __text: "bad gateway " + "x".repeat(2_000) }]);
  await assert.rejects(
    service.status({ repoUrl: REPO_URL }),
    (e) =>
      e instanceof Err.ComponentHttpError &&
      e instanceof Err.ComponentError &&
      e.status === 502 &&
      /HTTP 502/.test(e.message) &&
      e.message.length < 400
  );
});

test("a non-OK answer that carries GraphQL errors is the platform's refusal, not an HTTP failure", async () => {
  // The platform sends an internal error as a 500 with an errors body.
  const { service } = makeService([
    CATALOG,
    { __httpStatus: 500, __json: { errors: [{ message: "An internal error occurred.", extensions: { code: "INTERNAL" } }] } },
  ]);
  await assert.rejects(
    service.status({ repoUrl: REPO_URL }),
    (e) =>
      e instanceof Err.ComponentOperationError &&
      e.fromPlatform === true &&
      e.messages[0] === "An internal error occurred." &&
      e.codes.length === 1 &&
      e.codes[0] === "INTERNAL"
  );
});

test("a refusal carries the platform's codes once each; an entry with no message gets a stand-in", async () => {
  const { service } = makeService([
    CATALOG,
    {
      errors: [
        { message: "You may not edit this component.", extensions: { code: "FORBIDDEN" } },
        { extensions: { code: "FORBIDDEN" } },
        { message: "third", extensions: { classification: "ValidationError" } },
      ],
    },
  ]);
  await assert.rejects(service.publish({ repoUrl: REPO_URL }), (e) => {
    assert.ok(e instanceof Err.ComponentOperationError);
    assert.strictEqual(e.fromPlatform, true);
    assert.deepStrictEqual([...e.codes], ["FORBIDDEN", "ValidationError"]);
    assert.deepStrictEqual(e.messages, [
      "You may not edit this component.",
      "The platform sent an error with no message",
      "third",
    ]);
    return true;
  });
});

test("a malformed answer is this client's diagnosis: fromPlatform false, no codes, and the cached id stays", async () => {
  const { service, calls } = makeService([CATALOG, { __rawBody: "<html>login</html>" }, { data: { customComponentBuild: null } }]);
  await assert.rejects(
    service.status({ repoUrl: REPO_URL }),
    (e) => e instanceof Err.ComponentOperationError && e.fromPlatform === false && e.codes.length === 0
  );
  assert.strictEqual(await service.status({ repoUrl: REPO_URL }), null);
  assert.strictEqual(calls.length, 3, "the catalog was not read again");
  assert.match(calls[2].query, /customComponentBuild/);
});

test("publish is sent once: retries 0 after a CSRF warm-up; build and the reads keep the session's retries", async () => {
  const { service, calls, warmups } = makeService([
    CATALOG,
    { data: { buildCustomComponent: buildStatus() } },
    { data: { customComponentBuild: buildStatus() } },
    { data: { publishCustomComponent: buildStatus({ state: "SUCCEEDED" }) } },
  ]);
  await service.build({ repoUrl: REPO_URL });
  await service.status({ repoUrl: REPO_URL });
  assert.deepStrictEqual(warmups, [], "no warm-up before a retried request");
  await service.publish({ repoUrl: REPO_URL });
  assert.deepStrictEqual(calls.map((c) => c.retries), [undefined, undefined, undefined, 0]);
  assert.deepStrictEqual(warmups, ["https://config.example.net/csrf-token"]);
});

test("a publish whose answer is lost is not sent again", async () => {
  const lost = new Err.RetryAttemptsExhaustedError("socket hang up");
  const { service, calls } = makeService([CATALOG, { __throw: lost }]);
  await assert.rejects(service.publish({ repoUrl: REPO_URL }), (e) => e === lost);
  assert.strictEqual(calls.filter((c) => /publishCustomComponent/.test(c.query)).length, 1);
});

test("a catalog row with no id is refused instead of writing undefined into a document", async () => {
  const { service, calls } = makeService([{ data: { customComponents: [{ repoName: "revenue-tile" }] } }]);
  await assert.rejects(
    service.status({ repoUrl: REPO_URL }),
    (e) => e instanceof Err.ComponentOperationError && /carries no id/.test(e.message)
  );
  assert.strictEqual(calls.length, 1);
});

// ── secrets in URLs ──────────────────────────────────────────────────

test("no refusal quotes a URL's user name, password, query or fragment, or a value that is not a URL", () => {
  for (const bad of [
    "https://alice:FAKEsecret123@h.example/git/script/x.git",
    "http://alice:FAKEsecret123@h.example/git/component/x.git",
    "ssh://alice:FAKEsecret123@h.example/git/component/x.git",
    "https://h.example/git/component/x.git?token=FAKEsecret123",
    "https://h.example/git/component/x.git#FAKEsecret123",
    "FAKEsecret123",
  ]) {
    assert.throws(
      () => ComponentService.parseRepoUrl(bad),
      (e) => e instanceof Err.ComponentUrlError && !e.message.includes("FAKEsecret123") && !e.message.includes("alice"),
      bad
    );
  }
});

test("parseRepoUrl accepts a URL with a user name and password and drops them", () => {
  const ref = ComponentService.parseRepoUrl("https://alice:FAKEsecret123@h.example/git/component/x.git");
  assert.deepStrictEqual(ref, { origin: "https://h.example", repoName: "x" });
});

test("parseRepoUrl refuses a query, a fragment, a percent-escaped name and dot names", () => {
  for (const bad of [
    "https://h.example/git/component/x.git?a=1",
    "https://h.example/git/component/x.git#f",
    "https://h.example/git/component/my%20tile.git",
    "https://h.example/git/component/a%2Fb.git",
    "https://h.example/git/component/..git",
  ]) {
    assert.throws(() => ComponentService.parseRepoUrl(bad), Err.ComponentUrlError, bad);
  }
});

test("resolveComponentId uses the bare origin: no credentials reach the request, and the refusal quotes nothing", async () => {
  const { service, calls } = makeService([CATALOG, { data: { customComponentBuild: null } }]);
  await service.resolveComponentId({ origin: "https://alice:FAKEsecret123@config.example.net/some/path", repoName: "revenue-tile" });
  assert.strictEqual(calls[0].url, "https://config.example.net/gql");
  // The same host through parseRepoUrl hits the same cache entry.
  await service.status({ repoUrl: REPO_URL });
  assert.strictEqual(calls.filter((c) => /customComponents /.test(c.query)).length, 1);
  await assert.rejects(
    service.resolveComponentId({ origin: "http://alice:FAKEsecret123@config.example.net", repoName: "x" }),
    (e) => e instanceof Err.ComponentUrlError && !e.message.includes("FAKEsecret123")
  );
  await assert.rejects(
    service.resolveComponentId({ origin: "FAKEsecret123", repoName: "x" }),
    (e) => e instanceof Err.ComponentUrlError && !e.message.includes("FAKEsecret123")
  );
});

// ── Malformed answers ────────────────────────────────────────────────

test("a 200 that is not JSON throws ComponentOperationError, not a raw SyntaxError", async () => {
  const { service } = makeService([CATALOG, { __rawBody: "<html>proxy login page</html>" }]);
  await assert.rejects(service.status({ repoUrl: REPO_URL }), (e) => e instanceof Err.ComponentOperationError && /not JSON/.test(e.message));
});

test("data: null with no errors throws ComponentOperationError", async () => {
  const { service } = makeService([CATALOG, { data: null }]);
  await assert.rejects(service.status({ repoUrl: REPO_URL }), Err.ComponentOperationError);
});

test("a data object missing the mutation's root field throws, never returns undefined", async () => {
  const { service } = makeService([CATALOG, { data: {} }]);
  await assert.rejects(service.build({ repoUrl: REPO_URL }), (e) => e instanceof Err.ComponentOperationError && /buildCustomComponent/.test(e.message));
  const { service: pub } = makeService([CATALOG, { data: {} }]);
  await assert.rejects(pub.publish({ repoUrl: REPO_URL }), (e) => e instanceof Err.ComponentOperationError && /publishCustomComponent/.test(e.message));
});

// ── create, list, update ─────────────────────────────────────────────

const ORIGIN = "https://config.example.net";
const ROW = {
  topId: "120190___7",
  displayName: "Task Board",
  repoName: "task-board",
  gitCloneUrl: "https://config.example.net/git/component/task-board.git",
  summary: "Tasks by state",
  description: "A board of tasks.",
  useCases: ["Show open tasks"],
};
const RECORD = {
  id: ROW.topId,
  displayName: ROW.displayName,
  repoName: ROW.repoName,
  repoUrl: ROW.gitCloneUrl,
  summary: ROW.summary,
  description: ROW.description,
  useCases: ROW.useCases,
};
const NEW = {
  origin: ORIGIN,
  repoName: "task-board",
  displayName: "Task Board",
  summary: "Tasks by state",
  description: "A board of tasks.",
  useCases: ["Show open tasks"],
};
const refusal = (message, code, path = ["createCustomComponent"]) => ({
  data: { createCustomComponent: null },
  errors: [{ message, path, extensions: { code } }],
});

test("create sends one create with a repo, once, after a CSRF warm-up, and returns the catalog row", async () => {
  const { service, calls, warmups } = makeService([{ data: { createCustomComponent: [ROW] } }]);
  assert.deepStrictEqual(await service.create({ ...NEW, origin: `${ORIGIN}/some/page?x=1` }), RECORD);
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].url, `${ORIGIN}/gql`);
  assert.strictEqual(calls[0].retries, 0);
  assert.strictEqual(warmups.length, 1);
  assert.match(calls[0].query, /createCustomComponent\(inputs: \$inputs\)/);
  const { origin: _origin, ...fields } = NEW;
  assert.deepStrictEqual(calls[0].variables, { inputs: [{ ...fields, provisionRepo: true }] });
});

test("create remembers the new id, so a build right after needs no catalog read", async () => {
  const { service, calls } = makeService([
    { data: { createCustomComponent: [ROW] } },
    { data: { buildCustomComponent: buildStatus({}) } },
  ]);
  await service.create(NEW);
  await service.build({ repoUrl: ROW.gitCloneUrl });
  assert.strictEqual(calls.length, 2);
  assert.match(calls[1].query, /buildCustomComponent\(id: "120190___7"/);
});

test("create: a taken name, exact or clashing, is ComponentNameTakenError; nothing else is sent", async () => {
  for (const message of [
    "The repoName given is already used by another component.",
    "The repoName given collides with an existing component: both compile to the same module-federation container name",
  ]) {
    const { service, calls } = makeService([refusal(message, "PRECONDITION")]);
    await assert.rejects(service.create(NEW), (e) => {
      assert.ok(e instanceof Err.ComponentNameTakenError);
      assert.ok(e instanceof Err.ComponentOperationError && e.fromPlatform && e.nothingWritten);
      assert.strictEqual(e.repoName, "task-board");
      assert.strictEqual(e.message, `The name "task-board" is taken: ${message}`);
      assert.deepStrictEqual(e.messages, [message]);
      return true;
    });
    assert.strictEqual(calls.length, 1);
  }
});

test("create: any other refusal keeps the platform's words and says nothing was written", async () => {
  for (const [message, code] of [
    ["You may not add to this organization.", "FORBIDDEN"],
    ["The repoName given is not a valid component repo name", "PRECONDITION"],
  ]) {
    const { service } = makeService([refusal(message, code)]);
    await assert.rejects(
      service.create(NEW),
      (e) =>
        e instanceof Err.ComponentOperationError &&
        !(e instanceof Err.ComponentNameTakenError) &&
        e.message === message &&
        e.nothingWritten
    );
  }
});

test("create: an answer that does not tell is ComponentOutcomeUnknownError with its cause, and is not sent again", async () => {
  const lost = new Err.RetryAttemptsExhaustedError("TypeError: fetch failed\n    at somewhere");
  for (const [name, body] of [
    ["the connection broke", { __throw: lost }],
    ["a proxy page", { __httpStatus: 502, __text: "bad gateway" }],
    ["not JSON", { __rawBody: "<html>" }],
    ["no root field", { data: {} }],
    ["null with no error", { data: { createCustomComponent: null } }],
    ["an empty list", { data: { createCustomComponent: [] } }],
    ["a row with no id", { data: { createCustomComponent: [{ ...ROW, topId: null }] } }],
    ["an internal error with no word on the transaction", refusal("An unexpected server error occurred.", "INTERNAL")],
    ["an error with no code", { data: null, errors: [{ message: "boom" }] }],
    ["an error reading the result", refusal("no", "FORBIDDEN", ["createCustomComponent", 0, "gitCloneUrl"])],
  ]) {
    const { service, calls } = makeService([body]);
    await assert.rejects(service.create(NEW), (e) => {
      assert.ok(e instanceof Err.ComponentOutcomeUnknownError, `${name}: ${e}`);
      assert.strictEqual(e.operation, "create", name);
      assert.strictEqual(e.repoName, "task-board", name);
      assert.ok(e.cause instanceof Error, name);
      assert.ok(!e.message.includes("\n"), `${name}: one line, no stack`);
      return true;
    });
    assert.strictEqual(calls.length, 1, name);
  }
});

test("create: an internal error the platform rolled back wrote nothing", async () => {
  const { service } = makeService([
    {
      ...refusal("An unexpected server error occurred.", "INTERNAL"),
      extensions: { bluestepTransaction: { committed: false, message: "rolled back" } },
    },
  ]);
  await assert.rejects(service.create(NEW), (e) => e instanceof Err.ComponentOperationError && e.nothingWritten);
});

test("a refused publish or build never claims that nothing was written", async () => {
  // The platform can refuse a publish after it has moved master, with the code of a plain refusal.
  const refused = {
    data: null,
    errors: [{ message: "Publish promoted master but failed while stamping", extensions: { code: "PRECONDITION" } }],
    extensions: { bluestepTransaction: { committed: false } },
  };
  for (const verb of ["publish", "build"]) {
    const { service } = makeService([CATALOG, refused]);
    await assert.rejects(
      service[verb]({ repoUrl: REPO_URL }),
      (e) => e instanceof Err.ComponentOperationError && e.fromPlatform && e.nothingWritten === false,
      verb
    );
  }
});

test("create: a name shaped like a token is masked in what is thrown", async () => {
  const token = "b6p_g_" + "F".repeat(32);
  for (const body of [{ __httpStatus: 502 }, refusal("The repoName given is already used by another component.", "PRECONDITION")]) {
    const { service } = makeService([body]);
    await assert.rejects(service.create({ ...NEW, repoName: token }), (e) => {
      assert.ok(!e.message.includes(token) && !e.repoName.includes(token), e.message);
      return true;
    });
  }
});

test("create: a failure before the request is sent is thrown as it is, not as an unknown outcome", async () => {
  const { service, calls } = makeService([{ data: { createCustomComponent: [ROW] } }]);
  const noSignIn = new Err.SessionError("no credentials");
  service.ctx.sessionManager.fetch = async () => {
    throw noSignIn;
  };
  await assert.rejects(service.create(NEW), (e) => e === noSignIn);
  assert.strictEqual(calls.length, 0);
});

test("create and list refuse a non-https origin before any request, without quoting it", async () => {
  const { service, calls, warmups } = makeService([CATALOG]);
  for (const origin of ["http://config.example.net", "b6p_g_FAKE", ""]) {
    for (const run of [() => service.create({ ...NEW, origin }), () => service.list({ origin })]) {
      await assert.rejects(
        run(),
        (e) => e instanceof Err.ComponentUrlError && (origin === "" || !e.message.includes(origin))
      );
    }
  }
  assert.strictEqual(calls.length + warmups.length, 0);
});

test("list returns every row; a component with no repo has repoUrl null", async () => {
  const bare = { topId: "120190___8", displayName: "Draft", repoName: null, gitCloneUrl: null, summary: null, description: null, useCases: [] };
  const { service } = makeService([{ data: { customComponents: [ROW, bare] } }]);
  assert.deepStrictEqual(await service.list({ origin: ORIGIN }), [
    RECORD,
    { id: "120190___8", displayName: "Draft", repoName: null, repoUrl: null, summary: null, description: null, useCases: [] },
  ]);
});

test("list with a name matches repo or display name, in any case, with `.`, `-`, `_` and blanks alike", async () => {
  const other = { ...ROW, topId: "120190___9", displayName: "Médicas 日本", repoName: "revenue-tile" };
  for (const [name, ids] of [
    ["task-board", ["120190___7"]],
    ["TASK_BOARD", ["120190___7"]],
    ["task board", ["120190___7"]],
    ["board", ["120190___7"]],
    ["MÉDICAS", ["120190___9"]],
    ["日本", ["120190___9"]],
    ["中国", []],
    ["é", ["120190___9"]],
    ["nothing-like-it", []],
  ]) {
    const { service } = makeService([{ data: { customComponents: [ROW, other] } }]);
    assert.deepStrictEqual((await service.list({ origin: ORIGIN, name })).map((r) => r.id), ids, name);
  }
});

const VERSIONS = { data: { customComponents: [{ topId: ROW.topId, repoName: ROW.repoName, rowVersion: 4 }] } };

test("update sends only the given fields with the version just read, once, and returns the new row", async () => {
  const { service, calls } = makeService([
    VERSIONS,
    { data: { updateCustomComponent: [{ ...ROW, summary: "New", useCases: ["A", "B"] }] } },
  ]);
  const updated = await service.update({ repoUrl: ROW.gitCloneUrl, summary: "New", useCases: ["A", "B"] });
  assert.deepStrictEqual(updated, { ...RECORD, summary: "New", useCases: ["A", "B"] });
  assert.strictEqual(calls.length, 2);
  assert.strictEqual(calls[1].retries, 0);
  assert.deepStrictEqual(calls[1].variables, {
    inputs: [{ topId: ROW.topId, expectedVersion: 4, summary: "New", useCases: ["A", "B"] }],
  });
});

test("update: a row someone else wrote in between is refused, with nothing written", async () => {
  const { service } = makeService([
    VERSIONS,
    {
      data: { updateCustomComponent: null },
      errors: [{ message: "Modified by another writer", path: ["updateCustomComponent"], extensions: { code: "CONCURRENT_MODIFICATION" } }],
    },
  ]);
  await assert.rejects(
    service.update({ repoUrl: ROW.gitCloneUrl, summary: "New" }),
    (e) => e instanceof Err.ComponentOperationError && e.nothingWritten && e.codes[0] === "CONCURRENT_MODIFICATION"
  );
});

test("update: an unknown component, or a row with no version, sends no write; a lost answer is an unknown outcome", async () => {
  const unknown = makeService([CATALOG]);
  await assert.rejects(unknown.service.update({ repoUrl: ROW.gitCloneUrl, summary: "x" }), Err.ComponentNotFoundError);
  assert.strictEqual(unknown.calls.length, 1);

  const noVersion = makeService([{ data: { customComponents: [{ topId: ROW.topId, repoName: ROW.repoName }] } }]);
  await assert.rejects(
    noVersion.service.update({ repoUrl: ROW.gitCloneUrl, summary: "x" }),
    (e) => e instanceof Err.ComponentOperationError && /carries no version/.test(e.message)
  );
  assert.strictEqual(noVersion.calls.length, 1);

  const noRead = makeService([{ __httpStatus: 502 }]);
  await assert.rejects(noRead.service.update({ repoUrl: ROW.gitCloneUrl, summary: "x" }), Err.ComponentHttpError);
  assert.strictEqual(noRead.calls.length, 1);

  const lost = makeService([VERSIONS, { __httpStatus: 504 }]);
  await assert.rejects(
    lost.service.update({ repoUrl: ROW.gitCloneUrl, summary: "x" }),
    (e) => e instanceof Err.ComponentOutcomeUnknownError && e.operation === "update"
  );
  assert.strictEqual(lost.calls.length, 2);
});

test("a platform refusal evicts the cached id so a recreated component heals", async () => {
  const { service, calls } = makeService([
    CATALOG,
    { errors: [{ message: "unknown component id" }] },
    { data: { customComponents: [{ topId: "120190___9", repoName: "revenue-tile" }] } },
    { data: { customComponentBuild: null } },
  ]);
  await assert.rejects(service.status({ repoUrl: REPO_URL }), Err.ComponentOperationError);
  const result = await service.status({ repoUrl: REPO_URL });
  assert.strictEqual(result, null);
  assert.match(calls[2].query, /customComponents/, "the second call after a refusal must re-resolve the id");
  assert.match(calls[3].query, /customComponentBuild\(id: "120190___9"/, "the recreated component's new id must be used");
});

// ── Runner ───────────────────────────────────────────────────────────

(async () => {
  for (const { name, fn } of tests) {
    try {
      await fn();
      console.log(`  ok    ${name}`);
    } catch (e) {
      failures++;
      console.error(`  FAIL  ${name}`);
      console.error(`        ${e && e.message ? e.message.split("\n")[0] : e}`);
    }
  }
  console.log(failures === 0 ? "ComponentService: all tests passed" : `ComponentService: ${failures} test(s) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
})();
