// Behavioral spec for core.gateway.siteHosts (src/gateway/GatewaySiteHosts.ts): the per-host check git's credential
// helper asks the gateway before answering a *.bluestep.net site it has not seen (CU-1k5g91bw241).
//
//  - `GET /api/v1/git-credential/hosts/{host}` with the stored token: 200 {host, via} is a site, 404 is not.
//  - a 200 whose body is off contract (another host, an unknown via, not an object) is GatewayUnexpectedResponseError.
//  - a host that is not one bare lowercase host is never sent.
//  - a refused token, a missing scope or an unavailable gateway throws (the helper turns that into "ask elsewhere").
//  - the token reaches no log line or error.
//
// Dependency-free node script (run via `npm test`) over the COMPILED dist/, against FakeGateway.

const assert = require("node:assert");
const util = require("node:util");
const { Err, FakeGateway, Gateway, GatewayService, MockFileSystem } = require("../dist/index.js");

const TOKEN = "b6pt_site_hosts_spec_0123456789abcdef";

let failures = 0;
const pending = [];
function test(name, fn) {
  pending.push([name, fn]);
}

const logLines = [];
const renderings = [];

function serviceFor(fake, options = {}) {
  const log = (...args) => logLines.push(args.map(String).join(" "));
  return new GatewayService({
    fs: new MockFileSystem(),
    sessionManager: null,
    logger: { info: log, warn: log, error: log, debug: log },
    prompt: null,
    progress: null,
    isDebugMode: () => false,
    gatewayToken: { token: async () => ("token" in options ? options.token : TOKEN) },
    gatewayTokenStore: { replace: async () => {} },
    gatewayUrl: async () => fake.url,
    fetchFn: options.fetchFn ?? fetch,
  });
}

async function rejectsWith(promise, type) {
  try {
    await promise;
  } catch (error) {
    renderings.push(error.message, util.inspect(error), JSON.stringify(error));
    assert.ok(error instanceof type, `expected ${type.name}, got ${error && error.name}: ${error && error.message}`);
    return error;
  }
  assert.fail(`expected ${type.name}, but it resolved`);
}

test("a site the account can sign in to answers its host and via; any other is null", async () => {
  const fake = await FakeGateway.start();
  try {
    fake.grantToken(TOKEN, [Gateway.Scopes.MCP]);
    fake.siteHosts.set("acme.bluestep.net", "vouched");
    fake.siteHosts.set("partner.bluestep.net", "vouched");
    const sites = serviceFor(fake).siteHosts;
    assert.deepStrictEqual(await sites.check("acme.bluestep.net", TOKEN), { host: "acme.bluestep.net", via: "vouched" });
    assert.deepStrictEqual(await sites.check("partner.bluestep.net", TOKEN), {
      host: "partner.bluestep.net",
      via: "vouched",
    });
    assert.strictEqual(await sites.check("other.bluestep.net", TOKEN), null);
    const asked = fake.requests.map((r) => [r.method, r.path, r.authorization]);
    assert.deepStrictEqual(asked, [
      ["GET", "/api/v1/git-credential/hosts/acme.bluestep.net", `Bearer ${TOKEN}`],
      ["GET", "/api/v1/git-credential/hosts/partner.bluestep.net", `Bearer ${TOKEN}`],
      ["GET", "/api/v1/git-credential/hosts/other.bluestep.net", `Bearer ${TOKEN}`],
    ]);
  } finally {
    await fake.stop();
  }
});

test("a host that is not one bare lowercase host is never sent", async () => {
  const fake = await FakeGateway.start();
  try {
    fake.grantToken(TOKEN, [Gateway.Scopes.MCP]);
    fake.siteHosts.set("acme.bluestep.net", "vouched");
    const sites = serviceFor(fake).siteHosts;
    for (const host of ["ACME.bluestep.net", "acme.bluestep.net:8443", "acme.bluestep.net/x", "a b", "", "../x"]) {
      assert.strictEqual(await sites.check(host, TOKEN), null, host);
    }
    assert.deepStrictEqual(fake.requests, []);
  } finally {
    await fake.stop();
  }
});

test("an off-contract 200 is GatewayUnexpectedResponseError, never a yes", async () => {
  for (const body of [
    { host: "evil.bluestep.net", via: "vouched" },
    { host: "acme.bluestep.net", via: "home" },
    { host: "acme.bluestep.net" },
    ["acme.bluestep.net"],
    "yes",
  ]) {
    const fake = await FakeGateway.start();
    try {
      fake.grantToken(TOKEN, [Gateway.Scopes.MCP]);
      fake.route({
        method: "GET",
        prefix: Gateway.Paths.GIT_CREDENTIAL_HOSTS,
        handler: (_req, res) => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(body));
        },
      });
      await rejectsWith(serviceFor(fake).siteHosts.check("acme.bluestep.net", TOKEN), Err.GatewayUnexpectedResponseError);
    } finally {
      await fake.stop();
    }
  }
});

test("a token without mcp, an unknown token, or a malformed one throws rather than answering", async () => {
  const fake = await FakeGateway.start();
  try {
    fake.grantToken(TOKEN, [Gateway.Scopes.KB_READ]);
    fake.siteHosts.set("acme.bluestep.net", "vouched");
    await rejectsWith(serviceFor(fake).siteHosts.check("acme.bluestep.net", TOKEN), Err.GatewayScopeError);
    fake.revokeToken(TOKEN);
    await rejectsWith(serviceFor(fake).siteHosts.check("acme.bluestep.net", TOKEN), Err.GatewayAuthError);
    await rejectsWith(serviceFor(fake).siteHosts.check("acme.bluestep.net", "not a token"), Err.GatewayAuthError);
  } finally {
    await fake.stop();
  }
});

test("an unavailable gateway throws GatewayUnavailableError", async () => {
  const fake = await FakeGateway.start();
  try {
    const down = async () => {
      throw new TypeError("fetch failed");
    };
    await rejectsWith(
      serviceFor(fake, { fetchFn: down }).siteHosts.check("acme.bluestep.net", TOKEN),
      Err.GatewayUnavailableError
    );
  } finally {
    await fake.stop();
  }
});

test("the check presents the token it is given, never a fresh read of the store", async () => {
  const fake = await FakeGateway.start();
  try {
    const other = "b6pt_site_hosts_spec_other_token_0123";
    fake.grantToken(TOKEN, [Gateway.Scopes.MCP]);
    fake.grantToken(other, [Gateway.Scopes.MCP]);
    fake.siteHosts.set("acme.bluestep.net", "vouched");
    await serviceFor(fake, { token: other }).siteHosts.check("acme.bluestep.net", TOKEN);
    assert.deepStrictEqual(
      fake.requests.map((r) => r.authorization),
      [`Bearer ${TOKEN}`]
    );
  } finally {
    await fake.stop();
  }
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
  const leaks = [...renderings, ...logLines].filter((line) => line.includes(TOKEN));
  if (renderings.length === 0 || leaks.length > 0) {
    failures++;
    console.error(`  ✗ the token appears in no log line or error\n    ${leaks.join("\n    ")}`);
  } else {
    console.log("  ✓ the token appears in no log line or error");
  }
  if (failures > 0) {
    console.error(`\nGatewaySiteHosts: ${failures} failing`);
    process.exit(1);
  }
  console.log(`\nGatewaySiteHosts: all ${pending.length + 1} passing`);
})();
