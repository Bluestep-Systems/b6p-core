/**
 * Characters Windows refuses in a file or folder name (the two separators included), and control characters.
 * @lastreviewed null
 */
const FORBIDDEN = /[<>:"/\\|?*\u0000-\u001f]/g;

/**
 * Names Windows keeps for devices, alone or before an extension.
 * @lastreviewed null
 */
const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(?=$|[. ])/i;

/**
 * The local folder name for a script's platform name: the name itself, with every character Windows refuses, and every
 * trailing dot or space, as `_`, and a reserved device name followed by `_`. The same on every system, so a workspace
 * shared between them has one name per script. A name already made this way comes back unchanged.
 * @param platformName The script's display name
 * @lastreviewed null
 */
export function localFolderName(platformName: string): string {
  return platformName
    .replace(FORBIDDEN, "_")
    .replace(/[. ]+$/, (run) => "_".repeat(run.length))
    .replace(RESERVED, "$1_");
}
