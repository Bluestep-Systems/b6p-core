import * as path from "path";
import { B6PUri } from "../B6PUri";
import { FolderNames } from "../constants";
import { DownstairsPathParser } from "../data/DownstairsPathParser";
import { Err } from "../Err";
import type { ScriptContext } from "./ScriptContext";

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

/**
 * The script's own folder around a draft, or `null` when what is around it is not the script's: a clone of the draft
 * alone, whatever its folder is called. It is the script's in the `<U######>/<script>` folders, and elsewhere when a pull
 * put `declarations/` beside the draft (a pulled folder that was moved).
 * @lastreviewed null
 */
export async function scriptRootOf(ctx: ScriptContext, draftPath: string): Promise<string | null> {
  if (path.basename(draftPath) !== FolderNames.DRAFT) {
    return null;
  }
  const around = path.dirname(draftPath);
  if (shapeOf(around)?.rootPath === around) {
    return around;
  }
  const declarations = B6PUri.fromFsPath(path.join(around, FolderNames.DECLARATIONS));
  return (await ctx.fs.exists(declarations)) ? around : null;
}
