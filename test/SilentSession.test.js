// Spec for a session that must write nothing of its own (`B6PProviders.silent`), the background loads that must
// never leave an unhandled rejection, and token shapes in the caches' startup warnings. The CLI's MCP header helper
// (`b6p auth mcp-headers`) runs `core.gateway.mcpHeaders` in such a session: its stderr may carry only its own fixed
// lines, and Node prints an unhandled rejection under `--unhandled-rejections=warn` whatever listeners exist.
//
// Dependency-free node script (run via `npm test`) over the COMPILED dist/. Synthetic tokens only.

const assert = require("node:assert");
const { B6PCore, Err, MockFileSystem } = require("../dist/index.js");

const SECRET = "b6pt_silent_session_synthetic_0001";
const U_CACHE_KEY = "b6p:u_cache";
const METADATA_KEY = "b6p:script_metadata";
const FOUR_DAYS_AGO = Date.now() - 4 * 24 * 60 * 60 * 1_000;

/** A ScriptKey entry that does not revive: its error quotes the classid, here a token. */
const badKey = { __serializable: "ScriptKey", classid: SECRET, seqnum: "" };

function makePersistence({ uCache, metadata, bearer, setFails = false }) {
  const store = { [U_CACHE_KEY]: uCache, [METADATA_KEY]: metadata };
  return {
    get: async (k) => store[k],
    set: async (k, v) => {
      if (setFails) {
        throw new Error(`disk refused the write of ${SECRET}`);
      }
      store[k] = JSON.parse(JSON.stringify(v));
    },
    delete: async () => {},
    getSecret: async (k) => (k === "bearerAuth" ? bearer : undefined),
    setSecret: async () => {},
    deleteSecret: async () => {},
    clearPublic: async () => {},
    clearSecrets: async () => {},
  };
}

function makeCore(persistence, silent) {
  const lines = [];
  const record = (...args) => lines.push(args.map(String).join(" "));
  let progressCalls = 0;
  const core = new B6PCore({
    fs: new MockFileSystem(),
    persistence,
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
    progress: {
      withProgress: async (tasks) => {
        progressCalls++;
        const out = [];
        for (const t of tasks) {
          out.push(await t.execute());
        }
        return out;
      },
    },
    silent,
  });
  return { core, lines, progressCalls: () => progressCalls };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

async function run() {
  const rejections = [];
  const onRejection = (reason) => rejections.push(String(reason));
  process.on("unhandledRejection", onRejection);
  try {
    // ── Finding 2: a stored entry that does not revive leaves no unhandled rejection ──
    {
      const { core } = makeCore(makePersistence({ uCache: { U1: [badKey] }, metadata: { all: [badKey] } }), false);
      await core.orgCache.whenReady();
      await settle();
      assert.deepStrictEqual(rejections, [], "no unhandled rejection from the background loads");
      core.dispose();
    }

    // ── Redaction: a startup warning that quotes an error never carries a token shape ──
    {
      const { core, lines } = makeCore(
        makePersistence({ uCache: { U1: [{ host: "a.example", lastAccess: FOUR_DAYS_AGO }] }, setFails: true }),
        false
      );
      await core.orgCache.whenReady();
      await settle();
      assert.ok(
        lines.some((l) => l.includes("OrgCache initial cleanup failed")),
        "the failed cleanup is still warned about"
      );
      assert.ok(!lines.some((l) => l.includes(SECRET)), `no token in: ${JSON.stringify(lines)}`);
      core.dispose();
    }

    // ── Finding 1: silent writes nothing through the logger or progress; not silent does ──
    {
      const persistence = () =>
        makePersistence({
          uCache: { U1: [{ host: "a.example", lastAccess: FOUR_DAYS_AGO }] },
          metadata: { all: [badKey] },
          bearer: "not json",
          setFails: true,
        });
      const loud = makeCore(persistence(), false);
      await assert.rejects(loud.core.gateway.mcpHeaders(), Err.GatewayAuthError);
      await loud.core.orgCache.whenReady();
      await settle();
      assert.ok(loud.lines.length > 0, "the control session does warn");
      loud.core.dispose();

      const quiet = makeCore(persistence(), true);
      await assert.rejects(quiet.core.gateway.mcpHeaders(), (e) => e instanceof Err.GatewayAuthError);
      await quiet.core.orgCache.whenReady();
      await settle();
      assert.deepStrictEqual(quiet.lines, [], "a silent session writes nothing");
      // Progress still runs every task, in order, and shows nothing.
      const results = await quiet.core["progress"].withProgress(
        [{ execute: async () => 1 }, { execute: async () => 2 }],
        { title: "t" }
      );
      assert.deepStrictEqual(results, [1, 2]);
      assert.strictEqual(quiet.progressCalls(), 0, "the injected progress provider is never used");
      quiet.core.dispose();
    }
    assert.deepStrictEqual(rejections, []);
  } finally {
    process.off("unhandledRejection", onRejection);
  }
  console.log("SilentSession: all checks passed");
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
