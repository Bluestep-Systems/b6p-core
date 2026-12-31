// Behavioral spec for the marketplace package rollout calls on `core.gateway.marketplace`: `rollouts`, `rollout`,
// `retryRollout` and `waitForRollout`.
//
// What it pins: the rollout wire shape is parsed field by field into typed results (stage, per-organization status
// and code, counts, retriedBy); a stage, status or shape it does not know is GatewayUnexpectedResponseError; the
// refusals map to their typed errors (403 not-permitted, 403 scope-missing, 404, 409 rollout-not-behind, 503
// rollout-unavailable, 422 consumers-unreadable); a retry re-drives a BEHIND rollout; a wait polls with a bounded
// backoff until the rollout is over, gives up at its timeout, and tolerates a few unavailable answers; the token
// never reaches a message.
//
// Dependency-free node script (run via `npm test`). Exercises the COMPILED output in dist/.

const assert = require("node:assert");
const { Err, FakeGateway, GatewayService, MockFileSystem, isRolloutEnded } = require("../dist/index.js");

const TOKEN = "b6pt_spec_rolloutrollout0123456789";
const OTHER = "b6pt_spec_readonlyreadonly0123456789";
const ID_ONE = "0123456789abcdef0123456789abcdef";
const ID_TWO = "fedcba9876543210fedcba9876543210";

let failures = 0;
const pending = [];
function test(name, fn) {
  pending.push([name, fn]);
}
const logLines = [];
const thrownMessages = [];
function makeLogger() {
  const log = (...args) => logLines.push(args.map(String).join(" "));
  return { info: log, warn: log, error: log, debug: log };
}

async function rejectsWith(promise, type) {
  try {
    await promise;
  } catch (error) {
    thrownMessages.push(error.message);
    assert.ok(error instanceof type, `expected ${type.name}, got ${error && error.name}: ${error && error.message}`);
    return error;
  }
  assert.fail(`expected ${type.name}, but it resolved`);
}

function consumer(tenant, status, code = null, reason = null) {
  return { tenant, sets: ["s1"], status, code, reason, attempts: 1 };
}

function counts(consumers) {
  const out = { WAITING: 0, PASSED: 0, UNAVAILABLE_RETRYING: 0, STALE_RETRYING: 0, REFUSED: 0, APPLIED: 0, BEHIND: 0 };
  for (const c of consumers) {
    out[c.status]++;
  }
  return { ...out, total: consumers.length };
}

function rollout(id, stage, consumers, extra = {}) {
  return {
    id,
    repo: "pkg",
    pusher: { kind: "global-user", classid: 100, seqnum: 7 },
    pushedAt: "2026-12-14T10:00:00Z",
    commit: "a".repeat(40),
    tags: [{ tag: "v2", commit: "a".repeat(40) }],
    stage,
    code: null,
    reason: null,
    retriedBy: null,
    updatedAt: "2026-12-14T10:01:00Z",
    counts: counts(consumers),
    consumers,
    ...extra,
  };
}

async function withGateway(fn) {
  const fake = await FakeGateway.start();
  fake.grantToken(TOKEN, ["registry:push"]);
  fake.grantToken(OTHER, ["registry:read"]);
  const service = new GatewayService({
    fs: new MockFileSystem(),
    sessionManager: null,
    logger: makeLogger(),
    prompt: null,
    progress: null,
    isDebugMode: () => false,
    gatewayToken: { token: async () => TOKEN },
    gatewayUrl: async () => fake.url,
    fetchFn: globalThis.fetch.bind(globalThis),
  });
  try {
    await fn(fake, service.marketplace);
  } finally {
    await fake.stop();
  }
}

test("rollouts lists the repo's rollouts with every field typed", async () => {
  await withGateway(async (fake, market) => {
    fake.rollouts = [
      rollout(
        ID_ONE,
        "REFUSED",
        [consumer("t1", "PASSED"), consumer("t2", "REFUSED", "DRIFTED", "the set would change more than the package")],
        { code: "DRIFTED", reason: "an organization refused" }
      ),
      rollout(ID_TWO, "APPLIED", [consumer("t1", "APPLIED")]),
      { ...rollout(ID_TWO.replace(/f/g, "e"), "APPLIED", []), repo: "other" },
    ];
    const rows = await market.rollouts("pkg");
    assert.deepStrictEqual(
      rows.map((r) => r.id),
      [ID_ONE, ID_TWO]
    );
    const [first] = rows;
    assert.strictEqual(first.stage, "REFUSED");
    assert.strictEqual(first.code, "DRIFTED");
    assert.deepStrictEqual(first.pusher, { kind: "global-user", classid: 100, seqnum: 7 });
    assert.deepStrictEqual(first.tags, [{ tag: "v2", commit: "a".repeat(40) }]);
    assert.strictEqual(first.retriedBy, null);
    assert.strictEqual(first.counts.REFUSED, 1);
    assert.strictEqual(first.counts.total, 2);
    assert.deepStrictEqual(first.consumers[1], {
      tenant: "t2",
      sets: ["s1"],
      status: "REFUSED",
      code: "DRIFTED",
      reason: "the set would change more than the package",
      attempts: 1,
    });
    assert.strictEqual(first.consumers[0].code, null);
  });
});

test("rollout reads one by id and keeps retriedBy and an unlisted newer code", async () => {
  await withGateway(async (fake, market) => {
    fake.rollouts = [
      rollout(ID_ONE, "BEHIND", [consumer("t1", "BEHIND", "ATTEMPTS_EXHAUSTED", "tried too often")], {
        retriedBy: { classid: 100, seqnum: 9, at: "2026-12-14T11:00:00Z" },
      }),
      rollout(ID_TWO, "APPLIED", [consumer("t1", "BEHIND", "A_NEWER_CODE", "x")]),
    ];
    const one = await market.rollout("pkg", ID_ONE);
    assert.deepStrictEqual(one.retriedBy, { classid: 100, seqnum: 9, at: "2026-12-14T11:00:00Z" });
    assert.strictEqual(one.consumers[0].code, "ATTEMPTS_EXHAUSTED");
    assert.strictEqual((await market.rollout("pkg", ID_TWO)).consumers[0].code, "A_NEWER_CODE");
  });
});

test("a record the gateway holds none of is GatewayNotFoundError; a bad name or id sends nothing", async () => {
  await withGateway(async (fake, market) => {
    await rejectsWith(market.rollout("pkg", ID_ONE), Err.GatewayNotFoundError);
    const before = fake.requests.length;
    await rejectsWith(market.rollout("pkg", "not-an-id"), Err.GatewayInvalidArgumentError);
    await rejectsWith(market.rollouts("Bad Name"), Err.GatewayInvalidArgumentError);
    await rejectsWith(market.retryRollout("pkg", ID_ONE.toUpperCase()), Err.GatewayInvalidArgumentError);
    assert.strictEqual(fake.requests.length, before);
  });
});

test("a caller who is not a true-super is GatewayNotPermittedError; a read-only token lacks the scope", async () => {
  await withGateway(async (fake, market) => {
    fake.trueSuper = false;
    await rejectsWith(market.rollouts("pkg"), Err.GatewayNotPermittedError);
  });
  await withGateway(async (fake) => {
    const service = new GatewayService({
      fs: new MockFileSystem(),
      sessionManager: null,
      logger: makeLogger(),
      prompt: null,
      progress: null,
      isDebugMode: () => false,
      gatewayToken: { token: async () => OTHER },
      gatewayUrl: async () => fake.url,
      fetchFn: globalThis.fetch.bind(globalThis),
    });
    const error = await rejectsWith(service.marketplace.rollouts("pkg"), Err.GatewayScopeError);
    assert.strictEqual(error.scope, "registry:push");
  });
});

test("a malformed rollout, an unknown stage or an unknown status is GatewayUnexpectedResponseError", async () => {
  await withGateway(async (fake, market) => {
    fake.rollouts = [rollout(ID_ONE, "SOMEWHERE_NEW", [])];
    await rejectsWith(market.rollout("pkg", ID_ONE), Err.GatewayUnexpectedResponseError);
    fake.rollouts = [rollout(ID_ONE, "TESTING", [consumer("t1", "DOZING")])];
    await rejectsWith(market.rollout("pkg", ID_ONE), Err.GatewayUnexpectedResponseError);
    fake.rollouts = [{ ...rollout(ID_ONE, "TESTING", []), counts: { total: 0 } }];
    await rejectsWith(market.rollouts("pkg"), Err.GatewayUnexpectedResponseError);
    // An answer for another rollout than the one asked for is refused.
    fake.route({
      method: "GET",
      prefix: `/api/v1/registry/repos/pkg/rollouts/${ID_TWO}`,
      handler: (req, res) => {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(rollout(ID_ONE, "APPLIED", [])));
      },
    });
    await rejectsWith(market.rollout("pkg", ID_TWO), Err.GatewayUnexpectedResponseError);
  });
});

test("the fake serves the public pusher union in the gateway's wire shape", async () => {
  await withGateway(async (fake, market) => {
    fake.rollouts = [
      rollout(ID_ONE, "APPLIED", [], { pusher: { kind: "crash-recovery" } }),
      rollout(ID_TWO, "APPLIED", [], { pusher: { kind: "global-user", classid: 100, seqnum: 7 } }),
    ];
    const [recovered, person] = await market.rollouts("pkg");
    assert.deepStrictEqual(recovered.pusher, { kind: "crash-recovery" });
    assert.deepStrictEqual(person.pusher, { kind: "global-user", classid: 100, seqnum: 7 });
    assert.deepStrictEqual((await market.rollout("pkg", ID_ONE)).pusher, { kind: "crash-recovery" });
  });
});

test("pusherKind on the wire: global-user, crash-recovery, absent (older gateway) and anything else", async () => {
  await withGateway(async (fake, market) => {
    let wire = {};
    fake.route({
      method: "GET",
      prefix: `/api/v1/registry/repos/pkg/rollouts/${ID_ONE}`,
      handler: (req, res) => {
        const { pusher, ...rest } = rollout(ID_ONE, "APPLIED", []);
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ...rest, ...wire }));
      },
    });
    const read = async (next) => {
      wire = next;
      return market.rollout("pkg", ID_ONE);
    };
    const user = { classid: 100, seqnum: 7 };
    assert.deepStrictEqual((await read({ pusherKind: "global-user", pusher: user })).pusher, {
      kind: "global-user",
      ...user,
    });
    assert.deepStrictEqual((await read({ pusherKind: "crash-recovery", pusher: null })).pusher, {
      kind: "crash-recovery",
    });
    // A gateway older than 26.12.17.00 sends no pusherKind: a valid actor is a global user.
    assert.deepStrictEqual((await read({ pusher: user })).pusher, { kind: "global-user", ...user });
    // Fail closed: a recovery with a pusher, a global user without a usable one, a missing pusher, an unknown kind.
    for (const bad of [
      { pusherKind: "crash-recovery", pusher: user },
      { pusherKind: "crash-recovery" },
      { pusherKind: "global-user", pusher: null },
      { pusherKind: "global-user", pusher: { classid: "x", seqnum: 7 } },
      { pusher: null },
      {},
      { pusherKind: "robot", pusher: user },
      { pusherKind: "robot", pusher: null },
      { pusherKind: null, pusher: user },
    ]) {
      const error = await rejectsWith(read(bad), Err.GatewayUnexpectedResponseError);
      assert.match(error.message, /no usable pusher/);
      assert.ok(!error.message.includes("robot"));
    }
  });
});

test("control characters in a reason become spaces", async () => {
  await withGateway(async (fake, market) => {
    fake.rollouts = [
      rollout(ID_ONE, "REFUSED", [consumer("t1", "REFUSED", "TEST_FAILED", "bad\u001b[31m red‮")], {
        code: "TEST_FAILED",
        reason: "a\u0007b",
      }),
    ];
    const one = await market.rollout("pkg", ID_ONE);
    assert.strictEqual(one.reason, "a b");
    assert.strictEqual(one.consumers[0].reason, "bad [31m red ");
  });
});

test("retryRollout re-drives a BEHIND rollout and answers it as it now stands", async () => {
  await withGateway(async (fake, market) => {
    fake.rollouts = [
      rollout(ID_ONE, "BEHIND", [
        consumer("t1", "APPLIED"),
        consumer("t2", "BEHIND", "UNAVAILABLE", "web did not answer"),
      ]),
    ];
    const now = await market.retryRollout("pkg", ID_ONE);
    assert.strictEqual(now.stage, "APPLYING");
    assert.ok(now.retriedBy !== null);
    assert.strictEqual(now.consumers[1].status, "WAITING");
    assert.strictEqual(fake.requests.at(-1).method, "POST");
  });
});

test("a retry of a rollout that is not BEHIND is GatewayRolloutNotBehindError", async () => {
  await withGateway(async (fake, market) => {
    fake.rollouts = [rollout(ID_ONE, "APPLIED", [consumer("t1", "APPLIED")])];
    const error = await rejectsWith(market.retryRollout("pkg", ID_ONE), Err.GatewayRolloutNotBehindError);
    assert.strictEqual(error.code, "rollout-not-behind");
    assert.ok(error instanceof Err.GatewayConflictError);
    await rejectsWith(market.retryRollout("pkg", ID_TWO), Err.GatewayNotFoundError);
  });
});

test("503 rollout-unavailable and 422 consumers-unreadable keep their code", async () => {
  await withGateway(async (fake, market) => {
    const answer = (method, status, error) =>
      fake.route({
        method,
        prefix: "/api/v1/registry/repos/pkg/rollouts",
        handler: (req, res) => {
          res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error, message: "x" }));
        },
      });
    answer("POST", 503, "rollout-unavailable");
    answer("GET", 422, "consumers-unreadable");
    const unavailable = await rejectsWith(market.retryRollout("pkg", ID_ONE), Err.GatewayUnavailableError);
    assert.strictEqual(unavailable.code, "rollout-unavailable");
    const unreadable = await rejectsWith(market.rollouts("pkg"), Err.GatewayConsumersUnreadableError);
    assert.strictEqual(unreadable.status, 422);
    assert.strictEqual(unreadable.code, "consumers-unreadable");
  });
});

test("isRolloutEnded: the four in-progress stages are not over, the rest are", () => {
  for (const stage of ["CHECKING", "TESTING", "MOVING", "APPLYING"]) {
    assert.strictEqual(isRolloutEnded(stage), false, stage);
  }
  for (const stage of ["APPLIED", "BEHIND", "REFUSED", "STALE_BASE", "EXPIRED", "NEEDS_A_PERSON"]) {
    assert.strictEqual(isRolloutEnded(stage), true, stage);
  }
});

/** A clock and a sleep that move together, recording each pause. */
function fakeTime() {
  let t = 0;
  const pauses = [];
  return {
    pauses,
    now: () => t,
    sleep: async (ms) => {
      pauses.push(ms);
      t += ms;
    },
  };
}

test("waitForRollout polls with a growing, bounded pause until the rollout is over", async () => {
  await withGateway(async (fake, market) => {
    const time = fakeTime();
    fake.rollouts = [rollout(ID_ONE, "TESTING", [consumer("t1", "WAITING"), consumer("t2", "WAITING")])];
    const seen = [];
    let polls = 0;
    const result = await market.waitForRollout("pkg", ID_ONE, {
      timeoutMs: 600_000,
      now: time.now,
      sleep: async (ms) => {
        await time.sleep(ms);
        polls++;
        const r = fake.rollouts[0];
        if (polls === 2) {
          r.stage = "APPLYING";
          r.consumers.forEach((c) => (c.status = "PASSED"));
        }
        if (polls === 9) {
          r.stage = "APPLIED";
          r.consumers.forEach((c) => (c.status = "APPLIED"));
          r.counts = counts(r.consumers);
        }
      },
      onProgress: (r) => seen.push(r.stage),
    });
    assert.strictEqual(result.timedOut, false);
    assert.strictEqual(result.rollout.stage, "APPLIED");
    assert.strictEqual(seen[0], "TESTING");
    assert.strictEqual(seen.at(-1), "APPLIED");
    assert.deepStrictEqual(time.pauses.slice(0, 7), [1_000, 1_500, 2_250, 3_375, 5_063, 7_595, 10_000]);
    assert.ok(time.pauses.every((p) => p <= 10_000));
  });
});

test("waitForRollout of an ended rollout answers at once, BEHIND included", async () => {
  await withGateway(async (fake, market) => {
    const time = fakeTime();
    fake.rollouts = [rollout(ID_ONE, "BEHIND", [consumer("t1", "BEHIND", "ATTEMPTS_EXHAUSTED", "x")])];
    const result = await market.waitForRollout("pkg", ID_ONE, { timeoutMs: 60_000, now: time.now, sleep: time.sleep });
    assert.strictEqual(result.rollout.stage, "BEHIND");
    assert.strictEqual(result.timedOut, false);
    assert.deepStrictEqual(time.pauses, []);
  });
});

test("waitForRollout gives up at its timeout with the last answer, never pausing past it", async () => {
  await withGateway(async (fake, market) => {
    const time = fakeTime();
    fake.rollouts = [rollout(ID_ONE, "TESTING", [consumer("t1", "WAITING")])];
    const result = await market.waitForRollout("pkg", ID_ONE, { timeoutMs: 4_000, now: time.now, sleep: time.sleep });
    assert.strictEqual(result.timedOut, true);
    assert.strictEqual(result.rollout.stage, "TESTING");
    assert.strictEqual(
      time.pauses.reduce((a, b) => a + b, 0),
      4_000
    );
  });
});

test("waitForRollout tolerates a few unavailable answers, then throws; a not-found ends it at once", async () => {
  await withGateway(async (fake, market) => {
    const time = fakeTime();
    fake.rollouts = [rollout(ID_ONE, "TESTING", [])];
    let calls = 0;
    let mode = "flaky";
    fake.route({
      method: "GET",
      prefix: "/api/v1/registry/repos/pkg/rollouts",
      handler: (req, res) => {
        calls++;
        const json = (status, body) =>
          res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
        if (mode === "gone") {
          json(404, { error: "not-found" });
        } else if (mode === "down") {
          json(503, { error: "forge-unavailable" });
        } else if (calls <= 2) {
          json(503, { error: "rollout-unavailable" });
        } else {
          fake.rollouts[0].stage = "APPLIED";
          json(200, fake.rollouts[0]);
        }
      },
    });
    const result = await market.waitForRollout("pkg", ID_ONE, { timeoutMs: 60_000, now: time.now, sleep: time.sleep });
    assert.strictEqual(result.rollout.stage, "APPLIED");
    assert.strictEqual(calls, 3);

    mode = "down";
    await rejectsWith(
      market.waitForRollout("pkg", ID_ONE, { timeoutMs: 600_000, now: time.now, sleep: time.sleep }),
      Err.GatewayUnavailableError
    );
    mode = "gone";
    await rejectsWith(
      market.waitForRollout("pkg", ID_ONE, { timeoutMs: 600_000, now: time.now, sleep: time.sleep }),
      Err.GatewayNotFoundError
    );
  });
});

test("a token-shaped repo name never reaches a malformed-answer message", async () => {
  await withGateway(async (fake, market) => {
    const leaky = "b6pt_spec_leakleakleak0123456789";
    fake.route({
      method: "GET",
      prefix: `/api/v1/registry/repos/${leaky}/rollouts`,
      handler: (req, res) => {
        const odd = req.url.endsWith("/rollouts") ? { rollouts: "no" } : {};
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(odd));
      },
    });
    fake.route({
      method: "POST",
      prefix: `/api/v1/registry/repos/${leaky}/rollouts`,
      handler: (req, res) => {
        res.writeHead(202, { "content-type": "application/json" }).end("{}");
      },
    });
    for (const call of [market.rollouts(leaky), market.rollout(leaky, ID_ONE), market.retryRollout(leaky, ID_ONE)]) {
      const error = await rejectsWith(call, Err.GatewayUnexpectedResponseError);
      assert.ok(!error.message.includes(leaky), error.message);
      assert.ok(!error.message.includes("leakleak"), error.message);
    }
  });
});

test("waitForRollout starts no request after the deadline, and an expired deadline is timedOut", async () => {
  await withGateway(async (fake, market) => {
    const time = fakeTime();
    fake.rollouts = [rollout(ID_ONE, "TESTING", [consumer("t1", "WAITING")])];
    let gets = 0;
    fake.route({
      method: "GET",
      prefix: `/api/v1/registry/repos/pkg/rollouts/${ID_ONE}`,
      handler: (req, res) => {
        gets++;
        // The second request would have ended the rollout: it must never be sent.
        fake.rollouts[0].stage = gets > 1 ? "APPLIED" : "TESTING";
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(fake.rollouts[0]));
      },
    });
    const result = await market.waitForRollout("pkg", ID_ONE, { timeoutMs: 1_000, now: time.now, sleep: time.sleep });
    assert.strictEqual(result.timedOut, true);
    assert.strictEqual(result.rollout.stage, "TESTING");
    assert.strictEqual(gets, 1);
  });
});

test("waitForRollout cuts a request off at the deadline", async () => {
  await withGateway(async (fake, market) => {
    fake.rollouts = [rollout(ID_ONE, "TESTING", [])];
    let first = true;
    fake.route({
      method: "GET",
      prefix: `/api/v1/registry/repos/pkg/rollouts/${ID_ONE}`,
      handler: async (req, res) => {
        const slow = !first;
        first = false;
        if (slow) {
          await new Promise((resolve) => setTimeout(resolve, 1_500));
        }
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(fake.rollouts[0]));
      },
    });
    const started = Date.now();
    const result = await market.waitForRollout("pkg", ID_ONE, {
      timeoutMs: 1_100,
      sleep: async (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 1_000))),
    });
    assert.strictEqual(result.timedOut, true);
    assert.ok(Date.now() - started < 1_450, "the slow request was waited out");
  });
});

test("waitForRollout refuses a non-finite or negative timeout before sending anything", async () => {
  await withGateway(async (fake, market) => {
    fake.rollouts = [rollout(ID_ONE, "APPLIED", [])];
    const before = fake.requests.length;
    for (const timeoutMs of [Number.NaN, Number.POSITIVE_INFINITY, -1, "5", undefined]) {
      await rejectsWith(market.waitForRollout("pkg", ID_ONE, { timeoutMs }), Err.GatewayInvalidArgumentError);
    }
    assert.strictEqual(fake.requests.length, before);
    const zero = await market.waitForRollout("pkg", ID_ONE, { timeoutMs: 0 });
    assert.strictEqual(zero.timedOut, false);
  });
});

test("a retry's answer and later reads carry counts recomputed from the organizations", async () => {
  await withGateway(async (fake, market) => {
    fake.rollouts = [rollout(ID_ONE, "BEHIND", [consumer("t1", "APPLIED"), consumer("t2", "BEHIND", "STALE", "x")])];
    const now = await market.retryRollout("pkg", ID_ONE);
    assert.strictEqual(now.counts.BEHIND, 0);
    assert.strictEqual(now.counts.WAITING, 1);
    assert.strictEqual(now.counts.APPLIED, 1);
    assert.strictEqual(now.counts.total, 2);
    assert.strictEqual((await market.rollout("pkg", ID_ONE)).counts.WAITING, 1);
  });
});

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
  const leaks = [...thrownMessages, ...logLines].filter((line) => line.includes(TOKEN) || line.includes(OTHER));
  if (thrownMessages.length === 0 || leaks.length > 0) {
    failures++;
    console.error(`  ✗ the token never appears in a thrown message or log line\n    ${leaks.join("\n    ")}`);
  } else {
    console.log(`  ✓ the token never appears in a thrown message or log line (${thrownMessages.length} errors)`);
  }
  if (failures > 0) {
    console.error(`\nGatewayMarketplaceRollouts: ${failures} failing`);
    process.exit(1);
  }
  console.log(`\nGatewayMarketplaceRollouts: all ${pending.length + 1} passing`);
})();
