// Regression tests for destructive prompts (ClickUp 86bc2h3ef) — `b6p audit --pull --yes` must not accept a
// prompt that overwrites local edits.
//
// THE BUG: prompt implementations answer with options[0] on an empty answer and under auto-confirm (the CLI's --yes
// returns options[0] without asking). Core prompts that put the destructive option first let `--yes` overwrite data.
//
// THE FIX: every prompt that overwrites or deletes puts its safe option first and passes
// `{ destructive: true, safeOption }` (ConfirmOptions), so an auto-supplied answer declines. Each test answers the way
// --yes does (options[0]) and checks nothing was destroyed, then answers the destructive option explicitly and checks
// the action still runs.
//
// This file covers the audit-pull prompt. The push-side prompts (overwriting a platform version, deleting a
// platform-only file) ask over git now and are covered, with the same safe-first assertions, by GitDraftSync.test.js.
//
// The stand-in platform is test/support/ScriptSite.js. Dependency-free node script over the COMPILED dist/ (run via
// `npm test`).

const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert");
const { U, run, setup } = require("./support/ScriptSite");

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const LOCAL = "export const local = 1;\n";

/** A pulled script with one local edit, audited with pull; `answer` picks the prompt's answer. */
async function auditPull(answer) {
  const s = setup({ answer });
  await s.service.pull({ formulaUrl: s.url, workspacePath: s.workspace });
  const file = path.join(s.workspace, U, "MyScript", "draft", "main.ts");
  const platform = fs.readFileSync(file, "utf8");
  fs.writeFileSync(file, LOCAL);
  await s.service.auditPull({ filePath: file, workspacePath: s.workspace });
  assert.strictEqual(s.said.confirms.length, 1);
  return { asked: s.said.confirms[0], now: fs.readFileSync(file, "utf8"), platform };
}

test("audit-pull prompt: --yes keeps local edits, nothing is pulled", async () => {
  const { asked, now } = await auditPull((options) => options[0]);
  assert.deepStrictEqual(asked.how, { destructive: true, safeOption: "Cancel" });
  assert.deepStrictEqual(asked.options, ["Cancel", "Sync"], "the safe option comes first");
  assert.strictEqual(now, LOCAL);
});

test("audit-pull prompt: an explicit Sync takes the platform's copy of the confirmed files", async () => {
  const { now, platform } = await auditPull(() => "Sync");
  assert.notStrictEqual(platform, LOCAL);
  assert.strictEqual(now, platform);
});

run("DestructivePrompts", tests);
