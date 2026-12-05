import * as fs from "node:fs";
import { Err } from "../Err";
import * as path from "node:path";

/**
 * Keep a minted secret that b6p received but could not store: write it, alone with a newline, to a new file
 * `recovered-token-<timestamp>` in `dir` (created with `O_EXCL` and mode `0600`, so it is never another file and never
 * readable by anyone else), and return the file's path. The secret is never logged or put in a message; the path is
 * what a consumer shows (`b6p auth set < <path>` stores it). `null` when the file could not be written, which never
 * throws: the caller still has the secret on its error.
 *
 * @param dir b6p's own folder (`~/.b6p`)
 * @param secret the token
 * @param now the time for the name; defaults to now
 * @lastreviewed null
 */
export function writeRecoveryFile(dir: string, secret: string, now: Date = new Date()): string | null {
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch {
    return null;
  }
  for (let n = 0; n < 100; n++) {
    const file = path.join(dir, `recovered-token-${stamp}${n === 0 ? "" : `-${n}`}`);
    let fd: number;
    try {
      fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        continue;
      }
      return null;
    }
    try {
      fs.writeSync(fd, `${secret}\n`);
      fs.fsyncSync(fd);
      return file;
    } catch {
      try {
        fs.unlinkSync(file);
      } catch {
        // Nothing more can be done; the secret is still on the error.
      }
      return null;
    } finally {
      fs.closeSync(fd);
    }
  }
  return null;
}

const DEFERRED: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];

/**
 * Run `work`, a short critical section that must finish once begun (a rotation and the store of its replacement:
 * the gateway revokes the old secret the moment it answers), with SIGINT, SIGTERM and SIGHUP held back: a signal that
 * arrives meanwhile is recorded and raised again when `work` settles, so whatever would have handled it (the host's
 * own handler, or the default that ends the process) still does, only after the store has committed.
 *
 * While `work` runs, a listener of b6p's own is attached, so b6p's lock cleanup (which acts only when it is the sole
 * listener) stands aside too. Other listeners of the host's still run at once, as before.
 * @lastreviewed null
 */
export async function deferSignals<T>(work: () => Promise<T>): Promise<T> {
  const caught: NodeJS.Signals[] = [];
  const hold = (signal: NodeJS.Signals): void => {
    caught.push(signal);
  };
  const attached: NodeJS.Signals[] = [];
  for (const signal of DEFERRED) {
    try {
      process.on(signal, hold);
      attached.push(signal);
    } catch {
      // A platform without this signal.
    }
  }
  try {
    return await work();
  } finally {
    for (const signal of attached) {
      process.removeListener(signal, hold);
    }
    const first = caught[0];
    if (first !== undefined) {
      // Raised again on the next turn, after the caller has seen the result: the same signal, so the exit status is
      // what it would have been.
      setImmediate(() => {
        try {
          process.kill(process.pid, first);
        } catch {
          // The process is already stopping.
        }
      });
    }
  }
}

/**
 * Before throwing an error that carries a minted secret b6p did not store (`GatewayTokenStoreError`, or
 * `GatewayOffContractTokenError` with `stored: false`), keep the secret in a recovery file through
 * `ctx.recoverSecret` and put the file's path on the error (`recoveryFile`). Returns the error, for `throw keepUnstored(…)`.
 * Never throws; a secret that was stored gets no file.
 * @lastreviewed null
 */
export function keepUnstored<E extends Err.GatewayTokenStoreError | Err.GatewayOffContractTokenError>(
  ctx: { recoverSecret?(secret: string): string | null },
  error: E
): E {
  if (ctx.recoverSecret === undefined) {
    return error;
  }
  const secret =
    error instanceof Err.GatewayTokenStoreError
      ? error.replacement.token
      : (error as Err.GatewayOffContractTokenError).stored
        ? undefined
        : (error as Err.GatewayOffContractTokenError).secret;
  if (secret === undefined) {
    return error;
  }
  try {
    error.recoveryFile = ctx.recoverSecret(secret);
  } catch {
    error.recoveryFile = null;
  }
  return error;
}
