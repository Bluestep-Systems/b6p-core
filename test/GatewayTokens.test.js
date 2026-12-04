// Behavioral spec for `core.gateway.tokens`: self-service management of the caller's own gateway
// access tokens (list / create / revoke / rotate), per the gateway contract's §Tokens.
//
// What it pins: an id-or-alias resolves through list() to exactly one of the caller's tokens (none →
// GatewayNotFoundError, two → GatewayTokenAmbiguousError, nothing sent); rotating the stored token
// stores its replacement (still ONE stored token); a store failure after a successful rotate throws
// GatewayTokenStoreError carrying the new secret, non-enumerably; revoking the stored token reports
// revokedCurrent and leaves it stored; `scope-escalation` and `alias-taken` map to their own errors;
// a null expiry round-trips as `neverExpires`; and no secret ever reaches a log line or an error
// message.
//
// Dependency-free node script (run via `npm test`). Exercises the COMPILED output in dist/ against
// FakeGateway on 127.0.0.1 (an ephemeral port). No file paths, so it runs the same on Windows and POSIX.

const assert = require("node:assert");
const util = require("node:util");
const {
  B6PCore,
  BearerAuthProvider,
  Err,
  FakeGateway,
  Gateway,
  GatewayClient,
  GatewayService,
  GatewayTokenService,
  MockFileSystem,
  gatewayErrorFor,
} = require("../dist/index.js");

const TOKEN = "b6pt_tokens_spec_0123456789abcdef";
const ALL_SCOPES = [Gateway.Scopes.TOKENS_SELF, Gateway.Scopes.KB_READ, Gateway.Scopes.KB_PUSH];
const DAY_MS = 24 * 60 * 60 * 1_000;

let failures = 0;
const pending = [];
function test(name, fn) {
  pending.push([name, fn]);
}

/** Every line any logger in this file was asked to write. */
const logLines = [];
/** Every caught error, rendered as message, `util.inspect` and `JSON.stringify`, for the leak check. */
const thrownRenderings = [];
/** Every secret this file saw (stored, granted or minted), none of which may leak. */
const secrets = new Set([TOKEN]);

function makeLogger() {
  const log = (...args) => logLines.push(args.map(String).join(" "));
  return { info: log, warn: log, error: log, debug: log };
}

function record(error) {
  thrownRenderings.push(error.message, util.inspect(error), JSON.stringify(error));
}

/** Await `promise`, require it to reject with `type`, record its renderings, and return the error. */
async function rejectsWith(promise, type) {
  try {
    await promise;
  } catch (error) {
    record(error);
    assert.ok(error instanceof type, `expected ${type.name}, got ${error && error.name}: ${error && error.message}`);
    assert.ok(error instanceof Err.GatewayError, "every gateway error extends Err.GatewayError");
    return error;
  }
  assert.fail(`expected ${type.name}, but it resolved`);
}

let promptCalls = 0;

/** Providers for a real B6PCore with `token` stored where BearerAuthProvider keeps it. */
function makeProviders(token, options = {}) {
  const pub = {};
  const store = token === undefined ? {} : { bearerAuth: JSON.stringify({ scheme: "bearer", token }) };
  const state = { failSetSecret: false, setSecretDelayMs: 0, foreignOverwrite: false };
  const persistence = {
    get: async (k) => pub[k],
    set: async (k, v) => {
      pub[k] = v;
    },
    delete: async (k) => {
      delete pub[k];
    },
    getSecret: async (k) => store[k],
    setSecret: async (k, v) => {
      if (state.setSecretDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, state.setSecretDelayMs));
      }
      if (state.failSetSecret) {
        throw new Error("secret storage is unavailable");
      }
      const before = store[k];
      store[k] = v;
      if (state.foreignOverwrite && k === "bearerAuth") {
        // Another process (the CLI beside the extension) writes the old blob back right after.
        store[k] = before;
      }
    },
    deleteSecret: async (k) => {
      delete store[k];
    },
    clearPublic: async () => {
      for (const k of Object.keys(pub)) delete pub[k];
    },
    clearSecrets: async () => {},
  };
  const prompt = {
    inputBox: async () => {
      promptCalls++;
      return undefined;
    },
    confirm: async () => undefined,
    info: () => {},
    popup: async () => {},
    warn: () => {},
    error: () => {},
  };
  return {
    state,
    storedToken: () => (store.bearerAuth ? JSON.parse(store.bearerAuth).token : undefined),
    providers: {
      fs: new MockFileSystem(),
      persistence,
      prompt,
      logger: makeLogger(),
      progress: { withProgress: async (tasks) => Promise.all(tasks.map((t) => t.execute())) },
      ...(options.fetchFn ? { fetchFn: options.fetchFn } : {}),
    },
  };
}

/**
 * A fake gateway with TOKEN granted (alias "laptop", id "tok_laptop") and a B6PCore storing it.
 * `fn(fake, core, env)`.
 */
async function withCore(fn, scopes = ALL_SCOPES, tokenOptions = {}, coreOptions = {}) {
  const fake = await FakeGateway.start();
  fake.grantToken(TOKEN, scopes, { id: "tok_laptop", alias: "laptop", ...tokenOptions });
  const env = makeProviders(TOKEN, coreOptions);
  const core = new B6PCore(env.providers);
  promptCalls = 0;
  try {
    await core.setConfig("gatewayUrl", fake.url);
    await fn(fake, core, env);
    assert.strictEqual(promptCalls, 0, "token management never prompts");
  } finally {
    // Every secret the fake ever accepted (granted or minted, revoked ones included).
    for (const secret of fake.issuedSecrets) secrets.add(secret);
    core.dispose();
    await fake.stop();
  }
}

const tokenRequests = (fake) => fake.requests.filter((r) => r.path.startsWith(Gateway.Paths.TOKENS));

// ── list ────────────────────────────────────────────────────────────────

test("list returns the caller's own tokens, marks the stored one current, and never another user's", async () => {
  await withCore(async (fake, core) => {
    fake.grantToken("b6pt_other_ci", [Gateway.Scopes.KB_READ], { id: "tok_ci", alias: "ci", expiresAt: null });
    fake.grantToken("b6pt_someone_else", ALL_SCOPES, { id: "tok_x", alias: "x", owner: "someone-else" });
    const tokens = await core.gateway.tokens.list();
    assert.deepStrictEqual(
      tokens.map((t) => [t.id, t.alias, t.current, t.neverExpires]),
      [
        ["tok_laptop", "laptop", true, false],
        ["tok_ci", "ci", false, true],
      ]
    );
    assert.deepStrictEqual(tokens[1].scopes, [Gateway.Scopes.KB_READ]);
    assert.strictEqual(tokens[1].expiresAt, null);
    assert.strictEqual(typeof tokens[0].createdAt, "string");
    assert.strictEqual(fake.requests[0].authorization, `Bearer ${TOKEN}`);
    for (const t of tokens) assert.ok(!("token" in t), "a listed token carries no secret");
  });
});

test("without tokens:self, list fails GatewayScopeError naming tokens:self", async () => {
  await withCore(
    async (_fake, core) => {
      const error = await rejectsWith(core.gateway.tokens.list(), Err.GatewayScopeError);
      assert.strictEqual(error.scope, Gateway.Scopes.TOKENS_SELF);
    },
    [Gateway.Scopes.KB_READ]
  );
});

test("a list answer not shaped like the contract → GatewayUnexpectedResponseError", async () => {
  await withCore(async (fake, core) => {
    fake.failNext({ status: 200, body: { tokens: [{ id: "tok_1" }] } });
    await rejectsWith(core.gateway.tokens.list(), Err.GatewayUnexpectedResponseError);
    fake.failNext({ status: 200, body: { nope: true } });
    await rejectsWith(core.gateway.tokens.list(), Err.GatewayUnexpectedResponseError);
  });
});

test("a numeric id from the gateway is kept as a string", async () => {
  await withCore(async (fake, core) => {
    fake.failNext({
      status: 200,
      body: {
        tokens: [{ id: 42, alias: "n", scopes: [], createdAt: "2026-01-01T00:00:00Z", expiresAt: null, lastUsedAt: null, current: true }],
      },
    });
    const [t] = await core.gateway.tokens.list();
    assert.strictEqual(t.id, "42");
  });
});

// ── create ──────────────────────────────────────────────────────────────

test("create returns the secret once, with the default 90-day expiry when none is given", async () => {
  await withCore(async (fake, core) => {
    const minted = await core.gateway.tokens.create({ alias: "ci", scopes: [Gateway.Scopes.KB_READ] });
    secrets.add(minted.token);
    assert.ok(minted.token.startsWith(Gateway.TOKEN_PREFIX));
    assert.strictEqual(minted.alias, "ci");
    assert.deepStrictEqual(minted.scopes, [Gateway.Scopes.KB_READ]);
    assert.strictEqual(minted.neverExpires, false);
    const days = (Date.parse(minted.expiresAt) - Date.now()) / DAY_MS;
    assert.ok(days > 89 && days <= 90, `expected ~90 days, got ${days}`);
    const post = tokenRequests(fake).find((r) => r.method === "POST");
    assert.deepStrictEqual(JSON.parse(post.body), { alias: "ci", scopes: [Gateway.Scopes.KB_READ] }, "expiresAt left out");
    assert.strictEqual(minted.expiryCapped, null, "a never-expiring presenting token caps nothing");
    assert.ok(fake.issuedTokens().some((t) => t.secret === minted.token), "the fake accepts the minted token");
  }, ALL_SCOPES, { expiresAt: null });
});

test("create with expiresAt: null sends null and round-trips as neverExpires through list and rotate", async () => {
  await withCore(async (fake, core) => {
    const minted = await core.gateway.tokens.create({ alias: "forever", scopes: [Gateway.Scopes.KB_READ], expiresAt: null });
    assert.strictEqual(minted.expiresAt, null);
    assert.strictEqual(minted.neverExpires, true);
    const post = tokenRequests(fake).find((r) => r.method === "POST");
    assert.strictEqual(JSON.parse(post.body).expiresAt, null);
    const listed = (await core.gateway.tokens.list()).find((t) => t.alias === "forever");
    assert.strictEqual(listed.expiresAt, null);
    assert.strictEqual(listed.neverExpires, true);
    const rotated = await core.gateway.tokens.rotate("forever");
    assert.strictEqual(rotated.token.expiresAt, null);
    assert.strictEqual(rotated.token.neverExpires, true);
  }, ALL_SCOPES, { expiresAt: null });
});

test("create with an explicit expiresAt sends it and gets it back", async () => {
  await withCore(async (_fake, core) => {
    const at = "2027-02-01T00:00:00.000Z";
    const minted = await core.gateway.tokens.create({ alias: "dated", scopes: [Gateway.Scopes.KB_READ], expiresAt: at });
    assert.strictEqual(minted.expiresAt, at);
    assert.strictEqual(minted.neverExpires, false);
  });
});

test("create with no expiry mints for the presenting token's expiry when that is under 90 days, and says it was capped", async () => {
  const presentingExpiry = new Date(Date.now() + 10 * DAY_MS).toISOString();
  await withCore(
    async (fake, core) => {
      const minted = await core.gateway.tokens.create({ alias: "capped", scopes: [Gateway.Scopes.KB_READ] });
      secrets.add(minted.token);
      assert.strictEqual(minted.expiresAt, presentingExpiry);
      assert.deepStrictEqual(minted.expiryCapped, { cappedTo: presentingExpiry, requested: "90d" });
      const reqs = tokenRequests(fake);
      assert.deepStrictEqual(
        reqs.map((r) => r.method),
        ["POST"],
        "the tokens are not listed first"
      );
      assert.ok(!("expiresAt" in JSON.parse(reqs[0].body)), "no expiry is sent; the gateway caps it");
    },
    ALL_SCOPES,
    { expiresAt: presentingExpiry }
  );
});

test("expiryCapped is reported only when the cap cuts more than 24 hours off the 90 days", async () => {
  for (const [daysLeft, reported] of [
    [90 - 0.5, false],
    [90 - 2, true],
  ]) {
    const presentingExpiry = new Date(Date.now() + daysLeft * DAY_MS).toISOString();
    await withCore(
      async (fake, core) => {
        const minted = await core.gateway.tokens.create({ alias: "edge", scopes: [Gateway.Scopes.KB_READ] });
        secrets.add(minted.token);
        assert.strictEqual(minted.expiresAt, presentingExpiry, "minted for the cap either way");
        assert.deepStrictEqual(minted.expiryCapped, reported ? { cappedTo: presentingExpiry, requested: "90d" } : null);
      },
      ALL_SCOPES,
      { expiresAt: presentingExpiry }
    );
  }
});

test("expiryCapped is derived from the 201's expiresAt, not from anything the client read first", async () => {
  await withCore(async (fake, core) => {
    const cappedTo = new Date(Date.now() + 30 * DAY_MS).toISOString();
    fake.failNext({
      method: "POST",
      status: 201,
      body: JSON.stringify({ id: "tok_z", token: "b6pt_derived_cap_0001", alias: "d", scopes: ["kb:read"], expiresAt: cappedTo }),
    });
    secrets.add("b6pt_derived_cap_0001");
    const minted = await core.gateway.tokens.create({ alias: "d", scopes: [Gateway.Scopes.KB_READ] });
    assert.deepStrictEqual(minted.expiryCapped, { cappedTo, requested: "90d" });
    assert.strictEqual(tokenRequests(fake).filter((r) => r.method === "GET").length, 0);
    fake.failNext({
      method: "POST",
      status: 201,
      body: JSON.stringify({ id: "tok_y", token: "b6pt_derived_cap_0002", alias: "e", scopes: ["kb:read"], expiresAt: new Date(Date.now() + 89.5 * DAY_MS).toISOString() }),
    });
    secrets.add("b6pt_derived_cap_0002");
    assert.strictEqual((await core.gateway.tokens.create({ alias: "e", scopes: [Gateway.Scopes.KB_READ] })).expiryCapped, null);
  }, ALL_SCOPES, { expiresAt: null });
});

test("create with no expiry and a presenting token past 90 days sends no expiry and reports no cap", async () => {
  const far = new Date(Date.now() + 200 * DAY_MS).toISOString();
  await withCore(
    async (fake, core) => {
      const minted = await core.gateway.tokens.create({ alias: "uncapped", scopes: [Gateway.Scopes.KB_READ] });
      secrets.add(minted.token);
      assert.strictEqual(minted.expiryCapped, null);
      assert.ok(!("expiresAt" in JSON.parse(tokenRequests(fake).find((r) => r.method === "POST").body)));
    },
    ALL_SCOPES,
    { expiresAt: far }
  );
});

test("create with an explicit expiry or never is sent as asked, never capped", async () => {
  const soon = new Date(Date.now() + 10 * DAY_MS).toISOString();
  const within = new Date(Date.now() + 5 * DAY_MS).toISOString();
  await withCore(
    async (fake, core) => {
      const minted = await core.gateway.tokens.create({ alias: "w", scopes: [Gateway.Scopes.KB_READ], expiresAt: within });
      secrets.add(minted.token);
      assert.strictEqual(minted.expiresAt, within);
      assert.strictEqual(minted.expiryCapped, null);
      const posts = tokenRequests(fake).filter((r) => r.method === "POST");
      assert.strictEqual(JSON.parse(posts[0].body).expiresAt, within);
    },
    ALL_SCOPES,
    { expiresAt: soon }
  );
});

test("403 not-permitted reason expiry-exceeds-presenting → GatewayTokenExpiryRefusedError, from the body", async () => {
  const presentingExpiry = new Date(Date.now() + 10 * DAY_MS).toISOString();
  const later = new Date(Date.now() + 40 * DAY_MS).toISOString();
  await withCore(
    async (fake, core) => {
      const error = await rejectsWith(
        core.gateway.tokens.create({ alias: "long", scopes: [Gateway.Scopes.KB_READ], expiresAt: later }),
        Err.GatewayTokenExpiryRefusedError
      );
      assert.ok(error instanceof Err.GatewayNotPermittedError);
      assert.strictEqual(error.status, 403);
      assert.strictEqual(error.code, "not-permitted");
      assert.strictEqual(error.reason, "expiry-exceeds-presenting");
      assert.strictEqual(error.requestedExpiresAt, later);
      assert.strictEqual(error.presentingExpiresAt, presentingExpiry);
      const never = await rejectsWith(
        core.gateway.tokens.create({ alias: "never", scopes: [Gateway.Scopes.KB_READ], expiresAt: null }),
        Err.GatewayTokenExpiryRefusedError
      );
      assert.strictEqual(never.requestedExpiresAt, null);
      // presentingExpiresAt comes from the body, not from a guess: a body naming another date wins.
      const other = "2031-01-01T00:00:00.000Z";
      fake.failNext({
        method: "POST",
        status: 403,
        body: { error: "not-permitted", reason: "expiry-exceeds-presenting", presentingExpiresAt: other },
      });
      const fromBody = await rejectsWith(
        core.gateway.tokens.create({ alias: "x", scopes: [Gateway.Scopes.KB_READ], expiresAt: later }),
        Err.GatewayTokenExpiryRefusedError
      );
      assert.strictEqual(fromBody.presentingExpiresAt, other);
      assert.strictEqual(tokenRequests(fake).filter((r) => r.method === "GET").length, 0, "no listing, no guess");
    },
    ALL_SCOPES,
    { expiresAt: presentingExpiry }
  );
});

test("403 not-permitted reason restricted-mints-disabled → GatewayRestrictedMintsDisabledError on mint and rotate", async () => {
  await withCore(
    async (fake, core) => {
      fake.restrictedMintsDisabled = true;
      const error = await rejectsWith(
        core.gateway.tokens.create({ alias: "wide", scopes: [Gateway.Scopes.KB_READ], expiresAt: null }),
        Err.GatewayRestrictedMintsDisabledError
      );
      assert.ok(error instanceof Err.GatewayNotPermittedError);
      assert.strictEqual(error.reason, "restricted-mints-disabled");
      assert.ok(!(error instanceof Err.GatewayTokenExpiryRefusedError));
      await rejectsWith(core.gateway.tokens.rotate("laptop"), Err.GatewayRestrictedMintsDisabledError);
      assert.ok(fake.issuedTokens().some((t) => t.secret === TOKEN), "the refused rotate revoked nothing");
    },
    ALL_SCOPES,
    { expiresAt: null }
  );
});

test("403 not-permitted reason rewrite-not-permitted → GatewayRewriteNotPermittedError on mint and rotate", async () => {
  await withCore(
    async (fake, core) => {
      await core.gateway.tokens.create({ alias: "rw", scopes: ["kb:rewrite"], expiresAt: null });
      fake.rewriteNotPermitted = true;
      const error = await rejectsWith(
        core.gateway.tokens.create({ alias: "rw2", scopes: ["kb:rewrite"], expiresAt: null }),
        Err.GatewayRewriteNotPermittedError
      );
      assert.ok(error instanceof Err.GatewayNotPermittedError);
      assert.strictEqual(error.reason, "rewrite-not-permitted");
      assert.strictEqual(error.scope, "kb:rewrite");
      assert.strictEqual(error.status, 403);
      assert.ok(!/flag|administrator|--/.test(error.message), "the message says what happened, not how to respond");
      await rejectsWith(core.gateway.tokens.rotate("rw"), Err.GatewayRewriteNotPermittedError);
      const plain = await core.gateway.tokens.create({ alias: "plain", scopes: [Gateway.Scopes.KB_READ], expiresAt: null });
      assert.ok(plain.token, "a token without kb:rewrite is still mintable");
    },
    [...ALL_SCOPES, "kb:rewrite"],
    { expiresAt: null }
  );
});

test("rotate refused for expiry carries no requested expiry", async () => {
  await withCore(async (fake, core) => {
    fake.failNext({
      method: "POST",
      status: 403,
      body: { error: "not-permitted", reason: "expiry-exceeds-presenting", presentingExpiresAt: "2031-01-01T00:00:00Z" },
    });
    const error = await rejectsWith(core.gateway.tokens.rotate("laptop"), Err.GatewayTokenExpiryRefusedError);
    assert.strictEqual(error.requestedExpiresAt, undefined);
  });
});

test("a 403 not-permitted with an unknown or missing reason stays a plain GatewayNotPermittedError", async () => {
  await withCore(async (fake, core) => {
    for (const body of [
      { error: "not-permitted", message: "m" },
      { error: "not-permitted", reason: "something-new", message: "m" },
      { error: "not-permitted", reason: "expiry-exceeds-presenting", message: "no date" },
    ]) {
      fake.failNext({ method: "POST", status: 403, body });
      const error = await rejectsWith(
        core.gateway.tokens.create({ alias: "restricted", scopes: [Gateway.Scopes.KB_READ], expiresAt: null }),
        Err.GatewayNotPermittedError
      );
      assert.strictEqual(error.constructor, Err.GatewayNotPermittedError, JSON.stringify(body));
      assert.strictEqual(error.reason, body.reason ?? null);
    }
  });
});

test("409 token-limit on a mint → GatewayTokenLimitError carrying the limit", async () => {
  await withCore(async (fake, core) => {
    for (let n = 0; n < 49; n++) {
      fake.grantToken(`b6pt_filler_${n}`, [Gateway.Scopes.KB_READ], { alias: `filler-${n}`, expiresAt: null });
    }
    const error = await rejectsWith(
      core.gateway.tokens.create({ alias: "one-too-many", scopes: [Gateway.Scopes.KB_READ], expiresAt: null }),
      Err.GatewayTokenLimitError
    );
    assert.strictEqual(error.limit, 50);
    assert.strictEqual(error.status, 409);
  }, ALL_SCOPES, { expiresAt: null });
});

test("kb:rewrite is not refused client-side: it is sent to the gateway on mint and rotate", async () => {
  await withCore(
    async (fake, core) => {
      const minted = await core.gateway.tokens.create({
        alias: "rewriter",
        scopes: [Gateway.Scopes.KB_READ, "kb:rewrite"],
        expiresAt: null,
      });
      secrets.add(minted.token);
      assert.deepStrictEqual(minted.scopes, [Gateway.Scopes.KB_READ, "kb:rewrite"]);
      const rotated = await core.gateway.tokens.rotate("rewriter");
      secrets.add(rotated.token.token);
      assert.ok(rotated.token.scopes.includes("kb:rewrite"));
      // A scope the presenting token lacks is still the server's call (scope-escalation).
      await rejectsWith(
        core.gateway.tokens.create({ alias: "other", scopes: ["kb:rewrite", "mcp"], expiresAt: null }),
        Err.GatewayScopeEscalationError
      );
      assert.ok(fake.requests.length > 0);
    },
    [...ALL_SCOPES, "kb:rewrite"],
    { expiresAt: null }
  );
});

test("list derives expired, accepts a null createdAt, and keeps expired tokens", async () => {
  await withCore(async (fake, core) => {
    fake.grantToken("b6pt_old_expired", [Gateway.Scopes.KB_READ], {
      id: "tok_old",
      alias: "old",
      createdAt: null,
      expiresAt: new Date(Date.now() - DAY_MS).toISOString(),
    });
    const tokens = await core.gateway.tokens.list();
    const old = tokens.find((t) => t.alias === "old");
    assert.strictEqual(old.createdAt, null);
    assert.strictEqual(old.expired, true);
    assert.strictEqual(old.neverExpires, false);
    assert.strictEqual(tokens.find((t) => t.current).expired, false);
    // A listing that leaves createdAt out altogether reads as null too.
    fake.failNext({
      status: 200,
      body: JSON.stringify({ tokens: [{ id: "t1", alias: "a", scopes: [], expiresAt: null, lastUsedAt: null, current: true }] }),
    });
    const [only] = await core.gateway.tokens.list();
    assert.strictEqual(only.createdAt, null);
    assert.strictEqual(only.expired, false);
  });
});

test("rotating a token with unknown createdAt keeps its absolute end date", async () => {
  await withCore(async (fake, core) => {
    const expiresAt = new Date(Date.now() + 5 * DAY_MS).toISOString();
    fake.grantToken("b6pt_unknown_created", [Gateway.Scopes.KB_READ], {
      id: "tok_u",
      alias: "unknown",
      createdAt: null,
      expiresAt,
    });
    const rotated = await core.gateway.tokens.rotate("unknown");
    secrets.add(rotated.token.token);
    assert.strictEqual(rotated.token.expiresAt, expiresAt);
  });
});

test("rotating an expired token → 400 invalid-request → GatewayInvalidRequestError, not retried, nothing rotated", async () => {
  await withCore(async (fake, core) => {
    fake.grantToken("b6pt_expired_target", [Gateway.Scopes.KB_READ], {
      id: "tok_x",
      alias: "expired",
      expiresAt: new Date(Date.now() - DAY_MS).toISOString(),
    });
    const error = await rejectsWith(core.gateway.tokens.rotate("expired"), Err.GatewayTokenExpiredError);
    assert.ok(error instanceof Err.GatewayInvalidRequestError, "still a GatewayInvalidRequestError");
    assert.strictEqual(error.code, "invalid-request");
    assert.strictEqual(fake.rotations, 0);
    assert.strictEqual(tokenRequests(fake).filter((r) => r.method === "POST").length, 1, "a 400 is not retried");
  });
});

test("403 scope-escalation → GatewayScopeEscalationError, not a scope-missing or not-permitted error", async () => {
  await withCore(async (_fake, core) => {
    const error = await rejectsWith(
      core.gateway.tokens.create({ alias: "big", scopes: [Gateway.Scopes.REGISTRY_PUSH] }),
      Err.GatewayScopeEscalationError
    );
    assert.strictEqual(error.status, 403);
    assert.strictEqual(error.code, "scope-escalation");
    assert.ok(!(error instanceof Err.GatewayScopeError));
    assert.ok(!(error instanceof Err.GatewayNotPermittedError));
  });
});

test("409 alias-taken → GatewayAliasTakenError, not the non-fast-forward GatewayConflictError", async () => {
  await withCore(async (_fake, core) => {
    const error = await rejectsWith(
      core.gateway.tokens.create({ alias: "laptop", scopes: [Gateway.Scopes.KB_READ] }),
      Err.GatewayAliasTakenError
    );
    assert.strictEqual(error.status, 409);
    assert.strictEqual(error.code, "alias-taken");
    assert.ok(!(error instanceof Err.GatewayConflictError));
  });
});

test("gatewayErrorFor maps the two new codes and leaves non-fast-forward and other 403s as they were", () => {
  const body = (error) => JSON.stringify({ error, message: "m" });
  assert.ok(gatewayErrorFor(403, body("scope-escalation"), "x") instanceof Err.GatewayScopeEscalationError);
  assert.ok(gatewayErrorFor(409, body("alias-taken"), "x") instanceof Err.GatewayAliasTakenError);
  assert.ok(gatewayErrorFor(409, body("non-fast-forward"), "x") instanceof Err.GatewayConflictError);
  assert.ok(gatewayErrorFor(409, "", "x") instanceof Err.GatewayConflictError);
  assert.ok(gatewayErrorFor(403, body("not-permitted"), "x") instanceof Err.GatewayNotPermittedError);
  const scope = gatewayErrorFor(403, JSON.stringify({ error: "scope-missing", scope: "tokens:self" }), "x");
  assert.ok(scope instanceof Err.GatewayScopeError);
  assert.strictEqual(scope.scope, "tokens:self");
});

test("create refuses a bad alias, scope list or expiry before sending anything", async () => {
  await withCore(async (fake, core) => {
    const cases = [
      { alias: "", scopes: [Gateway.Scopes.KB_READ] },
      { alias: "has space", scopes: [Gateway.Scopes.KB_READ] },
      { alias: `${TOKEN}`, scopes: [Gateway.Scopes.KB_READ] },
      { alias: "ok", scopes: [] },
      { alias: "ok", scopes: [""] },
      { alias: "ok", scopes: [Gateway.Scopes.KB_READ], expiresAt: "next tuesday" },
      { alias: "ok", scopes: [Gateway.Scopes.KB_READ], expiresAt: "March 7" },
      { alias: "ok", scopes: [Gateway.Scopes.KB_READ], expiresAt: "1" },
      { alias: "ok", scopes: [Gateway.Scopes.KB_READ], expiresAt: "2026-13-01T00:00:00Z" },
      { alias: "ok", scopes: [Gateway.Scopes.KB_READ], expiresAt: "2026-02-30T00:00:00Z" },
      { alias: "ok", scopes: [Gateway.Scopes.KB_READ], expiresAt: "2026-12-01T00:00:00" },
      { alias: "ok", scopes: [Gateway.Scopes.KB_READ], expiresAt: "2026-12-01" },
    ];
    for (const request of cases) {
      await rejectsWith(core.gateway.tokens.create(request), Err.GatewayInvalidArgumentError);
    }
    assert.strictEqual(fake.requests.length, 0);
  });
});

test("a malformed mint answer carrying a secret → GatewayOffContractTokenError that keeps it but never quotes it", async () => {
  await withCore(async (fake, core) => {
    const leaked = "b6pt_in_a_malformed_body_0001";
    secrets.add(leaked);
    fake.failNext({ method: "POST", status: 201, body: JSON.stringify({ id: "tok_9", token: leaked }) });
    const error = await rejectsWith(
      core.gateway.tokens.create({ alias: "ci", scopes: [Gateway.Scopes.KB_READ] }),
      Err.GatewayOffContractTokenError
    );
    assert.strictEqual(error.secret, leaked);
  });
});

test("a mint answer with no secret at all → GatewayUnexpectedResponseError", async () => {
  await withCore(async (fake, core) => {
    fake.failNext({ method: "POST", status: 201, body: JSON.stringify({ id: "tok_9", alias: "ci" }) });
    await rejectsWith(
      core.gateway.tokens.create({ alias: "ci", scopes: [Gateway.Scopes.KB_READ] }),
      Err.GatewayUnexpectedResponseError
    );
  });
});

// ── alias resolution ────────────────────────────────────────────────────

test("an id or alias resolves to exactly one token; none → GatewayNotFoundError, nothing revoked", async () => {
  await withCore(async (fake, core) => {
    fake.grantToken("b6pt_someone_else", ALL_SCOPES, { id: "tok_x", alias: "theirs", owner: "someone-else" });
    for (const missing of ["nope", "theirs", "tok_x"]) {
      await rejectsWith(core.gateway.tokens.revoke(missing), Err.GatewayNotFoundError);
      await rejectsWith(core.gateway.tokens.rotate(missing), Err.GatewayNotFoundError);
    }
    assert.ok(tokenRequests(fake).every((r) => r.method === "GET"), "only list() was sent");
    assert.strictEqual(fake.issuedTokens().length, 2);
  });
});

test("an id matching one token and an alias matching another → GatewayTokenAmbiguousError, nothing sent", async () => {
  await withCore(async (fake, core) => {
    fake.grantToken("b6pt_one", [Gateway.Scopes.KB_READ], { id: "dup", alias: "first" });
    fake.grantToken("b6pt_two", [Gateway.Scopes.KB_READ], { id: "tok_2", alias: "dup" });
    const error = await rejectsWith(core.gateway.tokens.revoke("dup"), Err.GatewayTokenAmbiguousError);
    assert.deepStrictEqual([...error.ids].sort(), ["dup", "tok_2"]);
    assert.ok(tokenRequests(fake).every((r) => r.method === "GET"));
  });
});

test("a token secret given as the id or alias is refused unsent and unquoted", async () => {
  await withCore(async (fake, core) => {
    await rejectsWith(core.gateway.tokens.revoke(TOKEN), Err.GatewayInvalidArgumentError);
    await rejectsWith(core.gateway.tokens.rotate(TOKEN), Err.GatewayInvalidArgumentError);
    await rejectsWith(core.gateway.tokens.revoke(""), Err.GatewayInvalidArgumentError);
    assert.strictEqual(fake.requests.length, 0);
  });
});

// ── revoke ──────────────────────────────────────────────────────────────

test("revoke by alias or by id deletes that token by id", async () => {
  await withCore(async (fake, core) => {
    fake.grantToken("b6pt_ci", [Gateway.Scopes.KB_READ], { id: "tok/ci", alias: "ci" });
    fake.grantToken("b6pt_old", [Gateway.Scopes.KB_READ], { id: "tok_old", alias: "old" });
    const byAlias = await core.gateway.tokens.revoke("ci");
    assert.deepStrictEqual(byAlias, { id: "tok/ci", alias: "ci", revokedCurrent: false });
    const byId = await core.gateway.tokens.revoke("tok_old");
    assert.deepStrictEqual(byId, { id: "tok_old", alias: "old", revokedCurrent: false });
    const deletes = tokenRequests(fake).filter((r) => r.method === "DELETE").map((r) => r.path);
    assert.deepStrictEqual(deletes, [`${Gateway.Paths.TOKENS}/tok%2Fci`, `${Gateway.Paths.TOKENS}/tok_old`]);
    assert.deepStrictEqual(fake.issuedTokens().map((t) => t.alias), ["laptop"]);
  });
});

test("revoking the stored token is allowed, reports revokedCurrent, and leaves the stored token in place", async () => {
  await withCore(async (fake, core, env) => {
    const result = await core.gateway.tokens.revoke("laptop");
    assert.deepStrictEqual(result, { id: "tok_laptop", alias: "laptop", revokedCurrent: true });
    assert.strictEqual(env.storedToken(), TOKEN, "core does not delete the stored token");
    assert.strictEqual(fake.issuedTokens().length, 0);
    const error = await rejectsWith(core.gateway.tokens.list(), Err.GatewayAuthError);
    assert.strictEqual(error.reason, "token-invalid");
  });
});

// ── rotate ──────────────────────────────────────────────────────────────

test("rotating another token keeps its alias, scopes and end date, revokes the old, and leaves the stored token", async () => {
  await withCore(async (fake, core, env) => {
    const createdAt = new Date(Date.now() - 10 * DAY_MS).toISOString();
    const expiresAt = new Date(Date.now() + 20 * DAY_MS).toISOString();
    fake.grantToken("b6pt_ci_old", [Gateway.Scopes.KB_READ], { id: "tok_ci", alias: "ci", createdAt, expiresAt });
    const result = await core.gateway.tokens.rotate("ci");
    assert.deepStrictEqual(result.replaced, { id: "tok_ci", alias: "ci" });
    assert.strictEqual(result.rotatedCurrent, false);
    assert.strictEqual(result.token.alias, "ci");
    assert.deepStrictEqual(result.token.scopes, [Gateway.Scopes.KB_READ]);
    assert.notStrictEqual(result.token.token, "b6pt_ci_old");
    assert.strictEqual(result.token.expiresAt, expiresAt, "the same absolute end date");
    assert.strictEqual(env.storedToken(), TOKEN);
    const secretsNow = fake.issuedTokens().map((t) => t.secret);
    assert.ok(!secretsNow.includes("b6pt_ci_old"), "the old token is revoked");
    assert.ok(secretsNow.includes(result.token.token));
    assert.ok(tokenRequests(fake).some((r) => r.method === "POST" && r.path === `${Gateway.Paths.TOKENS}/tok_ci/rotate`));
  });
});

test("rotating the stored token stores the replacement, and the next request presents it", async () => {
  await withCore(async (fake, core, env) => {
    const result = await core.gateway.tokens.rotate("tok_laptop");
    assert.strictEqual(result.rotatedCurrent, true);
    assert.deepStrictEqual(result.replaced, { id: "tok_laptop", alias: "laptop" });
    assert.strictEqual(env.storedToken(), result.token.token, "the replacement is the stored token");
    const tokens = await core.gateway.tokens.list();
    assert.deepStrictEqual(tokens.map((t) => [t.alias, t.current]), [["laptop", true]]);
    assert.strictEqual(fake.requests.at(-1).authorization, `Bearer ${result.token.token}`);
  });
});

test("a store failure after the stored token rotated throws GatewayTokenStoreError carrying the new secret", async () => {
  await withCore(async (fake, core, env) => {
    env.state.failSetSecret = true;
    const error = await rejectsWith(core.gateway.tokens.rotate("laptop"), Err.GatewayTokenStoreError);
    const replacement = error.replacement;
    secrets.add(replacement.token);
    assert.strictEqual(error.code, "store-failed");
    assert.strictEqual(replacement.alias, "laptop");
    assert.ok(fake.issuedTokens().some((t) => t.secret === replacement.token), "the carried secret is the live token");
    assert.ok(!fake.issuedTokens().some((t) => t.secret === TOKEN), "the old token is revoked");
    assert.strictEqual(env.storedToken(), TOKEN, "the stored value is unchanged");
    assert.ok(!Object.keys(error).includes("replacement"), "the secret is non-enumerable on the error");
    assert.ok(error.message.includes("secret storage is unavailable"), "the message says why");
  });
});

test("the store only replaces the token that was rotated (BearerAuthProvider.replaceStoredToken)", async () => {
  const store = { bearerAuth: JSON.stringify({ scheme: "bearer", token: "b6pt_now_stored" }) };
  const persistence = {
    getSecret: async (k) => store[k],
    setSecret: async (k, v) => {
      store[k] = v;
    },
    deleteSecret: async (k) => {
      delete store[k];
    },
  };
  const auth = new BearerAuthProvider(persistence, {}, makeLogger());
  await assert.rejects(auth.replaceStoredToken("b6pt_was_rotated", "b6pt_next"), (e) => {
    thrownRenderings.push(e.message);
    return !e.message.includes("b6pt_");
  });
  assert.strictEqual(JSON.parse(store.bearerAuth).token, "b6pt_now_stored");
  await assert.rejects(auth.replaceStoredToken("b6pt_now_stored", ""));
  await auth.replaceStoredToken("b6pt_now_stored", "b6pt_next");
  assert.deepStrictEqual(JSON.parse(store.bearerAuth), { scheme: "bearer", token: "b6pt_next" });
});

test("rotate tells the store exactly which token it replaces, and a refusal still carries the secret", async () => {
  const fake = await FakeGateway.start();
  try {
    fake.grantToken(TOKEN, ALL_SCOPES, { id: "tok_laptop", alias: "laptop" });
    const stored = TOKEN;
    const replaced = [];
    const service = new GatewayService({
      fs: new MockFileSystem(),
      sessionManager: null,
      logger: makeLogger(),
      prompt: null,
      progress: null,
      isDebugMode: () => false,
      gatewayToken: { token: async () => stored },
      gatewayTokenStore: {
        replace: async (expected, next) => {
          replaced.push([expected, next]);
          throw new Error("the stored token changed");
        },
      },
      gatewayUrl: async () => fake.url,
      fetchFn: globalThis.fetch.bind(globalThis),
    });
    const error = await rejectsWith(service.tokens.rotate("laptop"), Err.GatewayTokenStoreError);
    secrets.add(error.replacement.token);
    assert.deepStrictEqual(replaced, [[TOKEN, error.replacement.token]], "replace() is told which token it replaces");
  } finally {
    await fake.stop();
  }
});

// ── review-a fixes (ruling 33) ──────────────────────────────────────────

/** A fetch that drops `field` from every 201 token answer, as an off-contract gateway might. */
function dropFromMintAnswers(field) {
  const base = globalThis.fetch.bind(globalThis);
  return async (url, init) => {
    const response = await base(url, init);
    const path = new URL(String(url)).pathname;
    if (response.status !== 201 || !path.startsWith(Gateway.Paths.TOKENS)) {
      return response;
    }
    const body = JSON.parse(await response.text());
    delete body[field];
    return new Response(JSON.stringify(body), { status: 201, headers: { "Content-Type": "application/json" } });
  };
}

test("P0: an off-contract rotate answer of the stored token keeps the secret and still stores it", async () => {
  await withCore(
    async (fake, core, env) => {
      const error = await rejectsWith(core.gateway.tokens.rotate("laptop"), Err.GatewayOffContractTokenError);
      assert.strictEqual(error.operation, "rotate");
      assert.strictEqual(typeof error.secret, "string");
      assert.ok(fake.issuedTokens().some((t) => t.secret === error.secret), "the carried secret is the live token");
      assert.strictEqual(error.stored, true);
      assert.strictEqual(env.storedToken(), error.secret, "the replacement was still stored");
      assert.ok(!Object.keys(error).includes("secret"), "the secret is non-enumerable on the error");
      assert.ok(/rotated/.test(error.message) && /malformed/.test(error.message));
    },
    ALL_SCOPES,
    { expiresAt: null },
    { fetchFn: dropFromMintAnswers("expiresAt") }
  );
});

test("P0: an off-contract rotate answer whose store then fails still carries the secret", async () => {
  await withCore(
    async (fake, core, env) => {
      env.state.failSetSecret = true;
      const error = await rejectsWith(core.gateway.tokens.rotate("laptop"), Err.GatewayOffContractTokenError);
      assert.strictEqual(error.stored, false);
      assert.ok(fake.issuedTokens().some((t) => t.secret === error.secret));
      assert.strictEqual(env.storedToken(), TOKEN);
    },
    ALL_SCOPES,
    {},
    { fetchFn: dropFromMintAnswers("alias") }
  );
});

test("P0: an off-contract create answer keeps the minted secret", async () => {
  await withCore(
    async (fake, core, env) => {
      const error = await rejectsWith(
        core.gateway.tokens.create({ alias: "ci", scopes: [Gateway.Scopes.KB_READ] }),
        Err.GatewayOffContractTokenError
      );
      assert.strictEqual(error.operation, "create");
      assert.strictEqual(error.stored, false);
      assert.ok(fake.issuedTokens().some((t) => t.secret === error.secret && t.alias === "ci"));
      assert.strictEqual(env.storedToken(), TOKEN, "create never stores");
      assert.ok(/minted/.test(error.message) && /malformed/.test(error.message));
    },
    ALL_SCOPES,
    {},
    { fetchFn: dropFromMintAnswers("scopes") }
  );
});

test("P1: a request queued while the stored token's rotate is in flight runs after the store, with the new token", async () => {
  await withCore(async (fake, core, env) => {
    fake.delayMs = 50;
    env.state.setSecretDelayMs = 20;
    const rotating = core.gateway.tokens.rotate("laptop");
    while (!fake.requests.some((r) => r.method === "POST" && r.path.endsWith("/rotate"))) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    const queued = core.gateway.client.getJson(Gateway.Paths.KNOWLEDGE_BASES);
    const result = await rotating;
    await queued;
    assert.strictEqual(fake.requests.at(-1).path, Gateway.Paths.KNOWLEDGE_BASES);
    assert.strictEqual(fake.requests.at(-1).authorization, `Bearer ${result.token.token}`);
  });
});

test("P2: a pasted secret with whitespace or quotes around it is refused unsent", async () => {
  await withCore(async (fake, core) => {
    for (const pasted of [` ${TOKEN}`, `"${TOKEN}"`, `'${TOKEN}'\n`, `x${TOKEN}`]) {
      await rejectsWith(core.gateway.tokens.revoke(pasted), Err.GatewayInvalidArgumentError);
      await rejectsWith(core.gateway.tokens.rotate(pasted), Err.GatewayInvalidArgumentError);
    }
    assert.strictEqual(fake.requests.length, 0);
  });
});

test("P2: not-found and ambiguous messages never quote the given id or alias", async () => {
  await withCore(async (fake, core) => {
    fake.grantToken("b6pt_one_p2", [Gateway.Scopes.KB_READ], { id: "dup-p2", alias: "first" });
    fake.grantToken("b6pt_two_p2", [Gateway.Scopes.KB_READ], { id: "tok_2", alias: "dup-p2" });
    const missing = await rejectsWith(core.gateway.tokens.revoke("unmatched-input-xyz"), Err.GatewayNotFoundError);
    assert.ok(!missing.message.includes("unmatched-input-xyz"), missing.message);
    const ambiguous = await rejectsWith(core.gateway.tokens.rotate("dup-p2"), Err.GatewayTokenAmbiguousError);
    assert.ok(!ambiguous.message.includes('"dup-p2"'), ambiguous.message);
  });
});

test("P2: rotate reads the stored token once: list, the rotate POST and the store's expected all use it", async () => {
  const fake = await FakeGateway.start();
  try {
    const other = "b6pt_stored_meanwhile_p2";
    fake.grantToken(TOKEN, ALL_SCOPES, { id: "tok_laptop", alias: "laptop" });
    fake.grantToken(other, ALL_SCOPES, { id: "tok_other", alias: "other" });
    const reads = [TOKEN, other, other, other];
    const replaced = [];
    const service = new GatewayService({
      fs: new MockFileSystem(),
      sessionManager: null,
      logger: makeLogger(),
      prompt: null,
      progress: null,
      isDebugMode: () => false,
      gatewayToken: { token: async () => (reads.length > 1 ? reads.shift() : reads[0]) },
      gatewayTokenStore: {
        replace: async (expected, next) => {
          replaced.push([expected, next]);
        },
      },
      gatewayUrl: async () => fake.url,
      fetchFn: globalThis.fetch.bind(globalThis),
    });
    const result = await service.tokens.rotate("laptop");
    assert.strictEqual(result.rotatedCurrent, true);
    assert.deepStrictEqual(
      fake.requests.map((r) => r.authorization),
      [`Bearer ${TOKEN}`, `Bearer ${TOKEN}`],
      "list and rotate presented the same token"
    );
    assert.deepStrictEqual(replaced, [[TOKEN, result.token.token]]);
  } finally {
    for (const secret of fake.issuedSecrets) secrets.add(secret);
    await fake.stop();
  }
});

test("P3: the fake honours expiresAt: an expired token is 401 token-invalid", async () => {
  await withCore(
    async (_fake, core) => {
      const error = await rejectsWith(core.gateway.tokens.list(), Err.GatewayAuthError);
      assert.strictEqual(error.reason, "token-invalid");
    },
    ALL_SCOPES,
    { createdAt: new Date(Date.now() - 2 * DAY_MS).toISOString(), expiresAt: new Date(Date.now() - DAY_MS).toISOString() }
  );
});

test("P3: the leak sweep knows every secret granted or minted, revoked ones included", async () => {
  await withCore(async (fake, core) => {
    fake.grantToken("b6pt_granted_then_revoked", [Gateway.Scopes.KB_READ], { id: "tok_gr", alias: "gr" });
    await core.gateway.tokens.revoke("gr");
    const minted = await core.gateway.tokens.create({ alias: "m", scopes: [Gateway.Scopes.KB_READ] });
    await core.gateway.tokens.rotate("m");
    assert.ok(fake.issuedSecrets.includes("b6pt_granted_then_revoked"));
    assert.ok(fake.issuedSecrets.includes(minted.token));
    assert.ok(!fake.issuedTokens().some((t) => t.secret === minted.token), "the minted one was rotated away");
  });
});

test("an id that would resolve off-origin is encoded onto the gateway path, so the origin check passes and the token is found", async () => {
  await withCore(async (fake, core) => {
    fake.grantToken("b6pt_hostile_id_0001", [Gateway.Scopes.KB_READ], { id: "\\\\evil.example/x", alias: "hostile" });
    const result = await core.gateway.tokens.revoke("hostile");
    assert.strictEqual(result.id, "\\\\evil.example/x");
    const del = tokenRequests(fake).find((r) => r.method === "DELETE");
    assert.strictEqual(del.path, `${Gateway.Paths.TOKENS}/%5C%5Cevil.example%2Fx`);
    assert.ok(!fake.issuedTokens().some((t) => t.alias === "hostile"));
  });
});

// ── review rev2 fixes ───────────────────────────────────────────────────

test("rev2 P1: a foreign overwrite right after the store's write → GatewayTokenStoreError carrying the replacement", async () => {
  await withCore(async (fake, core, env) => {
    env.state.foreignOverwrite = true;
    const error = await rejectsWith(core.gateway.tokens.rotate("laptop"), Err.GatewayTokenStoreError);
    assert.ok(fake.issuedTokens().some((t) => t.secret === error.replacement.token), "the carried secret is the live token");
    assert.strictEqual(env.storedToken(), TOKEN, "the foreign write won; the store reports it instead of claiming success");
  });
});

test("rev2 P3: create accepts a strict ISO 8601 date-time with Z or an offset", async () => {
  await withCore(async (_fake, core) => {
    for (const at of ["2027-02-01T00:00:00Z", "2027-02-01T00:00:00.123Z", "2027-02-01T08:30:00+05:30", "2027-02-01T00:00Z"]) {
      const minted = await core.gateway.tokens.create({ alias: `a${at.length}${at.slice(-3)}`, scopes: [Gateway.Scopes.KB_READ], expiresAt: at });
      assert.strictEqual(minted.expiresAt, at);
    }
  });
});

/** A token service over a client with a short timeout, and a fetch that misbehaves only on `matches`. */
function serviceWith(fake, matches, misbehave) {
  const base = globalThis.fetch.bind(globalThis);
  const ctx = {
    fs: new MockFileSystem(),
    sessionManager: null,
    logger: makeLogger(),
    prompt: null,
    progress: null,
    isDebugMode: () => false,
    gatewayToken: { token: async () => TOKEN },
    gatewayTokenStore: { replace: async () => {} },
    gatewayUrl: async () => fake.url,
    fetchFn: async (url, init) => {
      if (!matches(init.method, new URL(String(url)).pathname)) {
        return base(url, init);
      }
      return misbehave(base, url, init);
    },
  };
  return new GatewayTokenService(new GatewayClient(ctx, { timeoutMs: 100 }), ctx);
}

/** Send the request for real (the gateway commits), then drop the connection. */
const dropAfterSend = async (base, url, init) => {
  await (await base(url, init)).text();
  throw new TypeError("fetch failed: other side closed");
};

/** Send the request for real, then never answer (until the client's timeout aborts). */
const hangAfterSend = async (base, url, init) => {
  await (await base(url, init)).text();
  return new Promise((_resolve, reject) => {
    init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  });
};

const isRotate = (method, path) => method === "POST" && path.endsWith("/rotate");
const isCreate = (method, path) => method === "POST" && path === Gateway.Paths.TOKENS;

for (const [label, misbehave] of [
  ["a dropped connection", dropAfterSend],
  ["a timeout", hangAfterSend],
]) {
  test(`rev2 P2: ${label} on the rotate POST → GatewayOutcomeUnknownError (may have been rotated)`, async () => {
    const fake = await FakeGateway.start();
    try {
      fake.grantToken(TOKEN, ALL_SCOPES, { id: "tok_laptop", alias: "laptop" });
      const error = await rejectsWith(serviceWith(fake, isRotate, misbehave).rotate("laptop"), Err.GatewayOutcomeUnknownError);
      assert.ok(error instanceof Err.GatewayUnavailableError, "still an unavailable error for generic handlers");
      assert.strictEqual(error.operation, "rotate");
      assert.strictEqual(error.code, "outcome-unknown");
      assert.ok(/may have been rotated/.test(error.message) && /revoked/.test(error.message), error.message);
      assert.ok(!fake.issuedTokens().some((t) => t.secret === TOKEN), "the gateway did commit the rotation");
    } finally {
      for (const secret of fake.issuedSecrets) secrets.add(secret);
      await fake.stop();
    }
  });

  test(`rev2 P2: ${label} on the create POST → GatewayOutcomeUnknownError (may have been minted)`, async () => {
    const fake = await FakeGateway.start();
    try {
      fake.grantToken(TOKEN, ALL_SCOPES, { id: "tok_laptop", alias: "laptop" });
      const service = serviceWith(fake, isCreate, misbehave);
      const error = await rejectsWith(
        service.create({ alias: "ci", scopes: [Gateway.Scopes.KB_READ] }),
        Err.GatewayOutcomeUnknownError
      );
      assert.strictEqual(error.operation, "create");
      assert.ok(/may have been minted/.test(error.message), error.message);
    } finally {
      for (const secret of fake.issuedSecrets) secrets.add(secret);
      await fake.stop();
    }
  });
}

test("rev2 P2: a request that never reached the gateway stays a plain GatewayUnavailableError", async () => {
  const fake = await FakeGateway.start();
  try {
    fake.grantToken(TOKEN, ALL_SCOPES, { id: "tok_laptop", alias: "laptop" });
    const service = serviceWith(fake, () => true, async () => {
      throw new TypeError("fetch failed: ECONNREFUSED");
    });
    const error = await rejectsWith(service.list(), Err.GatewayUnavailableError);
    assert.ok(!(error instanceof Err.GatewayOutcomeUnknownError));
  } finally {
    await fake.stop();
  }
});

// ── rotate: Idempotency-Key and the one retry ───────────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const rotatePosts = (fake) => fake.requests.filter((r) => r.method === "POST" && r.path.endsWith("/rotate"));

test("rotate sends an Idempotency-Key: a UUID, fresh per call", async () => {
  await withCore(async (fake, core) => {
    fake.grantToken("b6pt_ci_key", [Gateway.Scopes.KB_READ], { id: "tok_ci", alias: "ci" });
    await core.gateway.tokens.rotate("ci");
    await core.gateway.tokens.rotate("ci");
    const keys = rotatePosts(fake).map((r) => r.idempotencyKey);
    assert.strictEqual(keys.length, 2);
    assert.ok(keys.every((k) => UUID.test(k)), `UUIDs, got ${keys.join(", ")}`);
    assert.notStrictEqual(keys[0], keys[1], "a new key per call");
    assert.strictEqual(fake.rotations, 2);
    assert.ok(!logLines.some((line) => keys.some((k) => line.includes(k))), "the key is never logged");
  });
});

test("a lost 503 after the stored token rotated: one retry with the same key and token gets the replay, which is stored", async () => {
  await withCore(async (fake, core, env) => {
    fake.loseNextRotateAnswer({ status: 503 });
    const result = await core.gateway.tokens.rotate("laptop");
    secrets.add(result.token.token);
    assert.strictEqual(result.rotatedCurrent, true);
    assert.strictEqual(fake.rotations, 1, "rotated once, not twice");
    const posts = rotatePosts(fake);
    assert.strictEqual(posts.length, 2, "one retry");
    assert.strictEqual(posts[0].idempotencyKey, posts[1].idempotencyKey, "the same key");
    assert.strictEqual(posts[0].authorization, posts[1].authorization, "the same presenting token");
    assert.strictEqual(posts[1].authorization, `Bearer ${TOKEN}`);
    assert.strictEqual(env.storedToken(), result.token.token, "the replayed replacement is stored");
    assert.deepStrictEqual(
      fake.issuedTokens().map((t) => t.secret),
      [result.token.token],
      "exactly one live replacement"
    );
  });
});

test("a dropped connection after a sibling rotated: the retry replays it and nothing rotates twice", async () => {
  await withCore(async (fake, core, env) => {
    fake.grantToken("b6pt_ci_sibling", [Gateway.Scopes.KB_READ], { id: "tok_ci", alias: "ci" });
    fake.loseNextRotateAnswer("drop");
    const result = await core.gateway.tokens.rotate("ci");
    secrets.add(result.token.token);
    assert.strictEqual(result.rotatedCurrent, false);
    assert.strictEqual(fake.rotations, 1);
    assert.strictEqual(rotatePosts(fake).length, 2);
    assert.strictEqual(env.storedToken(), TOKEN, "the stored token is untouched");
    assert.ok(fake.issuedTokens().some((t) => t.secret === result.token.token));
  });
});

test("unavailable twice → GatewayOutcomeUnknownError (retried), one rotation, the store untouched", async () => {
  await withCore(async (fake, core, env) => {
    fake.loseNextRotateAnswer({ status: 502 });
    fake.loseNextRotateAnswer({ status: 504 });
    const error = await rejectsWith(core.gateway.tokens.rotate("laptop"), Err.GatewayOutcomeUnknownError);
    assert.strictEqual(error.operation, "rotate");
    assert.strictEqual(error.retried, true);
    assert.strictEqual(error.status, 504);
    assert.ok(/retry/.test(error.message) && /may have been rotated/.test(error.message), error.message);
    assert.ok(!/--|flag/.test(error.message), "what happened, not how to respond");
    const key = rotatePosts(fake)[0].idempotencyKey;
    assert.ok(!error.message.includes(key), "the key is not in the message");
    assert.strictEqual(rotatePosts(fake).length, 2, "retried once, no more");
    assert.strictEqual(fake.rotations, 1);
    assert.strictEqual(env.storedToken(), TOKEN, "nothing stored or cleared");
  });
});

test("known gap: a self-rotation retry refused 401 → GatewayOutcomeUnknownError, never token-invalid, store untouched", async () => {
  await withCore(async (fake, core, env) => {
    fake.selfRotationRetryRefused = true;
    fake.loseNextRotateAnswer({ status: 503 });
    const error = await rejectsWith(core.gateway.tokens.rotate("laptop"), Err.GatewayOutcomeUnknownError);
    assert.ok(!(error instanceof Err.GatewayAuthError), "not reported as an auth failure");
    assert.strictEqual(error.retried, true);
    assert.strictEqual(error.status, 503, "the unanswered attempt's status");
    assert.ok(/most likely rotated/.test(error.message) && /left as it was/.test(error.message), error.message);
    assert.ok(!/not accept the access token|invalid/.test(error.message), error.message);
    assert.strictEqual(fake.rotations, 1);
    assert.strictEqual(env.storedToken(), TOKEN, "the store is neither replaced nor cleared");
  });
});

test("a 401 on a sibling's rotation retry passes through: the stored token was not the one rotated", async () => {
  await withCore(async (fake, core) => {
    fake.grantToken("b6pt_ci_401", [Gateway.Scopes.KB_READ], { id: "tok_ci", alias: "ci" });
    fake.failNext({ method: "POST", status: 503, body: { error: "registry-unavailable" } });
    fake.failNext({ method: "POST", status: 401, body: { error: "token-invalid" } });
    const error = await rejectsWith(core.gateway.tokens.rotate("ci"), Err.GatewayAuthError);
    assert.strictEqual(error.status, 401);
  });
});

test("any other error on the retry passes through (here a 403 expiry refusal, still typed)", async () => {
  await withCore(async (fake, core) => {
    fake.failNext({ method: "POST", status: 503 });
    fake.failNext({
      method: "POST",
      status: 403,
      body: { error: "not-permitted", reason: "expiry-exceeds-presenting", presentingExpiresAt: "2031-01-01T00:00:00Z" },
    });
    await rejectsWith(core.gateway.tokens.rotate("laptop"), Err.GatewayTokenExpiryRefusedError);
    assert.strictEqual(rotatePosts(fake).length, 2);
  });
});

test("the fake: a malformed key, or a key reused for another token, is 400 invalid-request", async () => {
  await withCore(async (fake) => {
    fake.grantToken("b6pt_ci_a", [Gateway.Scopes.KB_READ], { id: "tok_a", alias: "a" });
    fake.grantToken("b6pt_ci_b", [Gateway.Scopes.KB_READ], { id: "tok_b", alias: "b" });
    const post = (id, key) =>
      fetch(`${fake.url}${Gateway.Paths.TOKENS}/${id}/rotate`, {
        method: "POST",
        headers: { Authorization: `Bearer ${TOKEN}`, "Idempotency-Key": key },
      });
    const short = await post("tok_a", "too-short");
    assert.strictEqual(short.status, 400);
    assert.strictEqual((await short.json()).error, "invalid-request");
    const key = "0123456789abcdef-key";
    const first = await post("tok_a", key);
    assert.strictEqual(first.status, 201);
    secrets.add((await first.json()).token);
    const reused = await post("tok_b", key);
    assert.strictEqual(reused.status, 400);
    assert.strictEqual(fake.rotations, 1);
  });
});

test("GatewayRequestOptions.headers: extra headers are sent; Authorization, Cookie and the client's own are refused unsent", async () => {
  await withCore(async (fake, core) => {
    const client = core.gateway.client;
    await client.request("GET", Gateway.Paths.TOKENS, { headers: { "Idempotency-Key": "abcdefghijklmnop-1" } });
    assert.strictEqual(fake.requests.at(-1).idempotencyKey, "abcdefghijklmnop-1");
    const before = fake.requests.length;
    for (const name of ["Authorization", "authorization", "Cookie", "Proxy-Authorization", "Accept", "content-type"]) {
      const error = await rejectsWith(
        client.request("GET", Gateway.Paths.TOKENS, { headers: { [name]: "Bearer b6pt_overridden" } }),
        Err.GatewayConfigError
      );
      assert.ok(!error.message.includes("b6pt_overridden"), "the value is never quoted");
    }
    await rejectsWith(client.request("GET", Gateway.Paths.TOKENS, { headers: { "X-Bad": "a\r\nb" } }), Err.GatewayConfigError);
    await rejectsWith(client.request("GET", Gateway.Paths.TOKENS, { headers: { "Bad Name": "x" } }), Err.GatewayConfigError);
    assert.strictEqual(fake.requests.length, before, "nothing was sent");
  });
});

// ── refreshable tokens (CU-1k5g91btqvt) ─────────────────────────────────

const rotateBodies = (fake) => rotatePosts(fake).map((r) => (r.body === "" ? undefined : JSON.parse(r.body)));

test("refreshable: list carries the flag, and a gateway that leaves it out reads as false", async () => {
  await withCore(async (fake, core) => {
    fake.grantToken("b6pt_ci_refresh", [Gateway.Scopes.KB_READ], { id: "tok_ci", alias: "ci", refreshable: true });
    assert.deepStrictEqual(
      (await core.gateway.tokens.list()).map((t) => [t.alias, t.refreshable]),
      [
        ["laptop", false],
        ["ci", true],
      ]
    );
    fake.refreshableServed = false;
    assert.deepStrictEqual(
      (await core.gateway.tokens.list()).map((t) => t.refreshable),
      [false, false]
    );
  });
});

test("refreshable: a list entry whose refreshable is not a boolean is off-contract", async () => {
  await withCore(async (fake, core) => {
    fake.route({
      method: "GET",
      prefix: Gateway.Paths.TOKENS,
      handler: (_req, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            tokens: [
              {
                id: "t",
                alias: "a",
                scopes: [],
                createdAt: null,
                expiresAt: null,
                lastUsedAt: null,
                current: true,
                refreshable: "yes",
              },
            ],
          })
        );
      },
    });
    await rejectsWith(core.gateway.tokens.list(), Err.GatewayUnexpectedResponseError);
  });
});

test("refreshable: rotate with days sends expiresAt that many days on, keeps alias and scopes, and stays refreshable", async () => {
  await withCore(async (fake, core) => {
    const oldExpiry = new Date(Date.now() + 5 * DAY_MS).toISOString();
    fake.grantToken("b6pt_ci_days", [Gateway.Scopes.KB_READ], {
      id: "tok_ci",
      alias: "ci",
      expiresAt: oldExpiry,
      refreshable: true,
    });
    const before = Date.now();
    const result = await core.gateway.tokens.rotate("ci", { days: 180 });
    const after = Date.now();
    const [body] = rotateBodies(fake);
    const sent = Date.parse(body.expiresAt);
    assert.ok(sent >= before + 180 * DAY_MS && sent <= after + 180 * DAY_MS, `180 days on, got ${body.expiresAt}`);
    assert.deepStrictEqual(Object.keys(body), ["expiresAt"]);
    assert.strictEqual(result.token.expiresAt, body.expiresAt);
    assert.notStrictEqual(result.token.expiresAt, oldExpiry);
    assert.strictEqual(result.token.alias, "ci");
    assert.deepStrictEqual(result.token.scopes, [Gateway.Scopes.KB_READ]);
    const listed = (await core.gateway.tokens.list()).find((t) => t.alias === "ci");
    assert.strictEqual(listed.refreshable, true, "the replacement is still refreshable");
  });
});

test("refreshable: rotate without days sends no body and keeps the end date, refreshable or not", async () => {
  await withCore(async (fake, core) => {
    const expiresAt = new Date(Date.now() + 5 * DAY_MS).toISOString();
    fake.grantToken("b6pt_ci_keep", [Gateway.Scopes.KB_READ], {
      id: "tok_ci",
      alias: "ci",
      expiresAt,
      refreshable: true,
    });
    const result = await core.gateway.tokens.rotate("ci");
    assert.deepStrictEqual(rotateBodies(fake), [undefined]);
    assert.strictEqual(result.token.expiresAt, expiresAt);
  });
});

test("refreshable: days for a token listed as not refreshable → GatewayTokenNotRefreshableError, nothing sent", async () => {
  await withCore(async (fake, core) => {
    fake.grantToken("b6pt_ci_fixed", [Gateway.Scopes.KB_READ], { id: "tok_ci", alias: "ci" });
    const error = await rejectsWith(
      core.gateway.tokens.rotate("ci", { days: 30 }),
      Err.GatewayTokenNotRefreshableError
    );
    assert.ok(error instanceof Err.GatewayNotPermittedError);
    assert.strictEqual(error.reason, "not-refreshable");
    assert.strictEqual(rotatePosts(fake).length, 0);
    assert.strictEqual(fake.rotations, 0);
    // A gateway that predates refreshable tokens says nothing about them, so it is never sent days.
    fake.refreshableServed = false;
    await rejectsWith(core.gateway.tokens.rotate("laptop", { days: 30 }), Err.GatewayRefreshableUnsupportedError);
    assert.strictEqual(rotatePosts(fake).length, 0);
    // Without days, a rotation there works as it always did.
    const plain = await core.gateway.tokens.rotate("ci");
    secrets.add(plain.token.token);
  });
});

test("refreshable: the gateway's 403 not-permitted reason not-refreshable → GatewayTokenNotRefreshableError", async () => {
  await withCore(async (fake, core) => {
    fake.grantToken("b6pt_ci_race", [Gateway.Scopes.KB_READ], { id: "tok_ci", alias: "ci", refreshable: true });
    fake.failNext({
      method: "POST",
      status: 403,
      body: { error: "not-permitted", reason: "not-refreshable", message: "Not refreshable." },
    });
    const error = await rejectsWith(
      core.gateway.tokens.rotate("ci", { days: 30 }),
      Err.GatewayTokenNotRefreshableError
    );
    assert.strictEqual(error.status, 403);
    assert.strictEqual(fake.rotations, 0);
  });
});

test("refreshable: days must be a whole number from 1 to 365; anything else is refused before anything is sent", async () => {
  assert.strictEqual(Gateway.MAX_REFRESH_DAYS, 365);
  assert.deepStrictEqual([...Gateway.REFRESH_DAYS], [30, 60, 90, 180, 365]);
  await withCore(async (fake, core) => {
    for (const days of [0, 366, 30.5, -30, "30", NaN]) {
      await rejectsWith(core.gateway.tokens.rotate("laptop", { days }), Err.GatewayInvalidArgumentError);
    }
    assert.strictEqual(tokenRequests(fake).length, 0);
  });
});

test("refreshable: a lost answer is retried with the same key AND the same expiresAt, and rotates once", async () => {
  await withCore(
    async (fake, core, env) => {
      fake.loseNextRotateAnswer({ status: 503 });
      const result = await core.gateway.tokens.rotate("laptop", { days: 365 });
      secrets.add(result.token.token);
      const posts = rotatePosts(fake);
      assert.strictEqual(posts.length, 2);
      assert.strictEqual(posts[0].idempotencyKey, posts[1].idempotencyKey);
      assert.strictEqual(posts[0].body, posts[1].body, "the same body, so the same instant");
      assert.strictEqual(fake.rotations, 1);
      assert.strictEqual(env.storedToken(), result.token.token);
      assert.strictEqual(result.token.expiresAt, JSON.parse(posts[0].body).expiresAt);
    },
    ALL_SCOPES,
    { refreshable: true, expiresAt: null }
  );
});

test("refreshable: setRefreshable turns it on and off by alias or id, reporting what it was", async () => {
  await withCore(async (fake, core) => {
    fake.grantToken("b6pt_ci_toggle", [Gateway.Scopes.KB_READ], { id: "tok_ci", alias: "ci" });
    const on = await core.gateway.tokens.setRefreshable("ci", true);
    assert.deepStrictEqual(on, { id: "tok_ci", alias: "ci", refreshable: true, was: false, current: false });
    const patch = tokenRequests(fake).find((r) => r.method === "PATCH");
    assert.strictEqual(patch.path, `${Gateway.Paths.TOKENS}/tok_ci`);
    assert.deepStrictEqual(JSON.parse(patch.body), { refreshable: true });
    const again = await core.gateway.tokens.setRefreshable("tok_ci", true);
    assert.deepStrictEqual([again.refreshable, again.was], [true, true]);
    const off = await core.gateway.tokens.setRefreshable("ci", false);
    assert.deepStrictEqual([off.refreshable, off.was], [false, true]);
    assert.strictEqual(fake.issuedTokens().find((t) => t.id === "tok_ci").refreshable, false);
    const self = await core.gateway.tokens.setRefreshable("laptop", true);
    assert.strictEqual(self.current, true, "the stored token may turn its own flag on");
  });
});

test("refreshable: setRefreshable refuses a pasted secret, an unknown token and a non-boolean unsent", async () => {
  await withCore(async (fake, core) => {
    await rejectsWith(
      core.gateway.tokens.setRefreshable("b6pt_pasted_secret_xyz", true),
      Err.GatewayInvalidArgumentError
    );
    await rejectsWith(core.gateway.tokens.setRefreshable("laptop", "on"), Err.GatewayInvalidArgumentError);
    await rejectsWith(core.gateway.tokens.setRefreshable("nobody", true), Err.GatewayNotFoundError);
    assert.strictEqual(tokenRequests(fake).filter((r) => r.method === "PATCH").length, 0);
  });
});

test("refreshable: a bare 404 on the PATCH (the route not served) → GatewayNotFoundError saying the gateway may predate it", async () => {
  await withCore(async (fake, core) => {
    fake.failNext({ method: "PATCH", status: 404 });
    const error = await rejectsWith(core.gateway.tokens.setRefreshable("laptop", true), Err.GatewayNotFoundError);
    assert.match(error.message, /predates refreshable tokens/);
  });
});

test("refreshable: a web-global before 6.24.0 (no refreshable in the list) → GatewayRefreshableUnsupportedError, nothing sent", async () => {
  await withCore(async (fake, core) => {
    fake.refreshableServed = false;
    for (const on of [true, false]) {
      const error = await rejectsWith(core.gateway.tokens.setRefreshable("laptop", on), Err.GatewayRefreshableUnsupportedError);
      assert.strictEqual(error.status, null);
      assert.strictEqual(error.code, "refreshable-unsupported");
    }
    assert.strictEqual(tokenRequests(fake).filter((r) => r.method !== "GET").length, 0);
  });
});

test("refreshable: 403 scope-escalation on turning it on → GatewayTokenScopeNotCoveredError naming the scope; off still works", async () => {
  await withCore(async (fake, core) => {
    fake.grantToken("b6pt_wider_scope", [Gateway.Scopes.REGISTRY_PUSH], { id: "tok_wide", alias: "wide" });
    const error = await rejectsWith(core.gateway.tokens.setRefreshable("wide", true), Err.GatewayTokenScopeNotCoveredError);
    assert.ok(error instanceof Err.GatewayScopeEscalationError);
    assert.strictEqual(error.code, "scope-escalation");
    assert.strictEqual(error.scope, Gateway.Scopes.REGISTRY_PUSH);
    assert.match(error.message, /"wide"/);
    assert.match(error.message, /registry:push/);
    assert.strictEqual(fake.issuedTokens().find((t) => t.id === "tok_wide").refreshable, false);
    const off = await core.gateway.tokens.setRefreshable("wide", false);
    assert.strictEqual(off.refreshable, false);
  });
});

test("refreshable: 403 scope-escalation on a rotate → GatewayTokenScopeNotCoveredError; on a mint it stays GatewayScopeEscalationError", async () => {
  await withCore(async (fake, core) => {
    fake.grantToken("b6pt_wider_rot", [Gateway.Scopes.REGISTRY_PUSH], { id: "tok_wide", alias: "wide" });
    fake.failNext({ method: "POST", status: 403, body: { error: "scope-escalation", scope: "registry:push", message: "m" } });
    const rotate = await rejectsWith(core.gateway.tokens.rotate("wide"), Err.GatewayTokenScopeNotCoveredError);
    assert.strictEqual(rotate.scope, "registry:push");
    assert.strictEqual(fake.rotations, 0);
    fake.failNext({ method: "POST", status: 403, body: { error: "scope-escalation", scope: "registry:push", message: "m" } });
    const mint = await rejectsWith(
      core.gateway.tokens.create({ alias: "x", scopes: [Gateway.Scopes.REGISTRY_PUSH] }),
      Err.GatewayScopeEscalationError
    );
    assert.ok(!(mint instanceof Err.GatewayTokenScopeNotCoveredError), "a mint keeps the plain error");
    assert.strictEqual(mint.scope, "registry:push");
  });
});

test("refreshable: a coded 404 on the PATCH says the token went meanwhile, not that the gateway is old", async () => {
  await withCore(async (fake, core) => {
    fake.failNext({ method: "PATCH", status: 404, body: { error: "not-found", subject: "token", message: "No such token." } });
    const error = await rejectsWith(core.gateway.tokens.setRefreshable("laptop", true), Err.GatewayNotFoundError);
    assert.match(error.message, /revoked or rotated meanwhile/);
    assert.doesNotMatch(error.message, /predates/);
  });
});

test("refreshable: any whole number of days up to 365 is sent, not only the suggested choices", async () => {
  await withCore(async (fake, core) => {
    fake.grantToken("b6pt_ci_seven", [Gateway.Scopes.KB_READ], { id: "tok_ci", alias: "ci", refreshable: true });
    const before = Date.now();
    const result = await core.gateway.tokens.rotate("ci", { days: 7 });
    const sent = Date.parse(JSON.parse(rotatePosts(fake)[0].body).expiresAt);
    assert.ok(Math.abs(sent - (before + 7 * DAY_MS)) < 60_000);
    assert.strictEqual(result.token.expiresAt, new Date(sent).toISOString());
  });
});

test("refreshable: a null refreshable is off-contract on a list entry, and on a rotate answer keeps the secret", async () => {
  await withCore(async (fake, core) => {
    fake.route({
      method: "GET",
      prefix: Gateway.Paths.TOKENS,
      handler: (_req, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            tokens: [{ id: "t", alias: "a", scopes: [], createdAt: null, expiresAt: null, lastUsedAt: null, current: true, refreshable: null }],
          })
        );
      },
    });
    await rejectsWith(core.gateway.tokens.list(), Err.GatewayUnexpectedResponseError);
  });
  await withCore(async (fake, core) => {
    fake.grantToken("b6pt_ci_nullans", [Gateway.Scopes.KB_READ], { id: "tok_ci", alias: "ci" });
    fake.route({
      method: "POST",
      prefix: `${Gateway.Paths.TOKENS}/tok_ci/rotate`,
      handler: (_req, res) => {
        res.writeHead(201, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: "tok_9", token: "b6pt_null_refreshable_secret", alias: "ci", scopes: [], expiresAt: null, refreshable: null }));
      },
    });
    secrets.add("b6pt_null_refreshable_secret");
    const error = await rejectsWith(core.gateway.tokens.rotate("ci"), Err.GatewayOffContractTokenError);
    assert.strictEqual(error.secret, "b6pt_null_refreshable_secret");
  });
});

test("refreshable: create sends refreshable only when true, and the result says what was minted", async () => {
  await withCore(async (fake, core) => {
    const on = await core.gateway.tokens.create({ alias: "r1", scopes: [Gateway.Scopes.KB_READ], refreshable: true });
    secrets.add(on.token);
    const off = await core.gateway.tokens.create({ alias: "r2", scopes: [Gateway.Scopes.KB_READ], refreshable: false });
    secrets.add(off.token);
    const none = await core.gateway.tokens.create({ alias: "r3", scopes: [Gateway.Scopes.KB_READ] });
    secrets.add(none.token);
    const bodies = tokenRequests(fake)
      .filter((r) => r.method === "POST")
      .map((r) => JSON.parse(r.body));
    assert.deepStrictEqual(
      bodies.map((b) => b.refreshable),
      [true, undefined, undefined]
    );
    assert.deepStrictEqual([on.refreshable, off.refreshable, none.refreshable], [true, false, false]);
    const listed = await core.gateway.tokens.list();
    assert.strictEqual(listed.find((t) => t.alias === "r1").refreshable, true);
    await rejectsWith(
      core.gateway.tokens.create({ alias: "r4", scopes: [Gateway.Scopes.KB_READ], refreshable: "yes" }),
      Err.GatewayInvalidArgumentError
    );
    fake.refreshableServed = false;
    const postsBefore = tokenRequests(fake).filter((r) => r.method === "POST").length;
    await rejectsWith(
      core.gateway.tokens.create({ alias: "r5", scopes: [Gateway.Scopes.KB_READ], refreshable: true }),
      Err.GatewayRefreshableUnsupportedError
    );
    assert.strictEqual(
      tokenRequests(fake).filter((r) => r.method === "POST").length,
      postsBefore,
      "a web-global before 6.24.0 is never asked for a refreshable mint (it would answer 503)"
    );
    const plain = await core.gateway.tokens.create({ alias: "r6", scopes: [Gateway.Scopes.KB_READ] });
    secrets.add(plain.token);
    assert.strictEqual(plain.refreshable, false, "an ordinary mint there still works");
  });
});

test("refreshable: a PATCH answer naming another token is no confirmation", async () => {
  await withCore(async (fake, core) => {
    fake.route({
      method: "PATCH",
      prefix: `${Gateway.Paths.TOKENS}/tok_laptop`,
      handler: (_req, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: "another-token", refreshable: true }));
      },
    });
    await rejectsWith(core.gateway.tokens.setRefreshable("laptop", true), Err.GatewayUnexpectedResponseError);
  });
});

test("refreshable: an answer without a boolean refreshable → GatewayUnexpectedResponseError", async () => {
  await withCore(async (fake, core) => {
    fake.route({
      method: "PATCH",
      prefix: `${Gateway.Paths.TOKENS}/tok_laptop`,
      handler: (_req, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: "tok_laptop" }));
      },
    });
    await rejectsWith(core.gateway.tokens.setRefreshable("laptop", true), Err.GatewayUnexpectedResponseError);
  });
});

test("refreshable: the mint and rotate answers carry refreshable, and a gateway that leaves it out reads as false", async () => {
  await withCore(async (fake, core) => {
    fake.grantToken("b6pt_ci_answer", [Gateway.Scopes.KB_READ], { id: "tok_ci", alias: "ci", refreshable: true });
    const rotated = await core.gateway.tokens.rotate("ci");
    assert.strictEqual(rotated.token.refreshable, true);
    const minted = await core.gateway.tokens.create({ alias: "fresh", scopes: [Gateway.Scopes.KB_READ] });
    assert.strictEqual(minted.refreshable, false);
    fake.refreshableServed = false;
    const old = await core.gateway.tokens.rotate("ci");
    assert.strictEqual(old.token.refreshable, false);
  });
});

test("refreshable: 403 not-permitted reason expiry-too-far → GatewayTokenExpiryTooFarError, nothing rotated", async () => {
  await withCore(async (fake, core) => {
    fake.grantToken("b6pt_ci_far", [Gateway.Scopes.KB_READ], { id: "tok_ci", alias: "ci", refreshable: true });
    fake.failNext({
      method: "POST",
      status: 403,
      body: { error: "not-permitted", reason: "expiry-too-far", message: "Too far." },
    });
    const error = await rejectsWith(core.gateway.tokens.rotate("ci", { days: 365 }), Err.GatewayTokenExpiryTooFarError);
    assert.ok(error instanceof Err.GatewayNotPermittedError);
    assert.strictEqual(error.reason, "expiry-too-far");
    assert.strictEqual(fake.rotations, 0);
  });
});

test("refreshable: gatewayErrorFor maps 400 reason token-expired to GatewayTokenExpiredError, and other 400s as before", () => {
  const expired = gatewayErrorFor(400, JSON.stringify({ error: "invalid-request", reason: "token-expired" }), "POST x");
  assert.ok(expired instanceof Err.GatewayTokenExpiredError);
  const plain = gatewayErrorFor(400, JSON.stringify({ error: "invalid-request" }), "POST x");
  assert.ok(plain instanceof Err.GatewayInvalidRequestError && !(plain instanceof Err.GatewayTokenExpiredError));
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

  // Last: across every log line and every error rendering above, no secret appeared.
  const leaks = [...thrownRenderings, ...logLines].filter((line) => [...secrets].some((s) => line.includes(s)));
  if (thrownRenderings.length === 0 || secrets.size < 5 || leaks.length > 0) {
    failures++;
    console.error(`  ✗ no secret appears in a log line or an error\n    ${leaks.join("\n    ")}`);
  } else {
    console.log(
      `  ✓ no secret appears in a log line or an error (${secrets.size} secrets, ${thrownRenderings.length} error renderings, ${logLines.length} log lines)`
    );
  }

  if (failures > 0) {
    console.error(`\nGatewayTokens: ${failures} failing`);
    process.exit(1);
  }
  console.log(`\nGatewayTokens: all ${pending.length + 1} passing`);
})();
