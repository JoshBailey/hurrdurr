import { describe, expect, it } from 'vitest';

import { PushEventLog } from './push-events';

describe('PushEventLog', () => {
  it('reports the newest event first with both clocks', () => {
    const log = new PushEventLog(() => new Date('2026-01-01T00:00:00.000Z'));

    log.record({ kind: 'received', at: '2026-01-01T00:00:01.000Z' });
    log.record({ kind: 'shown' });

    expect(log.recent()[0]).toEqual({
      kind: 'shown',
      at: '2026-01-01T00:00:00.000Z',
      receivedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(log.recent()[1]).toMatchObject({
      kind: 'received',
      at: '2026-01-01T00:00:01.000Z',
    });
  });

  it('keeps a bounded window so a noisy device cannot grow memory', () => {
    const log = new PushEventLog();
    for (let index = 0; index < 45; index += 1) log.record({ kind: 'received' });

    expect(log.recent()).toHaveLength(30);
  });

  it('truncates detail instead of storing arbitrary device text', () => {
    const log = new PushEventLog();
    const event = log.record({ kind: 'error', detail: 'x'.repeat(1000) });

    expect(event.detail).toHaveLength(300);
  });
});
