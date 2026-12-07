import { describe, expect, it } from 'vitest';

import { runCommandTitle } from './run-commands';

describe('runCommandTitle', () => {
  it('drops a leading absolute cd wrapper', () => {
    expect(runCommandTitle('cd /home/user/worktrees/project && npm test')).toBe('npm test');
    expect(runCommandTitle('cd /home/user/worktrees/project && npm test && npm run lint')).toBe(
      'npm test && npm run lint',
    );
    expect(runCommandTitle('  cd /tmp &&\nls -la')).toBe('ls -la');
  });

  it('handles quoted and escaped cd targets', () => {
    expect(runCommandTitle('cd "/home/user/work tree" && npm test')).toBe('npm test');
    expect(runCommandTitle("cd '/home/user/work tree' && npm test")).toBe('npm test');
    expect(runCommandTitle('cd /home/user/work\\ tree && npm test')).toBe('npm test');
  });

  it('keeps relative cd prefixes because they change where the command runs', () => {
    expect(runCommandTitle('cd packages/app && npm test')).toBe('cd packages/app && npm test');
    expect(runCommandTitle('cd .. && npm test')).toBe('cd .. && npm test');
  });

  it('leaves other commands untouched', () => {
    expect(runCommandTitle('npm test && cd /tmp')).toBe('npm test && cd /tmp');
    expect(runCommandTitle('echo "cd /tmp && ls"')).toBe('echo "cd /tmp && ls"');
    expect(runCommandTitle('cd /tmp')).toBe('cd /tmp');
    expect(runCommandTitle('cd /tmp &&')).toBe('cd /tmp &&');
    expect(runCommandTitle('cd /tmp &&   ')).toBe('cd /tmp &&   ');
    expect(runCommandTitle('')).toBe('');
  });

  it('strips only the outer wrapper, not a second cd in the command', () => {
    expect(runCommandTitle('cd /one && cd /two && make')).toBe('cd /two && make');
  });
});
