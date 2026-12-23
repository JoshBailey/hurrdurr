import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SessionNotice } from '../shared/notifications';
import type { AgentStatus, SessionSummary } from '../shared/types';
import { StatusMonitor } from './status-monitor';

function session(status: AgentStatus, overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: 'live:t1',
    kind: 'live',
    paneId: 't1',
    path: '/tmp/one.jsonl',
    sessionId: 'session-one',
    name: 'Alpha',
    cwd: '/tmp/alpha',
    preview: '',
    messageCount: 1,
    modified: '2026-01-01T00:00:00.000Z',
    status,
    ...overrides,
  };
}

function harness(options: { subscribed?: boolean } = {}) {
  const sink = {
    send: vi.fn<(notice: SessionNotice) => Promise<unknown>>().mockResolvedValue(undefined),
    hasSubscriptions: vi.fn(() => options.subscribed ?? true),
  };
  const log = { warn: vi.fn() };
  const readSessions = vi.fn<() => Promise<SessionSummary[]>>();
  // Every call reports a new revision, so each poll re-reads sessions by default.
  let revision = 0;
  const readRevision = vi.fn(async () => `revision-${(revision += 1)}`);
  const monitor = new StatusMonitor(readRevision, readSessions, sink, log, 10);
  return { sink, log, readSessions, readRevision, monitor };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('StatusMonitor', () => {
  it('does no work while no device is subscribed', async () => {
    const { sink, readSessions, readRevision, monitor } = harness({ subscribed: false });

    await expect(monitor.poll()).resolves.toEqual([]);
    expect(readRevision).not.toHaveBeenCalled();
    expect(readSessions).not.toHaveBeenCalled();
    expect(sink.send).not.toHaveBeenCalled();
  });

  it('skips reading Pi history when the live revision has not moved', async () => {
    const { readSessions, readRevision, monitor } = harness();
    readRevision.mockResolvedValue('unchanged');
    readSessions.mockResolvedValue([session('working')]);

    await monitor.poll();
    await monitor.poll();

    expect(readRevision).toHaveBeenCalledTimes(2);
    expect(readSessions).toHaveBeenCalledTimes(1);
  });

  it('re-reads a baseline after every subscriber leaves', async () => {
    const { sink, readSessions, readRevision, monitor } = harness();
    readRevision.mockResolvedValue('unchanged');
    readSessions.mockResolvedValue([session('working')]);
    await monitor.poll();

    sink.hasSubscriptions.mockReturnValue(false);
    await monitor.poll();
    sink.hasSubscriptions.mockReturnValue(true);
    readSessions.mockResolvedValue([session('done')]);
    await monitor.poll();

    // Resubscribing seeds a baseline instead of reporting the change it missed, so a
    // long absence cannot deliver a completion from days ago.
    expect(sink.send).not.toHaveBeenCalled();
  });

  it('pushes one notice per session that stops working', async () => {
    const { sink, readSessions, monitor } = harness();
    readSessions.mockResolvedValue([session('working')]);
    await monitor.poll();

    readSessions.mockResolvedValue([
      session('done'),
      session('blocked', { id: 'live:t2', paneId: 't2', sessionId: 'session-two', name: 'Beta' }),
    ]);
    await monitor.poll();

    expect(sink.send).toHaveBeenCalledTimes(1);
    expect(sink.send).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'live:t1',
        title: 'Alpha',
        body: 'Finished this turn. Open Hurrdurr to read the response.',
      }),
    );
  });

  it('stays quiet when a turn settles while detached subagents still run, then pushes once they finish', async () => {
    const { sink, readSessions, monitor } = harness();
    readSessions.mockResolvedValue([session('working')]);
    await monitor.poll();

    readSessions.mockResolvedValue([session('done', { asyncRuns: { active: 1 } })]);
    await monitor.poll();
    expect(sink.send).not.toHaveBeenCalled();

    // The top level stayed settled while the last run drained, so the deferred
    // settlement is delivered now — once, with both facts in the body.
    readSessions.mockResolvedValue([session('done', { asyncRuns: { active: 0 } })]);
    await monitor.poll();

    expect(sink.send).toHaveBeenCalledTimes(1);
    const notice = sink.send.mock.calls[0]?.[0];
    expect(notice?.body).toContain('Finished this turn');
    expect(notice?.body).toContain('Background subagents finished');

    await monitor.poll();
    expect(sink.send).toHaveBeenCalledTimes(1);
  });

  it('stays quiet when detached work finishes while the top level is still working', async () => {
    const { sink, readSessions, monitor } = harness();
    readSessions.mockResolvedValue([session('working', { asyncRuns: { active: 2 } })]);
    await monitor.poll();

    readSessions.mockResolvedValue([session('working', { asyncRuns: { active: 0 } })]);
    await monitor.poll();
    expect(sink.send).not.toHaveBeenCalled();

    readSessions.mockResolvedValue([session('done', { asyncRuns: { active: 0 } })]);
    await monitor.poll();

    expect(sink.send).toHaveBeenCalledTimes(1);
    expect(sink.send).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'live:t1',
        body: 'Finished this turn. Open Hurrdurr to read the response.',
      }),
    );
  });

  it('sends one notice when a settling turn also finishes background work', async () => {
    const { sink, readSessions, monitor } = harness();
    readSessions.mockResolvedValue([session('working', { asyncRuns: { active: 2 } })]);
    await monitor.poll();

    readSessions.mockResolvedValue([session('done', { asyncRuns: { active: 0 } })]);
    await monitor.poll();

    expect(sink.send).toHaveBeenCalledTimes(1);
    const notice = sink.send.mock.calls[0]?.[0];
    expect(notice?.body).toContain('Finished this turn');
    expect(notice?.body).toContain('Background subagents finished');
  });

  it('reports the first read failure of a streak only', async () => {
    const { log, readSessions, monitor } = harness();
    readSessions.mockRejectedValue(new Error('herdr-core is down'));

    await monitor.poll();
    await monitor.poll();

    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it('resumes after the failure clears', async () => {
    const { sink, log, readSessions, monitor } = harness();
    readSessions.mockRejectedValueOnce(new Error('herdr-core is down'));
    await monitor.poll();

    readSessions.mockResolvedValue([session('working')]);
    await monitor.poll();
    readSessions.mockResolvedValue([session('done')]);
    await monitor.poll();

    expect(sink.send).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it('reports a failed delivery without stopping later polls', async () => {
    const { sink, log, readSessions, monitor } = harness();
    sink.send.mockRejectedValue(new Error('push service is down'));
    readSessions.mockResolvedValue([session('working')]);
    await monitor.poll();
    readSessions.mockResolvedValue([session('done')]);
    await monitor.poll();

    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      'Push notification delivery failed',
    );
  });

  it('polls on an interval only between start and stop', async () => {
    vi.useFakeTimers();
    const { readSessions, monitor } = harness();
    readSessions.mockResolvedValue([]);

    monitor.start();
    monitor.start();
    await vi.advanceTimersByTimeAsync(30);
    expect(readSessions).toHaveBeenCalledTimes(3);

    monitor.stop();
    await vi.advanceTimersByTimeAsync(30);
    expect(readSessions).toHaveBeenCalledTimes(3);
  });
});
