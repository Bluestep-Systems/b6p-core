import * as path from "path";
import { B6PUri } from "../B6PUri";
import { FolderNames, SpecialFiles } from "../constants";
import type { ScriptRepoAddress } from "../data/ScriptAddress";
import { clonedScriptAt, isOthersClone } from "./GitSync";
import type { ScriptContext } from "./ScriptContext";
import { scriptRootOf, shapeOf } from "./ScriptShape";

/**
 * Where a script is on this machine.
 * @lastreviewed null
 */
export interface ScriptPlace {
  /**
   * The folder that holds `draft/`, or `null` for a clone of the draft alone (`git clone -b draft <url>`), which has no
   * folder of the script's around it.
   * @lastreviewed null
   */
  readonly rootPath: string | null;
  /**
   * The draft: the git working tree.
   * @lastreviewed null
   */
  readonly draftPath: string;
  /**
   * The org the path itself names, when the script is in the `<U######>/<script>` folders a pull makes.
   * @lastreviewed null
   */
  readonly U: string | null;
  /**
   * The script the draft's clone is of (its `origin`), or `null` when it is no clone of a script.
   * @lastreviewed null
   */
  readonly repo: ScriptRepoAddress | null;
}

/**
 * The names that are a script's own under its folder: a path through one of them is in the script.
 * @lastreviewed null
 */
const OWN_NAMES: readonly string[] = [
  FolderNames.DRAFT,
  FolderNames.DECLARATIONS,
  FolderNames.SNAPSHOT,
  SpecialFiles.GITIGNORE,
];

function placeAt(rootPath: string | null, draftPath: string, repo: ScriptRepoAddress | null): ScriptPlace {
  const shape = rootPath === null ? null : shapeOf(rootPath);
  return { rootPath, draftPath, U: shape && shape.rootPath === rootPath ? shape.U : null, repo };
}

/**
 * {@link clonedScriptAt} for the walk up from a path in any other layout: a clone that belongs to another user of this
 * computer is not used, since the stored token goes to the site a clone names.
 * @lastreviewed null
 */
async function clonedAbove(ctx: ScriptContext, dir: string): Promise<ScriptRepoAddress | null> {
  const repo = await clonedScriptAt(ctx, dir);
  if (repo && (await isOthersClone(ctx, dir))) {
    ctx.logger.warn(`The git clone in ${dir} belongs to another user of this computer, so it is not used.`);
    return null;
  }
  return repo;
}

/**
 * The script a path belongs to: a file or folder in it, or its own folder. In order:
 * 1. for a path in the `<U######>/<script>` folders a pull makes, that folder: the clone in it, if there is one. What
 *    is above it is not looked at;
 * 2. the nearest clone of a script at or above the path, in any other folder layout. The root of a drive, which other
 *    users can often write to, is not looked at;
 * 3. a folder with a `draft/` in it, whose script nothing here names.
 * @returns the place, or `null` when the path is in no script's folder
 * @lastreviewed null
 */
export async function scriptPlaceOf(ctx: ScriptContext, fsPath: string): Promise<ScriptPlace | null> {
  const start = path.resolve(fsPath);
  const shape = shapeOf(start);
  const cloneAt = shape ? clonedScriptAt : clonedAbove;
  const above: string[] = [];
  for (let dir = start; path.dirname(dir) !== dir; dir = path.dirname(dir)) {
    above.push(dir);
    if (dir === shape?.rootPath) {
      break;
    }
  }
  for (const dir of above) {
    const here = await cloneAt(ctx, dir);
    if (here) {
      return placeAt(await scriptRootOf(ctx, dir), dir, here);
    }
    const [within] = path.relative(dir, start).split(path.sep);
    if (within === "" || OWN_NAMES.includes(within)) {
      const draftPath = path.join(dir, FolderNames.DRAFT);
      const below = await cloneAt(ctx, draftPath);
      if (below) {
        return placeAt(await scriptRootOf(ctx, draftPath), draftPath, below);
      }
    }
  }
  if (shape) {
    return placeAt(shape.rootPath, path.join(shape.rootPath, FolderNames.DRAFT), null);
  }
  const draft = above.find((dir) => path.basename(dir) === FolderNames.DRAFT);
  if (draft) {
    return placeAt(path.dirname(draft), draft, null);
  }
  const draftPath = path.join(start, FolderNames.DRAFT);
  return (await ctx.fs.exists(B6PUri.fromFsPath(draftPath))) ? placeAt(start, draftPath, null) : null;
}
