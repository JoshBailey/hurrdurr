#!/usr/bin/env node

import { appendFileSync } from 'node:fs';

const args = process.argv.slice(2);
if (process.env.FAKE_HERDR_ARGV_LOG) {
  appendFileSync(process.env.FAKE_HERDR_ARGV_LOG, `${JSON.stringify(args)}\n`);
}
const address = process.env.FAKE_HERDR_PANE_ID ?? 't99';
const sessionPath = process.env.FAKE_PI_SESSION;
const sessionId = process.env.FAKE_PI_SESSION_ID;
const extraLabels = process.env.FAKE_HERDR_LABELS ? JSON.parse(process.env.FAKE_HERDR_LABELS) : {};
const status = process.env.FAKE_HERDR_STATUS ?? 'idle';
const cwd = process.env.FAKE_HERDR_CWD ?? '/tmp/project';
const summary = {
  address,
  agent: 'pi',
  cwd,
  name: 'fake-pi',
  state: 'live',
  status,
  turn: 1,
};
const terminal = {
  ...summary,
  foreground: { name: 'pi', cwd },
  labels: {
    ...(sessionPath ? { 'pi.session': sessionPath } : {}),
    ...(sessionId ? { 'pi.session.id': sessionId } : {}),
    ...extraLabels,
  },
  status: { app: 'pi', state: status },
  title: 'Fake Pi',
};
const result = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);

if (args[0] === 'ls') {
  result({ hidden_finished: 0, terminals: process.env.FAKE_HERDR_NO_SESSIONS ? [] : [summary] });
} else if (args[0] === 'get') {
  result(terminal);
} else if (args[0] === 'read') {
  result({
    text: 'Fake approval: allow this action?\n1. Yes\n2. No',
    complete: true,
    how: 'screen',
  });
} else if (args[0] === 'run') {
  result(summary);
} else if (args[0] === 'wait') {
  result({ address, reason: status });
} else if (['send', 'keys', 'interrupt', 'kill', 'label'].includes(args[0])) {
  if (args[0] === 'send' && process.env.FAKE_HERDR_SEND_ERROR) {
    process.stderr.write(
      `${JSON.stringify({ error: { kind: process.env.FAKE_HERDR_SEND_ERROR, message: 'Fake send failure' } })}\n`,
    );
    process.exitCode = 1;
  } else {
    result(terminal);
  }
} else {
  process.stderr.write(
    `${JSON.stringify({ error: { kind: 'invalid_command', message: `Unknown fake command: ${args.join(' ')}` } })}\n`,
  );
  process.exitCode = 1;
}
