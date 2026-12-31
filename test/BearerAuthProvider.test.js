// Behavioral spec for `BearerAuthProvider` — the credential lifecycle.
//
// This class replaced `BasicAuthProvider` in 0.5.0 and gained validation the old
// one never had: what comes back out of secret storage is parsed and checked
// rather than asserted, because that store is shared with every other key the
// consumer keeps and its contents outlive any single version of this class.
//
// The bug that motivated the empty-token case: `createNew` rejected only
// `undefined` (the cancel signal), so an empty entry was stored and logged as
// "Token stored" — while `isBearerAuthParams` requires a non-empty token, so
// `hasCredentials()` immediately reported false and the next `authHeaderValue()`
// re-prompted. Pressing Enter on the token box produced an unbounded prompt loop.
//
// Dependency-free node script (run via `npm test`). Exercises the COMPILED
// BearerAuthProvider from dist/.

const assert = require("node:assert");
const { BearerAuthProvider } = require("../dist/auth/BearerAuthProvider.js");

const KEY = "bearerAuth";
const LEGACY_KEY = "basicAuth";

let failures = 0;
const pending = [];
function test(name, fn) {
  pending.push([name, fn]);
}

/** Persistence double exposing only what this provider touches. */
function makePersistence(initialSecrets = {}) {
  const secrets = { ...initialSecrets };
  return {
    secrets,
    persistence: {
      getSecret: async (k) => secrets[k],
      setSecret: async (k, v) => {
        secrets[k] = v;
      },
      deleteSecret: async (k) => {
        delete secrets[k];
      },
      get: async () => undefined,
      set: async () => {},
      delete: async () => {},
      clearPublic: async () => {},
      clearSecrets: async () => {},
    },
  };
}

/** Prompt double that returns a scripted sequence of inputBox answers. */
function makePrompt(answers) {
  const queue = [...answers];
  const messages = [];
  return {
    messages,
    prompt: {
      inputBox: async () => queue.shift(),
      info: (m) => messages.push(["info", m]),
      warn: (m) => messages.push(["warn", m]),
      error: (m) => messages.push(["error", m]),
      popup: async () => {},
      confirm: async () => undefined,
    },
  };
}

const NOOP_LOGGER = { info() {}, warn() {}, error() {}, debug() {} };

function build(secrets, answers) {
  const p = makePersistence(secrets);
  const pr = makePrompt(answers);
  return { p, pr, auth: new BearerAuthProvider(p.persistence, pr.prompt, NOOP_LOGGER) };
}

// ── createNew ───────────────────────────────────────────────────────────

test("createNew stores a token and renders the Bearer header", async () => {
  const { p, auth } = build({}, ["b6p_g_abc"]);
  const creds = await auth.createNew();
  assert.deepStrictEqual(creds, { scheme: "bearer", token: "b6p_g_abc" });
  assert.deepStrictEqual(JSON.parse(p.secrets[KEY]), { scheme: "bearer", token: "b6p_g_abc" });
  assert.strictEqual(await auth.authHeaderValue(), "Bearer b6p_g_abc");
});

test("createNew treats a cancelled prompt as cancellation and stores nothing", async () => {
  const { p, auth } = build({}, [undefined]);
  await assert.rejects(() => auth.createNew(), /cancelled/i);
  assert.strictEqual(p.secrets[KEY], undefined, "nothing may be written on cancel");
});

test("createNew treats an EMPTY token as cancellation and stores nothing", async () => {
  const { p, auth } = build({}, [""]);
  await assert.rejects(() => auth.createNew(), /cancelled/i);
  assert.strictEqual(p.secrets[KEY], undefined, "an empty token must not be stored");
});

test("a token createNew accepts is one hasCredentials agrees with", async () => {
  const { auth } = build({}, ["b6p_g_abc"]);
  await auth.createNew();
  assert.strictEqual(await auth.hasCredentials(), true, "createNew and the validator must agree");
});

// ── readStored / validation ─────────────────────────────────────────────

test("stored credentials that are not valid JSON are treated as absent", async () => {
  const { auth } = build({ [KEY]: "not json {{{" }, ["b6p_g_fresh"]);
  assert.strictEqual(await auth.hasCredentials(), false);
  const creds = await auth.getOrCreate();
  assert.strictEqual(creds.token, "b6p_g_fresh", "a malformed value must route to a fresh prompt");
});

test("stored credentials with the wrong scheme are treated as absent", async () => {
  const { auth } = build({ [KEY]: JSON.stringify({ scheme: "basic", token: "x" }) }, ["b6p_g_fresh"]);
  assert.strictEqual(await auth.hasCredentials(), false);
  assert.strictEqual((await auth.getOrCreate()).token, "b6p_g_fresh");
});

test("stored credentials with an empty token are treated as absent", async () => {
  // This is the shape the pre-fix createNew could write. It must never reach the
  // wire as a literal `Authorization: Bearer `.
  const { auth } = build({ [KEY]: JSON.stringify({ scheme: "bearer", token: "" }) }, ["b6p_g_fresh"]);
  assert.strictEqual(await auth.hasCredentials(), false);
  assert.strictEqual(await auth.authHeaderValue(), "Bearer b6p_g_fresh");
});

test("well-formed stored credentials are returned without prompting", async () => {
  const { auth } = build({ [KEY]: JSON.stringify({ scheme: "bearer", token: "b6pt_kept" }) }, []);
  assert.strictEqual(await auth.hasCredentials(), true);
  assert.strictEqual((await auth.getOrCreate()).token, "b6pt_kept", "must not prompt when a token is stored");
});

// ── update ──────────────────────────────────────────────────────────────

test("update replaces the stored token", async () => {
  const { p, auth } = build({ [KEY]: JSON.stringify({ scheme: "bearer", token: "b6pt_old" }) }, ["b6p_g_new"]);
  const creds = await auth.update();
  assert.strictEqual(creds.token, "b6p_g_new");
  assert.strictEqual(JSON.parse(p.secrets[KEY]).token, "b6p_g_new");
});

test("update with EMPTY input keeps the current token", async () => {
  // Deliberately unlike createNew: here there is a current token to keep.
  const { p, auth } = build({ [KEY]: JSON.stringify({ scheme: "bearer", token: "b6pt_old" }) }, [""]);
  const creds = await auth.update();
  assert.strictEqual(creds.token, "b6pt_old");
  assert.strictEqual(JSON.parse(p.secrets[KEY]).token, "b6pt_old");
});

test("update cancelled leaves the stored token alone", async () => {
  const { p, auth } = build({ [KEY]: JSON.stringify({ scheme: "bearer", token: "b6pt_old" }) }, [undefined]);
  const creds = await auth.update();
  assert.strictEqual(creds.token, "b6pt_old");
  assert.strictEqual(JSON.parse(p.secrets[KEY]).token, "b6pt_old");
});

// ── clear ───────────────────────────────────────────────────────────────

test("clear removes the bearer token AND purges the legacy basicAuth key", async () => {
  // No migration from basic to bearer is possible — a token cannot be derived
  // from a username/password — so clear() is what stops the old credential pair
  // sitting in secret storage forever.
  const { p, auth } = build(
    {
      [KEY]: JSON.stringify({ scheme: "bearer", token: "b6pt_t" }),
      [LEGACY_KEY]: JSON.stringify({ username: "u", password: "p" }),
      "unrelated:key": "untouched",
    },
    []
  );
  await auth.clear();
  assert.strictEqual(p.secrets[KEY], undefined, "the bearer token must be gone");
  assert.strictEqual(p.secrets[LEGACY_KEY], undefined, "the legacy basic-auth pair must be purged");
  assert.strictEqual(p.secrets["unrelated:key"], "untouched", "other secrets must be left alone");
});

// ── storedToken (the gateway's accessor) ────────────────────────────────

/** build(), with a counter on every inputBox call so a spec can prove nothing prompted. */
function buildCounting(secrets) {
  const built = build(secrets, []);
  built.asked = 0;
  built.pr.prompt.inputBox = async () => {
    built.asked++;
    return undefined;
  };
  return built;
}

test("storedToken returns the stored token without prompting", async () => {
  const b = buildCounting({ [KEY]: JSON.stringify({ scheme: "bearer", token: "b6pt_x" }) });
  assert.strictEqual(await b.auth.storedToken(), "b6pt_x");
  assert.strictEqual(b.asked, 0);
});

test("storedToken returns undefined, never prompting, when nothing usable is stored", async () => {
  for (const secrets of [{}, { [KEY]: "not json" }, { [KEY]: JSON.stringify({ scheme: "bearer", token: "" }) }]) {
    const b = buildCounting(secrets);
    assert.strictEqual(await b.auth.storedToken(), undefined);
    assert.strictEqual(b.asked, 0);
  }
});

// ── platform tokens only (1.9.0) ────────────────────────────────────────

const OAUTH = `b6p_o_${"ab".repeat(24)}`;

test("createNew refuses b6p_o_ and anything not a platform token, storing nothing and quoting nothing", async () => {
  for (const bad of [OAUTH, "tok-abc", "b6pt_ spaced", "b6p_g_"]) {
    const { p, auth } = build({}, [bad]);
    await assert.rejects(
      () => auth.createNew(),
      (e) => /not a platform access token/.test(e.message) && (bad === "b6p_g_" || !e.message.includes(bad))
    );
    assert.strictEqual(p.secrets[KEY], undefined, `nothing stored for ${bad.slice(0, 6)}`);
  }
  for (const good of [`b6p_g_${"0".repeat(48)}`, `b6p_t_${"0".repeat(48)}`, `b6pt_${"0".repeat(48)}`]) {
    const { auth } = build({}, [good]);
    assert.strictEqual((await auth.createNew()).token, good);
  }
});

test("update refuses a b6p_o_ replacement and keeps the stored token", async () => {
  const { p, auth } = build({ [KEY]: JSON.stringify({ scheme: "bearer", token: "b6pt_old" }) }, [OAUTH]);
  await assert.rejects(() => auth.update(), /not a platform access token/);
  assert.strictEqual(JSON.parse(p.secrets[KEY]).token, "b6pt_old");
});

test("a stored b6p_o_ value is never rendered as a header", async () => {
  const { auth } = build({ [KEY]: JSON.stringify({ scheme: "bearer", token: OAUTH }) }, []);
  await assert.rejects(
    () => auth.authHeaderValue(),
    (e) => /not a platform token/.test(e.message) && !e.message.includes(OAUTH)
  );
});

(async () => {
  for (const [name, fn] of pending) {
    try {
      await fn();
      console.log(`ok   - ${name}`);
    } catch (e) {
      failures++;
      console.error(`FAIL - ${name}\n       ${e.message}`);
    }
  }
  if (failures > 0) {
    console.error(`\n${failures} test(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll BearerAuthProvider tests passed.");
})();
