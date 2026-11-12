export function DiffPatch({ diff, label = 'Diff' }: { diff: string; label?: string }) {
  return (
    <pre className="diff-view" aria-label={label}>
      {diff.split('\n').map((line, index) => {
        const kind = line.startsWith('+')
          ? 'added'
          : line.startsWith('-')
            ? 'removed'
            : line.startsWith('@@')
              ? 'hunk'
              : '';
        return (
          <div className={`diff-line ${kind}`} key={index}>
            {line || ' '}
          </div>
        );
      })}
    </pre>
  );
}
