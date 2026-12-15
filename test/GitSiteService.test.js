// Behavioural specs for GitSiteService (ClickUp 1k5g91bvg53): general-repo URL parsing, the operations sent
// (deployGitSite, deployGitSitesFromRepo, gitSiteDeployStatus), the wait loop, and refusal mapping.
//
// b6p-core has no test framework; this is a minimal, dependency-free node script (run via `npm test`). It
// exercises the COMPILED classes from dist/ with a fake PlatformContext so no network is touched.
const assert = require("node:assert");
const { GitSiteService, isGitSiteDeployEnded } = require("../dist/gitsite/GitSiteService.js");
const { Err } = require("../dist/Err.js");

let failures = 0;
const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

const ORIGIN = "https://config.example.net";
const SITE = "120190___4";

/**
 * A GitSiteService over a fake context whose csrfFetch answers from `bodies` in order (the last repeats). Each entry
 * is the parsed JSON the endpoint returns, or { __throw }, { __httpStatus, __text | __json }, { __rawBody }.
 * Returns { service, calls, warmups, logs }; a call records { url, query, variables, retries }. Like web
 * 26.12.07.00 it refuses a document that declares an id variable as String or ID.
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
      fetch: async (url) => {
        warmups.push(String(url));
        return new Response("csrf", { status: 200 });
      },
      csrfFetch: async (url, init, retries) => {
        const parsed = JSON.parse(init.body);
        calls.push({ url: String(url), query: parsed.query, variables: parsed.variables, retries });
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
  return { service: new GitSiteService(ctx), calls, warmups, logs };
}

function st(overrides) {
  return {
    siteId: SITE,
    state: "PENDING",
    source: "forge:marketing-site",
    ref: "master",
    deployedCommit: null,
    error: null,
    ...overrides,
  };
}
const answer = (field, value) => ({ data: { [field]: value } });
const statusAnswer = (overrides) => answer("gitSiteDeployStatus", st(overrides));
const FAST = { pollIntervalMs: 1, timeoutMs: 5_000 };

// ── parseRepoUrl ─────────────────────────────────────────────────────

test("parseRepoUrl accepts the .git form, the suffixless form and a trailing slash", () => {
  const want = { origin: ORIGIN, repoName: "marketing-site" };
  assert.deepStrictEqual(GitSiteService.parseRepoUrl(`${ORIGIN}/git/general/marketing-site.git`), want);
  assert.deepStrictEqual(GitSiteService.parseRepoUrl(`${ORIGIN}/git/general/marketing-site`), want);
  assert.deepStrictEqual(GitSiteService.parseRepoUrl(`${ORIGIN}/git/general/marketing-site/`), want);
});

test("parseRepoUrl keeps a non-default port in the origin", () => {
  assert.strictEqual(
    GitSiteService.parseRepoUrl("https://localhost:8443/git/general/x.git").origin,
    "https://localhost:8443"
  );
});

test("parseRepoUrl refuses other repo kinds, a bare origin, a nested path and a non-URL", () => {
  for (const bad of [
    `${ORIGIN}/git/component/x.git`,
    `${ORIGIN}/git/script/x.git`,
    ORIGIN,
    `${ORIGIN}/git/general/a/b.git`,
    `${ORIGIN}/git/general/.git`,
    `${ORIGIN}/git/general/..`,
    `${ORIGIN}/git/general/a%2Fb.git`,
    "marketing-site",
  ]) {
    assert.throws(() => GitSiteService.parseRepoUrl(bad), Err.GitSiteUrlError, bad);
  }
});

test("parseRepoUrl refuses non-https schemes, a query and a fragment", () => {
  for (const bad of [
    "http://config.example.net/git/general/x.git",
    "ssh://git@config.example.net/git/general/x.git",
    `${ORIGIN}/git/general/x.git?a=b`,
    `${ORIGIN}/git/general/x.git#frag`,
  ]) {
    assert.throws(() => GitSiteService.parseRepoUrl(bad), Err.GitSiteUrlError, bad);
  }
});

test("parseRepoUrl drops credentials, and no refusal quotes them, a query, a fragment or a non-URL", () => {
  assert.deepStrictEqual(GitSiteService.parseRepoUrl("https://me:hunter2@config.example.net/git/general/x.git"), {
    origin: ORIGIN,
    repoName: "x",
  });
  for (const bad of [
    "https://me:hunter2@config.example.net/git/component/x.git",
    "https://config.example.net/git/general/x.git?token=hunter2",
    "https://config.example.net/git/general/x.git#hunter2",
    "hunter2",
  ]) {
    assert.throws(
      () => GitSiteService.parseRepoUrl(bad),
      (e) => e instanceof Err.GitSiteUrlError && !/hunter2|me:/.test(e.message)
    );
  }
});

// ── the operations ───────────────────────────────────────────────────

test("deploy sends deployGitSite with the id as a literal, to /gql, once, after a CSRF warm-up", async () => {
  const { service, calls, warmups } = makeService([answer("deployGitSite", st())]);
  const result = await service.deploy(ORIGIN, SITE);
  assert.deepStrictEqual(result, st());
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].url, `${ORIGIN}/gql`);
  assert.match(
    calls[0].query,
    /mutation \w+ \{ deployGitSite\(id: "120190___4"\) \{ siteId state source ref deployedCommit error \} \}/
  );
  assert.strictEqual(calls[0].retries, 0);
  assert.strictEqual(warmups.length, 1);
});

test("deploy escapes the id as a GraphQL string literal", async () => {
  const { service, calls } = makeService([answer("deployGitSite", st())]);
  await service.deploy(ORIGIN, 'a"b');
  assert.match(calls[0].query, /deployGitSite\(id: "a\\"b"\)/);
});

test("deploy whose answer is lost is not sent again", async () => {
  const { service, calls } = makeService([{ __throw: new Err.RequestTimeoutError("timed out") }]);
  await assert.rejects(service.deploy(ORIGIN, SITE), Err.RequestTimeoutError);
  assert.strictEqual(calls.length, 1);
});

test("deployFromRepo sends the name as a String variable, once, and returns every site", async () => {
  const { service, calls, warmups } = makeService([
    answer("deployGitSitesFromRepo", [st(), st({ siteId: "120190___5" })]),
  ]);
  const result = await service.deployFromRepo(ORIGIN, "marketing-site");
  assert.deepStrictEqual(
    result.map((s) => s.siteId),
    [SITE, "120190___5"]
  );
  assert.match(calls[0].query, /deployGitSitesFromRepo\(name: \$name\)/);
  assert.deepStrictEqual(calls[0].variables, { name: "marketing-site" });
  assert.strictEqual(calls[0].retries, 0);
  assert.strictEqual(warmups.length, 1);
});

test("deployFromRepo answers an empty list when no site uses the repository", async () => {
  const { service } = makeService([answer("deployGitSitesFromRepo", [])]);
  assert.deepStrictEqual(await service.deployFromRepo(ORIGIN, "nothing"), []);
});

test("status sends gitSiteDeployStatus with the session's normal retries and no warm-up", async () => {
  const { service, calls, warmups } = makeService([statusAnswer({ state: "DEPLOYED", deployedCommit: "abc123" })]);
  const result = await service.status(ORIGIN, SITE);
  assert.strictEqual(result.state, "DEPLOYED");
  assert.strictEqual(result.deployedCommit, "abc123");
  assert.match(calls[0].query, /query \w+ \{ gitSiteDeployStatus\(id: "120190___4"\)/);
  assert.strictEqual(calls[0].retries, undefined);
  assert.strictEqual(warmups.length, 0);
});

test("no document declares an id variable", async () => {
  const { service, calls } = makeService([answer("deployGitSite", st()), statusAnswer({ state: "DEPLOYED" })]);
  await service.deploy(ORIGIN, SITE);
  await service.status(ORIGIN, SITE);
  for (const c of calls) {
    assert.doesNotMatch(c.query, /\$\w*[iI]d\b/);
  }
});

test("an origin that is not https is refused before any request, without quoting it", async () => {
  const { service, calls } = makeService([answer("deployGitSite", st())]);
  for (const bad of ["http://config.example.net", "https://", "hunter2"]) {
    await assert.rejects(
      service.deploy(bad, SITE),
      (e) => e instanceof Err.GitSiteUrlError && !/hunter2/.test(e.message)
    );
    await assert.rejects(service.deployFromRepo(bad, "x"), Err.GitSiteUrlError);
    await assert.rejects(service.status(bad, SITE), Err.GitSiteUrlError);
  }
  assert.strictEqual(calls.length, 0);
});

test("a path, user name or password on the origin does not reach the request", async () => {
  const { service, calls } = makeService([statusAnswer()]);
  await service.status("https://me:hunter2@config.example.net/some/path", SITE);
  assert.strictEqual(calls[0].url, `${ORIGIN}/gql`);
});

// ── refusals and malformed answers ───────────────────────────────────

test("a refusal throws GitSiteOperationError with the platform's message and code, fromPlatform true", async () => {
  for (const code of ["NOT_FOUND", "PRECONDITION", "FORBIDDEN"]) {
    const { service } = makeService([{ errors: [{ message: `refused ${code}`, extensions: { code } }], data: null }]);
    for (const op of [
      () => service.deploy(ORIGIN, SITE),
      () => service.deployFromRepo(ORIGIN, "x"),
      () => service.status(ORIGIN, SITE),
    ]) {
      await assert.rejects(op(), (e) => {
        assert.ok(e instanceof Err.GitSiteOperationError && e instanceof Err.GitSiteError);
        assert.strictEqual(e.fromPlatform, true);
        assert.deepStrictEqual([...e.codes], [code]);
        assert.deepStrictEqual(e.messages, [`refused ${code}`]);
        return true;
      });
    }
  }
});

test("a refusal carries each code once, falls back to classification, and an entry with no message gets a stand-in", async () => {
  const { service } = makeService([
    {
      errors: [
        { message: "a", extensions: { code: "FORBIDDEN" } },
        { extensions: { code: "FORBIDDEN" } },
        { message: "c", extensions: { classification: "ValidationError" } },
      ],
    },
  ]);
  await assert.rejects(service.status(ORIGIN, SITE), (e) => {
    assert.deepStrictEqual([...e.codes], ["FORBIDDEN", "ValidationError"]);
    assert.strictEqual(e.messages[0], "a");
    assert.match(e.messages[1], /no message/);
    return true;
  });
});

test("a non-OK answer that carries GraphQL errors is the platform's refusal, not an HTTP failure", async () => {
  const { service } = makeService([
    { __httpStatus: 500, __json: { errors: [{ message: "boom", extensions: { code: "INTERNAL" } }] } },
  ]);
  await assert.rejects(service.status(ORIGIN, SITE), (e) => e instanceof Err.GitSiteOperationError && e.fromPlatform);
});

test("a non-OK answer with no GraphQL errors throws GitSiteHttpError with the status", async () => {
  const { service } = makeService([{ __httpStatus: 502, __text: "bad gateway" }]);
  await assert.rejects(service.deploy(ORIGIN, SITE), (e) => e instanceof Err.GitSiteHttpError && e.status === 502);
});

test("malformed answers are this client's diagnosis: fromPlatform false, no codes", async () => {
  for (const body of [
    { __rawBody: "<html>login</html>" },
    { __rawBody: "null" },
    { __rawBody: "[]" },
    { data: null },
    { data: {} },
    { data: { gitSiteDeployStatus: null } },
  ]) {
    const { service } = makeService([body]);
    await assert.rejects(service.status(ORIGIN, SITE), (e) => {
      assert.ok(e instanceof Err.GitSiteOperationError);
      assert.strictEqual(e.fromPlatform, false);
      assert.deepStrictEqual([...e.codes], []);
      return true;
    });
  }
  const { service } = makeService([{ data: { deployGitSitesFromRepo: null } }]);
  await assert.rejects(service.deployFromRepo(ORIGIN, "x"), Err.GitSiteOperationError);
});

// ── the wait ─────────────────────────────────────────────────────────

test("isGitSiteDeployEnded is true for DEPLOYED and FAILED only", () => {
  assert.deepStrictEqual(
    ["NOT_DEPLOYED", "PENDING", "DEPLOYED", "FAILED"].map((state) => isGitSiteDeployEnded({ state })),
    [false, false, true, true]
  );
});

test("waitForDeploy polls PENDING until DEPLOYED and logs each transition once", async () => {
  const { service, calls, logs } = makeService([
    statusAnswer(),
    statusAnswer(),
    statusAnswer({ state: "DEPLOYED", deployedCommit: "abc123" }),
  ]);
  const result = await service.waitForDeploy(ORIGIN, SITE, FAST);
  assert.strictEqual(result.state, "DEPLOYED");
  assert.strictEqual(result.deployedCommit, "abc123");
  assert.strictEqual(calls.length, 3);
  assert.deepStrictEqual(logs, [`info GitSite ${SITE}: PENDING`, `info GitSite ${SITE}: DEPLOYED`]);
});

test("waitForDeploy returns a FAILED deploy rather than throwing", async () => {
  const { service } = makeService([statusAnswer(), statusAnswer({ state: "FAILED", error: "ref not found" })]);
  const result = await service.waitForDeploy(ORIGIN, SITE, FAST);
  assert.strictEqual(result.state, "FAILED");
  assert.strictEqual(result.error, "ref not found");
});

test("waitForDeploy returns an already ended status after one read", async () => {
  const { service, calls } = makeService([statusAnswer({ state: "DEPLOYED" })]);
  assert.strictEqual((await service.waitForDeploy(ORIGIN, SITE, FAST)).state, "DEPLOYED");
  assert.strictEqual(calls.length, 1);
});

test("waitForDeploy on timeout returns the last status, still PENDING, and does not throw", async () => {
  const { service, calls } = makeService([statusAnswer()]);
  const result = await service.waitForDeploy(ORIGIN, SITE, { pollIntervalMs: 5, timeoutMs: 40 });
  assert.strictEqual(result.state, "PENDING");
  assert.strictEqual(isGitSiteDeployEnded(result), false);
  assert.ok(calls.length >= 2);
});

test("waitForDeploy with timeoutMs 0 reads once and returns; a NaN budget falls back to the default", async () => {
  const zero = makeService([statusAnswer()]);
  assert.strictEqual((await zero.service.waitForDeploy(ORIGIN, SITE, { timeoutMs: 0 })).state, "PENDING");
  assert.strictEqual(zero.calls.length, 1);
  const nan = makeService([statusAnswer({ state: "DEPLOYED" })]);
  assert.strictEqual(
    (await nan.service.waitForDeploy(ORIGIN, SITE, { timeoutMs: NaN, pollIntervalMs: NaN })).state,
    "DEPLOYED"
  );
});

test("waitForDeploy keeps waiting through a 5xx, a used-up retry and a timeout on a read", async () => {
  const { service, calls, logs } = makeService([
    statusAnswer(),
    { __httpStatus: 502, __text: "bad gateway" },
    { __throw: new Err.RetryAttemptsExhaustedError("gave up") },
    { __throw: new Err.RequestTimeoutError("timed out") },
    statusAnswer({ state: "DEPLOYED" }),
  ]);
  const result = await service.waitForDeploy(ORIGIN, SITE, FAST);
  assert.strictEqual(result.state, "DEPLOYED");
  assert.strictEqual(calls.length, 5);
  assert.strictEqual(logs.filter((l) => l.startsWith("warn")).length, 3);
});

test("waitForDeploy gives up after six failed reads in a row, with the last error", async () => {
  const { service, calls } = makeService([statusAnswer(), { __httpStatus: 503, __text: "down" }]);
  await assert.rejects(
    service.waitForDeploy(ORIGIN, SITE, FAST),
    (e) => e instanceof Err.GitSiteHttpError && e.status === 503
  );
  assert.strictEqual(calls.length, 1 + 6);
});

test("waitForDeploy does not read again after a refusal or a 4xx", async () => {
  const refused = makeService([statusAnswer(), { errors: [{ message: "gone", extensions: { code: "NOT_FOUND" } }] }]);
  await assert.rejects(refused.service.waitForDeploy(ORIGIN, SITE, FAST), Err.GitSiteOperationError);
  assert.strictEqual(refused.calls.length, 2);
  const four = makeService([statusAnswer(), { __httpStatus: 404, __text: "nope" }]);
  await assert.rejects(four.service.waitForDeploy(ORIGIN, SITE, FAST), Err.GitSiteHttpError);
  assert.strictEqual(four.calls.length, 2);
});

test("waitForDeploy: an aborted signal ends the wait with the signal's reason", async () => {
  const { service } = makeService([statusAnswer()]);
  const ac = new AbortController();
  const pending = service.waitForDeploy(ORIGIN, SITE, {
    pollIntervalMs: 60_000,
    timeoutMs: 120_000,
    signal: ac.signal,
  });
  setTimeout(() => ac.abort(new Error("stop")), 20);
  await assert.rejects(pending, /stop/);
});

test("waitForDeploys waits for every site under one deadline, in input order, skipping ended ones", async () => {
  const a = st({ siteId: "1___1" });
  const b = st({ siteId: "1___2" });
  const done = st({ siteId: "1___3", state: "DEPLOYED", deployedCommit: "c0ffee" });
  const reads = [];
  const { service } = makeService([statusAnswer()]);
  // Answer per site from the query text: 1___1 deploys on its second read, 1___2 fails on its first.
  const counts = {};
  service.ctx.sessionManager.csrfFetch = async (url, init) => {
    const q = JSON.parse(init.body).query;
    const id = /id: "([^"]+)"/.exec(q)[1];
    reads.push(id);
    counts[id] = (counts[id] ?? 0) + 1;
    const state = id === "1___1" ? (counts[id] >= 2 ? "DEPLOYED" : "PENDING") : "FAILED";
    return new Response(JSON.stringify(statusAnswer({ siteId: id, state })), { status: 200 });
  };
  const result = await service.waitForDeploys(ORIGIN, [a, b, done], FAST);
  assert.deepStrictEqual(
    result.map((s) => [s.siteId, s.state]),
    [
      ["1___1", "DEPLOYED"],
      ["1___2", "FAILED"],
      ["1___3", "DEPLOYED"],
    ]
  );
  assert.ok(!reads.includes("1___3"), "an ended status is not read again");
});

test("waitForDeploys over an empty list answers an empty list without a request", async () => {
  const { service, calls } = makeService([statusAnswer()]);
  assert.deepStrictEqual(await service.waitForDeploys(ORIGIN, [], FAST), []);
  assert.strictEqual(calls.length, 0);
});

// ── review fixes ─────────────────────────────────────────────────────

/** Swap the service's csrfFetch for `handler(siteId, init)`, which answers a status read for that site. */
function answeringPerSite(service, handler) {
  const seen = { reads: [], inFlight: 0, maxInFlight: 0 };
  service.ctx.sessionManager.csrfFetch = async (url, init) => {
    const id = /id: "([^"]+)"/.exec(JSON.parse(init.body).query)[1];
    seen.reads.push(id);
    seen.inFlight++;
    seen.maxInFlight = Math.max(seen.maxInFlight, seen.inFlight);
    try {
      await new Promise((r) => setTimeout(r, 5));
      return await handler(id, init, seen);
    } finally {
      seen.inFlight--;
    }
  };
  return seen;
}
const respond = (overrides) => new Response(JSON.stringify(statusAnswer(overrides)), { status: 200 });

test("waitForDeploys never has two reads in flight: the sites are read one at a time", async () => {
  const { service } = makeService([statusAnswer()]);
  const counts = {};
  const seen = answeringPerSite(service, (id) => {
    counts[id] = (counts[id] ?? 0) + 1;
    return respond({ siteId: id, state: counts[id] >= 2 ? "DEPLOYED" : "PENDING" });
  });
  const result = await service.waitForDeploys(
    ORIGIN,
    [st({ siteId: "1___1" }), st({ siteId: "1___2" }), st({ siteId: "1___3" })],
    FAST
  );
  assert.deepStrictEqual(
    result.map((s) => s.state),
    ["DEPLOYED", "DEPLOYED", "DEPLOYED"]
  );
  assert.strictEqual(seen.maxInFlight, 1);
});

test("a pasted token in an id reaches neither a refusal's message nor a log line", async () => {
  const token = "b6pt_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6";
  const refused = makeService([
    { errors: [{ message: `Literal ${token} is not a TopId`, extensions: { code: "BAD" } }] },
  ]);
  await assert.rejects(
    refused.service.status(ORIGIN, token),
    (e) => e instanceof Err.GitSiteOperationError && !e.message.includes(token) && !e.messages.join().includes(token)
  );
  const flaky = makeService([
    statusAnswer(),
    { __httpStatus: 502, __text: "bad gateway" },
    statusAnswer({ state: "DEPLOYED" }),
  ]);
  await flaky.service.waitForDeploy(ORIGIN, token, FAST);
  assert.ok(flaky.logs.length >= 2);
  for (const line of flaky.logs) {
    assert.ok(!line.includes(token), line);
  }
});

test("the first refusal ends a batch wait: nothing is read afterwards", async () => {
  const { service } = makeService([statusAnswer()]);
  const seen = answeringPerSite(service, (id) =>
    id === "1___2"
      ? new Response(JSON.stringify({ errors: [{ message: "gone", extensions: { code: "NOT_FOUND" } }] }), {
          status: 200,
        })
      : respond({ siteId: id })
  );
  await assert.rejects(
    service.waitForDeploys(ORIGIN, [st({ siteId: "1___1" }), st({ siteId: "1___2" }), st({ siteId: "1___3" })], FAST),
    (e) => e instanceof Err.GitSiteOperationError && e.codes.includes("NOT_FOUND")
  );
  const after = seen.reads.length;
  await new Promise((r) => setTimeout(r, 60));
  assert.strictEqual(seen.reads.length, after, "no read after the wait ended");
  assert.deepStrictEqual(seen.reads, ["1___1", "1___2"]);
});

test("an abort during a read ends the wait with the signal's reason, even when that read then answers DEPLOYED", async () => {
  const { service } = makeService([statusAnswer()]);
  answeringPerSite(service, async () => {
    await new Promise((r) => setTimeout(r, 60));
    return respond({ state: "DEPLOYED" });
  });
  const ac = new AbortController();
  const pending = service.waitForDeploy(ORIGIN, SITE, { ...FAST, signal: ac.signal });
  setTimeout(() => ac.abort(new Error("stop")), 20);
  await assert.rejects(pending, /stop/);
  const batch = service.waitForDeploys(ORIGIN, [st()], { ...FAST, signal: AbortSignal.abort(new Error("already")) });
  await assert.rejects(batch, /already/);
});

test("the deadline ends a read that never answers: the wait returns the status it had", async () => {
  const { service } = makeService([statusAnswer()]);
  let n = 0;
  answeringPerSite(service, () => {
    n++;
    return n === 1 ? respond() : new Promise(() => {});
  });
  // AbortSignal.timeout timers do not hold the event loop open; the real request's socket does, a fake has none.
  const keepAlive = setInterval(() => {}, 1_000);
  let result;
  try {
    result = await service.waitForDeploy(ORIGIN, SITE, { pollIntervalMs: 1, timeoutMs: 80 });
  } finally {
    clearInterval(keepAlive);
  }
  assert.strictEqual(result.state, "PENDING");
});

test("a response cut off mid-body is read again on a poll, and is not retried on a mutation", async () => {
  const broken = () => {
    const r = new Response("x", { status: 200 });
    r.text = async () => {
      throw new TypeError("terminated");
    };
    return r;
  };
  const poll = makeService([statusAnswer()]);
  let n = 0;
  const seen = answeringPerSite(poll.service, () => (++n === 1 ? broken() : respond({ state: "DEPLOYED" })));
  const result = await poll.service.waitForDeploy(ORIGIN, SITE, FAST);
  assert.strictEqual(result.state, "DEPLOYED");
  assert.strictEqual(seen.reads.length, 2);
  assert.ok(poll.logs.some((l) => l.startsWith("warn") && /body could not be read/.test(l)));

  const send = makeService([statusAnswer()]);
  const sent = answeringPerSite(send.service, () => broken());
  await assert.rejects(send.service.deploy(ORIGIN, SITE), /terminated/);
  assert.strictEqual(sent.reads.length, 1);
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
  console.log(failures === 0 ? "GitSiteService: all tests passed" : `GitSiteService: ${failures} test(s) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
})();
