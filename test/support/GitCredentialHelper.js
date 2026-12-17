// A stand-in `b6p auth git-credential <action>` for GitCredential.test.js: git runs it as a credential helper
// (`!node GitCredentialHelper.js <state.json>`), it answers through the COMPILED GitCredentialService, exactly as a
// consumer wires it: stdin in, the answer on stdout, exit 0 whatever the answer.
//
// <state.json> holds { token, gatewayUrl, public, vouched? }: the stored token, the configured gateway URL, the public
// persistence (where GitCredentialHosts keeps the recorded tenant hosts) and, when present, the hosts a stand-in
// gateway vouches for (wired as `siteHosts`, so the `*.bluestep.net` row applies). The helper never writes, so a
// vouched host is answered but not recorded.

const fs = require("node:fs");
const { GitCredentialService, GitCredentialHosts, GitCredentialResets } = require("../../dist/index.js");

const [stateFile, action] = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
const persistence = {
  get: async (key) => state.public[key],
  set: async () => {
    throw new Error("the helper never writes");
  },
};
const toStderr = (...args) => process.stderr.write(`${args.join(" ")}\n`);
const service = new GitCredentialService({
  logger: { debug: toStderr, info: toStderr, warn: toStderr, error: toStderr },
  token: { token: async () => state.token },
  gatewayUrl: async () => state.gatewayUrl,
  hosts: new GitCredentialHosts(persistence),
  siteHosts:
    state.vouched === undefined
      ? undefined
      : { check: async (host) => (state.vouched.includes(host) ? { host, via: "vouched" } : null) },
  resets: new GitCredentialResets(persistence),
  gitConfig: {
    run: async () => {
      throw new Error("the helper never runs git config");
    },
    globalFile: () => {
      throw new Error("the helper never runs git config");
    },
  },
});

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", async () => {
  process.stdout.write(await service.answer(action, input));
});
