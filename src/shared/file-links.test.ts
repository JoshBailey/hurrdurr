import { describe, expect, it } from 'vitest';

import { MAX_FILE_PATH_LENGTH, resolveFileLink } from './file-links';

describe('resolveFileLink', () => {
  it('leaves remote, anchor, mail, and protocol-relative targets untouched', () => {
    for (const href of [
      'https://example.com/report',
      'http://example.com:8080/a.png',
      'mailto:pi@example.com',
      '#section',
      '//cdn.example.com/shot.png',
    ]) {
      expect(resolveFileLink(href, '/home/user/project')).toEqual({ kind: 'external', href });
    }
  });

  it('keeps inline base64 images and rejects other data URLs', () => {
    const image = 'data:image/png;base64,iVBORw0KGgo=';
    expect(resolveFileLink(image)).toEqual({ kind: 'external', href: image });
    expect(resolveFileLink('data:text/html;base64,PHNjcmlwdD4=')).toMatchObject({
      kind: 'unresolvable',
    });
  });

  it('routes absolute paths through the file endpoint', () => {
    expect(resolveFileLink('/tmp/shot one.png').kind).toBe('local');
    expect(resolveFileLink('/tmp/shot%20one.png')).toEqual({
      kind: 'local',
      href: '/api/files?path=%2Ftmp%2Fshot%20one.png',
      path: '/tmp/shot one.png',
      label: 'shot one.png',
    });
  });

  it('resolves relative paths against the session working directory', () => {
    expect(resolveFileLink('docs/screenshots/list.png', '/home/user/project')).toEqual({
      kind: 'local',
      href: '/api/files?path=docs%2Fscreenshots%2Flist.png&cwd=%2Fhome%2Fuser%2Fproject',
      path: 'docs/screenshots/list.png',
      label: 'list.png',
    });
  });

  it('degrades relative paths without a working directory', () => {
    expect(resolveFileLink('docs/list.png').kind).toBe('unresolvable');
    expect(resolveFileLink('docs/list.png', '   ').kind).toBe('unresolvable');
    expect(resolveFileLink('docs/list.png', 'relative/base').kind).toBe('unresolvable');
  });

  it('accepts file URL variants but not remote hosts', () => {
    for (const href of [
      'file:///tmp/shot.png',
      'file://localhost/tmp/shot.png',
      'file:/tmp/shot.png',
    ]) {
      expect(resolveFileLink(href)).toEqual({
        kind: 'local',
        href: '/api/files?path=%2Ftmp%2Fshot.png',
        path: '/tmp/shot.png',
        label: 'shot.png',
      });
    }
    expect(resolveFileLink('file:///tmp/shot%20one.png')).toMatchObject({
      kind: 'local',
      path: '/tmp/shot one.png',
      href: '/api/files?path=%2Ftmp%2Fshot%20one.png',
    });
    expect(resolveFileLink('file://server/share/shot.png')).toMatchObject({
      kind: 'unresolvable',
    });
  });

  it('never produces an href for unsupported schemes or home paths', () => {
    for (const href of [
      'javascript:alert(1)',
      'vbscript:msgbox(1)',
      'ftp://example.com/a.png',
      'C:/Users/shot.png',
      '~/projects/shot.png',
      '~',
    ]) {
      const link = resolveFileLink(href, '/home/user/project');
      expect(link.kind).toBe('unresolvable');
      expect(link).not.toHaveProperty('href');
    }
  });

  it('drops fragments and queries from local paths', () => {
    expect(resolveFileLink('/tmp/shot.png#L10')).toMatchObject({
      kind: 'local',
      path: '/tmp/shot.png',
    });
    expect(resolveFileLink('notes.md?raw=1', '/project')).toMatchObject({
      kind: 'local',
      path: 'notes.md',
    });
  });

  it('rejects empty and oversized paths', () => {
    expect(resolveFileLink('   ')).toMatchObject({ kind: 'unresolvable' });
    const long = `/${'a'.repeat(MAX_FILE_PATH_LENGTH)}.png`;
    expect(resolveFileLink(long).kind).toBe('unresolvable');
    expect(resolveFileLink('/tmp/\u0000shot.png').kind).toBe('unresolvable');
  });

  it('labels paths with a basename that always has a value', () => {
    expect(resolveFileLink('/tmp/')).toMatchObject({ kind: 'unresolvable', label: 'tmp' });
    expect(resolveFileLink('/tmp/a/b/')).toMatchObject({
      kind: 'unresolvable',
      path: '/tmp/a/b/',
    });
    expect(resolveFileLink('relative.md', '/project')).toMatchObject({ label: 'relative.md' });
  });
});
