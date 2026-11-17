import { spawn } from 'node:child_process';

import type { ModelInfo } from '../shared/types';

const LIST_TIMEOUT_MS = 10_000;
const CACHE_TTL_MS = 60_000;
const MAX_MODELS = 2_000;

/**
 * Parse the fixed-width table printed by `pi --list-models`. Columns are
 * `provider`, `model`, then informational columns; only the first two identify a
 * selectable model. Parsing starts after the header row so unrelated startup noise
 * cannot corrupt the list; Pi prints no header when nothing matches.
 */
export function parseModelTable(output: string): ModelInfo[] {
  const lines = output.split(/\r?\n/);
  const headerIndex = lines.findIndex((line) => {
    const [provider, id] = line.trim().split(/\s+/);
    return provider === 'provider' && id === 'model';
  });
  if (headerIndex < 0) return [];

  const models: ModelInfo[] = [];
  const seen = new Set<string>();
  for (const line of lines.slice(headerIndex + 1)) {
    const columns = line.trim().split(/\s+/);
    const provider = columns[0];
    const id = columns[1];
    if (!provider || !id) continue;
    const key = `${provider}/${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    models.push({ provider, id });
    if (models.length >= MAX_MODELS) break;
  }
  return models;
}

function readModelTable(binary: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    // `--offline` keeps the request on the cached catalog instead of waiting for
    // a catalog refresh; interactive Pi still refreshes its own defaults.
    const child = spawn(binary, ['--list-models', '--offline'], {
      shell: false,
      windowsHide: true,
      env: process.env,
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback();
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(() => reject(new Error('Pi model listing timed out.')));
    }, LIST_TIMEOUT_MS);
    timer.unref();
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('error', (cause) => {
      finish(() => reject(new Error(`Could not run Pi to list models: ${cause.message}`)));
    });
    child.on('close', (exitCode) => {
      if (exitCode !== 0) {
        const detail = stderr.trim().split(/\r?\n/).at(-1) || `Pi exited ${exitCode}`;
        finish(() => reject(new Error(detail)));
        return;
      }
      finish(() => resolve(stdout));
    });
  });
}

/**
 * Lists models that Pi can launch with, caching the result briefly because the
 * dialog may be opened repeatedly and the catalog changes rarely.
 */
export class PiModelCatalog {
  private cache?: { readAt: number; models: ModelInfo[] };

  constructor(private readonly binary: string) {}

  async list(): Promise<ModelInfo[]> {
    const now = Date.now();
    if (this.cache && now - this.cache.readAt < CACHE_TTL_MS) return this.cache.models;
    const models = parseModelTable(await readModelTable(this.binary));
    this.cache = { readAt: now, models };
    return models;
  }
}
