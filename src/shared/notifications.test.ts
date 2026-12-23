import { describe, expect, it } from 'vitest';

import { SessionStatusTracker, sessionNotice, shouldNotify, testNotice } from './notifications';
import type { AgentStatus, SessionSummary } from './types';

function session(overrides: Partial<SessionSummary> & { status?: AgentStatus }): SessionSummary {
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
    ...overrides,
  };
}

function working(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return session({ status: 'working', ...overrides });
}

describe('SessionStatusTracker', () => {
  it('ignores the first snapshot so history is never replayed', () => {
    const tracker = new SessionStatusTracker();

    expect(
      tracker.update([working(), session({ id: 'live:t2', paneId: 't2', status: 'done' })]),
    ).toEqual([]);
  });

  it('reports each settled status after work', () => {
    const tracker = new SessionStatusTracker();
    tracker.update([working()]);

    for (const status of ['done', 'idle', 'blocked', 'error'] as const) {
      tracker.update([working()]);
      const transitions = tracker.update([session({ status })]);
      expect(transitions).toHaveLength(1);
      expect(transitions[0]?.status).toBe(status);
      expect(transitions[0]?.session.name).toBe('Alpha');
    }
  });

  it('stays silent for a status that is not settled or never left work', () => {
    const tracker = new SessionStatusTracker();
    tracker.update([working()]);
    expect(tracker.update([session({ status: 'unknown' })])).toEqual([]);

    tracker.update([session({ status: 'idle' })]);
    expect(tracker.update([working()])).toEqual([]);
    expect(tracker.update([working()])).toEqual([]);
  });

  it('stays silent when a turn settles while detached subagents keep working', () => {
    const tracker = new SessionStatusTracker();
    tracker.update([working()]);

    expect(tracker.update([session({ status: 'done', asyncRuns: { active: 1 } })])).toEqual([]);

    tracker.reset();
    tracker.update([working({ asyncRuns: { active: 1 } })]);
    expect(tracker.update([session({ status: 'idle', asyncRuns: { active: 1 } })])).toEqual([]);
  });

  it('still reports a settled turn when no detached work is active', () => {
    const tracker = new SessionStatusTracker();
    tracker.update([working({ asyncRuns: { active: 0 } })]);

    const transitions = tracker.update([session({ status: 'done', asyncRuns: { active: 0 } })]);
    expect(transitions).toHaveLength(1);
    expect(transitions[0]?.status).toBe('done');
    expect(transitions[0]?.backgroundFinished).toBeUndefined();
  });

  it('defers blocked and error while detached subagents keep working', () => {
    const tracker = new SessionStatusTracker();
    for (const status of ['blocked', 'error'] as const) {
      tracker.reset();
      tracker.update([working({ asyncRuns: { active: 1 } })]);
      expect(tracker.update([session({ status, asyncRuns: { active: 1 } })])).toEqual([]);

      const transitions = tracker.update([session({ status, asyncRuns: { active: 0 } })]);
      expect(transitions).toHaveLength(1);
      expect(transitions[0]?.status).toBe(status);
      expect(transitions[0]?.backgroundFinished).toBe(true);
      expect(tracker.update([session({ status, asyncRuns: { active: 0 } })])).toEqual([]);
    }
  });

  it('stays silent when detached work finishes while the top level is still working', () => {
    const tracker = new SessionStatusTracker();
    tracker.update([working({ asyncRuns: { active: 2 } })]);

    // The runs draining is not a completion: the top level that woke to process
    // their results is still working, so only its own settlement may notify.
    expect(tracker.update([working({ asyncRuns: { active: 0 } })])).toEqual([]);
    expect(tracker.update([working({ asyncRuns: { active: 0 } })])).toEqual([]);

    const transitions = tracker.update([session({ status: 'done', asyncRuns: { active: 0 } })]);
    expect(transitions).toHaveLength(1);
    expect(transitions[0]?.status).toBe('done');
    expect(transitions[0]?.backgroundFinished).toBeUndefined();
    expect(tracker.update([session({ status: 'done', asyncRuns: { active: 0 } })])).toEqual([]);
  });

  it('reports a suppressed settlement once detached work drains to zero', () => {
    const tracker = new SessionStatusTracker();
    tracker.update([working({ asyncRuns: { active: 2 } })]);
    expect(tracker.update([session({ status: 'done', asyncRuns: { active: 2 } })])).toEqual([]);
    expect(tracker.update([session({ status: 'done', asyncRuns: { active: 1 } })])).toEqual([]);

    const transitions = tracker.update([session({ status: 'done', asyncRuns: { active: 0 } })]);
    expect(transitions).toHaveLength(1);
    expect(transitions[0]?.status).toBe('done');
    expect(transitions[0]?.backgroundFinished).toBe(true);
    expect(tracker.update([session({ status: 'done', asyncRuns: { active: 0 } })])).toEqual([]);
  });

  it('discards a deferred settlement when the top level starts a new turn', () => {
    const tracker = new SessionStatusTracker();
    tracker.update([working({ asyncRuns: { active: 2 } })]);
    expect(tracker.update([session({ status: 'done', asyncRuns: { active: 2 } })])).toEqual([]);

    // A new turn (for example processing the results, or a fresh prompt) supersedes
    // the deferred settlement even as the runs drain underneath it.
    expect(tracker.update([working({ asyncRuns: { active: 0 } })])).toEqual([]);
    const transitions = tracker.update([session({ status: 'done', asyncRuns: { active: 0 } })]);
    expect(transitions).toHaveLength(1);
    expect(transitions[0]?.status).toBe('done');
    expect(transitions[0]?.backgroundFinished).toBeUndefined();
  });

  it('does not replay runs draining for a session first seen already settled', () => {
    const tracker = new SessionStatusTracker();
    // The baseline snapshot is already settled with runs active; no settlement was
    // observed, so the runs draining cannot manufacture a completion.
    tracker.update([session({ status: 'done', asyncRuns: { active: 2 } })]);
    expect(tracker.update([session({ status: 'done', asyncRuns: { active: 0 } })])).toEqual([]);
  });

  it('folds finished background work into a settling turn in the same snapshot', () => {
    const tracker = new SessionStatusTracker();
    tracker.update([working({ asyncRuns: { active: 2 } })]);

    const transitions = tracker.update([session({ status: 'done', asyncRuns: { active: 0 } })]);
    expect(transitions).toHaveLength(1);
    expect(transitions[0]?.status).toBe('done');
    expect(transitions[0]?.backgroundFinished).toBe(true);
  });

  it('does not inherit an active background count across a reused pane', () => {
    const tracker = new SessionStatusTracker();
    tracker.update([working({ asyncRuns: { active: 2 } })]);

    const reused = session({ status: 'idle', path: '/tmp/two.jsonl', sessionId: 'session-two' });
    expect(tracker.update([reused])).toEqual([]);
    expect(tracker.update([{ ...reused, status: 'done' }])).toEqual([]);
  });

  it('does not repeat a notification for an unchanged settled status', () => {
    const tracker = new SessionStatusTracker();
    tracker.update([working()]);
    expect(tracker.update([session({ status: 'done' })])).toHaveLength(1);
    expect(tracker.update([session({ status: 'done' })])).toEqual([]);
  });

  it('treats a reused pane as a different session', () => {
    const tracker = new SessionStatusTracker();
    tracker.update([working()]);

    const reused = session({ status: 'idle', path: '/tmp/two.jsonl', sessionId: 'session-two' });
    expect(tracker.update([reused])).toEqual([]);
    expect(tracker.update([{ ...reused, status: 'done' }])).toEqual([]);
  });

  it('forgets panes that disappear and reseeds them without a stale status', () => {
    const tracker = new SessionStatusTracker();
    tracker.update([working()]);
    expect(tracker.update([])).toEqual([]);

    expect(tracker.update([session({ status: 'done' })])).toEqual([]);
  });

  it('tracks live sessions only', () => {
    const tracker = new SessionStatusTracker();
    tracker.update([working()]);
    const history = session({
      id: 'history:1',
      kind: 'history',
      paneId: undefined,
      status: 'done',
    });

    expect(tracker.update([history])).toEqual([]);
  });
});

describe('shouldNotify', () => {
  const alpha = session({});

  it('notifies for a session the user is not viewing', () => {
    expect(shouldNotify(alpha, { away: false, selectedSessionId: 'live:t2' })).toBe(true);
    expect(shouldNotify(alpha, { away: false })).toBe(true);
  });

  it('stays quiet for the session on screen', () => {
    expect(shouldNotify(alpha, { away: false, selectedSessionId: 'live:t1' })).toBe(false);
  });

  it('notifies for the selected session while the user is away', () => {
    expect(shouldNotify(alpha, { away: true, selectedSessionId: 'live:t1' })).toBe(true);
  });
});

describe('sessionNotice', () => {
  it('describes the settled state and keeps blocked notices on screen', () => {
    const blocked = sessionNotice({ session: session({ status: 'blocked' }), status: 'blocked' });
    expect(blocked).toMatchObject({
      sessionId: 'live:t1',
      title: 'Alpha',
      body: 'Needs your input before it can continue.',
      requireInteraction: true,
      tag: 'hurrdurr-session-live:t1',
    });
    expect(sessionNotice({ session: session({ status: 'done' }), status: 'done' })).toMatchObject({
      body: 'Finished this turn. Open Hurrdurr to read the response.',
      requireInteraction: false,
    });
    expect(sessionNotice({ session: session({}), status: 'working' })).toBeUndefined();
  });

  it('never builds a notice for a session that is still working', () => {
    // Background completion alone is not a notice; the tracker only emits once the
    // top level has also settled, and sessionNotice keeps that invariant defensively.
    expect(
      sessionNotice({
        session: session({ status: 'working' }),
        status: 'working',
        backgroundFinished: true,
      }),
    ).toBeUndefined();
  });

  it('mentions both facts when a settling turn also finishes background work', () => {
    const notice = sessionNotice({
      session: session({ status: 'done' }),
      status: 'done',
      backgroundFinished: true,
    });
    expect(notice?.body).toContain('Finished this turn');
    expect(notice?.body).toContain('Background subagents finished');
    expect(notice?.tag).toBe('hurrdurr-session-live:t1');
  });

  it('builds a test notice that has no session to open', () => {
    expect(testNotice()).toMatchObject({
      sessionId: '',
      title: 'Hurrdurr',
      tag: 'hurrdurr-test',
      requireInteraction: false,
    });
  });
});
