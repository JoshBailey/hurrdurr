import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RefreshScheduler } from './refresh-scheduler';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('RefreshScheduler', () => {
  it('collapses a burst of events into a single run', async () => {
    const run = vi.fn(async () => undefined);
    const scheduler = new RefreshScheduler({ minIntervalMs: 1000, run });

    for (let index = 0; index < 20; index += 1) scheduler.request();
    await vi.advanceTimersByTimeAsync(0);

    expect(run).toHaveBeenCalledTimes(1);
  });

  it('waits for the settle delay before running', async () => {
    const run = vi.fn(async () => undefined);
    const scheduler = new RefreshScheduler({ minIntervalMs: 0, run });

    scheduler.request(250);
    await vi.advanceTimersByTimeAsync(249);
    expect(run).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('spaces runs by the minimum interval', async () => {
    const run = vi.fn(async () => undefined);
    const scheduler = new RefreshScheduler({ minIntervalMs: 3000, run });

    scheduler.request();
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(1);

    scheduler.request();
    await vi.advanceTimersByTimeAsync(2999);
    expect(run).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('keeps one queued run when an event arrives during a slow run', async () => {
    let release: () => void = () => undefined;
    const run = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = () => resolve();
        }),
    );
    const scheduler = new RefreshScheduler({ minIntervalMs: 0, run });

    scheduler.request();
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(1);

    // Events during the in-flight run must not be lost, but must not stack up either.
    scheduler.request();
    scheduler.request();
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('reports failures without breaking later runs', async () => {
    const onError = vi.fn();
    const run = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(undefined);
    const scheduler = new RefreshScheduler({ minIntervalMs: 0, run, onError });

    scheduler.request();
    await vi.advanceTimersByTimeAsync(0);
    expect(onError).toHaveBeenCalledTimes(1);

    scheduler.request();
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('drops pending work when cancelled', async () => {
    const run = vi.fn(async () => undefined);
    const scheduler = new RefreshScheduler({ minIntervalMs: 0, run });

    scheduler.request(500);
    scheduler.cancel();
    await vi.advanceTimersByTimeAsync(1000);

    expect(run).not.toHaveBeenCalled();
  });
});
