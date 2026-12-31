// Behavioral spec for how ScriptService tells which script a local path belongs to, whatever folders it is under, and
// how it takes a script by its id or its git clone URL (b6p-cli#52, bluestep-ai#67).
//
// What this pins:
//  - a clone's `origin` names the script and its site, in any folder layout and with no stored metadata;
//  - a folder in the `U######/<Name>` shape with metadata works as before, and a clone that says otherwise stops;
//  - a path in no script's folder is an error that says what is expected, before any question;
//  - an id or a clone URL is turned into the script's file folder with one read.
// The stand-in platform is test/support/ScriptSite.js. Dependency-free node script over the COMPILED dist/.
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { U, failure, memoryPersistence, run, setup, site, stub } = require("./support/ScriptSite");

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const author = { name: "A", email: "a@example.test" };

/** Pulls the script, then moves its folder to `to` (under the workspace) as a person would. */
async function pulledAt(s, to) {
  await s.service.pull({ formulaUrl: s.url, workspacePath: s.workspace });
  const from = path.join(s.workspace, U, "MyScript");
  const place = path.join(s.workspace, ...to);
  fs.mkdirSync(path.dirname(place), { recursive: true });
  fs.renameSync(from, place);
  return place;
}

/** What someone gets from `git clone -b draft <url>`: the draft itself, with no script folder around it. */
async function bareClone(s, name = "my-clone") {
  const place = await pulledAt(s, ["elsewhere", "MyScript"]);
  const clone = path.join(s.workspace, name);
  fs.renameSync(path.join(place, "draft"), clone);
  fs.rmSync(place, { recursive: true });
  return clone;
}

const edit = (dir) => fs.writeFileSync(path.join(dir, "main.ts"), `export const at = ${Date.now()};\n`);
const forget = (s) => s.store.remove(U, s.webdavId);

const LAYOUTS = {
  "an org name after the U": [`${U} - example`, "MyScript"],
  "a folder between the U and the script": [U, "Feature", "MyScript"],
  "both, under another name": [`${U} - example`, "Feature", "Renamed here"],
  "no U at all": ["scripts", "MyScript"],
};

for (const [what, to] of Object.entries(LAYOUTS)) {
  test(`push, audit, pull and setup find the script from its clone: ${what}`, async () => {
    const s = setup();
    const place = await pulledAt(s, to);
    await forget(s);
    const filePath = path.join(place, "draft", "main.ts");
    edit(path.join(place, "draft"));
    const audit = await s.service.audit({ filePath, workspacePath: s.workspace });
    assert.deepStrictEqual(audit.changedFiles, [`${to.at(-1)}/draft/main.ts`]);
    const pushed = await s.service.pushCurrent({ filePath, author });
    assert.strictEqual(pushed.pushed, true);
    const pulled = await s.service.pullCurrent({ filePath, workspacePath: s.workspace });
    assert.deepStrictEqual(pulled, { keptLocalPaths: [], switchedToGit: false });
    assert.ok(fs.existsSync(path.join(place, "declarations", "lib.d.ts")));
    assert.match(await s.service.getSetupUrl({ filePath }), new RegExp(`_id=${s.repo}$`));
    assert.strictEqual(fs.existsSync(path.join(s.workspace, U, "MyScript")), false, "no second folder");
    assert.deepStrictEqual(s.said.questions, []);
    assert.deepStrictEqual(s.said.blueHq, []);
  });
}

test("a clone made with git alone is audited, pushed and pulled, and nothing is written beside it", async () => {
  const s = setup();
  const clone = await bareClone(s);
  await forget(s);
  fs.writeFileSync(path.join(s.workspace, ".gitignore"), "**/main.ts\n");
  edit(clone);
  const filePath = path.join(clone, "main.ts");
  assert.deepStrictEqual((await s.service.audit({ filePath, workspacePath: s.workspace })).changedFiles, [
    "my-clone/main.ts",
  ]);
  const before = fs.readdirSync(s.workspace).sort();
  assert.strictEqual((await s.service.pushCurrent({ filePath: clone, author })).pushed, true);
  await s.service.pullCurrent({ filePath: clone, workspacePath: s.workspace });
  assert.deepStrictEqual(fs.readdirSync(s.workspace).sort(), before);
  assert.deepStrictEqual((await s.service.audit({ filePath, workspacePath: s.workspace })).changedFiles, []);
});

test("an origin that carries a user name and token is the same clone, and neither is sent or shown", async () => {
  const s = setup();
  const place = await pulledAt(s, ["scripts", "MyScript"]);
  const config = path.join(place, "draft", ".git", "config");
  const text = fs.readFileSync(config, "utf8");
  fs.writeFileSync(config, text.replace("http://", "http://someone:b6pt_example@"));
  edit(path.join(place, "draft"));
  const head = () => fs.readFileSync(path.join(place, "draft", ".git", "refs", "heads", "draft"), "utf8");
  const old = head();
  const pushed = await s.service.pushCurrent({ filePath: path.join(place, "draft", "main.ts"), author });
  assert.strictEqual(pushed.pushed, true);
  assert.notStrictEqual(head(), old, "the push was a commit of this clone");
  assert.doesNotMatch(JSON.stringify(s.said), /b6pt_example/);
});

test("push with --root and a URL works in a folder of any name, with no clone in it yet", async () => {
  const s = setup();
  const rootPath = path.join(s.workspace, "Feature", "MyScript");
  fs.mkdirSync(path.join(rootPath, "draft"), { recursive: true });
  edit(path.join(rootPath, "draft"));
  const pushed = await s.service.push({ targetUrl: s.url, rootPath, author, overwrite: ["main.ts"] });
  assert.strictEqual(pushed.pushed, true);
});

test("push to a URL or an id from a clone made with git alone: its folder is the draft", async () => {
  const s = setup();
  const clone = await bareClone(s);
  for (const targetUrl of [s.url, s.repo]) {
    edit(clone);
    assert.strictEqual((await s.service.push({ targetUrl, rootPath: clone, author })).pushed, true);
  }
  assert.deepStrictEqual(s.said.questions, []);
});

test("a clone whose line endings git converted is refused before anything is sent, until b6p's own rules are in it", async () => {
  const { GitLineEndingsError } = require("../dist/script/GitSync.js");
  const s = setup();
  const clone = await bareClone(s);
  const exclude = path.join(clone, ".git", "info", "exclude");
  const marked = fs.readFileSync(exclude);
  fs.writeFileSync(exclude, "");
  const file = path.join(clone, "main.ts");
  const text = fs.readFileSync(file, "utf8");
  assert.match(text, /\n/);
  fs.writeFileSync(file, text.replace(/\n/g, "\r\n"));
  const at = { filePath: clone, workspacePath: s.workspace };
  for (const attempt of [
    () => s.service.pushCurrent({ filePath: clone, author }),
    () => s.service.pullCurrent(at),
    () => s.service.audit(at),
  ]) {
    const e = await failure(attempt());
    assert.ok(e instanceof GitLineEndingsError, `${e.name}: ${e.message}`);
    assert.deepStrictEqual(e.paths, ["main.ts"]);
  }
  assert.strictEqual(fs.readFileSync(exclude, "utf8"), "", "nothing was changed");
  fs.writeFileSync(exclude, marked);
  assert.deepStrictEqual((await s.service.audit(at)).changedFiles, ["my-clone/main.ts"], "an edit in b6p's own clone");
});

test("a clone's origin is used over https only, or on this machine: the stored token goes to its site", async () => {
  const { parseCloneOrigin } = require("../dist/data/ScriptAddress.js");
  assert.strictEqual(parseCloneOrigin("http://org.example.test/git/654015___1"), null);
  assert.strictEqual(parseCloneOrigin("ssh://org.example.test/git/654015___1"), null);
  assert.strictEqual(parseCloneOrigin("https://git.example.test/team/654015___1.git"), null);
  assert.strictEqual(parseCloneOrigin("https://org.example.test/git/component/thing.git"), null);
  const repo = parseCloneOrigin("https://someone:b6pt_example@org.example.test/git/654015___1.git");
  assert.strictEqual(repo.origin, "https://org.example.test");
  assert.strictEqual(repo.key.toCompoundId(), "654015___1");
});

test("a folder with no clone and no metadata: the URL that is asked for is used", async () => {
  const s = setup({ hostSetting: true });
  s.typed = undefined;
  const typed = setup({ hostSetting: true, typed: s.url, workspace: s.workspace });
  typed.ctx.sessionManager = s.ctx.sessionManager;
  const draft = path.join(s.workspace, U, "MyScript", "draft");
  fs.mkdirSync(draft, { recursive: true });
  edit(draft);
  const pushed = await typed.service.pushCurrent({
    filePath: path.join(draft, "main.ts"),
    author,
    overwrite: ["main.ts"],
  });
  assert.strictEqual(pushed.pushed, true);
  assert.strictEqual(typed.said.questions.length, 1);
});

test("a path in no script's folder is an error that says what is expected, and nothing is asked", async () => {
  const s = setup({ typed: "https://org.example.test/files/1/" });
  const filePath = path.join(s.workspace, "notes", "todo.txt");
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, "");
  const e = await failure(s.service.pushCurrent({ filePath, author }));
  assert.match(e.message, /U######\/<script>\/draft/);
  assert.match(e.message, /git clone/);
  assert.deepStrictEqual(s.said.questions, []);
});

test("a clone of another repo around the script's folder is not taken for the script", async () => {
  const s = setup();
  const place = await pulledAt(s, ["scripts", "MyScript"]);
  fs.mkdirSync(path.join(s.workspace, ".git"));
  fs.writeFileSync(
    path.join(s.workspace, ".git", "config"),
    '[remote "origin"]\n\turl = https://git.example.test/team/workspace.git\n'
  );
  const audit = await s.service.audit({
    filePath: path.join(place, "declarations", "lib.d.ts"),
    workspacePath: s.workspace,
  });
  assert.deepStrictEqual(audit.changedFiles, []);
  const e = await failure(s.service.pushCurrent({ filePath: path.join(s.workspace, "readme.md"), author }));
  assert.match(e.message, /U######/);
});

test("a folder whose clone is of another script than its metadata says stops a push, naming both", async () => {
  const persistence = memoryPersistence();
  const a = setup({ name: "A", persistence });
  await a.service.pull({ formulaUrl: a.url, workspacePath: a.workspace });
  const b = setup({ name: "B", persistence, workspace: a.workspace });
  await b.service.pull({ formulaUrl: b.url, workspacePath: b.workspace });
  const at = (name) => path.join(a.workspace, U, name, "draft");
  fs.rmSync(at("B"), { recursive: true });
  fs.cpSync(at("A"), at("B"), { recursive: true });
  const e = await failure(b.service.pushCurrent({ filePath: path.join(at("B"), "main.ts"), author }));
  assert.match(e.message, new RegExp(a.repo));
  assert.match(e.message, new RegExp(b.repo));
});

test("a pull into a folder that holds a clone of another script stops, naming both", async () => {
  const s = setup();
  const other = setup();
  await other.service.pull({ formulaUrl: other.url, workspacePath: s.workspace });
  assert.strictEqual(await s.service.pull({ formulaUrl: s.url, workspacePath: s.workspace }), null);
  assert.match(s.said.errors.join("\n"), new RegExp(`${s.repo}.*holds a git clone of script ${other.repo}`));
});

test("pullCurrent and pushCurrent with enableGit switch a WebDAV script without asking", async () => {
  for (const act of ["pull", "push"]) {
    const s = setup({ repo: { mode: "WEBDAV" }, hostSetting: true });
    const draft = path.join(s.workspace, U, "MyScript", "draft");
    fs.mkdirSync(draft, { recursive: true });
    edit(draft);
    await s.store.whenReady();
    await s.store.upsert({ scriptName: "MyScript", U, webdavId: s.webdavId, pushPullRecords: [] });
    const result =
      act === "pull"
        ? await s.service.pullCurrent({ filePath: draft, workspacePath: s.workspace, enableGit: true })
        : await s.service.pushCurrent({ filePath: draft, author, enableGit: true, overwrite: ["main.ts"] });
    assert.strictEqual(result.switchedToGit, true, act);
    assert.deepStrictEqual(s.said.questions, []);
  }
});

test("a script pulled into a second workspace leaves the first one working", async () => {
  const s = setup();
  await s.service.pull({ formulaUrl: s.url, workspacePath: s.workspace });
  s.platform.name = "New name";
  const second = path.join(s.workspace, "second");
  await s.service.pull({ formulaUrl: s.url, workspacePath: second });
  assert.ok(fs.existsSync(path.join(second, U, "New name", "draft", "main.ts")));
  const draft = path.join(s.workspace, U, "MyScript", "draft");
  edit(draft);
  assert.strictEqual((await s.service.pushCurrent({ filePath: path.join(draft, "main.ts"), author })).pushed, true);
  await s.service.pullCurrent({ filePath: draft, workspacePath: s.workspace });
  assert.deepStrictEqual(s.folders(), ["MyScript"]);
});

// ── a script by its id or its clone URL ───────────────────────────────

for (const [what, address] of [
  ["its git clone URL", (s) => `${site()}git/${s.repo}`],
  ["its git clone URL with .git", (s) => `${site()}git/${s.repo}.git`],
]) {
  test(`pull and push take a script by ${what}`, async () => {
    const s = setup();
    await s.service.pull({ formulaUrl: address(s), workspacePath: s.workspace });
    const rootPath = path.join(s.workspace, U, "MyScript");
    assert.ok(fs.existsSync(path.join(rootPath, "declarations", "lib.d.ts")));
    assert.strictEqual(s.store.findByWebdavId(U, s.webdavId).scriptName, "MyScript");
    edit(path.join(rootPath, "draft"));
    assert.strictEqual((await s.service.push({ targetUrl: address(s), rootPath, author })).pushed, true);
  });
}

test("pull and push take a script by its id, with the site named or read from the clone", async () => {
  const s = setup();
  await s.service.pull({ formulaUrl: s.repo, host: site(), workspacePath: s.workspace });
  const rootPath = path.join(s.workspace, U, "MyScript");
  edit(path.join(rootPath, "draft"));
  assert.strictEqual((await s.service.push({ targetUrl: s.repo, rootPath, author })).pushed, true);
});

test("an id with no site to look it up on is refused with the ways to name one", async () => {
  const s = setup();
  const e = await failure(s.service.pull({ formulaUrl: s.repo, workspacePath: s.workspace }));
  assert.match(e.message, new RegExp(s.repo));
  assert.match(e.message, /does not say which site/);
  assert.deepStrictEqual(s.folders(), []);
});

test("an id the account may not see, and one that is no script's, are told apart from a bad address", async () => {
  const { Err } = require("../dist/Err.js");
  const hidden = setup({ hidden: true });
  const e = await failure(
    hidden.service.pull({ formulaUrl: `${site()}git/${hidden.repo}`, workspacePath: hidden.workspace })
  );
  assert.ok(e instanceof Err.ScriptNotVisibleError, `${e.name}: ${e.message}`);
  for (const formulaUrl of [`${site()}git/530001___12`, `${site()}git/component/thing.git`, `${site()}shared/x.jsp`]) {
    const s = setup();
    const bad = await failure(s.service.pull({ formulaUrl, workspacePath: s.workspace }));
    assert.ok(bad instanceof Err.UrlParsingError, `${formulaUrl}: ${bad.name}: ${bad.message}`);
    assert.match(bad.message, /\/git\/<id>/);
    assert.deepStrictEqual(s.said.lookups, []);
  }
});

run("ScriptLocation", tests);
