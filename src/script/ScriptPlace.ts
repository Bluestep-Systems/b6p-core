import * as path from "path";
import { B6PUri } from "../B6PUri";
import { FolderNames, SpecialFiles } from "../constants";
import { DownstairsPathParser } from "../data/DownstairsPathParser";
import type { ScriptRepoAddress } from "../data/ScriptAddress";
import { Err } from "../Err";
import { clonedScriptAt } from "./GitSync";
import type { ScriptContext } from "./ScriptContext";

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

/**
 * The script folder and org a path names by its shape alone (`…/<U######>/<script>[/draft/…]`), or `null`.
 * @lastreviewed null
 */
export function shapeOf(fsPath: string): { rootPath: string; U: string } | null {
  try {
    const parsed = new DownstairsPathParser(fsPath);
    return { rootPath: parsed.getShavedName(), U: parsed.U };
  } catch (error) {
    if (error instanceof Err.InvalidUriStructureError) {
      return null;
    }
    throw error;
  }
}

function placeAt(rootPath: string | null, draftPath: string, repo: ScriptRepoAddress | null): ScriptPlace {
  const shape = rootPath === null ? null : shapeOf(rootPath);
  return { rootPath, draftPath, U: shape && shape.rootPath === rootPath ? shape.U : null, repo };
}

/**
 * The script a path belongs to: a file or folder in it, or its own folder. In order:
 * 1. the nearest clone of a script at or above the path, in any folder layout;
 * 2. the `<U######>/<script>` folders a pull makes;
 * 3. a folder with a `draft/` in it, whose script nothing here names.
 * @returns the place, or `null` when the path is in no script's folder
 * @lastreviewed null
 */
export async function scriptPlaceOf(ctx: ScriptContext, fsPath: string): Promise<ScriptPlace | null> {
  const start = path.resolve(fsPath);
  const above: string[] = [];
  for (let dir = start; ; dir = path.dirname(dir)) {
    above.push(dir);
    if (path.dirname(dir) === dir) {
      break;
    }
  }
  for (const dir of above) {
    const here = await clonedScriptAt(ctx, dir);
    if (here) {
      return placeAt(path.basename(dir) === FolderNames.DRAFT ? path.dirname(dir) : null, dir, here);
    }
    const [within] = path.relative(dir, start).split(path.sep);
    if (within === "" || OWN_NAMES.includes(within)) {
      const draftPath = path.join(dir, FolderNames.DRAFT);
      const below = await clonedScriptAt(ctx, draftPath);
      if (below) {
        return placeAt(dir, draftPath, below);
      }
    }
  }
  const shape = shapeOf(start);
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
