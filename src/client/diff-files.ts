export interface PatchFile {
  /** Display path: the new path when there is one, otherwise the old path. */
  path: string;
  /** Previous path for renames/copies, when git reports one. */
  previousPath?: string;
  /** This file's complete patch text, header included, so DiffPatch can render it verbatim. */
  patch: string;
  additions: number;
  deletions: number;
  binary: boolean;
}

const DIFF_HEADER = 'diff --git ';
const FALLBACK_PATH = 'Changes';
const PREVIOUS_PATH_PREFIXES = ['rename from ', 'copy from '] as const;
const NEW_PATH_PREFIXES = ['rename to ', 'copy to '] as const;

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

const ESCAPE_BYTES: Record<string, number> = {
  '\\': 0x5c,
  '"': 0x22,
  t: 0x09,
  n: 0x0a,
  r: 0x0d,
  b: 0x08,
  f: 0x0c,
  v: 0x0b,
  a: 0x07,
};

interface PatchLine {
  text: string;
  start: number;
  end: number;
}

interface PatchSection {
  lines: PatchLine[];
  start: number;
}

/**
 * Split a git patch into one entry per file. Section boundaries follow the
 * `diff --git ` headers git emits for tracked and untracked (`--no-index`) files;
 * every entry keeps its verbatim slice so the concatenated entries reproduce the
 * original patch.
 */
export function splitPatchFiles(patch: string): PatchFile[] {
  if (patch.trim() === '') return [];

  const lines = patchLines(patch);
  const sections: PatchSection[] = [];
  const preambleLines: PatchLine[] = [];
  let current: PatchSection | undefined;

  for (const line of lines) {
    if (line.text.startsWith(DIFF_HEADER)) {
      current = { lines: [line], start: line.start };
      sections.push(current);
    } else if (current) {
      current.lines.push(line);
    } else {
      preambleLines.push(line);
    }
  }

  if (sections.length === 0) {
    return [createPatchFile(lines, patch, undefined)];
  }

  const files: PatchFile[] = [];
  const firstHeader = sections[0]!;
  const preamblePatch = patch.slice(0, firstHeader.start);
  let firstSectionStart = firstHeader.start;
  if (preamblePatch.trim() !== '') {
    files.push(createPatchFile(preambleLines, preamblePatch, undefined));
  } else if (preamblePatch !== '') {
    // Whitespace before the first header stays attached to that section so the
    // entries still concatenate back to the original patch.
    firstSectionStart = 0;
  }

  for (let index = 0; index < sections.length; index += 1) {
    const section = sections[index]!;
    const start = index === 0 ? firstSectionStart : section.start;
    const end = index + 1 < sections.length ? sections[index + 1]!.start : patch.length;
    files.push(createPatchFile(section.lines, patch.slice(start, end), section.lines[0]!.text));
  }

  return files;
}

export function summarizePatchFiles(files: readonly PatchFile[]): {
  files: number;
  additions: number;
  deletions: number;
} {
  let additions = 0;
  let deletions = 0;
  for (const file of files) {
    additions += file.additions;
    deletions += file.deletions;
  }
  return { files: files.length, additions, deletions };
}

function patchLines(patch: string): PatchLine[] {
  const lines: PatchLine[] = [];
  let start = 0;
  while (start < patch.length) {
    const newline = patch.indexOf('\n', start);
    if (newline === -1) {
      lines.push({ text: patch.slice(start), start, end: patch.length });
      break;
    }
    lines.push({ text: patch.slice(start, newline), start, end: newline + 1 });
    start = newline + 1;
  }
  return lines;
}

function createPatchFile(
  lines: readonly PatchLine[],
  patch: string,
  headerLine: string | undefined,
): PatchFile {
  let additions = 0;
  let deletions = 0;
  let binary = false;

  // Counts mirror the toolbar summary that scanned the whole patch: `+++`/`---`
  // file headers are excluded, so only hunk additions and deletions count.
  for (const { text } of lines) {
    if (text.startsWith('Binary files ') || text.startsWith('GIT binary patch')) binary = true;
    if (text.startsWith('+') && !text.startsWith('+++')) additions += 1;
    if (text.startsWith('-') && !text.startsWith('---')) deletions += 1;
  }
  if (binary) {
    additions = 0;
    deletions = 0;
  }

  let previousPath: string | undefined;
  let renameTo: string | undefined;
  let plusPath: string | undefined;
  let minusPath: string | undefined;
  let headerOld: string | undefined;
  let headerNew: string | undefined;

  if (headerLine !== undefined) {
    const headerPaths = parseDiffHeader(headerLine);
    headerOld = headerPaths.oldPath;
    headerNew = headerPaths.newPath;

    for (let index = 1; index < lines.length; index += 1) {
      const { text } = lines[index]!;
      if (text.startsWith('@@')) break;
      const fromValue = afterPrefix(text, PREVIOUS_PATH_PREFIXES);
      if (fromValue !== undefined) {
        previousPath = parsePath(fromValue, undefined);
        continue;
      }
      const toValue = afterPrefix(text, NEW_PATH_PREFIXES);
      if (toValue !== undefined) {
        renameTo = parsePath(toValue, undefined);
        continue;
      }
      if (text.startsWith('+++ ')) {
        plusPath = parsePath(text.slice(4), 'b/');
        continue;
      }
      if (text.startsWith('--- ')) {
        minusPath = parsePath(text.slice(4), 'a/');
      }
    }
  }

  const path = renameTo ?? plusPath ?? minusPath ?? headerNew ?? headerOld ?? FALLBACK_PATH;
  const file: PatchFile = { path, patch, additions, deletions, binary };
  if (previousPath !== undefined) file.previousPath = previousPath;
  return file;
}

function afterPrefix(line: string, prefixes: readonly string[]): string | undefined {
  for (const prefix of prefixes) {
    if (line.startsWith(prefix)) return line.slice(prefix.length);
  }
  return undefined;
}

/** Resolve a whole-line path value from `---`, `+++`, `rename`, or `copy` headers. */
function parsePath(raw: string, prefix: 'a/' | 'b/' | undefined): string | undefined {
  let value = raw;
  while (value.endsWith('\t')) value = value.slice(0, -1);
  if (value.startsWith('"')) {
    const token = readQuotedToken(value, 0);
    if (!token) return undefined;
    value = token.value;
  }
  return finalizePath(value, prefix);
}

function finalizePath(value: string, prefix: 'a/' | 'b/' | undefined): string | undefined {
  if (value === '' || value === '/dev/null') return undefined;
  const stripped =
    prefix !== undefined && value.startsWith(prefix) ? value.slice(prefix.length) : value;
  return stripped === '' ? undefined : stripped;
}

function parseDiffHeader(headerLine: string): { oldPath?: string; newPath?: string } {
  const rest = headerLine.slice(DIFF_HEADER.length);
  if (rest === '') return {};

  if (rest.startsWith('"')) {
    const first = readQuotedToken(rest, 0);
    if (!first) return {};
    const oldPath = finalizePath(first.value, 'a/');
    let cursor = first.next;
    while (rest[cursor] === ' ') cursor += 1;
    if (rest[cursor] === '"') {
      const second = readQuotedToken(rest, cursor);
      return { oldPath, newPath: second ? finalizePath(second.value, 'b/') : undefined };
    }
    const remainder = rest.slice(cursor);
    return { oldPath, newPath: remainder === '' ? undefined : parsePath(remainder, 'b/') };
  }

  // Unquoted paths may contain spaces, so a quoted second path is the only
  // unambiguous split when the old path was not quoted.
  const quotedSecondStart = rest.indexOf(' "');
  if (quotedSecondStart !== -1) {
    const second = readQuotedToken(rest, quotedSecondStart + 1);
    if (second) {
      return {
        oldPath: parsePath(rest.slice(0, quotedSecondStart), 'a/'),
        newPath: finalizePath(second.value, 'b/'),
      };
    }
  }

  const separators: number[] = [];
  let separator = rest.indexOf(' b/');
  while (separator !== -1) {
    separators.push(separator);
    separator = rest.indexOf(' b/', separator + 1);
  }

  // For the common unquoted case both sides are the same path, which also
  // disambiguates spaces and embedded ` b/` sequences.
  for (const index of separators) {
    const oldPath = parsePath(rest.slice(0, index), 'a/');
    const newPath = parsePath(rest.slice(index + 1), 'b/');
    if (oldPath !== undefined && oldPath === newPath) return { oldPath, newPath };
  }

  if (separators.length > 0) {
    const last = separators[separators.length - 1]!;
    return {
      oldPath: parsePath(rest.slice(0, last), 'a/'),
      newPath: parsePath(rest.slice(last + 1), 'b/'),
    };
  }

  const space = rest.indexOf(' ');
  if (space === -1) return { oldPath: parsePath(rest, 'a/') };
  return {
    oldPath: parsePath(rest.slice(0, space), 'a/'),
    newPath: parsePath(rest.slice(space + 1), 'b/'),
  };
}

/**
 * Decode a git C-style quoted path token. Git emits octal escapes for non-ASCII
 * bytes, so escapes are collected as bytes and decoded once as UTF-8.
 */
function readQuotedToken(
  input: string,
  start: number,
): { value: string; next: number } | undefined {
  if (input[start] !== '"') return undefined;
  const bytes: number[] = [];
  let index = start + 1;
  while (index < input.length) {
    const char = input[index]!;
    if (char === '"') {
      return { value: utf8Decoder.decode(Uint8Array.from(bytes)), next: index + 1 };
    }
    if (char === '\\') {
      const escaped = input[index + 1];
      if (escaped === undefined) {
        index += 1;
        break;
      }
      const octal = readOctal(input, index + 1);
      if (octal) {
        bytes.push(octal.value);
        index = octal.next;
        continue;
      }
      const mapped = ESCAPE_BYTES[escaped];
      if (mapped !== undefined) bytes.push(mapped);
      else appendUtf8(bytes, escaped);
      index += 2;
      continue;
    }
    let runEnd = index + 1;
    while (runEnd < input.length) {
      const nextChar = input[runEnd]!;
      if (nextChar === '"' || nextChar === '\\') break;
      runEnd += 1;
    }
    appendUtf8(bytes, input.slice(index, runEnd));
    index = runEnd;
  }
  // Unterminated (truncated) quote: return the decoded prefix as best effort.
  return { value: utf8Decoder.decode(Uint8Array.from(bytes)), next: index };
}

function readOctal(input: string, start: number): { value: number; next: number } | undefined {
  let end = start;
  while (end < start + 3 && end < input.length) {
    const char = input[end]!;
    if (char < '0' || char > '7') break;
    end += 1;
  }
  if (end === start) return undefined;
  return { value: Number.parseInt(input.slice(start, end), 8), next: end };
}

function appendUtf8(bytes: number[], value: string) {
  for (const byte of utf8Encoder.encode(value)) bytes.push(byte);
}
