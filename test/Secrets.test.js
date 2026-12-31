// Behavioral spec for the tenant secrets subsystem (`core.secrets`, ClickUp 1k5g91bw19a) against the
// `FakeSecretsTenant` double of the tenant's `/api/v1/secrets` contract.
//
// What it pins: the stored token goes out as `Authorization: Bearer` on every secrets request (never a session
// cookie, never through SessionManager), only to the tenant origin named (https, or http on loopback), and a redirect
// is never followed; a missing or malformed token fails before anything is sent; every contract code maps to its typed
// `Err.Secrets*` error with structured data; a bare name means the `default` project; requests run one at a time; and
// no secret value or token ever reaches a log line or an error message.
//
// Dependency-free node script (run via `npm test`). Exercises the COMPILED output in dist/. The fakes listen on
// 127.0.0.1 with ephemeral ports and touch no file paths, so it runs the same on Windows and POSIX.

const assert = require("node:assert");
const {
  B6PCore,
  DEFAULT_SECRET_PROJECT,
  Err,
  FakeGateway,
  FakeSecretsTenant,
  Gateway,
  MockFileSystem,
  PersistedSecretsTokenStore,
  SecretsService,
  parseSecretRef,
  parseTenantOrigin,
} = require("../dist/index.js");

const TOKEN = "b6p_t_spec0123456789abcdef0123456789abcdef01234567";
const OTHER_TOKEN = "b6p_t_other0123456789abcdef0123456789abcdef0123456";
// Values a spec stores; none may ever appear in a log line or an error message.
const VALUE = "sk_live_VALUE_must_never_leak_1234";
const VALUE_2 = "second-VALUE-never-leaks-5678";
const READ_WRITE = [Gateway.Scopes.SECRETS_READ, Gateway.Scopes.SECRETS_WRITE];

let failures = 0;
const pending = [];
function test(name, fn) {
  pending.push([name, fn]);
}

/** Every line any logger in this file was asked to write. */
const logLines = [];
/** Every message of every error caught in this file. */
const thrownMessages = [];

function makeLogger() {
  const log = (...args) => logLines.push(args.map(String).join(" "));
  return { info: log, warn: log, error: log, debug: log };
}

function makeService(opts = {}) {
  const token = "token" in opts ? opts.token : TOKEN;
  const fetches = [];
  const baseFetch = opts.fetchFn ?? globalThis.fetch.bind(globalThis);
  const ctx = {
    fs: new MockFileSystem(),
    // The secrets subsystem must never use the session: any call is a failure.
    sessionManager: new Proxy(
      {},
      {
        get: () => () => {
          throw new Error("SessionManager was used by core.secrets");
        },
      }
    ),
    logger: makeLogger(),
    prompt: null,
    progress: null,
    isDebugMode: () => false,
    secretsTokenStore: {
      token: async () => token,
      store: async () => {
        throw new Error("not in this spec");
      },
      status: async () => ({ present: token !== undefined, prefix: null, storedAt: null }),
      forget: async () => token !== undefined,
    },
    fetchFn: (u, init) => {
      fetches.push({ url: String(u), init });
      return baseFetch(u, init);
    },
  };
  return { service: new SecretsService(ctx, { timeoutMs: opts.timeoutMs }), fetches };
}

/** Await `promise`, require it to reject with `type`, record its message, and return the error. */
async function rejectsWith(promise, type) {
  try {
    await promise;
  } catch (error) {
    thrownMessages.push(error.message);
    assert.ok(error instanceof type, `expected ${type.name}, got ${error && error.name}: ${error && error.message}`);
    assert.ok(error instanceof Err.SecretsError, "every secrets error extends Err.SecretsError");
    return error;
  }
  assert.fail(`expected ${type.name}, but it resolved`);
}

async function withTenant(fn, scopes = READ_WRITE, tokenOptions = {}) {
  const fake = await FakeSecretsTenant.start();
  fake.grantToken(TOKEN, scopes, tokenOptions);
  fake.addProject(DEFAULT_SECRET_PROJECT, [{ principalType: "user", principalId: "user", access: "admin" }]);
  for (const access of ["read", "write"]) {
    fake.projects.get(DEFAULT_SECRET_PROJECT).grants.push({ principalType: "user", principalId: "user", access });
  }
  try {
    await fn(fake);
  } finally {
    await fake.stop();
  }
}

// ── Transport ───────────────────────────────────────────────────────────

test("every secrets request carries the stored token as the bearer, and no cookie", async () => {
  await withTenant(async (fake) => {
    fake.putSecret("default", "API_KEY", VALUE);
    const { service } = makeService();
    await service.listProjects(fake.url);
    await service.list(fake.url, "default");
    assert.strictEqual(await service.getValue(fake.url, { project: "default", name: "API_KEY" }), VALUE);
    await service.set(fake.url, { project: "default", name: "OTHER" }, { value: VALUE_2 });
    await service.remove(fake.url, { project: "default", name: "OTHER" });
    assert.strictEqual(fake.requests.length, 5);
    for (const request of fake.requests) {
      assert.strictEqual(request.authorization, `Bearer ${TOKEN}`, `${request.method} ${request.path}`);
      assert.strictEqual(request.cookie, undefined);
    }
  });
});

test("a URL with a path is reduced to its origin; the request stays on it", async () => {
  await withTenant(async (fake) => {
    const { service, fetches } = makeService();
    await service.listProjects(`${fake.url}/shared/some/page.jsp`);
    assert.strictEqual(fetches[0].url, `${fake.url}/api/v1/secrets/projects`);
    assert.strictEqual(fetches[0].init.redirect, "manual");
  });
});

test("the token is never sent over plain http off loopback, to a URL with credentials, or to a non-URL", async () => {
  const { service, fetches } = makeService();
  await rejectsWith(service.listProjects("http://tenant.example.net"), Err.SecretsConfigError);
  await rejectsWith(service.listProjects("https://user:pw@tenant.example.net"), Err.SecretsConfigError);
  await rejectsWith(service.listProjects(`not a url ${TOKEN}`), Err.SecretsConfigError);
  await rejectsWith(service.listProjects("ftp://tenant.example.net"), Err.SecretsConfigError);
  assert.strictEqual(fetches.length, 0);
  assert.strictEqual(parseTenantOrigin("https://t.example.net/a/b?c=d"), "https://t.example.net");
  assert.strictEqual(parseTenantOrigin("http://localhost:8080/x"), "http://localhost:8080");
});

test("a redirect is refused and not followed: the place it names never sees the token", async () => {
  const elsewhere = await FakeSecretsTenant.start();
  try {
    await withTenant(async (fake) => {
      fake.redirectTo = `${elsewhere.url}/api/v1/secrets/projects`;
      const { service, fetches } = makeService();
      const error = await rejectsWith(service.listProjects(fake.url), Err.SecretsUnexpectedResponseError);
      assert.strictEqual(error.reason, "redirect-refused");
      assert.strictEqual(error.status, 302);
      assert.strictEqual(fetches.length, 1);
      assert.strictEqual(elsewhere.requests.length, 0);
      assert.ok(!error.message.includes(elsewhere.url), "the Location is not quoted");
    });
  } finally {
    await elsewhere.stop();
  }
});

test("no secrets token: secrets-token-missing, nothing sent", async () => {
  await withTenant(async (fake) => {
    const missing = makeService({ token: undefined });
    const a = await rejectsWith(missing.service.listProjects(fake.url), Err.SecretsAuthError);
    assert.strictEqual(a.reason, "secrets-token-missing");
    assert.strictEqual(fake.requests.length, 0);
  });
});

test("an unknown token is token-invalid (401)", async () => {
  await withTenant(async (fake) => {
    const { service } = makeService({ token: OTHER_TOKEN });
    const error = await rejectsWith(service.listProjects(fake.url), Err.SecretsAuthError);
    assert.strictEqual(error.reason, "token-invalid");
    assert.strictEqual(error.status, 401);
  });
});

test("requests run one at a time, even when called together", async () => {
  await withTenant(async (fake) => {
    fake.putSecret("default", "A", VALUE);
    fake.putSecret("default", "B", VALUE_2);
    const { service } = makeService();
    const results = await Promise.all([
      service.getValue(fake.url, { project: "default", name: "A" }),
      service.getValue(fake.url, { project: "default", name: "B" }),
      service.listProjects(fake.url),
      service.list(fake.url),
    ]);
    assert.strictEqual(results[0], VALUE);
    assert.strictEqual(results[1], VALUE_2);
    assert.strictEqual(fake.maxInFlight, 1);
  });
});

test("an unreachable tenant is SecretsUnavailableError", async () => {
  const fake = await FakeSecretsTenant.start();
  const url = fake.url;
  await fake.stop();
  const { service } = makeService();
  const error = await rejectsWith(service.listProjects(url), Err.SecretsUnavailableError);
  assert.strictEqual(error.status, null);
});

// ── Error mapping ───────────────────────────────────────────────────────

test("a token without secrets:read is SCOPE_MISSING naming secrets:read, even with mcp", async () => {
  await withTenant(
    async (fake) => {
      const { service } = makeService();
      const error = await rejectsWith(service.listProjects(fake.url), Err.SecretsScopeMissingError);
      assert.strictEqual(error.code, "SCOPE_MISSING");
      assert.strictEqual(error.scope, "secrets:read");
      assert.strictEqual(error.status, 403);
    },
    [Gateway.Scopes.MCP, Gateway.Scopes.SECRETS_WRITE]
  );
});

test("a write without secrets:write is SCOPE_MISSING naming secrets:write", async () => {
  await withTenant(
    async (fake) => {
      const { service } = makeService();
      const error = await rejectsWith(
        service.set(fake.url, { project: "default", name: "K" }, { value: VALUE }),
        Err.SecretsScopeMissingError
      );
      assert.strictEqual(error.scope, "secrets:write");
      assert.strictEqual(error.project, "default");
      assert.strictEqual(error.secretName, "K");
    },
    [Gateway.Scopes.MCP, Gateway.Scopes.SECRETS_READ]
  );
});

test("a tenant without secrets switched on is NOT_ENABLED", async () => {
  await withTenant(async (fake) => {
    fake.enabled = false;
    const { service } = makeService();
    const error = await rejectsWith(service.list(fake.url), Err.SecretsNotEnabledError);
    assert.strictEqual(error.code, "NOT_ENABLED");
    assert.strictEqual(error.status, 404);
  });
});

test("a copied-but-unset secret is NOT_SET, with the project and name", async () => {
  await withTenant(async (fake) => {
    fake.putSecret("default", "COPIED", null);
    const { service } = makeService();
    const meta = await service.list(fake.url);
    assert.deepStrictEqual(
      meta.map((m) => [m.name, m.set]),
      [["COPIED", false]]
    );
    const error = await rejectsWith(
      service.getValue(fake.url, { project: "default", name: "COPIED" }),
      Err.SecretsNotSetError
    );
    assert.strictEqual(error.code, "NOT_SET");
    assert.strictEqual(error.project, "default");
    assert.strictEqual(error.secretName, "COPIED");
  });
});

test("NOT_FOUND, FORBIDDEN, CONFLICT, TOO_LARGE, INVALID and KEY_MISSING map to their errors", async () => {
  await withTenant(async (fake) => {
    const { service } = makeService();
    await rejectsWith(service.list(fake.url, "nope"), Err.SecretsNotFoundError);
    fake.addProject("readonly", [{ principalType: "user", principalId: "user", access: "read" }]);
    const forbidden = await rejectsWith(
      service.set(fake.url, { project: "readonly", name: "K" }, { value: VALUE }),
      Err.SecretsForbiddenError
    );
    assert.strictEqual(forbidden.code, "FORBIDDEN");
    fake.putSecret("default", "K", VALUE);
    const conflict = await rejectsWith(service.removeProject(fake.url, "default"), Err.SecretsConflictError);
    assert.strictEqual(conflict.status, 409);
    const big = "x".repeat(64 * 1024 + 1);
    const tooLarge = await rejectsWith(
      service.set(fake.url, { project: "default", name: "BIG" }, { value: big }),
      Err.SecretsTooLargeError
    );
    assert.ok(!tooLarge.message.includes("xxxx"), "the value is not quoted");
    await rejectsWith(service.set(fake.url, { project: "default", name: "NEW" }, {}), Err.SecretsInvalidError);
    fake.failures.push({
      status: 500,
      body: JSON.stringify({ error: "The tenant key is missing.", status: 500, code: "KEY_MISSING" }),
    });
    const key = await rejectsWith(
      service.getValue(fake.url, { project: "default", name: "K" }),
      Err.SecretsKeyMissingError
    );
    assert.strictEqual(key.code, "KEY_MISSING");
  });
});

test("answers without a contract code: 404 is unknown-refusal, 5xx unavailable, HTML off-contract", async () => {
  await withTenant(async (fake) => {
    const { service } = makeService();
    fake.failures.push({ status: 404, body: "<html>Not Found</html>" });
    const old = await rejectsWith(service.listProjects(fake.url), Err.SecretsUnexpectedResponseError);
    assert.strictEqual(old.reason, "unknown-refusal");
    assert.strictEqual(old.code, null);
    fake.failures.push({ status: 503, body: "" });
    await rejectsWith(service.listProjects(fake.url), Err.SecretsUnavailableError);
    fake.failures.push({ status: 200, body: "<html>login</html>", headers: { "Content-Type": "text/html" } });
    const html = await rejectsWith(service.listProjects(fake.url), Err.SecretsUnexpectedResponseError);
    assert.strictEqual(html.reason, "off-contract");
    fake.failures.push({ status: 200, body: JSON.stringify({ notValue: VALUE }) });
    const shape = await rejectsWith(
      service.getValue(fake.url, { project: "default", name: "X" }),
      Err.SecretsUnexpectedResponseError
    );
    assert.strictEqual(shape.reason, "off-contract");
  });
});

test("a server message is quoted redacted: an echoed token or token shape never reaches the error", async () => {
  await withTenant(async (fake) => {
    const { service } = makeService();
    fake.failures.push({
      status: 400,
      body: JSON.stringify({ error: `bad ${TOKEN} and b6p_g_abcdef`, status: 400, code: "INVALID" }),
    });
    const error = await rejectsWith(service.listProjects(fake.url), Err.SecretsInvalidError);
    assert.ok(!error.message.includes(TOKEN));
    assert.ok(!error.message.includes("b6p_g_abcdef"));
  });
});

test("the value just sent is scrubbed from the server's error text (whole, and line by line)", async () => {
  await withTenant(async (fake) => {
    const { service } = makeService();
    const multi = `${VALUE}\nline-two-of-VALUE`;
    fake.failures.push({
      status: 400,
      body: JSON.stringify({ error: `Unrecognized token '${VALUE}' near 'line-two-of-VALUE'`, status: 400, code: "INVALID" }),
    });
    const error = await rejectsWith(
      service.set(fake.url, { project: "default", name: "K" }, { value: multi }),
      Err.SecretsInvalidError
    );
    assert.ok(!error.message.includes(VALUE), error.message);
    assert.ok(!error.message.includes("line-two-of-VALUE"), error.message);
    assert.ok(error.message.includes("[value]"));
    fake.failures.push({ status: 500, body: JSON.stringify({ error: `value ${VALUE_2} rejected`, status: 500 }) });
    const server = await rejectsWith(
      service.set(fake.url, { project: "default", name: "K" }, { value: new TextEncoder().encode(VALUE_2) }),
      Err.SecretsUnavailableError
    );
    assert.ok(!server.message.includes(VALUE_2));
  });
});

test("principal ids '.', '..', or holding '/' or '\\' are refused unsent; others are encoded as one path segment", async () => {
  await withTenant(async (fake) => {
    const { service } = makeService();
    for (const id of [".", "..", "a/b", "../x", "a\\b"]) {
      await rejectsWith(service.removeGrant(fake.url, "default", "user", id), Err.SecretsArgumentError);
      await rejectsWith(
        service.setGrant(fake.url, "default", { principalType: "user", principalId: id, access: "read" }),
        Err.SecretsArgumentError
      );
    }
    assert.strictEqual(fake.requests.length, 0);
    await service.setGrant(fake.url, "default", { principalType: "group", principalId: "a.b ?#%", access: "read" });
    await service.removeGrant(fake.url, "default", "group", "a.b ?#%");
    assert.strictEqual(fake.requests.at(-1).path, "/api/v1/secrets/projects/default/grants/group/a.b%20%3F%23%25");
  });
});

test("write alone sets values but changing valueReadable or allowedHosts is FORBIDDEN; admin may", async () => {
  await withTenant(async (fake) => {
    fake.addProject("writeonly", [{ principalType: "user", principalId: "user", access: "write" }]);
    const { service } = makeService();
    const address = { project: "writeonly", name: "K" };
    await service.set(fake.url, address, { value: VALUE });
    // Restating the current settings is no change.
    await service.set(fake.url, address, { value: VALUE_2, valueReadable: false, allowedHosts: [] });
    const readable = await rejectsWith(
      service.set(fake.url, address, { valueReadable: true }),
      Err.SecretsForbiddenError
    );
    assert.strictEqual(readable.code, "FORBIDDEN");
    assert.strictEqual(readable.status, 403);
    assert.strictEqual(readable.project, "writeonly");
    assert.strictEqual(readable.secretName, "K");
    await rejectsWith(service.set(fake.url, address, { allowedHosts: ["evil.example"] }), Err.SecretsForbiddenError);
    await rejectsWith(
      service.set(fake.url, { project: "writeonly", name: "NEW" }, { value: VALUE, valueReadable: true }),
      Err.SecretsForbiddenError
    );
    const stored = fake.projects.get("writeonly").secrets.get("K");
    assert.strictEqual(stored.valueReadable, false);
    assert.deepStrictEqual(stored.allowedHosts, []);
    fake.projects.get("writeonly").grants.push({ principalType: "user", principalId: "user", access: "admin" });
    const meta = await service.set(fake.url, address, { valueReadable: true, allowedHosts: ["api.stripe.com"] });
    assert.strictEqual(meta.valueReadable, true);
  });
});

// ── Names and references ────────────────────────────────────────────────

test("a bare name means the default project; PROJECT/NAME names another", async () => {
  assert.deepStrictEqual(parseSecretRef("API_KEY"), { project: "default", name: "API_KEY" });
  assert.deepStrictEqual(parseSecretRef("payments/STRIPE.key-1"), { project: "payments", name: "STRIPE.key-1" });
  for (const bad of ["", "a/b/c", ".hidden", "p/.x", "has space", "/x", "x/", "a".repeat(129)]) {
    assert.throws(() => parseSecretRef(bad), Err.SecretsArgumentError);
  }
});

test("resolve reads each reference once, in order, bare names from default", async () => {
  await withTenant(async (fake) => {
    fake.putSecret("default", "A", VALUE);
    fake.addProject("payments", [{ principalType: "user", principalId: "user", access: "read" }]);
    fake.putSecret("payments", "B", VALUE_2);
    const { service } = makeService();
    const resolved = await service.resolve(fake.url, ["A", "payments/B", "default/A"]);
    assert.deepStrictEqual(resolved, [
      { ref: "A", project: "default", name: "A", value: VALUE },
      { ref: "payments/B", project: "payments", name: "B", value: VALUE_2 },
    ]);
    assert.deepStrictEqual(
      fake.requests.map((r) => r.path),
      ["/api/v1/secrets/projects/default/secrets/A/value", "/api/v1/secrets/projects/payments/secrets/B/value"]
    );
  });
});

test("resolve checks every reference before reading any, and never quotes a malformed one", async () => {
  await withTenant(async (fake) => {
    const { service } = makeService();
    const error = await rejectsWith(service.resolve(fake.url, ["A", `${VALUE} pasted`]), Err.SecretsArgumentError);
    assert.ok(error.message.includes("2 of 2"));
    assert.ok(!error.message.includes(VALUE));
    assert.strictEqual(fake.requests.length, 0);
  });
});

test("names lists a project's secret names; an invalid project name is refused unsent", async () => {
  await withTenant(async (fake) => {
    fake.putSecret("default", "A", VALUE);
    fake.putSecret("default", "B", null);
    const { service } = makeService();
    assert.deepStrictEqual(await service.names(fake.url), ["A", "B"]);
    await rejectsWith(service.names(fake.url, "../etc"), Err.SecretsArgumentError);
    assert.strictEqual(fake.requests.length, 1);
  });
});

test("a token-shaped name is redacted in the error's fields and message", async () => {
  await withTenant(async (fake) => {
    const { service } = makeService();
    const pasted = "b6p_t_0123456789abcdef";
    const error = await rejectsWith(service.list(fake.url, pasted), Err.SecretsNotFoundError);
    assert.ok(!error.message.includes(pasted));
    assert.ok(!error.project.includes(pasted));
  });
});

// ── Projects, secrets and grants ────────────────────────────────────────

test("project create, list and remove", async () => {
  await withTenant(
    async (fake) => {
      const { service } = makeService();
      const created = await service.createProject(fake.url, { name: "payments", description: "Stripe" });
      assert.deepStrictEqual(created, { name: "payments", description: "Stripe", access: ["admin"] });
      const projects = await service.listProjects(fake.url);
      assert.deepStrictEqual(
        projects.map((p) => p.name),
        ["default", "payments"]
      );
      await service.removeProject(fake.url, "payments");
      assert.ok(!fake.projects.has("payments"));
      await rejectsWith(service.createProject(fake.url, { name: "default" }), Err.SecretsConflictError);
    },
    READ_WRITE,
    { orgAdmin: true }
  );
});

test("an access level the client does not know is dropped, never read as more", async () => {
  await withTenant(async (fake) => {
    const { service } = makeService();
    fake.failures.push({ status: 200, body: JSON.stringify([{ name: "p", description: null, access: ["owner", "read"] }]) });
    const projects = await service.listProjects(fake.url);
    assert.deepStrictEqual(projects, [{ name: "p", description: null, access: ["read"] }]);
  });
});

test("set sends the value, valueReadable and allowedHosts; bytes are UTF-8; metadata never holds the value", async () => {
  await withTenant(async (fake) => {
    const { service } = makeService();
    const meta = await service.set(
      fake.url,
      { project: "default", name: "K" },
      { value: new TextEncoder().encode(VALUE), valueReadable: true, allowedHosts: ["api.stripe.com"] }
    );
    assert.strictEqual(meta.set, true);
    assert.strictEqual(meta.valueReadable, true);
    assert.deepStrictEqual(meta.allowedHosts, ["api.stripe.com"]);
    assert.ok(!JSON.stringify(meta).includes(VALUE));
    assert.strictEqual(fake.projects.get("default").secrets.get("K").value, VALUE);
    // A change without a value keeps it.
    await service.set(fake.url, { project: "default", name: "K" }, { valueReadable: false });
    assert.strictEqual(fake.projects.get("default").secrets.get("K").value, VALUE);
    const bad = await rejectsWith(
      service.set(fake.url, { project: "default", name: "K" }, { value: new Uint8Array([0xff, 0xfe]) }),
      Err.SecretsArgumentError
    );
    assert.strictEqual(bad.secretName, "K");
  });
});

test("grants: list, set and remove; the principal id is path-encoded", async () => {
  await withTenant(async (fake) => {
    const { service } = makeService();
    await service.setGrant(fake.url, "default", { principalType: "script", principalId: "120190___4:x", access: "read" });
    const grants = await service.listGrants(fake.url, "default");
    assert.ok(grants.some((g) => g.principalType === "script" && g.principalId === "120190___4:x"));
    await service.removeGrant(fake.url, "default", "script", "120190___4:x");
    assert.strictEqual(fake.requests.at(-1).path, "/api/v1/secrets/projects/default/grants/script/120190___4%3Ax");
    assert.ok(!(await service.listGrants(fake.url, "default")).some((g) => g.principalType === "script"));
    await rejectsWith(
      service.setGrant(fake.url, "default", { principalType: "robot", principalId: "x", access: "read" }),
      Err.SecretsArgumentError
    );
  });
});

// ── Wiring through B6PCore ──────────────────────────────────────────────

let promptCalls = 0;

// The everyday platform token, stored under bearerAuth; never sent to /api/v1/secrets.
const MAIN_TOKEN = "b6p_g_main0123456789abcdef0123456789abcdef01234567";

function makeProviders(mainToken, secretsToken) {
  const pub = {};
  const secrets = {};
  if (mainToken !== undefined) secrets.bearerAuth = JSON.stringify({ scheme: "bearer", token: mainToken });
  if (secretsToken !== undefined) secrets.secretsToken = JSON.stringify({ token: secretsToken, storedAt: null });
  const persistence = {
    get: async (k) => pub[k],
    set: async (k, v) => {
      pub[k] = v;
    },
    delete: async (k) => {
      delete pub[k];
    },
    getSecret: async (k) => secrets[k],
    setSecret: async (k, v) => {
      secrets[k] = v;
    },
    deleteSecret: async (k) => {
      delete secrets[k];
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
    providers: {
      fs: new MockFileSystem(),
      persistence,
      prompt,
      logger: makeLogger(),
      progress: { withProgress: async (tasks) => Promise.all(tasks.map((t) => t.execute())) },
    },
    secrets,
  };
}

test("core.secrets sends only the secrets token, never the platform token, without prompting or a session", async () => {
  await withTenant(async (fake) => {
    promptCalls = 0;
    fake.grantToken(MAIN_TOKEN, [Gateway.Scopes.MCP, ...READ_WRITE]);
    fake.putSecret("default", "K", VALUE);
    const core = new B6PCore(makeProviders(MAIN_TOKEN, TOKEN).providers);
    try {
      assert.strictEqual(await core.secrets.getValue(fake.url, parseSecretRef("K")), VALUE);
      await core.secrets.list(fake.url);
      for (const request of fake.requests) {
        assert.strictEqual(request.authorization, `Bearer ${TOKEN}`);
        assert.strictEqual(request.cookie, undefined);
      }
      assert.strictEqual(promptCalls, 0);
    } finally {
      core.dispose();
    }
  });
});

test("core.secrets with only the platform token stored fails secrets-token-missing, sending nothing", async () => {
  await withTenant(async (fake) => {
    promptCalls = 0;
    fake.grantToken(MAIN_TOKEN, [Gateway.Scopes.MCP, ...READ_WRITE]);
    const core = new B6PCore(makeProviders(MAIN_TOKEN, undefined).providers);
    try {
      const error = await rejectsWith(core.secrets.listProjects(fake.url), Err.SecretsAuthError);
      assert.strictEqual(error.reason, "secrets-token-missing");
      assert.strictEqual(fake.requests.length, 0);
      assert.strictEqual(promptCalls, 0);
    } finally {
      core.dispose();
    }
  });
});

test("the secrets token never reaches the gateway, the MCP headers helper or git's credential helper", async () => {
  const gateway = await FakeGateway.start();
  gateway.grantToken(MAIN_TOKEN, [Gateway.Scopes.KB_READ]);
  gateway.grantToken(TOKEN, [Gateway.Scopes.KB_READ]);
  const core = new B6PCore(makeProviders(MAIN_TOKEN, TOKEN).providers);
  try {
    // git's helper, on the default gateway host: it answers the platform token, never the secrets token.
    const gitAnswer = await core.gitCredential.answer("get", "protocol=https\nhost=gateway.bluestep.net\n\n");
    assert.ok(gitAnswer.includes(MAIN_TOKEN), "git's helper answers the platform token");
    assert.ok(!gitAnswer.includes(TOKEN), "git's helper never answers the secrets token");
    await core.setConfig("gatewayUrl", gateway.url);
    await core.gateway.client.getJson(Gateway.Paths.KNOWLEDGE_BASES);
    assert.ok(gateway.requests.length > 0);
    for (const request of gateway.requests) {
      assert.strictEqual(request.authorization, `Bearer ${MAIN_TOKEN}`);
    }
    const headers = await core.gateway.mcpHeaders();
    assert.strictEqual(headers.Authorization, `Bearer ${MAIN_TOKEN}`);
  } finally {
    core.dispose();
    await gateway.stop();
  }
});

test("setToken validates and stores apart from the platform token; status never shows it; clearAll forgets it", async () => {
  const { providers, secrets } = makeProviders(MAIN_TOKEN, undefined);
  const core = new B6PCore(providers);
  try {
    assert.deepStrictEqual(await core.secrets.tokenStatus(), { present: false, prefix: null, storedAt: null });
    const same = await rejectsWith(core.secrets.setToken(MAIN_TOKEN), Err.SecretsArgumentError);
    assert.ok(!same.message.includes(MAIN_TOKEN));
    const bad = await rejectsWith(core.secrets.setToken(`${VALUE} pasted`), Err.SecretsArgumentError);
    assert.ok(!bad.message.includes(VALUE));
    assert.strictEqual(secrets.secretsToken, undefined);
    await core.secrets.setToken(TOKEN);
    assert.ok(secrets.secretsToken.includes(TOKEN));
    assert.ok(secrets.bearerAuth.includes(MAIN_TOKEN) && !secrets.bearerAuth.includes(TOKEN), "the platform token is untouched");
    const status = await core.secrets.tokenStatus();
    assert.strictEqual(status.present, true);
    assert.strictEqual(status.prefix, "b6p_t_");
    assert.ok(!JSON.stringify(status).includes(TOKEN));
    assert.strictEqual(await core.secrets.forgetToken(), true);
    assert.strictEqual(await core.secrets.forgetToken(), false);
    assert.ok(secrets.bearerAuth.includes(MAIN_TOKEN), "forgetting the secrets token keeps the platform token");
    await core.secrets.setToken(TOKEN);
    await core.clearAll();
    assert.strictEqual(secrets.secretsToken, undefined);
  } finally {
    core.dispose();
  }
});

test("a malformed stored secrets token reads as absent", async () => {
  const { providers, secrets } = makeProviders(undefined, undefined);
  secrets.secretsToken = JSON.stringify({ token: "not a token" });
  const store = new PersistedSecretsTokenStore(providers.persistence);
  assert.strictEqual(await store.token(), undefined);
  assert.strictEqual((await store.status()).present, false);
  secrets.secretsToken = "{not json";
  assert.strictEqual(await store.token(), undefined);
});

test("Gateway.Scopes.KNOWN lists secrets:read and secrets:write (a device sign-in approving them is on contract)", () => {
  assert.ok(Gateway.Scopes.KNOWN.includes("secrets:read"));
  assert.ok(Gateway.Scopes.KNOWN.includes("secrets:write"));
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

  // Last: across every request, error and log line above, no token and no value appeared.
  const secrets = [TOKEN, OTHER_TOKEN, MAIN_TOKEN, VALUE, VALUE_2, "line-two-of-VALUE"];
  const leaks = [...thrownMessages, ...logLines].filter((line) => secrets.some((s) => line.includes(s)));
  if (thrownMessages.length === 0 || logLines.length === 0 || leaks.length > 0) {
    failures++;
    console.error(`  ✗ no token or value appears in a thrown message or log line\n    ${leaks.length} leaks`);
  } else {
    console.log(
      `  ✓ no token or value appears in a thrown message or log line (${thrownMessages.length} errors, ${logLines.length} log lines)`
    );
  }

  if (failures > 0) {
    console.error(`\nSecrets: ${failures} failing`);
    process.exit(1);
  }
  console.log(`\nSecrets: all ${pending.length + 1} passing`);
})();
