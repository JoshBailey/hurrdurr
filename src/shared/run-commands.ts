/**
 * Display-only summaries for shell commands shared by the browser renderer.
 *
 * Pi runs bash tools as `cd <workspace> && <command>`, so every run title repeats the
 * absolute workspace path the transcript already implies. Titles show the command
 * after that wrapper instead; the original command is never rewritten, only labelled.
 *
 * Only an absolute `cd` target is stripped. A meaningful relative `cd subdir && …`
 * stays visible, and anything that merely contains `&&` is untouched.
 */

/**
 * Matches a leading `cd` to an absolute path (bare, single-quoted, or double-quoted,
 * with backslash escapes) followed by `&&`.
 */
const LEADING_WORKSPACE_CD =
  /^[ \t]*cd[ \t]+(?:"(\/(?:[^"\\]|\\.)*)"|'(\/[^']*)'|(\/(?:(?:\\[ \t])|[^\s&;|\\])*))[ \t]*&&\s*([\s\S]*)$/;

/** The visible title for a run command, without Pi's leading absolute-`cd` wrapper. */
export function runCommandTitle(command: string): string {
  const remainder = LEADING_WORKSPACE_CD.exec(command)?.[4]?.trim();
  return remainder || command;
}
