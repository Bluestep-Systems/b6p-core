// Spec for a stored session the server no longer knows: the site answers the stored cookie with a new, anonymous
// session, and `/gql` answers an anonymous request with HTTP 200 and `extensions.code` `UNAUTHENTICATED`.
// `SessionManager.csrfFetch` must then drop the session and send the request once more over a fresh sign-in, and
// must not loop when the fresh sign-in is anonymous too.
//
// Dependency-free node script (run via `npm test`) over the COMPILED dist/. Synthetic tokens only.

const assert = require("node:assert");
const { SessionManager } = require("../dist/index.js");

const ORIGIN = "https://org.example.test";
const TOKEN = "b6p_t_signed_out_synthetic_0001";
const NOT_SIGNED_IN = {
  errors: [
    {
      message: "You are not signed in. Sign in and try again.",
      path: ["parents"],
      extensions: { code: "UNAUTHENTICATED", classification: "UNAUTHENTICATED" },
    },
  ],
  data: null,
};

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

const NOOP_LOGGER = { info() {}, warn() {}, error() {}, debug() {} };

function recordingPrompt(said) {
  return {
    info: (message) => said.push(message),
    warn() {},
    error() {},
    inputBox: async () => undefined,
    confirm: async () => undefined,
  };
}

function memoryPersistence(sessions) {
  const secrets = new Map();
  if (sessions) {
    secrets.set("sessions", JSON.stringify(sessions));
  }
  return {
    getSecret: async (key) => secrets.get(key),
    setSecret: async (key, value) => void secrets.set(key, value),
    deleteSecret: async (key) => void secrets.delete(key),
    sessions: () => JSON.parse(secrets.get("sessions") || "{}"),
  };
}

const AUTH = { authHeaderValue: async () => `Bearer ${TOKEN}` };

function answer(body, { status = 200, cookie } = {}, url) {
  const headers = new Headers({ "content-type": "application/json" });
  if (cookie) {
    headers.append("set-cookie", `JSESSIONID=${cookie}; Path=/; Secure; HttpOnly`);
  }
  const response = new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers });
  Object.defineProperty(response, "url", { value: url });
  return response;
}

function cookieOf(init) {
  const headers = new Headers(init && init.headers);
  const match = /JSESSIONID=([^;]+)/.exec(headers.get("cookie") || "");
  return match ? match[1] : null;
}

/**
 * A site that knows which session ids are signed in. A request with a cookie it does not know gets a new anonymous
 * session, as Tomcat does; a sign-in (`/lookup/test` with the bearer) gets the next id in `signIns`, signed in or not
 * as that entry says.
 */
function fakeSite({ signedIn, signIns, anonymousBody = NOT_SIGNED_IN }) {
  const known = new Set(signedIn);
  const seen = [];
  let anonymous = 0;
  const transport = async (url, init) => {
    url = new URL(url);
    const headers = new Headers(init && init.headers);
    const cookie = cookieOf(init);
    seen.push({ path: url.pathname, cookie, bearer: headers.get("authorization") });
    if (url.pathname === "/lookup/test") {
      const next = signIns.shift();
      assert.ok(next, "no more sign-ins expected");
      if (next.status) {
        return answer("", { status: next.status }, url.href);
      }
      if (next.signedIn) {
        known.add(next.id);
      }
      return answer("", { cookie: next.id }, url.href);
    }
    const fresh = known.has(cookie) ? undefined : `anonymous-${++anonymous}`;
    if (url.pathname === "/csrf-token") {
      return answer(`csrf-${fresh || cookie}`, { cookie: fresh }, url.href);
    }
    if (url.pathname === "/gql") {
      if (known.has(cookie)) {
        // The token must be the one this session was handed, as the server checks it.
        assert.strictEqual(headers.get("b6p-csrf-token"), `csrf-${cookie}`, "the CSRF token belongs to the session");
      }
      return known.has(cookie)
        ? answer({ data: { parents: { items: [{ id: "1" }] } } }, {}, url.href)
        : answer(anonymousBody, { cookie: fresh }, url.href);
    }
    return answer({ ok: true }, { cookie: fresh }, url.href);
  };
  return { transport, seen };
}

function manager(site, persistence, said = []) {
  return new SessionManager(persistence, NOOP_LOGGER, AUTH, () => false, recordingPrompt(said), site.transport);
}

const stored = (id) => ({
  [ORIGIN]: { lastTouched: Date.now(), JSESSIONID: id, INGRESSCOOKIE: null, lastCsrfToken: null },
});

test("a stored session the server lost is signed in again, and the request answered", async () => {
  const site = fakeSite({ signedIn: [], signIns: [{ id: "fresh", signedIn: true }] });
  const persistence = memoryPersistence(stored("lost"));
  const said = [];
  const sessions = manager(site, persistence, said);
  try {
    const response = await sessions.csrfFetch(`${ORIGIN}/gql`, { method: "POST", body: "{}" });
    const body = await response.json();
    assert.deepStrictEqual(body, { data: { parents: { items: [{ id: "1" }] } } });
    const gql = site.seen.filter((r) => r.path === "/gql");
    assert.strictEqual(gql.length, 2, "the request is sent once more");
    assert.strictEqual(gql[1].cookie, "fresh");
    const signIns = site.seen.filter((r) => r.path === "/lookup/test");
    assert.strictEqual(signIns.length, 1);
    assert.strictEqual(signIns[0].bearer, `Bearer ${TOKEN}`);
    assert.ok(
      site.seen.filter((r) => r.path !== "/lookup/test").every((r) => r.bearer === null),
      "the bearer goes to the sign-in only"
    );
    assert.strictEqual(persistence.sessions()[ORIGIN].JSESSIONID, "fresh");
    assert.deepStrictEqual(said, ["Session no longer signed in, signing in again..."]);
  } finally {
    sessions.dispose();
  }
});

test("when the fresh sign-in is anonymous too, its answer comes back unchanged after one retry", async () => {
  const site = fakeSite({ signedIn: [], signIns: [{ id: "still-anonymous", signedIn: false }] });
  const sessions = manager(site, memoryPersistence(stored("lost")));
  try {
    const response = await sessions.csrfFetch(`${ORIGIN}/gql`, { method: "POST", body: "{}" });
    assert.deepStrictEqual(await response.json(), NOT_SIGNED_IN);
    assert.strictEqual(site.seen.filter((r) => r.path === "/gql").length, 2);
    assert.strictEqual(site.seen.filter((r) => r.path === "/lookup/test").length, 1);
  } finally {
    sessions.dispose();
  }
});

test("a request that must not be repeated (retries 0) is sent again when nothing in it ran: every field was refused", async () => {
  const site = fakeSite({ signedIn: [], signIns: [{ id: "fresh", signedIn: true }] });
  const sessions = manager(site, memoryPersistence(stored("lost")));
  try {
    const response = await sessions.csrfFetch(`${ORIGIN}/gql`, { method: "POST", body: "{}" }, 0);
    assert.ok((await response.json()).data);
    assert.strictEqual(site.seen.filter((r) => r.path === "/gql").length, 2);
    assert.strictEqual(site.seen.filter((r) => r.path === "/lookup/test").length, 1);
  } finally {
    sessions.dispose();
  }
});

test("a sign-in that fails on the second send is thrown as it is, and starts no retry round", async () => {
  const site = fakeSite({ signedIn: [], signIns: [{ status: 500 }] });
  const said = [];
  const sessions = manager(site, memoryPersistence(stored("lost")), said);
  try {
    await assert.rejects(
      () => sessions.csrfFetch(`${ORIGIN}/gql`, { method: "POST", body: "{}" }),
      (e) => /HTTP Error: 500/.test(e.message)
    );
    assert.strictEqual(site.seen.filter((r) => r.path === "/lookup/test").length, 1);
    assert.strictEqual(site.seen.filter((r) => r.path === "/gql").length, 1);
    assert.deepStrictEqual(said, ["Session no longer signed in, signing in again..."]);
  } finally {
    sessions.dispose();
  }
});

test("a signed-in session the access gate refused (sessionRefusal) is left alone, and its answer returned", async () => {
  const refused = {
    errors: [
      {
        message: "This organization is locked.",
        extensions: {
          code: "UNAUTHENTICATED",
          sessionRefusal: { kind: "PLACE", reason: "ORGANIZATION_LOCKED", message: "This organization is locked." },
        },
      },
    ],
    data: null,
  };
  const site = fakeSite({ signedIn: ["good"], signIns: [] });
  let gql = 0;
  const transport = async (url, init) => {
    url = new URL(url);
    if (url.pathname === "/gql") {
      gql++;
      return answer(refused, {}, url.href);
    }
    return site.transport(url, init);
  };
  const persistence = memoryPersistence(stored("good"));
  const said = [];
  const sessions = manager({ transport }, persistence, said);
  try {
    const response = await sessions.csrfFetch(`${ORIGIN}/gql`, { method: "POST", body: "{}" });
    assert.deepStrictEqual(await response.json(), refused);
    assert.strictEqual(gql, 1);
    assert.strictEqual(site.seen.filter((r) => r.path === "/lookup/test").length, 0);
    assert.strictEqual(persistence.sessions()[ORIGIN].JSESSIONID, "good");
    assert.deepStrictEqual(said, []);
  } finally {
    sessions.dispose();
  }
});

test("a body that can be read only once is not sent again: the first answer comes back", async () => {
  const site = fakeSite({ signedIn: [], signIns: [] });
  const sessions = manager(site, memoryPersistence(stored("lost")));
  try {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("{}"));
        controller.close();
      },
    });
    const response = await sessions.csrfFetch(`${ORIGIN}/gql`, { method: "POST", body, duplex: "half" });
    assert.deepStrictEqual(await response.json(), NOT_SIGNED_IN);
    assert.strictEqual(site.seen.filter((r) => r.path === "/gql").length, 1);
    assert.strictEqual(site.seen.filter((r) => r.path === "/lookup/test").length, 0);
  } finally {
    sessions.dispose();
  }
});

test("an answer where a field ran, or another error came too, is never sent again", async () => {
  const ran = {
    errors: NOT_SIGNED_IN.errors,
    data: { queueDeployment: { id: "d1" }, parents: null },
  };
  const mixed = {
    errors: [...NOT_SIGNED_IN.errors, { message: "Bad input", extensions: { code: "BAD_USER_INPUT" } }],
    data: null,
  };
  const bare = { errors: [...NOT_SIGNED_IN.errors, { message: "No extensions" }], data: { a: null } };
  for (const anonymousBody of [ran, mixed, bare]) {
    const site = fakeSite({ signedIn: [], signIns: [], anonymousBody });
    const sessions = manager(site, memoryPersistence(stored("lost")));
    try {
      const response = await sessions.csrfFetch(`${ORIGIN}/gql`, { method: "POST", body: "{}" }, 0);
      assert.deepStrictEqual(await response.json(), anonymousBody);
      assert.strictEqual(site.seen.filter((r) => r.path === "/gql").length, 1, JSON.stringify(anonymousBody));
      assert.strictEqual(site.seen.filter((r) => r.path === "/lookup/test").length, 0);
    } finally {
      sessions.dispose();
    }
  }
});

test("an answer whose every field is null and every error UNAUTHENTICATED is sent again", async () => {
  const anonymousBody = { errors: NOT_SIGNED_IN.errors, data: { parents: null } };
  const site = fakeSite({ signedIn: [], signIns: [{ id: "fresh", signedIn: true }], anonymousBody });
  const sessions = manager(site, memoryPersistence(stored("lost")));
  try {
    const response = await sessions.csrfFetch(`${ORIGIN}/gql`, { method: "POST", body: "{}" }, 0);
    assert.ok((await response.json()).data.parents);
    assert.strictEqual(site.seen.filter((r) => r.path === "/gql").length, 2);
  } finally {
    sessions.dispose();
  }
});

test("an async iterable body is read once: it is not sent again", async () => {
  const site = fakeSite({ signedIn: [], signIns: [] });
  const sessions = manager(site, memoryPersistence(stored("lost")));
  try {
    async function* body() {
      yield new TextEncoder().encode("{}");
    }
    const response = await sessions.csrfFetch(`${ORIGIN}/gql`, { method: "POST", body: body(), duplex: "half" });
    assert.deepStrictEqual(await response.json(), NOT_SIGNED_IN);
    assert.strictEqual(site.seen.filter((r) => r.path === "/gql").length, 1);
  } finally {
    sessions.dispose();
  }
});

test("a signed-in session is used as it is", async () => {
  const site = fakeSite({ signedIn: ["good"], signIns: [] });
  const sessions = manager(site, memoryPersistence(stored("good")));
  try {
    const response = await sessions.csrfFetch(`${ORIGIN}/gql`, { method: "POST", body: "{}" });
    assert.ok((await response.json()).data);
    assert.strictEqual(site.seen.filter((r) => r.path === "/gql").length, 1);
    assert.strictEqual(site.seen.filter((r) => r.path === "/lookup/test").length, 0);
  } finally {
    sessions.dispose();
  }
});

test("another GraphQL error, and the same body on another path, start no sign-in", async () => {
  const site = fakeSite({ signedIn: ["good"], signIns: [] });
  const transport = async (url, init) => {
    url = new URL(url);
    if (url.pathname === "/gql") {
      site.seen.push({ path: "/gql", cookie: cookieOf(init), bearer: null });
      return answer({ errors: [{ message: "No.", extensions: { code: "FORBIDDEN" } }], data: null }, {}, url.href);
    }
    if (url.pathname === "/files/1/draft/x.json") {
      site.seen.push({ path: url.pathname, cookie: cookieOf(init), bearer: null });
      return answer(NOT_SIGNED_IN, {}, url.href);
    }
    return site.transport(url, init);
  };
  const sessions = manager({ transport }, memoryPersistence(stored("good")));
  try {
    const forbidden = await sessions.csrfFetch(`${ORIGIN}/gql`, { method: "POST", body: "{}" });
    assert.strictEqual((await forbidden.json()).errors[0].extensions.code, "FORBIDDEN");
    const file = await sessions.csrfFetch(`${ORIGIN}/files/1/draft/x.json`);
    assert.deepStrictEqual(await file.json(), NOT_SIGNED_IN);
    assert.strictEqual(site.seen.filter((r) => r.path === "/lookup/test").length, 0);
    assert.strictEqual(site.seen.filter((r) => r.path === "/gql").length, 1);
  } finally {
    sessions.dispose();
  }
});

test("a /gql answer that is not JSON is returned as it is", async () => {
  const site = fakeSite({ signedIn: ["good"], signIns: [] });
  const transport = async (url, init) => {
    url = new URL(url);
    return url.pathname === "/gql" ? answer("<html>busy</html>", {}, url.href) : site.transport(url, init);
  };
  const sessions = manager({ transport }, memoryPersistence(stored("good")));
  try {
    const response = await sessions.csrfFetch(`${ORIGIN}/gql`, { method: "POST", body: "{}" });
    assert.strictEqual(await response.text(), "<html>busy</html>");
  } finally {
    sessions.dispose();
  }
});

(async () => {
  let failed = 0;
  for (const { name, fn } of tests) {
    try {
      await fn();
      console.log(`  ok  ${name}`);
    } catch (e) {
      failed++;
      console.error(`  FAIL ${name}\n${e && e.stack}`);
    }
  }
  if (failed > 0) {
    console.error(`SessionSignedOut: ${failed} failed`);
    process.exit(1);
  }
  console.log(`SessionSignedOut: ${tests.length} passed`);
})();
