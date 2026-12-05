/**
 * Recent device-side push milestones, reported by the service worker and the page.
 *
 * The push service answers 2xx as soon as it accepts a message, so "delivered" says
 * nothing about whether a phone woke up, showed a notification, or silently dropped it.
 * These events are the only end-to-end evidence available over the web platform, and
 * they exist because Android failure modes (muted channel, battery optimisation, a
 * worker that never ran) are otherwise indistinguishable from the outside.
 */
export const PUSH_EVENT_KINDS = [
  'received',
  'shown',
  'forwarded',
  'skipped',
  'error',
  'focused-shown',
  'focused-failed',
] as const;

export type PushEventKind = (typeof PUSH_EVENT_KINDS)[number];

export interface PushEvent {
  kind: PushEventKind;
  /** Optional detail such as a rejection message; never contains endpoint URLs. */
  detail?: string;
  /** Device clock, in ISO form, so a wrong device time is visible. */
  at: string;
  /** Server clock when the report arrived. */
  receivedAt: string;
}

const LIMIT = 30;

export class PushEventLog {
  private readonly events: PushEvent[] = [];

  constructor(private readonly now: () => Date = () => new Date()) {}

  record(input: { kind: PushEventKind; detail?: string; at?: string }): PushEvent {
    const receivedAt = this.now().toISOString();
    const event: PushEvent = {
      kind: input.kind,
      ...(input.detail ? { detail: input.detail.slice(0, 300) } : {}),
      at: input.at ?? receivedAt,
      receivedAt,
    };
    this.events.push(event);
    while (this.events.length > LIMIT) this.events.shift();
    return event;
  }

  recent(): readonly PushEvent[] {
    return [...this.events].reverse();
  }
}
