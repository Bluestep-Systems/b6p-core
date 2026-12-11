// Spec for the `b6p-client` header: every request core makes to BlueStep names the consumer and core's versions, so a
// request in a server log can be traced to what made it. Covers the value's shape, the wrapper keeping each headers
// shape a caller gives, and B6PCore handing the wrapped fetch to the gateway.
//
// Dependency-free node script (run via `npm test`) over the COMPILED dist/. Synthetic tokens only.

const assert = require("node:assert");
const { B6PCore, CORE_VERSION, Gateway, MockFileSystem, clientHeaderValue, withClientHeader } = require(
  "../dist/index.js"
);

const HEADER = "b6p-client";
const TOKEN = "b6p_t_client_header_synthetic_0001";

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test("CORE_VERSION is this package's version", () => {
  assert.strictEqual(CORE_VERSION, require("../package.json").version);
});

test("the value names the consumer, then core", () => {
  assert.strictEqual(clientHeaderValue(), `b6p-core/${CORE_VERSION}`);
  assert.strictEqual(
    clientHeaderValue({ name: "b6p-cli", version: "1.9.0" }),
    `b6p-cli/1.9.0 b6p-core/${CORE_VERSION}`
  );
});

test("characters a header cannot carry are dropped, never sent", () => {
  const value = clientHeaderValue({ name: "b6p cli\r\nX-Evil: 1", version: "" });
  assert.strictEqual(value, `b6pcliX-Evil1/unknown b6p-core/${CORE_VERSION}`);
  assert.doesNotThrow(() => new Headers({ [HEADER]: value }));
});

test("the wrapper adds the header and keeps the shape the caller gave", async () => {
  const seen = [];
  const wrapped = withClientHeader(async (url, init) => {
    seen.push(init.headers);
    return new Response("");
  }, "x/1");

  await wrapped("https://example.test/");
  assert.deepStrictEqual(seen[0], { [HEADER]: "x/1" });

  await wrapped("https://example.test/", { method: "POST", headers: { Authorization: "Bearer a" } });
  assert.deepStrictEqual(seen[1], { Authorization: "Bearer a", [HEADER]: "x/1" });

  const given = new Headers({ Cookie: "a=b" });
  await wrapped("https://example.test/", { headers: given });
  assert.ok(seen[2] instanceof Headers);
  assert.strictEqual(seen[2].get("cookie"), "a=b");
  assert.strictEqual(seen[2].get(HEADER), "x/1");
  assert.strictEqual(given.has(HEADER), false, "the caller's Headers is not changed");

  await wrapped("https://example.test/", { headers: [["Accept", "*/*"]] });
  assert.deepStrictEqual(seen[3], [
    ["Accept", "*/*"],
    [HEADER, "x/1"],
  ]);
});

test("a b6p-client header the caller set is kept", async () => {
  const seen = [];
  const wrapped = withClientHeader(async (url, init) => {
    seen.push(init.headers);
    return new Response("");
  }, "x/1");
  await wrapped("https://example.test/", { headers: { "B6P-Client": "mine/2" } });
  assert.deepStrictEqual(seen[0], { "B6P-Client": "mine/2" });
});

test("B6PCore sends the header on gateway requests", async () => {
  const requests = [];
  const fetchFn = async (url, init) => {
    requests.push({ url: String(url), headers: new Headers(init?.headers) });
    return new Response(JSON.stringify({ repos: [] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  const pub = { "settings.gatewayUrl": "https://gateway.example.test" };
  const secrets = { bearerAuth: JSON.stringify({ scheme: "bearer", token: TOKEN }) };
  const record = () => {};
  const core = new B6PCore({
    fs: new MockFileSystem(),
    persistence: {
      get: async (k) => pub[k],
      set: async (k, v) => {
        pub[k] = v;
      },
      delete: async () => {},
      getSecret: async (k) => secrets[k],
      setSecret: async () => {},
      deleteSecret: async () => {},
      clearPublic: async () => {},
      clearSecrets: async () => {},
    },
    prompt: {
      inputBox: async () => undefined,
      quickPick: async () => undefined,
      confirm: async () => undefined,
      info: record,
      popup: async () => {},
      warn: record,
      error: record,
    },
    logger: { info: record, warn: record, error: record, debug: record },
    progress: { withProgress: async (tasks) => Promise.all(tasks.map((t) => t.execute())) },
    fetchFn,
    client: { name: "b6p-test", version: "9.9.9" },
  });
  try {
    await core.gateway.client.getJson(Gateway.Paths.REGISTRY_REPOS);
    assert.strictEqual(requests.length, 1);
    assert.strictEqual(requests[0].headers.get(HEADER), `b6p-test/9.9.9 b6p-core/${CORE_VERSION}`);
    assert.strictEqual(requests[0].headers.get("authorization"), `Bearer ${TOKEN}`);
  } finally {
    core.dispose();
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
    console.error(`ClientHeader: ${failed} failed`);
    process.exit(1);
  }
  console.log(`ClientHeader: ${tests.length} passed`);
})();
