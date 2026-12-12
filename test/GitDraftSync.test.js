// Behavioral spec for the git-mode script sync (src/script/GitSync.ts, GitIdentity.ts and executePush): pull, push,
// publish and audit of a script's draft folder through the platform's git proxy.
//
// The platform is a stand-in from the bsjs-git package's tests (GitProxyStub): real bare repos served over smart HTTP
// by `git http-backend` on loopback, with the proxy's gates (token auth, WEBDAV-mode scripts read-only) and a publish
// that fast-forwards master to draft. The draft folder is a real temp folder; only the platform is faked. Needs `git`
// on the PATH. Dependency-free node script over the COMPILED dist/ (run via `npm test`).
//
// What this pins:
//  - pull clones into `draft/`, fast-forwards later, keeps a local edit the platform also changed, restores missing files;
//  - a WEBDAV script is switched to git only after a confirmation whose safe answer is the default (what `--yes` gives),
//    and the switch is reported;
//  - push commits the working tree as the resolved author and pushes the draft branch; a snapshot push publishes and
//    reads back that master is at the published sha;
//  - platform edits are never overwritten without the one confirmation, safe option first, and a declined push sends nothing;
//  - a folder from before git (files, no repository) is bound to the repo by a push, and a deploy never binds it;
//  - the commit author comes from the explicit option, then git config, then the environment, else a clear error;
//  - with `build`, the platform builds the pushed commit (the stand-in writes output and, when clean, the manifest in
//    one build commit), the folder is fast-forwarded to it and a snapshot publishes it; executePush picks the build
//    by server version, maps the build's diagnostics to typeCheckErrors and takes no snapshot on a server that does
//    not build. Nothing compiles in core.

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { createStub } = require("../packages/bsjs-git/test/support/GitProxyStub");
const core = require("../dist/index.js");
const { pullDraft, pushDraft, auditDraft, GitSwitchDeclinedError } = require("../dist/script/GitSync.js");
const { resolveGitIdentity } = require("../dist/script/GitIdentity.js");
const { executePush } = require("../dist/script/push.js");
const { Err } = require("../dist/Err.js");

const bsjsGit = core.bsjsGit;
const AUTHOR = { name: "Ada Tester", email: "ada@example.test" };
const SCRIPT = { classid: "654015", seqnum: "1001" };
const REPO = "654015___1001";

let failures = 0;
const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

const noop = () => {};
const logger = { debug: noop, info: noop, warn: noop, error: noop };
const firstOption = (options) => options[0];
const pick = (label) => () => label;

/** A Prompt that records confirm() calls and warnings, and answers with `answer(options)` (default: what --yes does). */
function recordingPrompt(answer = firstOption) {
  const calls = [];
  const warnings = [];
  return {
    calls,
    warnings,
    confirm: async (message, options, opts) => {
      calls.push({ message, options, opts });
      return answer(options);
    },
    warn: (message) => warnings.push(message),
    info: noop,
    error: noop,
    popup: async () => {},
    inputBox: async () => undefined,
  };
}

function assertSafeFirst(call, safeOption, destructiveOption) {
  assert.strictEqual(call.opts && call.opts.destructive, true, "destructive must be true");
  assert.strictEqual(call.opts.safeOption, safeOption);
  assert.strictEqual(call.options[0], safeOption, "the safe option must come first");
  assert.ok(call.options.includes(destructiveOption), `"${destructiveOption}" must still be offered`);
}

const stub = createStub();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "b6p-core-git-"));
// An empty file to point GIT_CONFIG_GLOBAL / GIT_CONFIG_SYSTEM at. Not os.devNull: on Windows that is \\.\nul, which
// Git for Windows cannot open as a config file, so every `git config` read failed there.
const EMPTY_GIT_CONFIG = path.join(tmp, "empty.gitconfig");
fs.writeFileSync(EMPTY_GIT_CONFIG, "");
let baseUrl;
let n = 0;

function fakeCtx(prompt, extra = {}) {
  return {
    gitFs: fs,
    gitToken: async () => stub.TOKEN,
    gitEnv: {},
    prompt,
    logger,
    ...extra,
  };
}

/** A fresh draft folder (not yet created) and the target pointing at it. */
function targetFor(prompt, script = SCRIPT) {
  const draftPath = path.join(tmp, `ws${++n}`, "U100001", "MyScript", "draft");
  return { ctx: fakeCtx(prompt), script, baseUrl, draftPath };
}

const read = (target, rel) => fs.readFileSync(path.join(target.draftPath, ...rel.split("/")), "utf8");
const put = (target, rel, text) => {
  const file = path.join(target.draftPath, ...rel.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const sha512 = (text) => crypto.createHash("sha512").update(Buffer.from(text, "utf8")).digest("hex");
const bare = (name = REPO) => stub.repos.get(name).bare;
const remoteLog = (name = REPO, ref = "draft") => stub.git(bare(name), "log", "--format=%an|%s", ref).split("\n");
const remoteFile = (rel, name = REPO, ref = "draft") => stub.git(bare(name), "show", `${ref}:${rel}`);

/** Another person's clone of the script: pushes `files` to the platform's draft as a separate commit. */
async function platformEdit(files, name = REPO, message = "Edit on the platform") {
  const dir = path.join(tmp, `other${++n}`);
  fs.mkdirSync(dir);
  const [classid, seqnum] = name.split("___");
  const repo = new bsjsGit.ScriptRepo({
    fs,
    dir,
    script: { classid, seqnum },
    baseUrl,
    auth: { kind: "token", token: stub.TOKEN },
    author: { name: "Grace Other", email: "grace@example.test" },
  });
  await repo.clone();
  for (const [rel, text] of Object.entries(files)) {
    if (text === null) {
      await repo.removeFile(rel);
    } else {
      await repo.writeFile(rel, text);
    }
  }
  await repo.commit(message);
  await repo.push();
}

const PUSH = { message: "Edit from the CLI", author: AUTHOR, snapshot: false, adoptUnbound: true };

async function rejects(promise, check) {
  try {
    await promise;
  } catch (error) {
    check(error);
    return error;
  }
  assert.fail("expected the call to fail");
}

// ── pull ──────────────────────────────────────────────────────────────

test("pull into an empty folder clones the draft branch and keeps local-only files out of git", async () => {
  const target = targetFor(recordingPrompt());
  const outcome = await pullDraft(target);
  assert.deepStrictEqual(outcome, { keptLocalPaths: [], switchedToGit: false });
  assert.strictEqual(read(target, "main.ts"), "export const v = 1;\n");
  const exclude = fs.readFileSync(path.join(target.draftPath, ".git", "info", "exclude"), "utf8");
  assert.ok(exclude.includes(".DS_Store") && exclude.includes("*.b6p-tmp"));
});

test("a later pull fast-forwards; a local edit to a file the platform did not touch survives", async () => {
  const target = targetFor(recordingPrompt());
  await pullDraft(target);
  put(target, "notes.md", "mine\n");
  await platformEdit({ "main.ts": "export const v = 2;\n" });
  const outcome = await pullDraft(target);
  assert.deepStrictEqual(outcome.keptLocalPaths, []);
  assert.strictEqual(read(target, "main.ts"), "export const v = 2;\n");
  assert.strictEqual(read(target, "notes.md"), "mine\n");
});

test("a local edit to a file the platform also changed is kept and reported; the platform copy wins when confirmed", async () => {
  const target = targetFor(recordingPrompt());
  await pullDraft(target);
  put(target, "main.ts", "export const v = 'mine';\n");
  await platformEdit({ "main.ts": "export const v = 3;\n", "extra.ts": "export const e = 1;\n" });
  const kept = await pullDraft(target);
  assert.deepStrictEqual(kept.keptLocalPaths, [path.join(target.draftPath, "main.ts")]);
  assert.strictEqual(read(target, "main.ts"), "export const v = 'mine';\n");
  assert.strictEqual(read(target, "extra.ts"), "export const e = 1;\n", "other platform changes still arrive");

  const forced = await pullDraft(target, { overwrite: ["main.ts"] });
  assert.deepStrictEqual(forced.keptLocalPaths, []);
  assert.strictEqual(read(target, "main.ts"), "export const v = 3;\n");
});

test("a file the platform has that is missing locally comes back on pull, and audit reports it", async () => {
  stub.addRepo("654015___1101");
  const target = targetFor(recordingPrompt(), { classid: "654015", seqnum: "1101" });
  await pullDraft(target);
  fs.rmSync(path.join(target.draftPath, "main.ts"));
  put(target, "scratch.ts", "local only\n");
  const audit = await auditDraft(target);
  assert.deepStrictEqual(audit, { missingLocally: ["main.ts"], changed: [] });
  await pullDraft(target);
  assert.strictEqual(read(target, "main.ts"), "export const v = 1;\n");
});

test("audit lists what differs and says nothing about a folder that is not a git working copy yet", async () => {
  const target = targetFor(recordingPrompt());
  assert.strictEqual(await auditDraft(target), undefined);
  await pullDraft(target);
  assert.deepStrictEqual(await auditDraft(target), { missingLocally: [], changed: [] });
  put(target, "main.ts", "export const v = 'changed';\n");
  assert.deepStrictEqual(await auditDraft(target), { missingLocally: [], changed: ["main.ts"] });
});

test("pull of a WEBDAV script: declining the switch (--yes) leaves it alone; confirming switches it, one-way, and says so", async () => {
  stub.addRepo("654015___2001", { mode: "WEBDAV", hidden: true, files: { "app.ts": "export const a = 1;\n" } });
  const script = { classid: "654015", seqnum: "2001" };
  const prompt = recordingPrompt(firstOption);
  const declined = targetFor(prompt, script);
  await rejects(pullDraft(declined), (e) => assert.ok(e instanceof GitSwitchDeclinedError));
  assertSafeFirst(prompt.calls[0], "Cancel", "Switch to git");
  assert.ok(/cannot be undone/.test(prompt.calls[0].message));
  assert.strictEqual(stub.state.enableCalls, 0, "nothing was switched");
  assert.ok(!fs.existsSync(path.join(declined.draftPath, ".git")), "no half-made repository is left behind");

  const confirmedPrompt = recordingPrompt(pick("Switch to git"));
  const confirmed = targetFor(confirmedPrompt, script);
  const outcome = await pullDraft(confirmed);
  assert.strictEqual(outcome.switchedToGit, true);
  assert.strictEqual(read(confirmed, "app.ts"), "export const a = 1;\n");
  assert.strictEqual(stub.state.enableCalls, 1);

  stub.addRepo("654015___2002", { mode: "WEBDAV", hidden: true, files: { "app.ts": "export const a = 2;\n" } });
  const flagged = targetFor(recordingPrompt(), { classid: "654015", seqnum: "2002" });
  const viaFlag = await pullDraft(flagged, { enableGit: true });
  assert.strictEqual(viaFlag.switchedToGit, true);
});

// ── push ──────────────────────────────────────────────────────────────

test("push commits the working tree as the author and pushes the draft branch", async () => {
  const target = targetFor(recordingPrompt());
  await pullDraft(target);
  put(target, "main.ts", "export const v = 'pushed';\n");
  put(target, "lib/util.ts", "export const u = 1;\n");
  const outcome = await pushDraft(target, PUSH);
  assert.strictEqual(remoteFile("main.ts"), "export const v = 'pushed';");
  assert.strictEqual(remoteFile("lib/util.ts"), "export const u = 1;");
  assert.strictEqual(remoteLog()[0], "Ada Tester|Edit from the CLI");
  assert.strictEqual(outcome.commitSha, stub.git(bare(), "rev-parse", "draft"));
  assert.deepStrictEqual([outcome.switchedToGit, outcome.keptPlatformOnly, outcome.publish], [false, [], undefined]);
});

test("a second push with nothing new commits nothing and reports the head already on the platform", async () => {
  const target = targetFor(recordingPrompt());
  await pullDraft(target);
  put(target, "a.ts", "export {};\n");
  const first = await pushDraft(target, PUSH);
  const before = remoteLog().length;
  const second = await pushDraft(target, PUSH);
  assert.strictEqual(second.commitSha, first.commitSha);
  assert.strictEqual(remoteLog().length, before);
});

test("a snapshot push publishes and reads back that master is at the published sha", async () => {
  const target = targetFor(recordingPrompt());
  await pullDraft(target);
  put(target, "main.ts", "export const v = 'live';\n");
  const outcome = await pushDraft(target, { ...PUSH, snapshot: true });
  const master = stub.git(bare(), "rev-parse", "master");
  assert.deepStrictEqual(outcome.publish, {
    publishedSha: master,
    error: null,
    refusal: null,
    liveVerified: true,
    liveMismatches: [],
  });
  assert.strictEqual(outcome.publish.publishedSha, outcome.commitSha);
  assert.strictEqual(remoteFile("main.ts", REPO, "master"), "export const v = 'live';");
});

test("a refused publish comes back as publish.error: the draft stays pushed", async () => {
  stub.addRepo("654015___3001");
  stub.repos.get("654015___3001").refusePublish = "no entrypoint";
  const target = targetFor(recordingPrompt(), { classid: "654015", seqnum: "3001" });
  await pullDraft(target);
  put(target, "main.ts", "export const v = 'x';\n");
  const outcome = await pushDraft(target, { ...PUSH, snapshot: true });
  assert.strictEqual(outcome.publish.publishedSha, null);
  assert.ok(outcome.publish.error && outcome.publish.error.length > 0);
  assert.strictEqual(outcome.commitSha, stub.git(bare("654015___3001"), "rev-parse", "draft"));
});

test("platform edit since the last sync: --yes declines before anything is pushed, naming the files, safe option first", async () => {
  stub.addRepo("654015___4001");
  const script = { classid: "654015", seqnum: "4001" };
  const prompt = recordingPrompt(firstOption);
  const target = targetFor(prompt, script);
  await pullDraft(target);
  await platformEdit({ "main.ts": "export const v = 'theirs';\n" }, "654015___4001");
  const before = stub.git(bare("654015___4001"), "rev-parse", "draft");
  put(target, "main.ts", "export const v = 'mine';\n");
  await rejects(pushDraft(target, PUSH), (e) =>
    assert.ok(
      e instanceof Err.OverwriteDeclinedError &&
        e.message.includes("before pushing anything") &&
        !/answer|--yes|flag/i.test(e.message) &&
        JSON.stringify(e.paths) === JSON.stringify(["main.ts"]),
      String(e && e.message)
    )
  );
  assert.strictEqual(prompt.calls.length, 1);
  assertSafeFirst(prompt.calls[0], "Cancel", "Overwrite all");
  assert.strictEqual(stub.git(bare("654015___4001"), "rev-parse", "draft"), before, "nothing was pushed");
});

test("an explicit Overwrite all pushes a merge commit: the platform's history is kept, its file replaced", async () => {
  stub.addRepo("654015___4002");
  const script = { classid: "654015", seqnum: "4002" };
  const target = targetFor(recordingPrompt(pick("Overwrite all")), script);
  await pullDraft(target);
  await platformEdit({ "main.ts": "export const v = 'theirs';\n" }, "654015___4002", "Their edit");
  put(target, "main.ts", "export const v = 'mine';\n");
  await pushDraft(target, PUSH);
  assert.strictEqual(remoteFile("main.ts", "654015___4002"), "export const v = 'mine';");
  const log = remoteLog("654015___4002");
  assert.ok(log.includes("Grace Other|Their edit"), "their commit is still in the history");
  assert.strictEqual(stub.git(bare("654015___4002"), "rev-list", "--parents", "-n", "1", "draft").split(" ").length, 3);
});

test("paths the caller confirmed up front are not asked about", async () => {
  stub.addRepo("654015___4003");
  const prompt = recordingPrompt(firstOption);
  const target = targetFor(prompt, { classid: "654015", seqnum: "4003" });
  await pullDraft(target);
  await platformEdit({ "main.ts": "export const v = 'theirs';\n" }, "654015___4003");
  put(target, "main.ts", "export const v = 'mine';\n");
  await pushDraft(target, { ...PUSH, preConfirmed: ["./main.ts"] });
  assert.deepStrictEqual(prompt.calls, []);
  assert.strictEqual(remoteFile("main.ts", "654015___4003"), "export const v = 'mine';");
});

test("a platform file added since the last sync that has no local copy: --yes keeps it (and reports it); Yes drops it", async () => {
  for (const [id, answer, expectKept] of [
    ["4004", firstOption, true],
    ["4005", pick("Yes"), false],
  ]) {
    const name = `654015___${id}`;
    stub.addRepo(name);
    const prompt = recordingPrompt(answer);
    const target = targetFor(prompt, { classid: "654015", seqnum: id });
    await pullDraft(target);
    await platformEdit({ "added.ts": "export const added = 1;\n" }, name);
    put(target, "mine.ts", "export const mine = 1;\n");
    const outcome = await pushDraft(target, PUSH);
    assertSafeFirst(prompt.calls[0], "No", "Yes");
    if (expectKept) {
      assert.deepStrictEqual(outcome.keptPlatformOnly, ["added.ts"]);
      assert.strictEqual(remoteFile("added.ts", name), "export const added = 1;");
      assert.ok(prompt.warnings.some((w) => w.includes("added.ts")));
    } else {
      assert.deepStrictEqual(outcome.keptPlatformOnly, []);
      assert.throws(() => remoteFile("added.ts", name));
    }
    assert.strictEqual(remoteFile("mine.ts", name), "export const mine = 1;");
  }
});

test("a prompt that throws (no answer at all) keeps the platform-only file", async () => {
  stub.addRepo("654015___4006");
  const prompt = recordingPrompt();
  const target = targetFor(prompt, { classid: "654015", seqnum: "4006" });
  await pullDraft(target);
  await platformEdit({ "added.ts": "export const added = 1;\n" }, "654015___4006");
  put(target, "mine.ts", "x\n");
  prompt.confirm = async () => {
    throw new Error("end of input");
  };
  const outcome = await pushDraft(target, PUSH);
  assert.deepStrictEqual(outcome.keptPlatformOnly, ["added.ts"]);
});

test("a draft clone with core.autocrlf on is refused by push and pull before any prompt or file write", async () => {
  stub.addRepo("654015___4199");
  const prompt = recordingPrompt();
  const target = targetFor(prompt, { classid: "654015", seqnum: "4199" });
  await pullDraft(target);
  await platformEdit({ "added.ts": "export const added = 1;\n" }, "654015___4199");
  put(target, "mine.ts", "x\n");
  stub.git(target.draftPath, "config", "core.autocrlf", "input");
  for (const call of [() => pushDraft(target, PUSH), () => pullDraft(target)]) {
    await rejects(call(), (error) => assert.ok(error instanceof bsjsGit.GitAutocrlfError, String(error)));
  }
  assert.strictEqual(prompt.calls.length, 0, "nothing was asked");
  assert.ok(!fs.existsSync(path.join(target.draftPath, "added.ts")), "the platform's file was not copied in");
});

test("a local deletion of a tracked file the platform did not touch is pushed as a deletion, with no prompt", async () => {
  stub.addRepo("654015___4007", { files: { "main.ts": "a\n", "old.ts": "b\n" } });
  const prompt = recordingPrompt();
  const target = targetFor(prompt, { classid: "654015", seqnum: "4007" });
  await pullDraft(target);
  fs.rmSync(path.join(target.draftPath, "old.ts"));
  await pushDraft(target, PUSH);
  assert.deepStrictEqual(prompt.calls, []);
  assert.throws(() => remoteFile("old.ts", "654015___4007"));
});

// ── scripts still on WebDAV, and folders from before git ──────────────

test("a folder from before git (files, no repository) is bound to the repo by a push; the switch is reported", async () => {
  stub.addRepo("654015___5001", { mode: "WEBDAV", files: { "main.ts": "export const v = 1;\n" } });
  const prompt = recordingPrompt();
  const target = targetFor(prompt, { classid: "654015", seqnum: "5001" });
  put(target, "main.ts", "export const v = 'edited before git';\n");
  put(target, "extra.ts", "export {};\n");
  // The pre-git sync recorded what main.ts held when it was last pulled: the platform still holds it.
  const lastSynced = async (rel) => (rel === "main.ts" ? sha512("export const v = 1;\n") : null);
  const outcome = await pushDraft(target, { ...PUSH, lastSynced, enableGit: true });
  assert.strictEqual(outcome.switchedToGit, true);
  assert.strictEqual(stub.state.enableCalls >= 1, true);
  assert.deepStrictEqual(prompt.calls, [], "a local edit over an unchanged platform file asks nothing");
  assert.ok(fs.existsSync(path.join(target.draftPath, ".git")));
  assert.strictEqual(remoteFile("main.ts", "654015___5001"), "export const v = 'edited before git';");
  assert.strictEqual(remoteFile("extra.ts", "654015___5001"), "export {};");
});

test("a pre-git folder whose file the platform changed since the last sync asks before overwriting it", async () => {
  stub.addRepo("654015___5002", { files: { "main.ts": "platform now\n" } });
  const prompt = recordingPrompt(firstOption);
  const target = targetFor(prompt, { classid: "654015", seqnum: "5002" });
  put(target, "main.ts", "export const v = 'mine';\n");
  const lastSynced = async () => sha512("what it was when pulled\n");
  await rejects(pushDraft(target, { ...PUSH, lastSynced }), (e) => assert.ok(e instanceof Err.OverwriteDeclinedError));
  assertSafeFirst(prompt.calls[0], "Cancel", "Overwrite all");
});

test("pulling a pre-git folder binds it: its unedited files take the platform copy, its edited ones are kept", async () => {
  stub.addRepo("654015___5003", {
    files: { "same.ts": "same\n", "stale.ts": "platform\n", "edited.ts": "platform\n" },
  });
  const target = targetFor(recordingPrompt(), { classid: "654015", seqnum: "5003" });
  put(target, "same.ts", "same\n");
  put(target, "stale.ts", "old platform copy\n");
  put(target, "edited.ts", "my edit\n");
  const lastSynced = async (rel) =>
    rel === "stale.ts" ? sha512("old platform copy\n") : rel === "edited.ts" ? sha512("platform base\n") : null;
  const outcome = await pullDraft(target, { lastSynced });
  assert.deepStrictEqual(outcome.keptLocalPaths, [path.join(target.draftPath, "edited.ts")]);
  assert.strictEqual(read(target, "stale.ts"), "platform\n");
  assert.strictEqual(read(target, "edited.ts"), "my edit\n");
  assert.ok(fs.existsSync(path.join(target.draftPath, ".git")));
});

test("a deploy (adoptUnbound: false) pushes the folder's files to the target through a scratch clone and leaves the folder unbound", async () => {
  stub.addRepo("654015___6001", { files: { "main.ts": "old target\n", "gone.ts": "x\n" } });
  const prompt = recordingPrompt(pick("Overwrite all"));
  const target = targetFor(prompt, { classid: "654015", seqnum: "6001" });
  put(target, "main.ts", "export const v = 'deployed';\n");
  put(target, ".gitignore", "ignored.txt\n");
  put(target, "ignored.txt", "never\n");
  const outcome = await pushDraft(target, { ...PUSH, adoptUnbound: false });
  assert.strictEqual(remoteFile("main.ts", "654015___6001"), "export const v = 'deployed';");
  assert.strictEqual(remoteFile(".gitignore", "654015___6001"), "ignored.txt");
  assert.throws(() => remoteFile("ignored.txt", "654015___6001"));
  assert.ok(!fs.existsSync(path.join(target.draftPath, ".git")), "the source folder was not bound to the target");
  assert.ok(outcome.commitSha);
  // gone.ts is on the platform only: the prompt answered Overwrite all to the first question; the delete question
  // got the same (not Yes), so it is kept.
  assert.deepStrictEqual(outcome.keptPlatformOnly, ["gone.ts"]);
});

// ── author ────────────────────────────────────────────────────────────

test("the author is the explicit one, then git config, then the environment, else a clear error", async () => {
  const reader = (values) => async (_dir, key) => values[key];
  const config = { "user.name": "Config Name", "user.email": "config@example.test" };
  const env = { GIT_AUTHOR_NAME: "Env Name", GIT_AUTHOR_EMAIL: "env@example.test" };
  const explicit = { name: "Explicit", email: "explicit@example.test" };
  assert.deepStrictEqual(
    await resolveGitIdentity({ explicit, dir: tmp, env, readGitConfig: reader(config) }),
    explicit
  );
  assert.deepStrictEqual(await resolveGitIdentity({ dir: tmp, env, readGitConfig: reader(config) }), {
    name: "Config Name",
    email: "config@example.test",
  });
  assert.deepStrictEqual(
    await resolveGitIdentity({ dir: tmp, env, readGitConfig: reader({ "user.name": "Only Name" }) }),
    {
      name: "Env Name",
      email: "env@example.test",
    }
  );
  assert.deepStrictEqual(
    await resolveGitIdentity({
      dir: tmp,
      env: { GIT_COMMITTER_NAME: "Committer", GIT_COMMITTER_EMAIL: "c@example.test" },
      readGitConfig: reader({}),
    }),
    { name: "Committer", email: "c@example.test" }
  );
  await rejects(resolveGitIdentity({ dir: tmp, env: {}, readGitConfig: reader({}) }), (e) => {
    assert.ok(e instanceof bsjsGit.GitIdentityError);
    assert.ok(/No commit author found/.test(e.message));
    assert.ok(!/unknown/i.test(e.message));
  });
  await rejects(resolveGitIdentity({ explicit: { name: "x", email: " " }, dir: tmp, env }), (e) =>
    assert.ok(e instanceof bsjsGit.GitIdentityError)
  );
});

test("the default git config reader asks git itself (global config included)", async () => {
  const globalConfig = path.join(tmp, "gitconfig");
  fs.writeFileSync(globalConfig, "[user]\n\tname = Global Person\n\temail = global@example.test\n");
  const saved = { global: process.env.GIT_CONFIG_GLOBAL, system: process.env.GIT_CONFIG_SYSTEM };
  process.env.GIT_CONFIG_GLOBAL = globalConfig;
  process.env.GIT_CONFIG_SYSTEM = EMPTY_GIT_CONFIG;
  try {
    assert.deepStrictEqual(await resolveGitIdentity({ dir: tmp, env: {} }), {
      name: "Global Person",
      email: "global@example.test",
    });
  } finally {
    for (const [key, value] of [
      ["GIT_CONFIG_GLOBAL", saved.global],
      ["GIT_CONFIG_SYSTEM", saved.system],
    ]) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
});

// ── executePush: the result b6p-cli consumes ──────────────────────────

/**
 * A ScriptContext fake enough for executePush over a real draft folder. `version` is what the server's
 * /appinfo/version answers (default `dev`, which builds).
 */
function pushContext(prompt, scriptId, version = "dev") {
  const [classid, seqnum] = scriptId.split("___");
  const parents = (id) =>
    id.startsWith("530001___")
      ? [{ id: "media-library" }]
      : [{ id: `${classid}___${seqnum}`, displayName: "MyScript" }];
  const csrfFetch = async (_url, init) => {
    // Web 26.12.07.00 types `childId` `TopId!`: the id rides as a literal, never a `String!` variable.
    const { query } = JSON.parse(init.body);
    assert.doesNotMatch(query, /\$id: *String/);
    const id = /parents\(childId: "([^"]+)"\)/.exec(query)[1];
    return new Response(JSON.stringify({ data: { parents: parents(id) } }), { status: 200 });
  };
  const rawFs = {
    exists: async (uri) => fs.existsSync(uri.fsPath),
    readDirectory: async (uri) =>
      fs.readdirSync(uri.fsPath, { withFileTypes: true }).map((e) => [e.name, e.isDirectory() ? "directory" : "file"]),
    findFiles: async () => [],
    stat: async (uri) => {
      const s = fs.statSync(uri.fsPath);
      return { type: s.isDirectory() ? "directory" : "file", mtime: s.mtimeMs, ctime: s.ctimeMs, size: s.size };
    },
  };
  const metadata = { pushPullRecords: [] };
  return {
    ...fakeCtx(prompt),
    fs: rawFs,
    sessionManager: {
      csrfFetch,
      fetch: async (url) =>
        String(url).endsWith("/appinfo/version")
          ? new Response(version, { status: 200 })
          : new Response("not found", { status: 404 }),
    },
    scriptMetadataStore: {
      whenReady: async () => {},
      findByScriptName: () => metadata,
      upsert: async () => {},
    },
    isDebugMode: () => false,
  };
}

test("executePush (plain): the result carries commitSha, no publishedSha, and no historyRecorded", async () => {
  const prompt = recordingPrompt();
  const rootPath = path.join(tmp, `ws${++n}`, "U100001", "MyScript");
  const draftPath = path.join(rootPath, "draft");
  const ctx = pushContext(prompt, REPO);
  const target = { ctx, script: SCRIPT, baseUrl, draftPath };
  await pullDraft(target);
  fs.writeFileSync(path.join(draftPath, "main.ts"), "export const v = 'via executePush';\n");
  const result = await executePush({
    ctx,
    targetUrl: `${baseUrl}files/100001/`,
    rootPath,
    snapshot: false,
    message: "Via executePush",
    author: AUTHOR,
  });
  assert.deepStrictEqual(Object.keys(result).sort(), [
    "build",
    "buildCommitSha",
    "buildError",
    "buildErrorKind",
    "buildErrorReason",
    "buildFastForward",
    "buildIncomplete",
    "buildVouched",
    "commitSha",
    "keptPlatformOnly",
    "liveMismatches",
    "liveVerified",
    "publishError",
    "publishRefusal",
    "publishedSha",
    "pushed",
    "route",
    "snapshotRefused",
    "switchedToGit",
    "typeCheckDiagnostics",
    "typeCheckErrors",
  ]);
  assert.strictEqual(result.pushed, true);
  assert.strictEqual(result.commitSha, stub.git(bare(), "rev-parse", "draft"));
  assert.strictEqual(result.publishedSha, null);
  assert.strictEqual(result.liveVerified, null);
  assert.strictEqual(remoteLog()[0], "Ada Tester|Via executePush");
});

test("executePush without any author fails before touching the platform or the folder", async () => {
  const prompt = recordingPrompt();
  const rootPath = path.join(tmp, `ws${++n}`, "U100001", "MyScript");
  fs.mkdirSync(path.join(rootPath, "draft"), { recursive: true });
  fs.writeFileSync(path.join(rootPath, "draft", "a.ts"), "x\n");
  const ctx = { ...pushContext(prompt, REPO), gitEnv: {} };
  const savedGlobal = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = EMPTY_GIT_CONFIG;
  const savedSystem = process.env.GIT_CONFIG_SYSTEM;
  process.env.GIT_CONFIG_SYSTEM = EMPTY_GIT_CONFIG;
  const gqlBefore = stub.state.gqlRequests;
  try {
    await rejects(executePush({ ctx, targetUrl: `${baseUrl}files/100001/`, rootPath, snapshot: false }), (e) =>
      assert.ok(e instanceof bsjsGit.GitIdentityError, String(e && e.message))
    );
  } finally {
    for (const [key, value] of [
      ["GIT_CONFIG_GLOBAL", savedGlobal],
      ["GIT_CONFIG_SYSTEM", savedSystem],
    ]) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
  assert.strictEqual(stub.state.gqlRequests, gqlBefore);
  assert.ok(!fs.existsSync(path.join(rootPath, "draft", ".git")));
});

test("executePush on an empty draft folder pushes nothing and says so in the result", async () => {
  const prompt = recordingPrompt();
  const rootPath = path.join(tmp, `ws${++n}`, "U100001", "MyScript");
  fs.mkdirSync(path.join(rootPath, "draft"), { recursive: true });
  const result = await executePush({
    ctx: pushContext(prompt, REPO),
    targetUrl: `${baseUrl}files/100001/`,
    rootPath,
    snapshot: false,
    author: AUTHOR,
  });
  assert.deepStrictEqual([result.pushed, result.commitSha, result.publishedSha], [false, null, null]);
});

// ── review follow-ups ─────────────────────────────────────────────────

const { legacyIgnoreRulesForDraft, GitWrongBranchError, GitStagedChangesError } = require("../dist/script/GitSync.js");
const { ScriptService } = require("../dist/script/ScriptService.js");

function trySymlink(target, link) {
  try {
    fs.symlinkSync(target, link);
    return true;
  } catch {
    return false; // no permission to create links here (some Windows set-ups): nothing to test
  }
}

test("1. consents come before anything is installed: a cancelled overwrite leaves the folder without a .git, and the retry asks again", async () => {
  stub.addRepo("654015___9001", { mode: "WEBDAV", files: { "main.ts": "platform copy\n" } });
  const asked = [];
  const prompt = recordingPrompt((options) => {
    asked.push(options[0]);
    return options[0] === "Cancel" && options.includes("Switch to git") ? "Switch to git" : options[0];
  });
  const target = targetFor(prompt, { classid: "654015", seqnum: "9001" });
  put(target, "main.ts", "export const v = 'mine';\n");
  const declined = recordingPrompt(firstOption);
  const first = { ...target, ctx: { ...target.ctx, prompt: declined } };
  await rejects(pushDraft(first, PUSH), (e) => assert.ok(e instanceof GitSwitchDeclinedError));
  assert.strictEqual(stub.repos.get("654015___9001").mode, "WEBDAV", "a declined switch switches nothing");
  assert.ok(!fs.existsSync(path.join(target.draftPath, ".git")));

  await rejects(pushDraft(target, PUSH), (e) => assert.ok(e instanceof Err.OverwriteDeclinedError));
  assert.ok(!fs.existsSync(path.join(target.draftPath, ".git")), "no .git was installed by a cancelled push");
  assert.ok(!fs.existsSync(path.join(path.dirname(target.draftPath), ".b6p-adopt")), "the scratch clone is gone");
  assert.strictEqual(read(target, "main.ts"), "export const v = 'mine';\n");
  const askedOverwrite = prompt.calls.filter((c) => c.options.includes("Overwrite all")).length;
  await rejects(pushDraft(target, PUSH), (e) => assert.ok(e instanceof Err.OverwriteDeclinedError));
  assert.strictEqual(
    prompt.calls.filter((c) => c.options.includes("Overwrite all")).length,
    askedOverwrite + 1,
    "the retry asks again"
  );
});

test("2. a draft folder with another branch checked out is refused: nothing is committed, no commitSha is reported", async () => {
  stub.addRepo("654015___9002");
  const target = targetFor(recordingPrompt(), { classid: "654015", seqnum: "9002" });
  await pullDraft(target);
  stub.git(target.draftPath, "checkout", "-q", "-b", "feature");
  put(target, "new.ts", "x\n");
  const before = stub.git(bare("654015___9002"), "rev-parse", "draft");
  await rejects(pushDraft(target, PUSH), (e) => assert.ok(e instanceof GitWrongBranchError, String(e && e.message)));
  assert.strictEqual(
    stub.git(target.draftPath, "rev-list", "--count", "feature"),
    stub.git(target.draftPath, "rev-list", "--count", "draft"),
    "feature was not advanced"
  );
  assert.strictEqual(stub.git(bare("654015___9002"), "rev-parse", "draft"), before);
});

test("3. the old script-root .gitignore rules carry over: an ignored secret is never committed (push and deploy)", async () => {
  assert.deepStrictEqual(
    legacyIgnoreRulesForDraft("# c\ndraft/secret.txt\n**/*.key\n!draft/keep.key\n/declarations/x\n*.log\n.DS_Store\n"),
    ["/secret.txt", "**/*.key", "!/keep.key"]
  );
  for (const [id, adopt] of [
    ["9003", true],
    ["9004", false],
  ]) {
    stub.addRepo(`654015___${id}`);
    const target = targetFor(recordingPrompt(pick("Overwrite all")), { classid: "654015", seqnum: id });
    fs.mkdirSync(path.dirname(target.draftPath), { recursive: true });
    fs.writeFileSync(
      path.join(path.dirname(target.draftPath), ".gitignore"),
      "**/.DS_Store\ndraft/secret.txt\n**/*.key\n"
    );
    if (adopt) {
      await pullDraft(target);
    }
    put(target, "secret.txt", "api-key\n");
    put(target, "deep/server.key", "private\n");
    put(target, "ok.ts", "export {};\n");
    await pushDraft(target, { ...PUSH, adoptUnbound: adopt });
    assert.strictEqual(remoteFile("ok.ts", `654015___${id}`), "export {};");
    assert.throws(() => remoteFile("secret.txt", `654015___${id}`), `${id}: secret.txt must not be committed`);
    assert.throws(() => remoteFile("deep/server.key", `654015___${id}`), `${id}: *.key must not be committed`);
  }
});

test("4. symlinks are never followed out of the draft folder (deploy reads, pull writes)", async () => {
  stub.addRepo("654015___9005");
  const target = targetFor(recordingPrompt(pick("Overwrite all")), { classid: "654015", seqnum: "9005" });
  const outside = path.join(tmp, `outside${++n}`);
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "secret.txt"), "outside\n");
  put(target, "main.ts", "export {};\n");
  if (
    !trySymlink(outside, path.join(target.draftPath, "linkdir")) ||
    !trySymlink(path.join(outside, "secret.txt"), path.join(target.draftPath, "linkfile"))
  ) {
    return;
  }
  const warnings = target.ctx.prompt.warnings;
  await pushDraft(target, { ...PUSH, adoptUnbound: false });
  assert.throws(() => remoteFile("linkfile", "654015___9005"));
  assert.throws(() => remoteFile("linkdir/secret.txt", "654015___9005"));
  assert.ok(warnings.some((w) => /symbolic link/.test(w) && w.includes("linkfile")));

  // A pull whose incoming file would be written through a link is refused, and nothing lands outside.
  stub.addRepo("654015___9006");
  const pulled = targetFor(recordingPrompt(), { classid: "654015", seqnum: "9006" });
  await pullDraft(pulled);
  await platformEdit({ "evil/x.txt": "pwned\n" }, "654015___9006");
  if (!trySymlink(outside, path.join(pulled.draftPath, "evil"))) {
    return;
  }
  await rejects(pullDraft(pulled), (e) => assert.ok(e instanceof core.GitSymlinkError));
  assert.ok(!fs.existsSync(path.join(outside, "x.txt")));
});

test("5. a pull refuses to discard index-only changes, and keeps an ignored local file the platform started tracking", async () => {
  stub.addRepo("654015___9007");
  const target = targetFor(recordingPrompt(), { classid: "654015", seqnum: "9007" });
  await pullDraft(target);
  put(target, "main.ts", "export const staged = 1;\n");
  stub.git(target.draftPath, "add", "main.ts");
  put(target, "main.ts", "export const edited = 2;\n");
  await platformEdit({ "other.ts": "o\n" }, "654015___9007");
  await rejects(pullDraft(target), (e) => assert.ok(e instanceof GitStagedChangesError && e.paths.includes("main.ts")));
  assert.strictEqual(read(target, "main.ts"), "export const edited = 2;\n", "nothing was changed");
  assert.ok(!fs.existsSync(path.join(target.draftPath, "other.ts")));
  stub.git(target.draftPath, "reset", "-q");

  fs.appendFileSync(path.join(target.draftPath, ".git", "info", "exclude"), "local.txt\n");
  put(target, "local.txt", "mine\n");
  await platformEdit({ "local.txt": "theirs\n" }, "654015___9007");
  const outcome = await pullDraft(target);
  assert.ok(outcome.keptLocalPaths.includes(path.join(target.draftPath, "local.txt")));
  assert.strictEqual(read(target, "local.txt"), "mine\n");
  assert.strictEqual(read(target, "other.ts"), "o\n", "the rest of the platform's changes still arrived");
});

test("6. a file the platform deleted is not resurrected by a push without the confirmation", async () => {
  stub.addRepo("654015___9008", { files: { "main.ts": "a\n", "old.ts": "b\n" } });
  const prompt = recordingPrompt(firstOption);
  const target = targetFor(prompt, { classid: "654015", seqnum: "9008" });
  await pullDraft(target);
  await platformEdit({ "old.ts": null }, "654015___9008", "Delete old");
  put(target, "main.ts", "export const v = 'mine';\n");
  await rejects(pushDraft(target, PUSH), (e) => {
    assert.ok(e instanceof Err.OverwriteDeclinedError);
    assert.deepStrictEqual(e.paths, ["old.ts"]);
    assert.ok(/deleted on the platform/.test(e.message));
  });
  assertSafeFirst(prompt.calls[0], "Cancel", "Overwrite all");
  assert.throws(() => remoteFile("old.ts", "654015___9008"), "still deleted on the platform");
  const yes = targetFor(recordingPrompt(pick("Overwrite all")), { classid: "654015", seqnum: "9008" });
  await pullDraft(yes);
  assert.ok(!fs.existsSync(path.join(yes.draftPath, "old.ts")), "a pull deletes it");
});

test("7. a read-only mirror bound to a WEBDAV script: the push asks for the switch (decline changes nothing), then pushes", async () => {
  stub.addRepo("654015___9009", { mode: "WEBDAV", files: { "main.ts": "a\n" } });
  const target = targetFor(recordingPrompt(firstOption), { classid: "654015", seqnum: "9009" });
  fs.mkdirSync(target.draftPath, { recursive: true });
  const mirror = new bsjsGit.ScriptRepo({
    fs,
    dir: target.draftPath,
    script: target.script,
    baseUrl,
    auth: { kind: "token", token: stub.TOKEN },
  });
  await mirror.clone();
  put(target, "main.ts", "export const v = 'edited the mirror';\n");
  const before = stub.state.enableCalls;
  await rejects(pushDraft(target, PUSH), (e) => assert.ok(e instanceof GitSwitchDeclinedError));
  assert.strictEqual(stub.state.enableCalls, before);
  const outcome = await pushDraft(target, { ...PUSH, enableGit: true });
  assert.strictEqual(outcome.switchedToGit, true);
  assert.strictEqual(remoteFile("main.ts", "654015___9009"), "export const v = 'edited the mirror';");
});

test("8. deploy uses real git ignore semantics: a negated pattern keeps its file", async () => {
  stub.addRepo("654015___9010");
  const target = targetFor(recordingPrompt(pick("Overwrite all")), { classid: "654015", seqnum: "9010" });
  put(target, ".gitignore", "*.txt\n!keep.txt\n");
  put(target, "a.txt", "drop\n");
  put(target, "keep.txt", "keep\n");
  put(target, "main.ts", "export {};\n");
  await pushDraft(target, { ...PUSH, adoptUnbound: false });
  assert.strictEqual(remoteFile("keep.txt", "654015___9010"), "keep");
  assert.throws(() => remoteFile("a.txt", "654015___9010"));
});

test("9. a confirmed audit-pull overwrite takes the fetched platform copy, not the local branch's", async () => {
  stub.addRepo("654015___9011", { files: { "main.ts": "platform\n" } });
  const target = targetFor(recordingPrompt(), { classid: "654015", seqnum: "9011" });
  await pullDraft(target);
  const local = await openRepoFor(target);
  put(target, "main.ts", "local commit\n");
  await local.commit("local only", AUTHOR);
  const outcome = await pullDraft(target, { overwrite: ["main.ts"] });
  assert.deepStrictEqual(outcome.keptLocalPaths, []);
  assert.strictEqual(read(target, "main.ts"), "platform\n");
});

async function openRepoFor(target) {
  return new bsjsGit.ScriptRepo({
    fs,
    dir: target.draftPath,
    script: target.script,
    baseUrl,
    auth: { kind: "token", token: stub.TOKEN },
    author: AUTHOR,
  });
}

test("10. a garbled publish answer after a successful push keeps the partial result: commitSha and publish.error", async () => {
  stub.addRepo("654015___9012");
  stub.repos.get("654015___9012").garblePublish = true;
  const target = targetFor(recordingPrompt(), { classid: "654015", seqnum: "9012" });
  await pullDraft(target);
  put(target, "main.ts", "export const v = 'x';\n");
  const outcome = await pushDraft(target, { ...PUSH, snapshot: true });
  assert.strictEqual(outcome.commitSha, stub.git(bare("654015___9012"), "rev-parse", "draft"));
  assert.strictEqual(outcome.publish.publishedSha, null);
  assert.ok(outcome.publish.error);
});

test("11. pullCurrent passes enableGit through to pull", async () => {
  const service = new ScriptService({ logger, prompt: recordingPrompt() });
  const pulls = [];
  service.deriveBaseUrl = async () => "https://org.bluestep.net/files/1/";
  service.pull = async (opts) => {
    pulls.push(opts);
    return null;
  };
  await service.pullCurrent({ filePath: path.join(tmp, "f"), workspacePath: tmp, enableGit: true });
  assert.strictEqual(pulls[0].enableGit, true);
});

test("12. a snapshot push publishes the draft commit it pushed (the publish names it: expectedDraftSha)", async () => {
  stub.addRepo("654015___9013");
  const target = targetFor(recordingPrompt(), { classid: "654015", seqnum: "9013" });
  await pullDraft(target);
  put(target, "main.ts", "export const v = 'named';\n");
  const outcome = await pushDraft(target, { ...PUSH, snapshot: true });
  assert.strictEqual(stub.state.publishInputs.at(-1).expectedDraftSha, outcome.commitSha);
  assert.strictEqual(outcome.publish.publishedSha, outcome.commitSha);
});

test("deploy returns a result per target: a target failing on identity does not hide the one that succeeded, and no success is printed", async () => {
  const prompt = recordingPrompt();
  const errors = [];
  prompt.error = (m) => errors.push(m);
  const infos = [];
  prompt.info = (m) => infos.push(m);
  const config = JSON.stringify({
    sourceRootPath: tmp,
    targets: [{ url: "https://a.example.test/files/1/", snapshot: true }, { url: "https://b.example.test/files/2/" }],
  });
  const ctx = {
    ...fakeCtx(prompt),
    fs: { exists: async () => true, readFile: async () => Buffer.from(config) },
  };
  const service = new ScriptService(ctx);
  service.push = async (opts) => {
    if (opts.targetUrl.includes("//b.")) {
      throw new bsjsGit.GitIdentityError("No commit author found");
    }
    return {
      pushed: true,
      commitSha: "a".repeat(40),
      publishedSha: "a".repeat(40),
      publishError: null,
      switchedToGit: false,
    };
  };
  const results = await service.deploy({ configPath: path.join(tmp, "deploy.json") });
  assert.strictEqual(results.length, 2);
  assert.deepStrictEqual(results[0], {
    target: "https://a.example.test/files/1/",
    pushed: true,
    commitSha: "a".repeat(40),
    publishedSha: "a".repeat(40),
    publishError: null,
    publishRefusal: null,
    buildCommitSha: null,
    buildVouched: null,
    buildError: null,
    buildErrorKind: null,
    buildErrorReason: null,
    buildIncomplete: null,
    buildFastForward: null,
    snapshotRefused: null,
    typeCheckDiagnostics: null,
    typeCheckErrors: [],
    switchedToGit: false,
  });
  assert.strictEqual(results[1].pushed, false);
  assert.ok(results[1].error instanceof bsjsGit.GitIdentityError);
  assert.ok(!infos.some((m) => /Deploy complete/.test(m)), "no success while a target failed");
  assert.ok(errors.some((m) => m.includes("1 of 2") && m.includes("https://b.example.test/files/2/")));
});

test("a declined overwrite after the switch says the switch stands (OverwriteDeclinedError.switchedToGit), and so does a deploy target result", async () => {
  stub.addRepo("654015___9101", { mode: "WEBDAV", files: { "main.ts": "platform copy\n" } });
  const target = targetFor(recordingPrompt(firstOption), { classid: "654015", seqnum: "9101" });
  put(target, "main.ts", "export const v = 'mine';\n");
  await rejects(pushDraft(target, { ...PUSH, enableGit: true }), (e) => {
    assert.ok(e instanceof Err.OverwriteDeclinedError);
    assert.strictEqual(e.switchedToGit, true);
  });
  assert.strictEqual(stub.repos.get("654015___9101").mode, "GIT", "the switch is permanent");

  // Already git: declined, and nothing was switched by this push.
  stub.addRepo("654015___9102", { files: { "main.ts": "platform copy\n" } });
  const gitTarget = targetFor(recordingPrompt(firstOption), { classid: "654015", seqnum: "9102" });
  put(gitTarget, "main.ts", "mine\n");
  await rejects(pushDraft(gitTarget, { ...PUSH, adoptUnbound: false, lastSynced: async () => null }), (e) => {
    assert.ok(e instanceof Err.OverwriteDeclinedError);
    assert.strictEqual(e.switchedToGit, false);
  });

  const config = JSON.stringify({ sourceRootPath: tmp, targets: [{ url: "https://a.example.test/files/1/" }] });
  const service = new ScriptService({
    ...fakeCtx(recordingPrompt()),
    fs: { exists: async () => true, readFile: async () => Buffer.from(config) },
  });
  service.push = async () => {
    const error = new Err.OverwriteDeclinedError("declined", ["main.ts"]);
    error.switchedToGit = true;
    throw error;
  };
  const results = await service.deploy({ configPath: path.join(tmp, "deploy.json") });
  assert.strictEqual(results[0].switchedToGit, true);
  assert.ok(results[0].error instanceof Err.OverwriteDeclinedError);
});

test("with build, the platform builds the pushed commit: output and manifest in one build commit, the folder fast-forwarded, the build published; deploy builds on the target", async () => {
  for (const [id, adopt] of [
    ["9201", true],
    ["9202", false],
  ]) {
    const name = `654015___${id}`;
    stub.addRepo(name, { files: { "tsconfig.json": "{}\n", "scripts/app.ts": "export const v = 1;\n" } });
    const target = targetFor(recordingPrompt(pick("Overwrite all")), { classid: "654015", seqnum: id });
    if (adopt) {
      await pullDraft(target);
    } else {
      put(target, "tsconfig.json", "{}\n");
    }
    put(target, "scripts/app.ts", "export const v = 2;\n");
    const refused = await pushDraft(target, { ...PUSH, snapshot: true, adoptUnbound: adopt });
    assert.ok(/BUILD_MANIFEST_MISSING/.test(refused.publish.error), "not built: refused");
    assert.strictEqual(refused.build, undefined, "no build was asked for");

    const built = await pushDraft(target, {
      ...PUSH,
      snapshot: true,
      build: true,
      adoptUnbound: adopt,
      message: "Build",
    });
    assert.strictEqual(built.build.error, null);
    assert.strictEqual(built.build.compile.status, "COMPILED");
    assert.strictEqual(built.build.vouched, true);
    assert.ok(built.build.buildCommitSha);
    assert.strictEqual(built.publish.error, null, String(built.publish.error));
    assert.strictEqual(built.publish.publishedSha, built.build.buildCommitSha, "the build commit is what publishes");
    const manifest = JSON.parse(remoteFile(".build/.b6p-build.json", name, "master"));
    assert.deepStrictEqual(Object.keys(manifest.sources), ["scripts/app.ts", "tsconfig.json"]);
    assert.ok(remoteFile(".build/scripts/app.js", name, "master").startsWith("// built from scripts/app.ts"));
    if (adopt) {
      assert.ok(read(target, ".build/scripts/app.js").startsWith("// built from"), "the folder has the output");
      // The folder is at the build commit: the next push has nothing to overwrite and nothing to commit.
      const again = await pushDraft(target, { ...PUSH, build: true });
      assert.strictEqual(again.commitSha, built.build.buildCommitSha);
      assert.strictEqual(again.build.buildCommitSha, null, "already built");
    } else {
      assert.ok(!fs.existsSync(path.join(target.draftPath, ".git")), "a deploy leaves the source folder unbound");
      assert.ok(
        !fs.existsSync(path.join(target.draftPath, ".build")),
        "and does not write the target's output into it"
      );
    }
  }
});

test("with build, a build that does not publish (gate tripped) or fails to run skips the publish; the push stands", async () => {
  stub.addRepo("654015___9211", { files: { "tsconfig.json": "{}\n", "scripts/app.ts": "export const v = 1;\n" } });
  const entry = stub.repos.get("654015___9211");
  const target = targetFor(recordingPrompt(), { classid: "654015", seqnum: "9211" });
  await pullDraft(target);
  put(target, "scripts/app.ts", "export const v = 2;\n");
  entry.buildQueue = ["GATE_TRIPPED"];
  const tripped = await pushDraft(target, { ...PUSH, snapshot: true, build: true });
  assert.strictEqual(tripped.build.compile.status, "GATE_TRIPPED");
  assert.strictEqual(tripped.publish, undefined);
  assert.strictEqual(tripped.commitSha, stub.git(entry.bare, "rev-parse", "draft"));

  put(target, "scripts/app.ts", "export const v = 3;\n");
  entry.buildQueue = ["GRAPHQL_ERROR"];
  const failed = await pushDraft(target, { ...PUSH, snapshot: true, build: true });
  assert.ok(/You may not edit this script/.test(failed.build.error));
  assert.strictEqual(failed.build.compile, null);
  assert.strictEqual(failed.publish, undefined);
  assert.strictEqual(failed.commitSha, stub.git(entry.bare, "rev-parse", "draft"), "pushed anyway");
});

test("a refused publish carries the structured refusal (reason and withheld) for every reason; other failures carry none", async () => {
  // BUILD_STALE with the stale paths, BUILD_MANIFEST_MISSING with the manifest's path.
  stub.addRepo("654015___9301", { files: { "tsconfig.json": "{}\n", "scripts/app.ts": "export {};\n" } });
  const missing = targetFor(recordingPrompt(), { classid: "654015", seqnum: "9301" });
  await pullDraft(missing);
  put(missing, "scripts/app.ts", "export const v = 1;\n");
  const noManifest = await pushDraft(missing, { ...PUSH, snapshot: true });
  assert.deepStrictEqual(noManifest.publish.refusal, {
    reason: "BUILD_MANIFEST_MISSING",
    withheld: [".build/.b6p-build.json"],
  });
  assert.ok(noManifest.publish.error.length > 0, "the message is kept");

  await pushDraft(missing, { ...PUSH, snapshot: true, build: true });
  put(missing, "scripts/app.ts", "export const v = 2;\n");
  put(missing, "scripts/other.ts", "export {};\n");
  const stale = await pushDraft(missing, { ...PUSH, snapshot: true });
  assert.deepStrictEqual(stale.publish.refusal, {
    reason: "BUILD_STALE",
    withheld: ["scripts/app.ts", "scripts/other.ts"],
  });

  // DRAFT_MOVED: the draft moves between the verification and the publish.
  stub.addRepo("654015___9302");
  const entry = stub.repos.get("654015___9302");
  const moving = targetFor(recordingPrompt(), { classid: "654015", seqnum: "9302" });
  await pullDraft(moving);
  put(moving, "main.ts", "export const v = 'x';\n");
  entry.beforePublish = () => {
    const env = {
      GIT_AUTHOR_NAME: "X",
      GIT_AUTHOR_EMAIL: "x@example.test",
      GIT_COMMITTER_NAME: "X",
      GIT_COMMITTER_EMAIL: "x@example.test",
    };
    const tree = stub.git(entry.bare, "rev-parse", "draft^{tree}");
    stub.git(
      entry.bare,
      "update-ref",
      "refs/heads/draft",
      stub.gitEnv(entry.bare, env, "commit-tree", tree, "-p", "draft", "-m", "moved")
    );
    entry.beforePublish = undefined;
  };
  const moved = await pushDraft(moving, { ...PUSH, snapshot: true });
  assert.strictEqual(moved.publish.refusal.reason, "DRAFT_MOVED");
  assert.ok(Array.isArray(moved.publish.refusal.withheld));

  // A failure that is not a refusal has no refusal; a plain push has none either.
  stub.addRepo("654015___9303");
  stub.repos.get("654015___9303").garblePublish = true;
  const garbled = targetFor(recordingPrompt(), { classid: "654015", seqnum: "9303" });
  await pullDraft(garbled);
  put(garbled, "main.ts", "export {};\n");
  assert.strictEqual((await pushDraft(garbled, { ...PUSH, snapshot: true })).publish.refusal, null);
  put(garbled, "main.ts", "export const z = 1;\n");
  assert.strictEqual((await pushDraft(garbled, PUSH)).publish, undefined);

  // A successful publish: null.
  stub.addRepo("654015___9304");
  const ok = targetFor(recordingPrompt(), { classid: "654015", seqnum: "9304" });
  await pullDraft(ok);
  put(ok, "main.ts", "export {};\n");
  assert.strictEqual((await pushDraft(ok, { ...PUSH, snapshot: true })).publish.refusal, null);
});

test("deploy and executePush results carry publishRefusal", async () => {
  const refusal = { reason: "BUILD_STALE", withheld: ["scripts/app.ts"] };
  const config = JSON.stringify({
    sourceRootPath: tmp,
    targets: [{ url: "https://a.example.test/files/1/", snapshot: true }],
  });
  const service = new ScriptService({
    ...fakeCtx(recordingPrompt()),
    fs: { exists: async () => true, readFile: async () => Buffer.from(config) },
  });
  service.push = async () => ({
    pushed: true,
    commitSha: "a".repeat(40),
    publishedSha: null,
    publishError: "stale",
    publishRefusal: refusal,
    switchedToGit: false,
  });
  const results = await service.deploy({ configPath: path.join(tmp, "deploy.json") });
  assert.deepStrictEqual(results[0].publishRefusal, refusal);
  service.push = async () => {
    throw new Error("boom");
  };
  assert.strictEqual((await service.deploy({ configPath: path.join(tmp, "deploy.json") }))[0].publishRefusal, null);
});

test("deploy results carry the type-check count and located errors for the CLI's --json", async () => {
  const errors = [
    {
      file: "scripts/app.ts",
      line: 3,
      column: 7,
      code: 2322,
      message: "Type 'string' is not assignable to type 'number'.",
      severity: "WARNING",
    },
  ];
  const config = JSON.stringify({
    sourceRootPath: tmp,
    targets: [{ url: "https://a.example.test/files/1/", snapshot: true }],
  });
  const service = new ScriptService({
    ...fakeCtx(recordingPrompt()),
    fs: { exists: async () => true, readFile: async () => Buffer.from(config) },
  });
  service.push = async () => ({
    pushed: true,
    commitSha: "a".repeat(40),
    publishedSha: "a".repeat(40),
    publishError: null,
    publishRefusal: null,
    switchedToGit: false,
    typeCheckDiagnostics: 1,
    typeCheckErrors: errors,
  });
  const [result] = await service.deploy({ configPath: path.join(tmp, "deploy.json") });
  assert.strictEqual(result.typeCheckDiagnostics, 1);
  assert.deepStrictEqual(result.typeCheckErrors, errors);
});
// ── executePush over the platform's build ─────────────────────────────

/** A new TypeScript script on the stand-in and a folder pulled from it, with one local edit, ready for executePush. */
async function builtScenario(id, version, entryOptions = {}) {
  const name = `654015___${id}`;
  stub.addRepo(name, { files: { "tsconfig.json": "{}\n", "scripts/app.ts": "export const v = 1;\n" } });
  Object.assign(stub.repos.get(name), entryOptions);
  const prompt = recordingPrompt();
  const errors = [];
  prompt.error = (m) => errors.push(m);
  const infos = [];
  prompt.info = (m) => infos.push(m);
  const rootPath = path.join(tmp, `ws${++n}`, "U100001", "MyScript");
  const draftPath = path.join(rootPath, "draft");
  const ctx = pushContext(prompt, name, version);
  await pullDraft({ ctx, script: { classid: "654015", seqnum: id }, baseUrl, draftPath });
  fs.writeFileSync(path.join(draftPath, "scripts", "app.ts"), "export const v = 2;\n");
  return { name, ctx, rootPath, draftPath, prompt, errors, infos, entry: stub.repos.get(name) };
}

test("executePush on a building server: every push builds; a snapshot publishes the build commit; typeCheckErrors are the build's own-source diagnostics", async () => {
  const s = await builtScenario("9401", "dev", {
    buildDiagnostics: [
      {
        origin: "TYPESCRIPT",
        severity: "WARNING",
        code: 2322,
        file: "scripts/app.ts",
        line: 1,
        column: 14,
        message: "Type mismatch.",
      },
      {
        origin: "TYPESCRIPT",
        severity: "ERROR",
        code: 2304,
        file: "declarations/api.d.ts",
        line: 4,
        column: 1,
        message: "In a .d.ts",
      },
      { origin: "ENGINE", severity: "INFO", message: "Compiled 1 project" },
    ],
  });
  const plain = await executePush({
    ctx: s.ctx,
    targetUrl: `${baseUrl}files/100001/`,
    rootPath: s.rootPath,
    snapshot: false,
    author: AUTHOR,
  });
  assert.strictEqual(plain.pushed, true);
  assert.deepStrictEqual([plain.route.mode, plain.route.reason], ["server-build", "dev"]);
  assert.strictEqual(plain.build.status, "COMPILED");
  assert.strictEqual(plain.buildVouched, true);
  assert.ok(plain.buildCommitSha && plain.buildCommitSha !== plain.commitSha);
  assert.strictEqual(plain.publishedSha, null, "a plain push builds but does not publish");
  assert.strictEqual(plain.typeCheckDiagnostics, 2, "the platform's whole count, the .d.ts error included");
  assert.deepStrictEqual(plain.typeCheckErrors, [
    { file: "scripts/app.ts", line: 1, column: 14, code: 2322, message: "Type mismatch.", severity: "WARNING" },
  ]);
  assert.strictEqual(
    stub.state.buildInputs.at(-1).expectedDraftSha,
    plain.commitSha,
    "the build is pinned to the push"
  );

  fs.writeFileSync(path.join(s.draftPath, "scripts", "app.ts"), "export const v = 3;\n");
  const snap = await executePush({
    ctx: s.ctx,
    targetUrl: `${baseUrl}files/100001/`,
    rootPath: s.rootPath,
    snapshot: true,
    author: AUTHOR,
  });
  assert.strictEqual(snap.publishError, null);
  assert.strictEqual(snap.publishedSha, snap.buildCommitSha);
  assert.strictEqual(snap.liveVerified, true);
  assert.strictEqual(snap.snapshotRefused, null);
  assert.strictEqual(stub.git(s.entry.bare, "rev-parse", "master"), snap.buildCommitSha);
});

test("executePush, unclean build: output committed without a manifest, buildVouched false, the publish refused BUILD_MANIFEST_MISSING, the push stands", async () => {
  const s = await builtScenario("9402", "26.12.01.00", {
    buildUnclean: true,
    buildDiagnostics: [
      {
        origin: "TYPESCRIPT",
        severity: "ERROR",
        code: 1005,
        file: "scripts/app.ts",
        line: 1,
        column: 9,
        message: "';' expected.",
      },
    ],
  });
  const result = await executePush({
    ctx: s.ctx,
    targetUrl: `${baseUrl}files/100001/`,
    rootPath: s.rootPath,
    snapshot: true,
    author: AUTHOR,
    floor: "26.11.20.00",
  });
  assert.strictEqual(result.route.reason, "at-or-above-floor");
  assert.strictEqual(result.pushed, true);
  assert.strictEqual(result.buildVouched, false);
  assert.ok(result.buildCommitSha);
  assert.deepStrictEqual(result.publishRefusal, {
    reason: "BUILD_MANIFEST_MISSING",
    withheld: [".build/.b6p-build.json"],
  });
  assert.strictEqual(result.publishedSha, null);
  assert.strictEqual(result.typeCheckErrors[0].severity, "ERROR");
  assert.ok(fs.existsSync(path.join(s.draftPath, ".build", "scripts", "app.js")), "the output reached the folder");
});

test("executePush on a server that does not build (below the floor, unreadable, floor unset): a git push alone, no build request, a snapshot refused as a result", async () => {
  for (const [id, version, floor, reason, refusal] of [
    ["9403", "26.11.02.04", "26.11.20.00", "below-floor", "too-old"],
    ["9404", "<html>", "26.11.20.00", "unknown", "unknown"],
    ["9405", "26.12.01.00", null, "floor-unset", "floor-unset"],
  ]) {
    const s = await builtScenario(id, version);
    const before = stub.state.buildInputs.length;
    const result = await executePush({
      ctx: s.ctx,
      targetUrl: `${baseUrl}files/100001/`,
      rootPath: s.rootPath,
      snapshot: true,
      author: AUTHOR,
      floor,
    });
    assert.strictEqual(result.pushed, true, id);
    assert.deepStrictEqual([result.route.mode, result.route.reason], ["push-only", reason]);
    assert.strictEqual(result.snapshotRefused.reason, refusal);
    assert.strictEqual(stub.state.buildInputs.length, before, "no build was asked for");
    assert.deepStrictEqual([result.build, result.buildCommitSha, result.buildVouched], [null, null, null]);
    assert.deepStrictEqual([result.publishedSha, result.typeCheckDiagnostics], [null, null]);
    assert.strictEqual(result.commitSha, stub.git(s.entry.bare, "rev-parse", "draft"), "the draft was pushed");
    assert.ok(s.errors.some((m) => /no snapshot was taken/.test(m)));
  }
});

test("executePush, a build request that fails after the push: buildError, nothing published, the push stands", async () => {
  const s = await builtScenario("9406", "latest", { buildQueue: ["GRAPHQL_ERROR"] });
  const result = await executePush({
    ctx: s.ctx,
    targetUrl: `${baseUrl}files/100001/`,
    rootPath: s.rootPath,
    snapshot: true,
    author: AUTHOR,
  });
  assert.strictEqual(result.pushed, true);
  assert.ok(/You may not edit this script/.test(result.buildError));
  assert.deepStrictEqual([result.build, result.buildVouched, result.publishedSha], [null, null, null]);
  assert.strictEqual(result.buildErrorKind, "request-failed");
  assert.ok(s.errors.some((m) => /build request failed/.test(m)));
  assert.ok(!s.infos.some((m) => /complete/i.test(m)));
});

test("executePush, a build status that does not publish (BUSY after the retries, GATE_TRIPPED, NOT_PERMITTED, UNKNOWN): buildIncomplete, said in words, never complete", async () => {
  for (const [id, queue, status, raw, words] of [
    ["9411", ["BUSY", "BUSY", "BUSY", "BUSY"], "BUSY", "BUSY", /busy/],
    ["9412", ["GATE_TRIPPED"], "GATE_TRIPPED", "GATE_TRIPPED", /save gate/],
    ["9413", ["NOT_PERMITTED"], "NOT_PERMITTED", "NOT_PERMITTED", /did not permit/],
    ["9414", ["BRAND_NEW"], "UNKNOWN", "BRAND_NEW", /does not know \(BRAND_NEW\)/],
  ]) {
    for (const snapshot of [false, true]) {
      const s = await builtScenario(`${id}${snapshot ? 1 : 0}`, "dev", { buildQueue: [...queue] });
      const result = await executePush({
        ctx: s.ctx,
        targetUrl: `${baseUrl}files/100001/`,
        rootPath: s.rootPath,
        snapshot,
        author: AUTHOR,
        sleep: async () => {},
      });
      assert.strictEqual(result.pushed, true);
      assert.deepStrictEqual([result.buildIncomplete.status, result.buildIncomplete.rawStatus], [status, raw], id);
      assert.ok(words.test(result.buildIncomplete.description), result.buildIncomplete.description);
      assert.strictEqual(result.publishedSha, null);
      assert.ok(
        s.errors.some((m) => words.test(m)),
        `${id}: the reason is said`
      );
      assert.ok(!s.infos.some((m) => /complete/i.test(m)), `${id}: no complete over it`);
    }
  }
});

test("deploy: a snapshot target whose build did not publish is a failure, never Deploy complete", async () => {
  const prompt = recordingPrompt();
  const errors = [];
  const infos = [];
  prompt.error = (m) => errors.push(m);
  prompt.info = (m) => infos.push(m);
  const config = JSON.stringify({
    sourceRootPath: tmp,
    targets: [
      { url: "https://a.example.test/files/1/", snapshot: true },
      { url: "https://c.example.test/files/3/", snapshot: true },
    ],
  });
  const service = new ScriptService({
    ...fakeCtx(prompt),
    fs: { exists: async () => true, readFile: async () => Buffer.from(config) },
  });
  service.push = async (opts) => ({
    pushed: true,
    commitSha: "a".repeat(40),
    publishedSha: null,
    publishError: null,
    publishRefusal: null,
    switchedToGit: false,
    buildIncomplete: opts.targetUrl.includes("//a.")
      ? {
          status: "GATE_TRIPPED",
          rawStatus: "GATE_TRIPPED",
          description: "the platform's save gate held back the new output",
        }
      : null,
    typeCheckDiagnostics: 0,
    typeCheckErrors: [],
  });
  const results = await service.deploy({ configPath: path.join(tmp, "deploy.json") });
  assert.strictEqual(results[0].buildIncomplete.status, "GATE_TRIPPED");
  assert.ok(!infos.some((m) => /Deploy complete/.test(m)));
  assert.ok(errors.some((m) => m.includes("2 of 2") && m.includes("save gate") && m.includes("nothing was published")));
});

test("a build whose answer was lost: the next push takes the build in as a fast-forward, with no overwrite prompt, and pushes on top of it", async () => {
  const s = await builtScenario("9421", "dev", { buildQueue: ["BUILD_THEN_NETWORK", "NETWORK"] });
  const first = await executePush({
    ctx: s.ctx,
    targetUrl: `${baseUrl}files/100001/`,
    rootPath: s.rootPath,
    snapshot: false,
    author: AUTHOR,
    sleep: async () => {},
  });
  assert.strictEqual(first.buildErrorKind, "request-failed");
  const build = stub.git(s.entry.bare, "rev-parse", "draft");
  assert.notStrictEqual(build, first.commitSha, "the platform built it anyway");

  fs.writeFileSync(path.join(s.draftPath, "scripts", "app.ts"), "export const v = 3;\n");
  const asked = s.prompt.calls.length;
  const second = await executePush({
    ctx: s.ctx,
    targetUrl: `${baseUrl}files/100001/`,
    rootPath: s.rootPath,
    snapshot: false,
    author: AUTHOR,
  });
  assert.strictEqual(s.prompt.calls.length, asked, "nothing was asked: the build is not a platform edit");
  assert.strictEqual(stub.git(s.entry.bare, "rev-parse", `${second.commitSha}^`), build, "pushed on top of the build");
  assert.strictEqual(second.buildFastForward.state, "fast-forwarded");
  assert.ok(
    stub
      .git(s.entry.bare, "ls-tree", "-r", "--name-only", second.commitSha)
      .split("\n")
      .includes(".build/scripts/app.js"),
    "the output was not deleted"
  );
});

test("a platform commit titled like a build but without the Bluestep-Build-Of trailer is an edit: it asks", async () => {
  const s = await builtScenario("9422", "dev");
  await executePush({
    ctx: s.ctx,
    targetUrl: `${baseUrl}files/100001/`,
    rootPath: s.rootPath,
    snapshot: false,
    author: AUTHOR,
  });
  // Output only, one parent, the build's subject: everything but the trailer.
  const work = fs.mkdtempSync(path.join(tmp, "edit-"));
  stub.git(tmp, "clone", "-q", "-b", "draft", s.entry.bare, work);
  fs.writeFileSync(path.join(work, ".build", "scripts", "app.js"), "// edited on the platform\n");
  stub.git(work, "-c", "user.name=P", "-c", "user.email=p@x", "commit", "-q", "-am", "Build draft");
  stub.git(work, "push", "-q", s.entry.bare, "draft");
  fs.writeFileSync(path.join(s.draftPath, ".build", "scripts", "app.js"), "// mine\n");
  await rejects(
    executePush({
      ctx: s.ctx,
      targetUrl: `${baseUrl}files/100001/`,
      rootPath: s.rootPath,
      snapshot: false,
      author: AUTHOR,
    }),
    (e) => assert.ok(e instanceof Err.OverwriteDeclinedError)
  );
  assert.ok(
    s.prompt.calls.some((c) => c.message.includes(".build/scripts/app.js")),
    "the overwrite was asked about"
  );
});

test("executePush, an unknown build outcome: no retry; a build of the push found is taken in, never published; none found is incomplete", async () => {
  for (const [id, queued, found] of [
    ["9431", "OUTCOME_UNKNOWN_BUILT", true],
    ["9432", "OUTCOME_UNKNOWN", false],
  ]) {
    const s = await builtScenario(id, "dev", { buildQueue: [queued] });
    const before = stub.state.buildInputs.length;
    const result = await executePush({
      ctx: s.ctx,
      targetUrl: `${baseUrl}files/100001/`,
      rootPath: s.rootPath,
      snapshot: true,
      author: AUTHOR,
      sleep: async () => {},
    });
    assert.strictEqual(stub.state.buildInputs.length, before + 1, `${id}: one build request`);
    assert.strictEqual(result.pushed, true);
    assert.deepStrictEqual(
      [result.buildIncomplete.status, result.buildIncomplete.rawStatus],
      ["UNKNOWN", "BUILD_OUTCOME_UNKNOWN"]
    );
    assert.ok(/could not tell whether its build landed/.test(result.buildIncomplete.description));
    assert.strictEqual(result.publishedSha, null, `${id}: nothing published`);
    assert.ok(!s.infos.some((m) => /complete/i.test(m)));
    const head = stub.git(s.entry.bare, "rev-parse", "draft");
    if (found) {
      assert.strictEqual(result.buildCommitSha, head);
      assert.strictEqual(result.buildFastForward.state, "fast-forwarded");
      assert.strictEqual(stub.git(s.draftPath, "rev-parse", "draft"), head, "the folder holds the build");
    } else {
      assert.strictEqual(result.buildCommitSha, null);
      assert.strictEqual(head, result.commitSha, "no build was made by a retry");
    }
  }
});

test("executePush, a build refused DRAFT_TOO_LARGE: buildError with kind refused and the typed reason, nothing published", async () => {
  const s = await builtScenario("9441", "dev", { buildQueue: ["REFUSE:DRAFT_TOO_LARGE"] });
  const result = await executePush({
    ctx: s.ctx,
    targetUrl: `${baseUrl}files/100001/`,
    rootPath: s.rootPath,
    snapshot: true,
    author: AUTHOR,
    sleep: async () => {},
  });
  assert.strictEqual(result.pushed, true);
  assert.deepStrictEqual([result.buildErrorKind, result.buildErrorReason], ["refused", "DRAFT_TOO_LARGE"]);
  assert.strictEqual(result.publishedSha, null);
  assert.ok(s.errors.some((m) => /refused to build it \(DRAFT_TOO_LARGE\)/.test(m)));
  assert.ok(!s.infos.some((m) => /complete/i.test(m)));
});

test("a snapshot push publishes pinned to its build commit", async () => {
  const s = await builtScenario("9442", "dev");
  const result = await executePush({
    ctx: s.ctx,
    targetUrl: `${baseUrl}files/100001/`,
    rootPath: s.rootPath,
    snapshot: true,
    author: AUTHOR,
  });
  assert.strictEqual(result.publishedSha, result.buildCommitSha);
  assert.strictEqual(stub.state.publishInputs.at(-1).expectedDraftSha, result.buildCommitSha);
});

test("pull fast-forwards to the platform's build commit, output and manifest included", async () => {
  const s = await builtScenario("9424", "dev", { buildQueue: ["BUILD_THEN_NETWORK", "NETWORK"] });
  const pushed = await executePush({
    ctx: s.ctx,
    targetUrl: `${baseUrl}files/100001/`,
    rootPath: s.rootPath,
    snapshot: false,
    author: AUTHOR,
    sleep: async () => {},
  });
  assert.strictEqual(pushed.buildErrorKind, "request-failed");
  const build = stub.git(s.entry.bare, "rev-parse", "draft");
  assert.notStrictEqual(build, pushed.commitSha);
  const asked = s.prompt.calls.length;
  const outcome = await pullDraft({
    ctx: s.ctx,
    script: { classid: "654015", seqnum: "9424" },
    baseUrl,
    draftPath: s.draftPath,
  });
  assert.deepStrictEqual(outcome.keptLocalPaths, []);
  assert.strictEqual(s.prompt.calls.length, asked, "nothing asked");
  assert.strictEqual(stub.git(s.draftPath, "rev-parse", "draft"), build);
  assert.ok(fs.existsSync(path.join(s.draftPath, ".build", "scripts", "app.js")));
  assert.ok(fs.existsSync(path.join(s.draftPath, ".build", ".b6p-build.json")));
  assert.strictEqual(stub.git(s.draftPath, "status", "--porcelain"), "");
});

test("a stale ignored output in the way: the build is reported blocked with the path, the folder is untouched, and the next push stops with the same paths", async () => {
  const s = await builtScenario("9423", "dev");
  fs.writeFileSync(path.join(s.draftPath, ".gitignore"), ".build/\n");
  fs.mkdirSync(path.join(s.draftPath, ".build", "scripts"), { recursive: true });
  fs.writeFileSync(path.join(s.draftPath, ".build", "scripts", "app.js"), "// local tsc\n");
  const result = await executePush({
    ctx: s.ctx,
    targetUrl: `${baseUrl}files/100001/`,
    rootPath: s.rootPath,
    snapshot: true,
    author: AUTHOR,
  });
  assert.strictEqual(result.buildFastForward.state, "blocked");
  assert.deepStrictEqual(result.buildFastForward.blockedPaths, [".build/scripts/app.js"]);
  assert.strictEqual(result.publishedSha, null, "nothing was published");
  assert.ok(s.errors.some((m) => m.includes(".build/scripts/app.js")));
  assert.ok(!s.infos.some((m) => /complete/i.test(m)));
  assert.strictEqual(fs.readFileSync(path.join(s.draftPath, ".build", "scripts", "app.js"), "utf8"), "// local tsc\n");

  await rejects(
    executePush({
      ctx: s.ctx,
      targetUrl: `${baseUrl}files/100001/`,
      rootPath: s.rootPath,
      snapshot: false,
      author: AUTHOR,
    }),
    (e) => {
      assert.ok(e instanceof bsjsGit.GitBuildFastForwardBlockedError);
      assert.deepStrictEqual(e.paths, [".build/scripts/app.js"]);
    }
  );
  const before = stub.git(s.entry.bare, "rev-parse", "draft");
  assert.strictEqual(before, result.buildCommitSha, "nothing more was pushed");
});

(async () => {
  baseUrl = await stub.listen();
  stub.addRepo(REPO);
  for (const { name, fn } of tests) {
    try {
      await fn();
      console.log("ok   -", name);
    } catch (e) {
      failures++;
      console.error("FAIL -", name, "\n     ", e && e.stack ? e.stack.split("\n").slice(0, 6).join("\n      ") : e);
    }
  }
  await stub.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  if (failures > 0) {
    console.error(`\n${failures} test(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll GitDraftSync tests passed.");
})();
