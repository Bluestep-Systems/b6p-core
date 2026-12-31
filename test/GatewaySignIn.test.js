// Behavioral spec for `core.gateway.signIn` (`b6p auth login`: the gateway's device sign-in, sign-out, renewal and
// status) and for the platform-token prefixes (`b6p_g_`, `b6p_t_`, legacy `b6pt_`; `b6p_o_` reserved).
//
// What it pins: the start and polls carry no token; b6p waits the gateway's interval and slows down when told; the
// approved token is stored with its record and the login-made token it replaces is revoked with its own token, on
// its own gateway only (never a pasted one); a 404 start is "unavailable"; denied, expired, rate-limited and aborted
// are typed; an off-contract approval keeps the secret, unstored; sign-out revokes then forgets; renewal runs only
// when due, once a day, under a lock, never from the MCP header helper; every prefix is accepted or refused as ruled
// and redacted in any case; and no token, device code or user code ever reaches a log line or an error.
//
// Dependency-free node script (run via `npm test`). Exercises the COMPILED output in dist/ against FakeGateway on
// 127.0.0.1 (an ephemeral port). No file paths, so it runs the same on Windows and POSIX. Synthetic tokens only.

const assert = require("node:assert");
const util = require("node:util");
const {
  B6PCore,
  BearerAuthProvider,
  Err,
  FakeGateway,
  Gateway,
  MockFileSystem,
  containsTokenShape,
  gatewayTokenPrefixOf,
  gatewayTokenProblem,
  redactToken,
  redactTokenShapes,
} = require("../dist/index.js");

const HEX48 = "0123456789abcdef".repeat(3);
const LEGACY = `b6pt_${HEX48}`;
const GLOBAL = `b6p_g_${HEX48}`;
const TENANT = `b6p_t_${HEX48}`;
const OAUTH = `b6p_o_${HEX48}`;
const PASTED = `b6pt_pasted_${"9".repeat(40)}`;
const ALL_SCOPES = ["mcp", "kb:read", "kb:push", "registry:read", "tokens:self"];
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
/** Every secret this file saw: tokens, device codes and user codes. None may leak. */
const secrets = new Set([LEGACY, GLOBAL, TENANT, OAUTH, PASTED]);

function makeLogger() {
  const log = (...args) => logLines.push(args.map(String).join(" "));
  return { info: log, warn: log, error: log, debug: log };
}

function record(error) {
  thrownRenderings.push(error.message, util.inspect(error), JSON.stringify(error));
}

async function rejectsWith(promise, type) {
  try {
    await promise;
  } catch (error) {
    record(error);
    assert.ok(error instanceof type, `expected ${type.name}, got ${error && error.name}: ${error && error.message}`);
    return error;
  }
  assert.fail(`expected ${type.name}, but it resolved`);
}

let promptCalls = 0;

/** Providers for a real B6PCore over an in-memory store, with `params` stored as the bearer credentials. */
function makeProviders(params) {
  const pub = {};
  const store = params === undefined ? {} : { bearerAuth: JSON.stringify(params) };
  const state = { failSetSecret: false };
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
      if (state.failSetSecret) {
        throw new Error("secret storage is unavailable");
      }
      store[k] = v;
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
    pub,
    stored: () => (store.bearerAuth ? JSON.parse(store.bearerAuth) : undefined),
    providers: {
      fs: new MockFileSystem(),
      persistence,
      prompt,
      logger: makeLogger(),
      progress: { withProgress: async (tasks) => Promise.all(tasks.map((t) => t.execute())) },
    },
  };
}

/** A fake gateway and a B6PCore pointed at it, storing `params` (or nothing). `fn(fake, core, env)`. */
async function withCore(fn, params, setup = () => {}) {
  const fake = await FakeGateway.start();
  const env = makeProviders(params);
  setup(env, fake);
  const core = new B6PCore(env.providers);
  promptCalls = 0;
  try {
    await core.setConfig("gatewayUrl", fake.url);
    await fn(fake, core, env);
    assert.strictEqual(promptCalls, 0, "sign-in never prompts");
  } finally {
    for (const secret of fake.issuedSecrets) secrets.add(secret);
    for (const login of fake.deviceLogins) {
      secrets.add(login.deviceCode);
      secrets.add(login.userCode);
    }
    core.dispose();
    await fake.stop();
  }
}

/**
 * Login options whose waits are instant and recorded; `onPoll(n)` runs before the n-th poll's wait returns (1-based),
 * so a spec can allow, deny or fail the sign-in at the gateway between polls.
 */
function loginOptions(onPoll = () => {}, extra = {}) {
  const waits = [];
  const codes = [];
  return {
    waits,
    codes,
    options: {
      onCode: (code) => {
        codes.push(code);
      },
      clientVersion: "1.8.0",
      host: "build-box",
      platform: "linux",
      sleep: async (ms) => {
        waits.push(ms);
        await onPoll(waits.length);
      },
      ...extra,
    },
  };
}

const deviceRequests = (fake) => fake.requests.filter((r) => r.path.startsWith(Gateway.Paths.DEVICE_LOGINS));
const tokenRequests = (fake) => fake.requests.filter((r) => r.path.startsWith(Gateway.Paths.TOKENS));

/** A stored login record for `gateway`, expiring in `days`. */
function loginRecord(gateway, tokenId, days, extra = {}) {
  return {
    gateway,
    tokenId,
    alias: "b6p on old-box 2026-09-01 10:00",
    account: { name: "Ada Lovelace", login: "ada@example.test" },
    scopes: [...ALL_SCOPES],
    expiresAt: new Date(Date.now() + days * DAY_MS).toISOString(),
    refreshable: true,
    storedAt: new Date().toISOString(),
    ...extra,
  };
}

// ── Token prefixes ──────────────────────────────────────────────────────

test("prefixes: b6p_g_, b6p_t_ and legacy b6pt_ are accepted; b6p_o_ is reserved and refused", () => {
  assert.deepStrictEqual([...Gateway.TOKEN_PREFIXES], ["b6p_g_", "b6p_t_", "b6pt_"]);
  assert.deepStrictEqual([...Gateway.RESERVED_TOKEN_PREFIXES], ["b6p_o_"]);
  for (const token of [GLOBAL, TENANT, LEGACY]) {
    assert.strictEqual(gatewayTokenProblem(token), null, `${token.slice(0, 6)} is accepted`);
  }
  assert.strictEqual(gatewayTokenPrefixOf(GLOBAL), "b6p_g_");
  assert.strictEqual(gatewayTokenPrefixOf(TENANT), "b6p_t_");
  assert.strictEqual(gatewayTokenPrefixOf(LEGACY), "b6pt_");
  assert.strictEqual(gatewayTokenPrefixOf(OAUTH), null);
  assert.match(gatewayTokenProblem(OAUTH), /reserved/);
  assert.ok(!gatewayTokenProblem(OAUTH).includes(HEX48), "the value is never quoted");
  assert.match(gatewayTokenProblem("b6p_g_"), /nothing after b6p_g_/);
  assert.match(gatewayTokenProblem(`B6P_G_${HEX48}`), /does not start with/, "a prefix is matched exactly");
  assert.match(gatewayTokenProblem(`b6p_x_${HEX48}`), /does not start with/);
});

test("prefixes: every shape, the reserved one included, is redacted in any letter case", () => {
  for (const secret of [GLOBAL, TENANT, LEGACY, OAUTH, `b6p_o_${"z".repeat(7)}`]) {
    for (const spelled of [secret, secret.toUpperCase()]) {
      const text = `GET /x/${spelled}/y?q=${spelled}&z "${spelled}"`;
      const out = redactTokenShapes(text);
      assert.ok(!out.toLowerCase().includes(secret.slice(6).toLowerCase()), `redacted: ${out}`);
      assert.ok(out.includes(`${secret.slice(0, secret.indexOf("_", 4) + 1)}…`) || out.includes("b6pt_…"), out);
      assert.ok(out.includes("/y?q="), "delimiters are kept");
    }
  }
  assert.strictEqual(redactToken(`said ${GLOBAL}.`, GLOBAL), "said b6p_g_….");
  assert.strictEqual(redactToken(`said ${TENANT}`, TENANT), "said b6p_t_…");
  assert.strictEqual(redactToken(`said ${LEGACY}`, LEGACY), "said b6pt_…");
});

test("prefixes: a value holding any prefix is refused where an id or alias belongs, unsent", async () => {
  for (const shape of ["b6p_g_", "b6p_t_", "b6pt_", "b6p_o_", "B6P_O_"]) {
    assert.ok(containsTokenShape(`x${shape}y`), shape);
  }
  assert.ok(!containsTokenShape("b6p on build-box 2026-12-05 14:03"));
  await withCore(
    async (fake, core) => {
      for (const value of [GLOBAL, TENANT, LEGACY, OAUTH, OAUTH.toUpperCase()]) {
        const error = await rejectsWith(core.gateway.tokens.revoke(value), Err.GatewayInvalidArgumentError);
        assert.ok(!error.message.includes(HEX48));
      }
      assert.strictEqual(fake.requests.length, 0, "nothing was sent");
    },
    { scheme: "bearer", token: GLOBAL }
  );
});

test("prefixes: a stored b6p_g_ token is presented; a stored b6p_o_ one is never sent", async () => {
  await withCore(
    async (fake, core) => {
      fake.grantToken(GLOBAL, ALL_SCOPES, { id: "tok_g", alias: "global" });
      const listed = await core.gateway.tokens.list();
      assert.strictEqual(listed[0].id, "tok_g");
      assert.strictEqual(fake.requests[0].authorization, `Bearer ${GLOBAL}`);
    },
    { scheme: "bearer", token: GLOBAL }
  );
  await withCore(
    async (fake, core) => {
      const error = await rejectsWith(core.gateway.tokens.list(), Err.GatewayAuthError);
      assert.strictEqual(error.reason, "token-malformed");
      assert.strictEqual(fake.requests.length, 0);
      await rejectsWith(core.gateway.mcpHeaders(), Err.GatewayAuthError);
    },
    { scheme: "bearer", token: OAUTH }
  );
});

// ── Sign-in ─────────────────────────────────────────────────────────────

test("login: start and polls carry no token; the approved token is stored with its record", async () => {
  await withCore(async (fake, core, env) => {
    const { options, waits, codes } = loginOptions((n) => {
      if (n === 3) fake.approveDeviceLogin();
    });
    const result = await core.gateway.signIn.login(options);

    const [start, ...polls] = deviceRequests(fake);
    assert.strictEqual(start.path, Gateway.Paths.DEVICE_LOGINS);
    assert.deepStrictEqual(JSON.parse(start.body), {
      client: "b6p",
      host: "build-box",
      clientVersion: "1.8.0",
      platform: "linux",
    });
    assert.strictEqual(polls.length, 3);
    for (const r of [start, ...polls]) assert.strictEqual(r.authorization, undefined, "no token is sent");
    for (const p of polls) {
      assert.strictEqual(p.path, Gateway.Paths.DEVICE_LOGIN_POLL);
      assert.deepStrictEqual(JSON.parse(p.body), { deviceCode: fake.deviceLogins[0].deviceCode });
      assert.deepStrictEqual(p.query, {}, "the device code is never in the URL");
    }
    assert.ok(waits.every((ms) => ms >= 5_000 && ms < 5_250), `waits honour the interval: ${waits}`);

    assert.strictEqual(codes.length, 1);
    assert.strictEqual(codes[0].userCode, fake.deviceLogins[0].userCode);
    assert.strictEqual(codes[0].verificationUri, `${fake.url}/device`);
    assert.ok(Date.parse(codes[0].expiresAt) > Date.now() + 590_000);
    assert.ok(!("deviceCode" in codes[0]), "the device code is never handed out");

    const minted = fake.issuedTokens().find((t) => t.secret.startsWith("b6p_g_"));
    assert.strictEqual(result.gateway, fake.url);
    assert.strictEqual(result.tokenId, minted.id);
    assert.strictEqual(result.alias, minted.alias);
    assert.match(result.alias, /^b6p on build-box \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    assert.deepStrictEqual(result.account, { name: "Ada Lovelace", login: "ada@example.test" });
    assert.deepStrictEqual(result.scopes, ALL_SCOPES);
    assert.strictEqual(result.refreshable, true);
    assert.strictEqual(result.replaced, null);
    assert.ok(!JSON.stringify(result).includes(minted.secret), "the result never carries the secret");

    const stored = env.stored();
    assert.strictEqual(stored.token, minted.secret);
    assert.deepStrictEqual(
      { ...stored.signIn, storedAt: undefined },
      {
        gateway: fake.url,
        tokenId: minted.id,
        alias: minted.alias,
        account: { name: "Ada Lovelace", login: "ada@example.test" },
        scopes: ALL_SCOPES,
        expiresAt: minted.expiresAt,
        refreshable: true,
        storedAt: undefined,
      }
    );
    // The stored token is the one the rest of the gateway now presents.
    await core.gateway.tokens.list();
    assert.strictEqual(fake.requests.at(-1).authorization, `Bearer ${minted.secret}`);
  });
});

test("login: the host is cleaned and cut to 40 characters; an unusable version is left out", async () => {
  await withCore(async (fake, core) => {
    const { options } = loginOptions(() => fake.approveDeviceLogin(), {
      host: `  evil‮box\u0007${"h".repeat(60)}  `,
      clientVersion: "x".repeat(33),
      platform: "li\u0007nux",
    });
    await core.gateway.signIn.login(options);
    const body = JSON.parse(deviceRequests(fake)[0].body);
    assert.strictEqual(body.host, `evilbox${"h".repeat(33)}`);
    assert.ok(!("clientVersion" in body) && !("platform" in body));
  });
});

test("login: slow-down makes b6p wait longer; a 429 or an unanswered poll is waited out", async () => {
  await withCore(async (fake, core) => {
    fake.slowDownPolls = 1;
    const { options, waits } = loginOptions((n) => {
      if (n === 2) fake.failNext({ status: 503, method: "POST", body: { error: "unavailable" } });
      if (n === 3) fake.failNext({ status: 429, method: "POST", headers: { "Retry-After": "30" } });
      if (n === 4) fake.approveDeviceLogin();
    });
    const result = await core.gateway.signIn.login(options);
    assert.strictEqual(typeof result.tokenId, "string");
    assert.ok(waits[0] >= 5_000 && waits[0] < 5_250, `first wait ${waits[0]}`);
    assert.ok(waits[1] >= 10_000, `after slow-down b6p waits the new interval: ${waits[1]}`);
    assert.ok(waits[2] >= 10_000, `an unanswered poll keeps the interval: ${waits[2]}`);
    assert.ok(waits[3] >= 30_000, `a 429 waits at least Retry-After: ${waits[3]}`);
  });
});

test("login: a 404 start is 'unavailable', and the options say so too", async () => {
  await withCore(async (fake, core, env) => {
    assert.strictEqual(await core.gateway.signIn.available(), true);
    fake.deviceLoginEnabled = false;
    assert.strictEqual(await core.gateway.signIn.available(), false);
    const { options, codes } = loginOptions();
    const error = await rejectsWith(core.gateway.signIn.login(options), Err.GatewayDeviceLoginError);
    assert.strictEqual(error.reason, "unavailable");
    assert.strictEqual(error.status, 404);
    assert.match(error.message, /does not offer device sign-in/);
    assert.strictEqual(codes.length, 0, "no code was shown");
    assert.strictEqual(env.stored(), undefined);
  });
});

test("login: a gateway with no sign-in options at all is not available", async () => {
  await withCore(async (fake, core) => {
    fake.failNext({ status: 404, method: "GET" });
    assert.strictEqual(await core.gateway.signIn.available(), false);
    fake.failNext({ status: 503, method: "GET" });
    await rejectsWith(core.gateway.signIn.available(), Err.GatewayUnavailableError);
  });
});

test("login: the gateway switched off mid-wait is 'unavailable'", async () => {
  await withCore(async (fake, core) => {
    const { options } = loginOptions((n) => {
      if (n === 2) fake.deviceLoginEnabled = false;
    });
    const error = await rejectsWith(core.gateway.signIn.login(options), Err.GatewayDeviceLoginError);
    assert.strictEqual(error.reason, "unavailable");
  });
});

test("login: denied in the browser, expired, and rate-limited are typed; nothing is stored", async () => {
  await withCore(
    async (fake, core, env) => {
      const denied = loginOptions((n) => n === 2 && fake.denyDeviceLogin());
      let error = await rejectsWith(core.gateway.signIn.login(denied.options), Err.GatewayDeviceLoginError);
      assert.strictEqual(error.reason, "denied");
      assert.strictEqual(error.status, 403);

      const expired = loginOptions(() => fake.expireDeviceLogin());
      error = await rejectsWith(core.gateway.signIn.login(expired.options), Err.GatewayDeviceLoginError);
      assert.strictEqual(error.reason, "expired");

      fake.failNext({
        status: 429,
        method: "POST",
        headers: { "Retry-After": "120" },
        body: { error: "rate-limited", message: "Too many" },
      });
      error = await rejectsWith(core.gateway.signIn.login(loginOptions().options), Err.GatewayDeviceLoginError);
      assert.strictEqual(error.reason, "rate-limited");
      assert.strictEqual(error.retryAfterSeconds, 120);

      fake.failNext({ status: 503, method: "POST", body: { error: "unavailable" } });
      await rejectsWith(core.gateway.signIn.login(loginOptions().options), Err.GatewayUnavailableError);
      fake.failNext({ status: 400, method: "POST", body: { error: "invalid-request" } });
      await rejectsWith(core.gateway.signIn.login(loginOptions().options), Err.GatewayInvalidRequestError);

      assert.deepStrictEqual(env.stored(), { scheme: "bearer", token: PASTED }, "the stored token is untouched");
    },
    { scheme: "bearer", token: PASTED }
  );
});

test("login: an aborted wait stops with 'aborted', and an off-contract start is refused", async () => {
  await withCore(async (fake, core) => {
    const controller = new AbortController();
    const { options } = loginOptions((n) => n === 2 && controller.abort(), { signal: controller.signal });
    const error = await rejectsWith(core.gateway.signIn.login(options), Err.GatewayDeviceLoginError);
    assert.strictEqual(error.reason, "aborted");

    const already = new AbortController();
    already.abort();
    const before = fake.requests.length;
    await rejectsWith(
      core.gateway.signIn.login({ ...loginOptions().options, signal: already.signal }),
      Err.GatewayDeviceLoginError
    );
    assert.strictEqual(fake.requests.length, before, "an aborted sign-in starts nothing");

    fake.failNext({ status: 201, method: "POST", body: { deviceCode: "short", userCode: "X" } });
    await rejectsWith(core.gateway.signIn.login(loginOptions().options), Err.GatewayUnexpectedResponseError);
    fake.failNext({
      status: 201,
      method: "POST",
      body: {
        deviceCode: "d".repeat(43),
        userCode: "WDJB-MJHT",
        verificationUri: "http://evil.example/device",
        expiresIn: 600,
        interval: 5,
      },
    });
    await rejectsWith(core.gateway.signIn.login(loginOptions().options), Err.GatewayUnexpectedResponseError);
  });
});

test("login: the default wait honours the interval and ends early on abort", async () => {
  await withCore(async (fake, core) => {
    fake.deviceLoginInterval = 1;
    const controller = new AbortController();
    const began = Date.now();
    setTimeout(() => controller.abort(), 1_600);
    const error = await rejectsWith(
      core.gateway.signIn.login({ onCode: () => {}, host: "h", signal: controller.signal }),
      Err.GatewayDeviceLoginError
    );
    const took = Date.now() - began;
    assert.strictEqual(error.reason, "aborted");
    assert.ok(took >= 1_500 && took < 3_000, `took ${took} ms`);
    assert.strictEqual(fake.deviceLogins[0].polls, 1, "one poll after one interval, then the abort");
  });
});

test("login: an off-contract approval keeps the secret (unstored); a b6p_o_ token is never stored", async () => {
  await withCore(
    async (fake, core, env) => {
      let { options } = loginOptions(() => fake.approveDeviceLogin({ edit: (a) => delete a.tokenId }));
      let error = await rejectsWith(core.gateway.signIn.login(options), Err.GatewayOffContractTokenError);
      assert.strictEqual(error.operation, "login");
      assert.strictEqual(error.stored, false);
      assert.ok(error.secret.startsWith("b6p_g_"));
      assert.ok(!Object.keys(error).includes("secret"), "the secret is non-enumerable");

      ({ options } = loginOptions(() => fake.approveDeviceLogin({ prefix: "b6p_o_" })));
      error = await rejectsWith(core.gateway.signIn.login(options), Err.GatewayOffContractTokenError);
      assert.ok(error.secret.startsWith("b6p_o_"));
      assert.match(error.message, /reserved/);

      ({ options } = loginOptions(() => fake.approveDeviceLogin({ edit: (a) => (a.account = "Ada") })));
      await rejectsWith(core.gateway.signIn.login(options), Err.GatewayOffContractTokenError);

      ({ options } = loginOptions(() => fake.approveDeviceLogin({ edit: (a) => delete a.token })));
      await rejectsWith(core.gateway.signIn.login(options), Err.GatewayUnexpectedResponseError);

      assert.deepStrictEqual(env.stored(), { scheme: "bearer", token: PASTED });

      // An approval without an account (an older replica) is fine.
      ({ options } = loginOptions(() => fake.approveDeviceLogin({ account: null })));
      const result = await core.gateway.signIn.login(options);
      assert.strictEqual(result.account, null);
      assert.strictEqual(env.stored().signIn.account, null);
    },
    { scheme: "bearer", token: PASTED }
  );
});

test("login: a token that cannot be stored comes back in GatewayTokenStoreError", async () => {
  await withCore(async (fake, core, env) => {
    env.state.failSetSecret = true;
    const { options } = loginOptions(() => fake.approveDeviceLogin());
    const error = await rejectsWith(core.gateway.signIn.login(options), Err.GatewayTokenStoreError);
    assert.ok(error.replacement.token.startsWith("b6p_g_"));
    assert.strictEqual(error.replacement.refreshable, true);
    assert.ok(!Object.keys(error).includes("replacement"));
  });
});

test("re-login: the login-made token it replaces is revoked, presenting that token", async () => {
  await withCore(async (fake, core, env) => {
    await core.gateway.signIn.login(loginOptions(() => fake.approveDeviceLogin()).options);
    const first = env.stored();
    const second = await core.gateway.signIn.login(
      loginOptions(() => fake.approveDeviceLogin({ account: { name: "Jane Doe", login: "jane@example.test" } }))
        .options
    );
    assert.deepStrictEqual(second.replaced, {
      method: "login",
      alias: first.signIn.alias,
      tokenId: first.signIn.tokenId,
      account: { name: "Ada Lovelace", login: "ada@example.test" },
      revoked: true,
      problem: null,
    });
    const del = tokenRequests(fake).find((r) => r.method === "DELETE");
    assert.strictEqual(del.path, `${Gateway.Paths.TOKENS}/${first.signIn.tokenId}`);
    assert.strictEqual(del.authorization, `Bearer ${first.token}`, "the old token revokes itself");
    assert.ok(!fake.issuedTokens().some((t) => t.secret === first.token), "the old token is gone");
    assert.notStrictEqual(env.stored().token, first.token);
    assert.strictEqual(env.stored().signIn.account.login, "jane@example.test");
  });
});

test("re-login: a pasted token is never revoked; another gateway's token is never sent", async () => {
  await withCore(
    async (fake, core) => {
      fake.grantToken(PASTED, ALL_SCOPES, { id: "tok_pasted", alias: "ci-runner" });
      const result = await core.gateway.signIn.login(loginOptions(() => fake.approveDeviceLogin()).options);
      assert.deepStrictEqual(result.replaced, {
        method: "pasted",
        alias: null,
        tokenId: null,
        account: null,
        revoked: false,
        problem: "pasted",
      });
      assert.strictEqual(tokenRequests(fake).length, 0);
      assert.ok(fake.issuedTokens().some((t) => t.secret === PASTED), "the pasted token is still live");
    },
    { scheme: "bearer", token: PASTED }
  );
  await withCore(
    async (fake, core) => {
      const result = await core.gateway.signIn.login(loginOptions(() => fake.approveDeviceLogin()).options);
      assert.strictEqual(result.replaced.problem, "other-gateway");
      assert.strictEqual(result.replaced.revoked, false);
      assert.ok(!fake.requests.some((r) => r.authorization === `Bearer ${LEGACY}`), "never sent to this gateway");
    },
    { scheme: "bearer", token: LEGACY, signIn: loginRecord("https://gateway.example.test", "tok_old", 60) }
  );
});

test("re-login: a replaced token already revoked elsewhere is 'already-gone'; offline is 'unreachable'", async () => {
  await withCore(async (fake, core, env) => {
    await core.gateway.signIn.login(loginOptions(() => fake.approveDeviceLogin()).options);
    fake.revokeToken(env.stored().token);
    let result = await core.gateway.signIn.login(loginOptions(() => fake.approveDeviceLogin()).options);
    assert.strictEqual(result.replaced.problem, "already-gone");

    result = await core.gateway.signIn.login(
      loginOptions(() => {
        fake.approveDeviceLogin();
      }).options
    );
    assert.strictEqual(result.replaced.revoked, true);

    const before = env.stored();
    result = await core.gateway.signIn.login(
      loginOptions((n) => {
        fake.approveDeviceLogin();
        fake.failNext({ status: 503, method: "DELETE", body: { error: "unavailable" } });
      }).options
    );
    assert.strictEqual(result.replaced.problem, "unreachable");
    assert.ok(fake.issuedTokens().some((t) => t.secret === before.token), "it stays live, and the result says so");
  });
});

// ── Sign-out ────────────────────────────────────────────────────────────

test("logout: a login-made token is revoked, then forgotten", async () => {
  await withCore(async (fake, core, env) => {
    await core.gateway.signIn.login(loginOptions(() => fake.approveDeviceLogin()).options);
    const signedIn = env.stored();
    const result = await core.gateway.signIn.logout();
    assert.deepStrictEqual(result, {
      wasSignedIn: true,
      method: "login",
      alias: signedIn.signIn.alias,
      account: signedIn.signIn.account,
      revoked: true,
      problem: null,
      forgotten: true,
    });
    assert.strictEqual(env.stored(), undefined);
    assert.ok(!fake.issuedTokens().some((t) => t.secret === signedIn.token));
    assert.deepStrictEqual(await core.gateway.signIn.logout(), {
      wasSignedIn: false,
      method: null,
      alias: null,
      account: null,
      revoked: false,
      problem: null,
      forgotten: true,
    });
  });
});

test("logout: a pasted token is only forgotten, unless revokePasted; offline still forgets", async () => {
  await withCore(
    async (fake, core, env) => {
      fake.grantToken(PASTED, ALL_SCOPES, { id: "tok_pasted", alias: "ci-runner" });
      const result = await core.gateway.signIn.logout();
      assert.strictEqual(result.method, "pasted");
      assert.strictEqual(result.problem, "pasted");
      assert.strictEqual(result.revoked, false);
      assert.strictEqual(env.stored(), undefined);
      assert.strictEqual(fake.requests.length, 0);
      assert.ok(fake.issuedTokens().some((t) => t.secret === PASTED));
    },
    { scheme: "bearer", token: PASTED }
  );
  await withCore(
    async (fake, core, env) => {
      fake.grantToken(PASTED, ALL_SCOPES, { id: "tok_pasted", alias: "ci-runner" });
      const result = await core.gateway.signIn.logout({ revokePasted: true });
      assert.strictEqual(result.revoked, true);
      assert.deepStrictEqual(
        tokenRequests(fake).map((r) => [r.method, r.path]),
        [
          ["GET", Gateway.Paths.TOKENS],
          ["DELETE", `${Gateway.Paths.TOKENS}/tok_pasted`],
        ]
      );
      assert.strictEqual(env.stored(), undefined);
    },
    { scheme: "bearer", token: PASTED }
  );
  await withCore(async (fake, core, env) => {
    await core.gateway.signIn.login(loginOptions(() => fake.approveDeviceLogin()).options);
    fake.failNext({ status: 503, method: "DELETE" });
    const result = await core.gateway.signIn.logout();
    assert.strictEqual(result.problem, "unreachable");
    assert.strictEqual(result.forgotten, true);
    assert.strictEqual(env.stored(), undefined);
  });
  await withCore(
    async (fake, core, env) => {
      const result = await core.gateway.signIn.logout();
      assert.strictEqual(result.problem, "other-gateway");
      assert.strictEqual(fake.requests.length, 0, "another gateway's token is never sent here");
      assert.strictEqual(env.stored(), undefined);
    },
    { scheme: "bearer", token: LEGACY, signIn: loginRecord("https://gateway.example.test", "tok_old", 60) }
  );
});

test("logout: a token lacking tokens:self is 'scope-missing', and still forgotten", async () => {
  await withCore(
    async (fake, core, env) => {
      fake.grantToken(GLOBAL, ["mcp"], { id: "tok_g", alias: "g" });
      const result = await core.gateway.signIn.logout({ revokePasted: true });
      assert.strictEqual(result.problem, "scope-missing");
      assert.strictEqual(env.stored(), undefined);
    },
    { scheme: "bearer", token: GLOBAL }
  );
});

// ── Renewal ─────────────────────────────────────────────────────────────

/** A core whose stored login token at the fake expires in `days`. `fn(fake, core, env)`. */
async function withLoginToken(days, fn, extra = {}, setup = () => {}) {
  // The record names the fake's origin, known only once it has started: stored over the placeholder first thing.
  await withCore(
    async (live, core, env) => {
      live.grantToken(GLOBAL, ALL_SCOPES, {
        id: "tok_login",
        alias: "b6p on old-box 2026-09-01 10:00",
        refreshable: true,
        expiresAt: new Date(Date.now() + days * DAY_MS).toISOString(),
      });
      const stored = env.stored();
      stored.signIn.gateway = live.url;
      await env.providers.persistence.setSecret("bearerAuth", JSON.stringify(stored));
      await fn(live, core, env);
    },
    { scheme: "bearer", token: GLOBAL, signIn: loginRecord("http://placeholder.invalid", "tok_login", days, extra) },
    setup
  );
}

test("renew: nothing is sent while more than 30 days are left", async () => {
  await withLoginToken(31, async (fake, core) => {
    const result = await core.gateway.signIn.renewIfDue();
    assert.strictEqual(result.reason, "not-due");
    assert.strictEqual(result.renewed, false);
    assert.strictEqual(fake.requests.length, 0);
  });
});

test("renew: with 30 days or fewer left it rotates to 90 days and stores the new record", async () => {
  await withLoginToken(20, async (fake, core, env) => {
    const before = env.stored();
    const result = await core.gateway.signIn.renewIfDue();
    assert.strictEqual(result.reason, "renewed");
    assert.strictEqual(result.renewed, true);
    assert.strictEqual(fake.rotations, 1);
    const after = env.stored();
    assert.notStrictEqual(after.token, GLOBAL);
    assert.ok(after.signIn.tokenId !== "tok_login" && after.signIn.tokenId.startsWith("tok_"));
    assert.strictEqual(after.signIn.alias, before.signIn.alias, "the name stays");
    assert.strictEqual(after.signIn.account.login, "ada@example.test", "the account stays");
    const left = Date.parse(after.signIn.expiresAt) - Date.now();
    assert.ok(left > 89 * DAY_MS && left <= 90 * DAY_MS, `90 days on: ${left / DAY_MS}`);
    assert.strictEqual(result.expiresAt, after.signIn.expiresAt);
    assert.ok(!fake.issuedTokens().some((t) => t.secret === GLOBAL), "the old secret is revoked");

    // Renewed: the next ordinary command finds nothing to do.
    assert.strictEqual((await core.gateway.signIn.renewIfDue()).reason, "not-due");
    assert.strictEqual(fake.rotations, 1);
  });
});

test("renew: tried at most once a day (force overrides); a failure never throws", async () => {
  await withLoginToken(10, async (fake, core, env) => {
    fake.failNext({ status: 403, method: "POST", body: { error: "not-permitted", reason: "not-refreshable" } });
    const failed = await core.gateway.signIn.renewIfDue();
    assert.strictEqual(failed.reason, "failed");
    assert.ok(failed.error instanceof Err.GatewayTokenNotRefreshableError);
    record(failed.error);
    assert.strictEqual(env.stored().token, GLOBAL, "nothing changed");

    const sent = fake.requests.length;
    const again = await core.gateway.signIn.renewIfDue();
    assert.strictEqual(again.reason, "checked-recently");
    assert.strictEqual(fake.requests.length, sent, "the day's attempt was spent: nothing sent");

    const tomorrow = await core.gateway.signIn.renewIfDue({ now: Date.now() + DAY_MS + 1 });
    assert.strictEqual(tomorrow.reason, "renewed");

    const forced = await core.gateway.signIn.renewIfDue({ force: true });
    assert.strictEqual(forced.reason, "renewed", "force renews whatever is left and whatever the day");
    assert.strictEqual(fake.rotations, 2);
  });
});

test("renew: two at once rotate once (the lock, and the state read again inside it)", async () => {
  await withLoginToken(5, async (fake, core) => {
    const [a, b] = await Promise.all([core.gateway.signIn.renewIfDue(), core.gateway.signIn.renewIfDue()]);
    assert.deepStrictEqual([a.reason, b.reason].sort(), ["not-due", "renewed"]);
    assert.strictEqual(fake.rotations, 1);
  });
});

test("renew: pasted, signed out, expired, not refreshable and another gateway's token are left alone", async () => {
  await withCore(
    async (fake, core) => {
      assert.strictEqual((await core.gateway.signIn.renewIfDue({ force: true })).reason, "pasted");
      assert.strictEqual(fake.requests.length, 0);
    },
    { scheme: "bearer", token: PASTED }
  );
  await withCore(async (fake, core) => {
    assert.strictEqual((await core.gateway.signIn.renewIfDue()).reason, "not-signed-in");
  });
  await withLoginToken(-1, async (fake, core) => {
    assert.strictEqual((await core.gateway.signIn.renewIfDue({ force: true })).reason, "expired");
    assert.strictEqual(fake.requests.length, 0);
  });
  await withLoginToken(
    5,
    async (fake, core) => {
      assert.strictEqual((await core.gateway.signIn.renewIfDue()).reason, "not-refreshable");
    },
    { refreshable: false }
  );
  await withCore(
    async (fake, core) => {
      assert.strictEqual((await core.gateway.signIn.renewIfDue()).reason, "other-gateway");
      assert.strictEqual(fake.requests.length, 0);
    },
    { scheme: "bearer", token: LEGACY, signIn: loginRecord("https://gateway.example.test", "tok_old", 5) }
  );
});

test("renew: the MCP header helper never renews, even when a renewal is due", async () => {
  await withLoginToken(3, async (fake, core, env) => {
    const headers = await core.gateway.mcpHeaders();
    assert.deepStrictEqual(headers, { Authorization: `Bearer ${GLOBAL}` });
    assert.strictEqual(fake.requests.length, 0);
    assert.strictEqual(env.stored().token, GLOBAL);
  });
});

test("rotate of a login-made token keeps its record; auth update keeping the token keeps it too", async () => {
  await withLoginToken(50, async (fake, core, env) => {
    const rotated = await core.gateway.tokens.rotate("tok_login");
    const after = env.stored();
    assert.strictEqual(after.token, rotated.token.token);
    assert.strictEqual(after.signIn.tokenId, rotated.token.id);
    assert.strictEqual(after.signIn.alias, "b6p on old-box 2026-09-01 10:00");
  });
  const env = makeProviders({ scheme: "bearer", token: GLOBAL, signIn: loginRecord("https://g.example", "t", 9) });
  env.providers.prompt.inputBox = async () => "";
  const auth = new BearerAuthProvider(env.providers.persistence, env.providers.prompt, makeLogger());
  await auth.update();
  assert.strictEqual(env.stored().signIn.tokenId, "t", "keeping the token keeps what is known about it");
  env.providers.prompt.inputBox = async () => TENANT;
  await auth.update();
  assert.deepStrictEqual(env.stored(), { scheme: "bearer", token: TENANT }, "a new paste is pasted");
});

test("a malformed stored record keeps the token, which then reads as pasted", async () => {
  await withCore(
    async (fake, core) => {
      const status = await core.gateway.signIn.status();
      assert.strictEqual(status.signedIn, true);
      assert.strictEqual(status.method, "pasted");
      assert.strictEqual(status.tokenPrefix, "b6p_g_");
    },
    { scheme: "bearer", token: GLOBAL, signIn: { gateway: 7 } }
  );
});

// ── Status ──────────────────────────────────────────────────────────────

test("status: offline, from what was stored; never the secret", async () => {
  await withLoginToken(20, async (fake, core) => {
    // A second on, so the whole days left are 19 whatever the clock did between storing and reading.
    const status = await core.gateway.signIn.status({ now: Date.now() + 1_000 });
    assert.strictEqual(fake.requests.length, 0, "offline");
    assert.strictEqual(status.signedIn, true);
    assert.strictEqual(status.method, "login");
    assert.strictEqual(status.tokenPrefix, "b6p_g_");
    assert.strictEqual(status.gateway, fake.url);
    assert.strictEqual(status.onConfiguredGateway, true);
    assert.strictEqual(status.alias, "b6p on old-box 2026-09-01 10:00");
    assert.strictEqual(status.daysLeft, 19);
    assert.strictEqual(status.expired, false);
    assert.strictEqual(status.renewDue, true);
    assert.deepStrictEqual(status.scopes, ALL_SCOPES);
    assert.ok(!JSON.stringify(status).includes(HEX48));
  });
  await withCore(
    async (fake, core) => {
      const status = await core.gateway.signIn.status();
      assert.strictEqual(status.method, "pasted");
      assert.strictEqual(status.tokenPrefix, "b6pt_");
      assert.strictEqual(status.alias, null);
      assert.strictEqual(status.renewDue, null);
    },
    { scheme: "bearer", token: PASTED }
  );
  await withCore(async (fake, core) => {
    const status = await core.gateway.signIn.status();
    assert.strictEqual(status.signedIn, false);
    assert.strictEqual(status.method, null);
  });
});

// ── Codex review fixes (ruled 2026-12-05: fix all nine) ─────────────────

test("review 1: a gateway setting changed during a sign-in is refused; the device code never reaches the new one", async () => {
  const other = await FakeGateway.start();
  try {
    await withCore(async (fake, core, env) => {
      const { options } = loginOptions();
      options.onCode = async () => {
        await core.setConfig("gatewayUrl", other.url);
      };
      await rejectsWith(core.gateway.signIn.login(options), Err.GatewayConfigError);
      assert.strictEqual(other.requests.length, 0, "nothing went to the new gateway");
      assert.strictEqual(env.stored(), undefined);
    });
  } finally {
    await other.stop();
  }
});

test("review 1: a gateway setting changed during a sign-out is refused; the token never reaches the new one", async () => {
  const other = await FakeGateway.start();
  try {
    await withCore(async (fake, core, env) => {
      await core.gateway.signIn.login(loginOptions(() => fake.approveDeviceLogin()).options);
      const signedIn = env.stored();
      const persistence = env.providers.persistence;
      const realGet = persistence.get;
      let reads = 0;
      persistence.get = async (key) =>
        key === "settings.gatewayUrl" && reads++ >= 1 ? other.url : realGet(key);
      await rejectsWith(core.gateway.signIn.logout(), Err.GatewayConfigError);
      persistence.get = realGet;
      assert.strictEqual(other.requests.length, 0, "the token was not sent to the new gateway");
      assert.strictEqual(env.stored().token, signedIn.token, "nothing was forgotten");
    });
  } finally {
    await other.stop();
  }
});

test("review 2: a login and a renewal in two b6p at once: one lock, nothing rotated in another's place, nothing left live", async () => {
  await withLoginToken(5, async (fake, core, env) => {
    const second = new B6PCore(env.providers);
    try {
      fake.delayMs = 300;
      const renewing = core.gateway.signIn.renewIfDue();
      const login = await second.gateway.signIn.login(loginOptions(() => fake.approveDeviceLogin()).options);
      const renewal = await renewing;
      assert.strictEqual(renewal.reason, "renewed", renewal.error && renewal.error.message);
      assert.strictEqual(login.replaced.revoked, true, "the renewed token was retired");
      const final = env.stored();
      assert.strictEqual(final.signIn.tokenId, login.tokenId);
      const live = fake.issuedTokens().filter((t) => t.secret !== final.token);
      assert.deepStrictEqual(live, [], "no renewed or replaced token is left live");
    } finally {
      second.dispose();
    }
  });
});

test("review 2: a rotation for an expected token refuses unsent when the store holds another", async () => {
  await withLoginToken(5, async (fake, core) => {
    const error = await rejectsWith(
      core.gateway.tokens.rotate("tok_login", { days: 90, expectedToken: LEGACY }),
      Err.GatewayConflictError
    );
    assert.strictEqual(error.code, "stored-token-changed");
    assert.strictEqual(fake.rotations, 0);
    assert.strictEqual(fake.requests.length, 0);
  });
});

test("review 3: an alias that is not the contract's shape is refused; nothing server-sent is logged raw", async () => {
  await withCore(async (fake, core, env) => {
    let { options } = loginOptions(() => fake.approveDeviceLogin({ edit: (a) => (a.alias = a.token) }));
    let error = await rejectsWith(core.gateway.signIn.login(options), Err.GatewayOffContractTokenError);
    const secret = error.secret;
    ({ options } = loginOptions(() => fake.approveDeviceLogin({ edit: (a) => (a.alias = `${a.alias}\u0007`) })));
    await rejectsWith(core.gateway.signIn.login(options), Err.GatewayOffContractTokenError);
    ({ options } = loginOptions(() =>
      fake.approveDeviceLogin({ account: { name: `Ada ${PASTED}`, login: "ada@example.test" } })
    ));
    await rejectsWith(core.gateway.signIn.login(options), Err.GatewayOffContractTokenError);
    assert.strictEqual(env.stored(), undefined);
    assert.ok(!logLines.some((line) => line.includes(secret) || line.includes(PASTED)));
  });
  await withLoginToken(
    5,
    async (fake, core) => {
      const result = await core.gateway.signIn.renewIfDue();
      assert.strictEqual(result.reason, "renewed");
      assert.ok(!logLines.some((line) => line.includes(PASTED)), "a stored alias is logged redacted");
    },
    { alias: `b6p on ${PASTED} 2026-09-01 10:00` }
  );
});

test("review 4: only the contract's error codes reach a message or an error's code", async () => {
  await withCore(async (fake, core) => {
    let deviceCode;
    const { options } = loginOptions((n) => {
      deviceCode = fake.deviceLogins[0].deviceCode;
      fake.failNext({ status: 400, method: "POST", body: { error: deviceCode } });
    });
    let error = await rejectsWith(core.gateway.signIn.login(options), Err.GatewayInvalidRequestError);
    assert.strictEqual(error.code, null);
    assert.ok(!util.inspect(error).includes(deviceCode) && !JSON.stringify(error).includes(deviceCode));
    const odd = loginOptions(() => fake.failNext({ status: 418, method: "POST", body: { error: "zz-invented" } }));
    error = await rejectsWith(core.gateway.signIn.login(odd.options), Err.GatewayUnexpectedResponseError);
    assert.strictEqual(error.code, null);
    assert.ok(!error.message.includes("zz-invented"));
  });
});

test("review 6: stopping while a poll is under way stops it, and nothing is stored", async () => {
  await withCore(async (fake, core, env) => {
    fake.deviceLoginDelayMs = 400;
    const controller = new AbortController();
    const { options } = loginOptions(
      () => {
        fake.approveDeviceLogin();
        setTimeout(() => controller.abort(), 100);
      },
      { signal: controller.signal }
    );
    const error = await rejectsWith(core.gateway.signIn.login(options), Err.GatewayDeviceLoginError);
    assert.strictEqual(error.reason, "aborted");
    assert.strictEqual(error.signedIn, false);
    assert.match(error.message, /My Account/);
    assert.strictEqual(env.stored(), undefined);
  });
});

test("review 6: an approval that arrives after the stop is stored, the replaced token kept, and both said plainly", async () => {
  const controller = { current: null, armed: false };
  await withCore(
    async (fake, core, env) => {
      await core.gateway.signIn.login(loginOptions(() => fake.approveDeviceLogin()).options);
      const first = env.stored();
      controller.current = new AbortController();
      controller.armed = true;
      const { options } = loginOptions(() => fake.approveDeviceLogin(), { signal: controller.current.signal });
      const error = await rejectsWith(core.gateway.signIn.login(options), Err.GatewayDeviceLoginError);
      assert.strictEqual(error.reason, "aborted");
      assert.strictEqual(error.signedIn, true);
      assert.match(error.message, /was stored/);
      assert.match(error.message, /was not revoked/);
      assert.notStrictEqual(env.stored().token, first.token, "the approved token is stored");
      assert.ok(fake.issuedTokens().some((t) => t.secret === first.token), "the replaced token was not revoked");
    },
    undefined,
    (env) => {
      env.providers.fetchFn = async (url, init) => {
        const response = await fetch(url, init);
        if (controller.armed && String(url).endsWith("/poll")) {
          const text = await response.text();
          controller.current.abort();
          return new Response(text, { status: response.status, headers: response.headers });
        }
        return response;
      };
    }
  );
});

test("review 7: Retry-After and slow-down are honoured in full; a wait past the code's life expires it here", async () => {
  await withCore(async (fake, core) => {
    const { options, waits } = loginOptions((n) => {
      if (n === 1) fake.failNext({ status: 429, method: "POST", headers: { "Retry-After": "300" } });
      if (n === 2) fake.approveDeviceLogin();
    });
    await core.gateway.signIn.login(options);
    assert.ok(waits[1] >= 300_000, `Retry-After is waited in full: ${waits[1]}`);
  });
  await withCore(async (fake, core) => {
    const { options, waits } = loginOptions((n) => {
      if (n === 1) fake.failNext({ status: 429, method: "POST", headers: { "Retry-After": "700" } });
      if (n > 3) throw new Error("polled past the code's life");
    });
    // 700 s is past the code's 600 s: it expires here instead of polling early.
    const error = await rejectsWith(core.gateway.signIn.login(options), Err.GatewayDeviceLoginError);
    assert.strictEqual(error.reason, "expired");
    assert.strictEqual(waits.length, 1, "no wait that outlives the code");
    assert.strictEqual(fake.deviceLogins[0].polls, 0, "the 429 was the only poll");
  });
  await withCore(async (fake, core) => {
    const { options, waits } = loginOptions((n) => {
      if (n === 1) fake.failNext({ status: 200, method: "POST", body: { status: "slow-down", interval: 90 } });
      if (n === 2) fake.approveDeviceLogin();
    });
    await core.gateway.signIn.login(options);
    assert.ok(waits[1] >= 90_000, `slow-down is honoured above a minute: ${waits[1]}`);
  });
});

test("review 8: a wall-clock step does not end the code's life", async () => {
  const realNow = Date.now;
  try {
    await withCore(async (fake, core) => {
      const { options } = loginOptions((n) => {
        if (n === 1) Date.now = () => realNow() + 2 * 60 * 60 * 1_000;
        if (n === 2) fake.approveDeviceLogin();
      });
      const result = await core.gateway.signIn.login(options);
      assert.strictEqual(typeof result.tokenId, "string");
    });
  } finally {
    Date.now = realNow;
  }
});

test("review 9: a token in any poll answer is stored or handed back, never dropped", async () => {
  await withCore(async (fake, core, env) => {
    let { options } = loginOptions(() => fake.approveDeviceLogin({ edit: (a) => delete a.status }));
    const result = await core.gateway.signIn.login(options);
    assert.strictEqual(env.stored().signIn.tokenId, result.tokenId, "an approval without a status is stored");

    ({ options } = loginOptions(() => fake.approveDeviceLogin({ edit: (a) => (a.status = "pending") })));
    let error = await rejectsWith(core.gateway.signIn.login(options), Err.GatewayOffContractTokenError);
    assert.ok(error.secret.startsWith("b6p_g_"));

    ({ options } = loginOptions(() =>
      fake.failNext({ status: 500, method: "POST", body: { token: `b6p_g_${"f".repeat(48)}` } })
    ));
    secrets.add(`b6p_g_${"f".repeat(48)}`);
    error = await rejectsWith(core.gateway.signIn.login(options), Err.GatewayOffContractTokenError);
    assert.strictEqual(error.secret, `b6p_g_${"f".repeat(48)}`);
  });
});

// ── Run ─────────────────────────────────────────────────────────────────

// ── 1.9.1: sign-in to another gateway, the verification page, metadata, recovery files, signals ──────────

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { SharedFilePersistence } = require("../dist/index.js");
const { writeRecoveryFile, deferSignals } = require("../dist/gateway/GatewaySecretRecovery.js");

test("1.9.1 target: login({ gateway }) signs in there; config and token change only together, after the store", async () => {
  const other = await FakeGateway.start();
  try {
    await withCore(
      async (fake, core, env) => {
        fake.grantToken(PASTED, ["kb:read"], { alias: "ci", expiresAt: null });
        const seen = [];
        const { options } = loginOptions(async (n) => {
          // While the sign-in waits: the configured gateway and the stored token are as they were.
          seen.push([await core.getConfig("gatewayUrl"), env.stored().token]);
          if (n === 2) {
            other.approveDeviceLogin();
          }
        });
        const result = await core.gateway.signIn.login({ ...options, gateway: other.url });
        assert.deepStrictEqual(seen[0], [fake.url, PASTED]);
        assert.deepStrictEqual(result.gatewayChanged, { from: fake.url, to: other.url });
        assert.strictEqual(result.gateway, other.url);
        assert.strictEqual(await core.getConfig("gatewayUrl"), other.url, "committed after the store");
        assert.strictEqual(env.stored().signIn.gateway, other.url);
        assert.strictEqual(deviceRequests(fake).length, 0, "nothing went to the configured gateway");
        assert.ok(
          other.requests.every((r) => r.authorization === undefined),
          "the target got no token while it was not the configured gateway"
        );
        assert.strictEqual(result.replaced.method, "pasted");
      },
      { scheme: "bearer", token: PASTED }
    );
  } finally {
    for (const secret of other.issuedSecrets) secrets.add(secret);
    for (const login of other.deviceLogins) {
      secrets.add(login.deviceCode);
      secrets.add(login.userCode);
    }
    await other.stop();
  }
});

test("1.9.1 target: a denied sign-in to another gateway leaves the configuration and the token untouched", async () => {
  const other = await FakeGateway.start();
  try {
    await withCore(
      async (fake, core, env) => {
        const { options } = loginOptions(() => other.denyDeviceLogin());
        await rejectsWith(core.gateway.signIn.login({ ...options, gateway: other.url }), Err.GatewayDeviceLoginError);
        assert.strictEqual(await core.getConfig("gatewayUrl"), fake.url);
        assert.strictEqual(env.stored().token, PASTED);
      },
      { scheme: "bearer", token: PASTED }
    );
  } finally {
    for (const login of other.deviceLogins) {
      secrets.add(login.deviceCode);
      secrets.add(login.userCode);
    }
    await other.stop();
  }
});

test("1.9.1 guard: a sign-in's token is never sent to a gateway other than the one that made it", async () => {
  await withCore(
    async (fake, core) => {
      fake.grantToken(GLOBAL, ALL_SCOPES, { alias: "b6p on old-box 2026-09-01 10:00" });
      const error = await rejectsWith(core.gateway.kb.list(), Err.GatewayConfigError);
      assert.match(error.message, /made by a sign-in on another gateway/);
      await rejectsWith(core.gateway.mcpHeaders(), Err.GatewayConfigError);
      await rejectsWith(core.gateway.client.authHeadersFor(`${fake.url}/x`), Err.GatewayConfigError);
      assert.strictEqual(fake.requests.length, 0, "nothing was sent");
    },
    { scheme: "bearer", token: GLOBAL, signIn: loginRecord("https://gateway.other.test", "tok_1", 60) }
  );
});

test("1.9.1 page: verificationUri must be exactly <gateway>/device; anything else is refused and never shown", async () => {
  await withCore(async (fake, core) => {
    const bad = [
      "https://unrelated.example.test/device",
      `${fake.url}/device?code=ABCD-EFGH`,
      `${fake.url}/device#ABCD-EFGH`,
      `${fake.url}/device/ABCD-EFGH`,
      `${fake.url}/`,
      `${fake.url.replace("127.0.0.1", "localhost")}/device`,
      fake.url.replace("http://", "http://user:pw@") + "/device",
    ];
    for (const verificationUri of bad) {
      fake.failNext({
        status: 201,
        body: { deviceCode: "d".repeat(43), userCode: "WDJB-MJHT", verificationUri, expiresIn: 600, interval: 5 },
      });
      const { options, codes } = loginOptions();
      const error = await rejectsWith(core.gateway.signIn.login(options), Err.GatewayUnexpectedResponseError);
      assert.strictEqual(codes.length, 0, `not shown: ${verificationUri}`);
      assert.ok(!error.message.includes("unrelated") && !error.message.includes("ABCD"), error.message);
    }
    // The contract's own page is taken.
    const { options, codes } = loginOptions(() => fake.approveDeviceLogin());
    await core.gateway.signIn.login(options);
    assert.strictEqual(codes[0].verificationUri, `${fake.url}/device`);
  });
});

test("1.9.1 metadata: a token-shaped or unknown tokenId, scope, alias or account is off-contract; the secret is kept", async () => {
  const edits = [
    (a) => {
      a.tokenId = a.token;
    },
    (a) => {
      a.tokenId = `id-${a.token}`;
    },
    (a) => {
      a.tokenId = `b6p_t_${"a".repeat(48)}`;
    },
    (a) => {
      a.scopes = [a.token];
    },
    (a) => {
      a.scopes = ["mcp", "kb:everything"];
    },
    (a) => {
      a.alias = `b6p on ${a.token} 2026-12-05 14:03`;
    },
    (a) => {
      a.account = { name: "Ada", login: a.token };
    },
  ];
  for (const edit of edits) {
    await withCore(async (fake, core, env) => {
      let minted;
      const { options } = loginOptions(() => {
        minted = fake.approveDeviceLogin({ edit });
      });
      const error = await rejectsWith(core.gateway.signIn.login(options), Err.GatewayOffContractTokenError);
      assert.strictEqual(error.secret, minted.secret, "the minted secret is never dropped");
      assert.strictEqual(error.stored, false);
      assert.strictEqual(env.stored(), undefined, "nothing was stored");
    });
  }
});

/** A B6PCore over b6p's own file store in a throwaway folder (so recovery files are written there). */
async function withFileCore(fn) {
  const fake = await FakeGateway.start();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "b6p-core-recovery-"));
  const persistence = new SharedFilePersistence(dir);
  const env = makeProviders();
  const core = new B6PCore({ ...env.providers, persistence });
  try {
    await core.setConfig("gatewayUrl", fake.url);
    await fn(fake, core, dir, persistence);
  } finally {
    for (const secret of fake.issuedSecrets) secrets.add(secret);
    for (const login of fake.deviceLogins) {
      secrets.add(login.deviceCode);
      secrets.add(login.userCode);
    }
    core.dispose();
    await fake.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function assertRecoveryFile(file, dir, secret) {
  assert.ok(typeof file === "string" && path.dirname(file) === dir, `in b6p's folder: ${file}`);
  assert.match(path.basename(file), /^recovered-token-\d{4}-\d{2}-\d{2}T[\d-]+Z(-\d+)?$/);
  assert.strictEqual(fs.readFileSync(file, "utf8"), `${secret}\n`);
  if (process.platform !== "win32") {
    assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
  }
}

test("1.9.1 recovery: an off-contract approval's secret is kept in a 0600 file; the error names the file, not the secret", async () => {
  await withFileCore(async (fake, core, dir) => {
    let minted;
    const { options } = loginOptions(() => {
      minted = fake.approveDeviceLogin({ edit: (a) => (a.scopes = ["nope"]) });
    });
    const error = await rejectsWith(core.gateway.signIn.login(options), Err.GatewayOffContractTokenError);
    assertRecoveryFile(error.recoveryFile, dir, minted.secret);
    assert.ok(!error.message.includes(minted.secret));
  });
});

test("1.9.1 recovery: a renewal whose replacement cannot be stored keeps it in a file", async () => {
  await withFileCore(async (fake, core, dir, persistence) => {
    fake.grantToken(GLOBAL, ALL_SCOPES, { id: "tok_login", alias: "b6p on old-box 2026-09-01 10:00", refreshable: true });
    await persistence.setSecret(
      "bearerAuth",
      JSON.stringify({ scheme: "bearer", token: GLOBAL, signIn: loginRecord(fake.url, "tok_login", 10) })
    );
    const setSecret = persistence.setSecret.bind(persistence);
    persistence.setSecret = async () => {
      throw new Error("secret storage is unavailable");
    };
    try {
      const result = await core.gateway.signIn.renewIfDue();
      assert.strictEqual(result.reason, "failed");
      assert.ok(result.error instanceof Err.GatewayTokenStoreError);
      record(result.error);
      assertRecoveryFile(result.error.recoveryFile, dir, result.error.replacement.token);
    } finally {
      persistence.setSecret = setSecret;
    }
  });
});

test("1.9.1 recovery: files are created exclusively, never over another", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "b6p-core-recovery-"));
  try {
    const at = new Date("2026-12-05T14:03:00.000Z");
    const first = writeRecoveryFile(dir, GLOBAL, at);
    const second = writeRecoveryFile(dir, TENANT, at);
    assert.notStrictEqual(first, second);
    assert.strictEqual(fs.readFileSync(first, "utf8"), `${GLOBAL}\n`);
    assert.strictEqual(fs.readFileSync(second, "utf8"), `${TENANT}\n`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("1.9.1 signals: a SIGINT during a rotation's store is held until the store commits, then acted on", async () => {
  if (process.platform === "win32") {
    return; // Signals are not delivered to a process this way on Windows.
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "b6p-core-signal-"));
  try {
    const marker = path.join(dir, "committed");
    const script = `
      const fs = require("node:fs");
      const { deferSignals } = require(${JSON.stringify(path.resolve(__dirname, "../dist/gateway/GatewaySecretRecovery.js"))});
      deferSignals(async () => {
        process.kill(process.pid, "SIGINT");
        await new Promise((r) => setTimeout(r, 300));
        fs.writeFileSync(${JSON.stringify(marker)}, "yes");
      }).then(() => setTimeout(() => fs.writeFileSync(${JSON.stringify(marker)} + ".after", "no"), 2000));
    `;
    const child = spawnSync(process.execPath, ["-e", script], { encoding: "utf8", timeout: 10_000 });
    assert.ok(fs.existsSync(marker), "the critical section finished");
    assert.strictEqual(child.signal, "SIGINT", "then the signal ended the process as it would have");
    assert.ok(!fs.existsSync(`${marker}.after`), "and nothing ran on after it");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.strictEqual(typeof deferSignals, "function");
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

  // Last: across every log line and every error rendering above, no token, device code or user code appeared.
  const leaks = [...thrownRenderings, ...logLines].filter((line) => [...secrets].some((s) => line.includes(s)));
  if (thrownRenderings.length < 10 || secrets.size < 20 || leaks.length > 0) {
    failures++;
    console.error(
      `  ✗ no token, device code or user code appears in a log line or an error (${secrets.size} secrets, ${thrownRenderings.length} renderings)\n    ${leaks.join("\n    ")}`
    );
  } else {
    console.log(
      `  ✓ no token, device code or user code appears in a log line or an error (${secrets.size} secrets, ${thrownRenderings.length} error renderings, ${logLines.length} log lines)`
    );
  }

  if (failures > 0) {
    console.error(`\nGatewaySignIn: ${failures} failing`);
    process.exit(1);
  }
  console.log(`\nGatewaySignIn: all ${pending.length + 1} passing`);
})();
