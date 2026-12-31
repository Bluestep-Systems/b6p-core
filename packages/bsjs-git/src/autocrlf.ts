import git, { type PromiseFsClient } from "isomorphic-git";
import { GitAutocrlfError } from "./errors";

/**
 * Whether a `core.autocrlf` value makes isomorphic-git (since 1.45.2) convert CRLF to LF when it reads a working file:
 * `input` and every spelling of a true boolean (`true`, `yes`, `on`, a non-zero integer), in any case. Unset, `false`,
 * non-string values other than booleans and anything unrecognised are off, as they are for isomorphic-git.
 * @lastreviewed null
 */
export function autocrlfConverts(value: unknown): boolean {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value !== "string") {
    return false;
  }
  const v = value.trim().toLowerCase();
  if (v === "input" || v === "true" || v === "yes" || v === "on") {
    return true;
  }
  return /^[+-]?\d+$/.test(v) && Number(v) !== 0;
}

/**
 * Refuses a clone whose own config turns `core.autocrlf` on, before any status read, add, checkout or commit. Those
 * would then compare and store line-ending-converted bytes: a local CRLF edit would read as unchanged (and be
 * overwritten), and a commit would store bytes the file does not hold. Only the clone's own config counts: it is the
 * only one isomorphic-git reads.
 * @throws {GitAutocrlfError} when the value converts
 * @lastreviewed null
 */
export async function requireNoAutocrlf(fs: PromiseFsClient, dir: string): Promise<void> {
  const value: unknown = await git.getConfig({ fs, dir, path: "core.autocrlf" });
  if (autocrlfConverts(value)) {
    throw new GitAutocrlfError(dir, String(value));
  }
}
