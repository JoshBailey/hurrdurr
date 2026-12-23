import { describe, expect, it } from 'vitest';

import { splitPatchFiles, summarizePatchFiles, type PatchFile } from './diff-files';

function patchOf(...rows: string[]): string {
  return `${rows.join('\n')}\n`;
}

function singleFile(patch: string): PatchFile {
  const files = splitPatchFiles(patch);
  expect(files).toHaveLength(1);
  return files[0]!;
}

const MODIFIED_PATCH = patchOf(
  'diff --git a/src/app.ts b/src/app.ts',
  'index 1111111..2222222 100644',
  '--- a/src/app.ts',
  '+++ b/src/app.ts',
  '@@ -1,3 +1,3 @@',
  ' one',
  '-two',
  '+TWO',
  ' three',
);

const MULTI_FILE_PATCH = patchOf(
  'diff --git a/first.txt b/first.txt',
  'index 1111111..2222222 100644',
  '--- a/first.txt',
  '+++ b/first.txt',
  '@@ -1,2 +1,2 @@',
  ' keep',
  '-old',
  '+new',
  'diff --git a/second.txt b/second.txt',
  'index 3333333..4444444 100644',
  '--- a/second.txt',
  '+++ b/second.txt',
  '@@ -1 +1,3 @@',
  ' keep',
  '+added',
  '+also',
);

const NEW_FILE_PATCH = patchOf(
  'diff --git a/new.txt b/new.txt',
  'new file mode 100644',
  'index 0000000..3e75765',
  '--- /dev/null',
  '+++ b/new.txt',
  '@@ -0,0 +1,2 @@',
  '+new',
  '+file',
);

const DELETED_PATCH = patchOf(
  'diff --git a/gone.txt b/gone.txt',
  'deleted file mode 100644',
  'index abaddc0..0000000',
  '--- a/gone.txt',
  '+++ /dev/null',
  '@@ -1,2 +0,0 @@',
  '-old',
  '-content',
);

const RENAME_PATCH = patchOf(
  'diff --git a/old.txt b/renamed.txt',
  'similarity index 94%',
  'rename from old.txt',
  'rename to renamed.txt',
  'index c4352f8..39b3a96 100644',
  '--- a/old.txt',
  '+++ b/renamed.txt',
  '@@ -18,3 +18,4 @@ line 17',
  ' line 18',
  ' line 19',
  ' line 20',
  '+line 21',
);

const SPACED_PATH_PATCH = patchOf(
  'diff --git a/file with space.txt b/file with space.txt',
  'index 814f4a4..f687d0f 100644',
  '--- a/file with space.txt\t',
  '+++ b/file with space.txt\t',
  '@@ -1,2 +1,2 @@',
  ' one',
  '-two',
  '+changed',
);

const QUOTED_PATH_PATCH = String.raw`diff --git "a/caf\303\251.txt" "b/caf\303\251.txt"
index de98044..7be73ce 100644
--- "a/caf\303\251.txt"
+++ "b/caf\303\251.txt"
@@ -1,3 +1,3 @@
 a
-b
+B
 c
`;

const ESCAPED_QUOTED_PATCH = String.raw`diff --git "a/tab\tname\"slash\\.txt" "b/tab\tname\"slash\\.txt"
index 1111111..2222222 100644
`;

const BINARY_PATCH = patchOf(
  'diff --git a/bin.dat b/bin.dat',
  'index eaf36c1..b22db6b 100644',
  'Binary files a/bin.dat and b/bin.dat differ',
);

const BINARY_WITH_SPACE_PATCH = patchOf(
  'diff --git a/bin with space.dat b/bin with space.dat',
  'index eaf36c1..b22db6b 100644',
  'Binary files a/bin with space.dat and b/bin with space.dat differ',
);

const GIT_BINARY_PATCH = patchOf(
  'diff --git a/image.png b/image.png',
  'index 1111111..2222222 100644',
  'GIT binary patch',
  'literal 12',
  'zcmV-0SI1',
);

const HEADER_NEW_PATH_PATCH = patchOf(
  'diff --git a/before.dat b/after.dat',
  'index eaf36c1..b22db6b 100644',
  'Binary files a/before.dat and b/after.dat differ',
);

const TRUNCATED_PATCH = [
  'diff --git a/first.txt b/first.txt',
  'index 1111111..2222222 100644',
  '--- a/first.txt',
  '+++ b/first.txt',
  '@@ -1 +1 @@',
  '-old',
  '+new',
  'diff --git a/second.txt b/second.txt',
  'index 3333333..4444444 100644',
  '--- a/second.txt',
  '+++ b/second.txt',
  '@@ -1,2 +1,2 @@',
  ' one',
  '-two',
].join('\n');

const TRUNCATED_HEADER_PATCH = 'diff --git a/only-header.txt';
const EMPTY_HEADER_PATCH = 'diff --git ';

const HEADERLESS_PATCH = patchOf('@@ -1,2 +1,2 @@', ' keep', '-old', '+new');

const PREAMBLE_PATCH = patchOf(
  'stray preamble line',
  'diff --git a/file.txt b/file.txt',
  'index 1111111..2222222 100644',
  '--- a/file.txt',
  '+++ b/file.txt',
  '@@ -1 +1 @@',
  '-old',
  '+new',
);

const LEADING_BLANK_PATCH = patchOf(
  '',
  'diff --git a/file.txt b/file.txt',
  'index 1111111..2222222 100644',
  '--- a/file.txt',
  '+++ b/file.txt',
  '@@ -1 +1 @@',
  '-old',
  '+new',
);

const ALL_PATCHES = [
  MODIFIED_PATCH,
  MULTI_FILE_PATCH,
  NEW_FILE_PATCH,
  DELETED_PATCH,
  RENAME_PATCH,
  SPACED_PATH_PATCH,
  QUOTED_PATH_PATCH,
  ESCAPED_QUOTED_PATCH,
  BINARY_PATCH,
  BINARY_WITH_SPACE_PATCH,
  GIT_BINARY_PATCH,
  HEADER_NEW_PATH_PATCH,
  TRUNCATED_PATCH,
  TRUNCATED_HEADER_PATCH,
  EMPTY_HEADER_PATCH,
  HEADERLESS_PATCH,
  PREAMBLE_PATCH,
  LEADING_BLANK_PATCH,
];

const LEGACY_SUMMARIZED_PATCHES = [
  MODIFIED_PATCH,
  MULTI_FILE_PATCH,
  NEW_FILE_PATCH,
  DELETED_PATCH,
  RENAME_PATCH,
  SPACED_PATH_PATCH,
  QUOTED_PATH_PATCH,
  ESCAPED_QUOTED_PATCH,
  BINARY_PATCH,
  BINARY_WITH_SPACE_PATCH,
  GIT_BINARY_PATCH,
  HEADER_NEW_PATH_PATCH,
  TRUNCATED_PATCH,
  TRUNCATED_HEADER_PATCH,
];

function legacySummarize(patch: string) {
  let files = 0;
  let additions = 0;
  let deletions = 0;
  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) files += 1;
    if (line.startsWith('+') && !line.startsWith('+++')) additions += 1;
    if (line.startsWith('-') && !line.startsWith('---')) deletions += 1;
  }
  return { files, additions, deletions };
}

describe('splitPatchFiles', () => {
  it('returns no entries for an empty or whitespace-only patch', () => {
    expect(splitPatchFiles('')).toEqual([]);
    expect(splitPatchFiles('  \n\t\n')).toEqual([]);
  });

  it('splits a single modified file and keeps its verbatim patch', () => {
    const file = singleFile(MODIFIED_PATCH);

    expect(file).toEqual({
      path: 'src/app.ts',
      patch: MODIFIED_PATCH,
      additions: 1,
      deletions: 1,
      binary: false,
    });
  });

  it('counts additions and deletions independently for each file', () => {
    const files = splitPatchFiles(MULTI_FILE_PATCH);

    expect(files).toHaveLength(2);
    expect(files[0]).toMatchObject({
      path: 'first.txt',
      additions: 1,
      deletions: 1,
      binary: false,
    });
    expect(files[1]).toMatchObject({
      path: 'second.txt',
      additions: 2,
      deletions: 0,
      binary: false,
    });
    expect(files[0]!.patch).toBe(
      patchOf(
        'diff --git a/first.txt b/first.txt',
        'index 1111111..2222222 100644',
        '--- a/first.txt',
        '+++ b/first.txt',
        '@@ -1,2 +1,2 @@',
        ' keep',
        '-old',
        '+new',
      ),
    );
    expect(files[1]!.patch).toBe(
      patchOf(
        'diff --git a/second.txt b/second.txt',
        'index 3333333..4444444 100644',
        '--- a/second.txt',
        '+++ b/second.txt',
        '@@ -1 +1,3 @@',
        ' keep',
        '+added',
        '+also',
      ),
    );
  });

  it('resolves new files produced by diff --no-index against /dev/null', () => {
    const file = singleFile(NEW_FILE_PATCH);

    expect(file.path).toBe('new.txt');
    expect(file.previousPath).toBeUndefined();
    expect(file.additions).toBe(2);
    expect(file.deletions).toBe(0);
    expect(file.binary).toBe(false);
  });

  it('resolves deleted files whose +++ line is /dev/null', () => {
    const file = singleFile(DELETED_PATCH);

    expect(file.path).toBe('gone.txt');
    expect(file.previousPath).toBeUndefined();
    expect(file.additions).toBe(0);
    expect(file.deletions).toBe(2);
  });

  it('tracks renames with their previous path', () => {
    const file = singleFile(RENAME_PATCH);

    expect(file.path).toBe('renamed.txt');
    expect(file.previousPath).toBe('old.txt');
    expect(file.additions).toBe(1);
    expect(file.deletions).toBe(0);
  });

  it('resolves paths that contain spaces', () => {
    const file = singleFile(SPACED_PATH_PATCH);

    expect(file.path).toBe('file with space.txt');
    expect(file.additions).toBe(1);
    expect(file.deletions).toBe(1);
  });

  it('decodes quoted paths with octal UTF-8 escapes', () => {
    const file = singleFile(QUOTED_PATH_PATCH);

    expect(file.path).toBe('café.txt');
    expect(file.additions).toBe(1);
    expect(file.deletions).toBe(1);
  });

  it('decodes the other C-style escapes in quoted paths', () => {
    const file = singleFile(ESCAPED_QUOTED_PATCH);

    expect(file.path).toBe('tab\tname"slash\\.txt');
  });

  it('flags binary sections and keeps their counts at zero', () => {
    const files = splitPatchFiles(BINARY_PATCH);
    expect(files).toHaveLength(1);
    expect(files[0]).toEqual({
      path: 'bin.dat',
      patch: BINARY_PATCH,
      additions: 0,
      deletions: 0,
      binary: true,
    });

    const spaced = singleFile(BINARY_WITH_SPACE_PATCH);
    expect(spaced.path).toBe('bin with space.dat');
    expect(spaced.binary).toBe(true);
    expect(spaced.additions).toBe(0);
    expect(spaced.deletions).toBe(0);

    const gitBinary = singleFile(GIT_BINARY_PATCH);
    expect(gitBinary.path).toBe('image.png');
    expect(gitBinary.binary).toBe(true);
    expect(gitBinary.additions).toBe(0);
    expect(gitBinary.deletions).toBe(0);
  });

  it('uses the b/ side of the header when no diff body names the file', () => {
    const file = singleFile(HEADER_NEW_PATH_PATCH);

    expect(file.path).toBe('after.dat');
    expect(file.previousPath).toBeUndefined();
    expect(file.binary).toBe(true);
  });

  it('keeps a final section truncated mid-hunk', () => {
    const files = splitPatchFiles(TRUNCATED_PATCH);

    expect(files).toHaveLength(2);
    expect(files[0]).toMatchObject({ path: 'first.txt', additions: 1, deletions: 1 });
    expect(files[1]).toMatchObject({
      path: 'second.txt',
      additions: 0,
      deletions: 1,
      binary: false,
    });
    expect(files[1]!.patch.endsWith(' one\n-two')).toBe(true);
  });

  it('recovers a truncated header path or falls back to Changes', () => {
    const headerOnly = singleFile(TRUNCATED_HEADER_PATCH);
    expect(headerOnly.path).toBe('only-header.txt');
    expect(headerOnly.additions).toBe(0);
    expect(headerOnly.deletions).toBe(0);
    expect(headerOnly.patch).toBe(TRUNCATED_HEADER_PATCH);

    const emptyHeader = singleFile(EMPTY_HEADER_PATCH);
    expect(emptyHeader.path).toBe('Changes');
    expect(emptyHeader.patch).toBe(EMPTY_HEADER_PATCH);
  });

  it('labels lines before the first diff header as Changes', () => {
    const headerless = singleFile(HEADERLESS_PATCH);
    expect(headerless.path).toBe('Changes');
    expect(headerless.additions).toBe(1);
    expect(headerless.deletions).toBe(1);
    expect(headerless.binary).toBe(false);
    expect(headerless.patch).toBe(HEADERLESS_PATCH);

    const preamble = splitPatchFiles(PREAMBLE_PATCH);
    expect(preamble).toHaveLength(2);
    expect(preamble[0]).toEqual({
      path: 'Changes',
      patch: 'stray preamble line\n',
      additions: 0,
      deletions: 0,
      binary: false,
    });
    expect(preamble[1]).toMatchObject({ path: 'file.txt', additions: 1, deletions: 1 });
  });

  it('keeps leading blank lines with the first section instead of adding a Changes entry', () => {
    const file = singleFile(LEADING_BLANK_PATCH);

    expect(file.path).toBe('file.txt');
    expect(file.patch).toBe(LEADING_BLANK_PATCH);
  });

  it('concatenates entry patches back to the original patch', () => {
    for (const patch of ALL_PATCHES) {
      const rebuilt = splitPatchFiles(patch)
        .map((file) => file.patch)
        .join('');
      expect(rebuilt).toBe(patch);
    }
  });
});

describe('summarizePatchFiles', () => {
  it('sums per-file entries for toolbar totals', () => {
    expect(summarizePatchFiles(splitPatchFiles(MULTI_FILE_PATCH))).toEqual({
      files: 2,
      additions: 3,
      deletions: 1,
    });
    expect(summarizePatchFiles([])).toEqual({ files: 0, additions: 0, deletions: 0 });
  });

  it('matches the legacy whole-patch summarize totals', () => {
    for (const patch of LEGACY_SUMMARIZED_PATCHES) {
      expect(summarizePatchFiles(splitPatchFiles(patch))).toEqual(legacySummarize(patch));
    }
  });
});
