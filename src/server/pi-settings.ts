import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  THINKING_LEVELS,
  type PiDefaults,
  type PiSettingEntry,
  type PiSettingValue,
  type PiSettingsInfo,
  type PiSettingsResponse,
  type PiSubagentOverride,
  type PiSubagentSettings,
  type ThinkingLevel,
  type UpdatePiSettingsInput,
} from '../shared/types';
import { assertCondition, ServiceError } from './errors';
import type { ModelCatalog } from './session-service';

type SettingsObject = Record<string, unknown>;

const REDACTED = '[redacted]';
// Match names such as `api_key`, `CF-Access-Client-Secret`, and `cloudflareApiToken`.
const CREDENTIAL_KEY_PATTERN =
  /apikey|secret|token|password|passwd|credential|authorization|cookie|privatekey/i;
const DEFAULT_SETTING_KEYS = new Set(['defaultProvider', 'defaultModel', 'defaultThinkingLevel']);
const SUBAGENT_KEYS = new Set([
  'defaultModel',
  'defaultProvider',
  'defaultThinking',
  'maxThinking',
  'disableThinking',
  'agentOverrides',
]);
const SUBAGENT_OVERRIDE_KEYS = new Set(['model', 'defaultProvider', 'thinking']);

function isSettingsObject(value: unknown): value is SettingsObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCredentialKey(key: string): boolean {
  return CREDENTIAL_KEY_PATTERN.test(key.replace(/[^A-Za-z0-9]/g, ''));
}

/** Redact credential-looking keys and Pi `!command` credential sources at every depth. */
function sanitizeNode(value: unknown): PiSettingValue {
  if (typeof value === 'string') return value.startsWith('!') ? REDACTED : value;
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
  if (Array.isArray(value)) return value.map(sanitizeNode);
  if (isSettingsObject(value)) {
    const result: Record<string, PiSettingValue> = {};
    for (const [key, child] of Object.entries(value)) {
      result[key] = isCredentialKey(key) ? REDACTED : sanitizeNode(child);
    }
    return result;
  }
  // JSON.parse cannot produce anything outside the JSON-safe union.
  return null;
}

function sanitizeEntry(key: string, value: unknown): PiSettingEntry {
  return { key, value: isCredentialKey(key) ? REDACTED : sanitizeNode(value) };
}

function sanitizeEntries(source: SettingsObject, excluded: Set<string>): PiSettingEntry[] {
  return Object.entries(source)
    .filter(([key]) => !excluded.has(key))
    .map(([key, value]) => sanitizeEntry(key, value));
}

function trimmedString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  // Typed subagent fields can also hold a Pi `!command` credential source.
  return trimmed.startsWith('!') ? REDACTED : trimmed;
}

function thinkingValue(value: unknown): string | false | null {
  return value === false ? false : trimmedString(value);
}

function projectSubagents(source: SettingsObject): PiSubagentSettings {
  const overrides: PiSubagentOverride[] = [];
  const rawOverrides = source.agentOverrides;
  if (isSettingsObject(rawOverrides)) {
    for (const agent of Object.keys(rawOverrides).sort()) {
      const raw = rawOverrides[agent];
      if (isSettingsObject(raw)) {
        overrides.push({
          agent,
          model: trimmedString(raw.model),
          defaultProvider: trimmedString(raw.defaultProvider),
          thinking: thinkingValue(raw.thinking),
          extra: sanitizeEntries(raw, SUBAGENT_OVERRIDE_KEYS),
        });
      } else {
        overrides.push({
          agent,
          model: null,
          defaultProvider: null,
          thinking: null,
          extra: [{ key: 'value', value: sanitizeNode(raw) }],
        });
      }
    }
  }
  return {
    defaultModel: trimmedString(source.defaultModel),
    defaultProvider: trimmedString(source.defaultProvider),
    defaultThinking: thinkingValue(source.defaultThinking),
    maxThinking: trimmedString(source.maxThinking),
    disableThinking: typeof source.disableThinking === 'boolean' ? source.disableThinking : false,
    overrides,
    extra: sanitizeEntries(source, SUBAGENT_KEYS),
  };
}

function projectSettingsInfo(settings: SettingsObject): PiSettingsInfo {
  const rawSubagents = settings.subagents;
  const subagents = isSettingsObject(rawSubagents) ? projectSubagents(rawSubagents) : undefined;
  const excluded = new Set(DEFAULT_SETTING_KEYS);
  if (subagents) excluded.add('subagents');
  const entries = sanitizeEntries(settings, excluded);
  return subagents ? { subagents, entries } : { entries };
}

function toDefaults(settings: SettingsObject): PiDefaults {
  const provider =
    typeof settings.defaultProvider === 'string' ? settings.defaultProvider.trim() : '';
  const model = typeof settings.defaultModel === 'string' ? settings.defaultModel.trim() : '';
  const thinkingLevel = THINKING_LEVELS.find((level) => level === settings.defaultThinkingLevel);
  return {
    // Pi stores provider and model separately; the picker and CLI both use provider/id.
    model: provider && model ? `${provider}/${model}` : null,
    thinkingLevel: thinkingLevel ?? null,
  };
}

/**
 * Reads and writes the defaults Hurrdurr exposes in Settings.
 *
 * The source of truth stays Pi's own global `settings.json`, so changes apply to every
 * new Pi session on this machine (including sessions started from Pi's terminal) and an
 * existing Pi configuration does not need to be duplicated or migrated. Writes preserve
 * every unrelated key and replace the file atomically.
 */
export class PiSettingsStore {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly agentDir: string,
    private readonly models: ModelCatalog,
  ) {}

  private get file(): string {
    return join(this.agentDir, 'settings.json');
  }

  private async load(): Promise<SettingsObject> {
    let content: string;
    try {
      content = await readFile(this.file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw error;
    }
    try {
      const parsed: unknown = JSON.parse(content);
      if (!isSettingsObject(parsed)) throw new Error('Settings must be a JSON object.');
      return parsed;
    } catch {
      throw new ServiceError(
        409,
        'settings_invalid',
        "Pi's settings file could not be parsed. Fix it in Pi's terminal before changing defaults here.",
      );
    }
  }

  private async persist(settings: SettingsObject): Promise<void> {
    await mkdir(this.agentDir, { recursive: true });
    let mode = 0o600;
    try {
      mode = (await stat(this.file)).mode & 0o777;
    } catch {
      // A new settings file gets owner-only permissions.
    }
    const temporary = `${this.file}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, `${JSON.stringify(settings, null, 2)}\n`, { mode });
      await rename(temporary, this.file);
    } catch (error) {
      await unlink(temporary).catch(() => undefined);
      throw error;
    }
  }

  async read(): Promise<PiSettingsResponse> {
    const settings = await this.load();
    return { defaults: toDefaults(settings), info: projectSettingsInfo(settings) };
  }

  update(input: UpdatePiSettingsInput): Promise<PiDefaults> {
    // Serialize our own read-modify-write cycles so two settings requests cannot drop
    // each other's changes.
    const result = this.queue.then(() => this.apply(input));
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async apply(input: UpdatePiSettingsInput): Promise<PiDefaults> {
    const settings = await this.load();
    const next: SettingsObject = { ...settings };
    let changed = false;

    if ('defaultModel' in input) {
      const model = input.defaultModel?.trim() ?? null;
      if (model) {
        let available;
        try {
          available = await this.models.list();
        } catch {
          throw new ServiceError(
            503,
            'model_catalog_unavailable',
            'The Pi model catalog is unavailable. Try again, or change the default in Pi’s terminal.',
          );
        }
        assertCondition(
          available.some((candidate) => `${candidate.provider}/${candidate.id}` === model),
          400,
          'unknown_model',
          'Choose a default model from the Pi catalog on this machine.',
        );
        // The provider is the first path segment; OpenRouter model IDs contain slashes.
        const separator = model.indexOf('/');
        next.defaultProvider = model.slice(0, separator);
        next.defaultModel = model.slice(separator + 1);
      } else {
        delete next.defaultProvider;
        delete next.defaultModel;
      }
      changed = true;
    }

    if ('defaultThinkingLevel' in input) {
      const level: ThinkingLevel | null | undefined = input.defaultThinkingLevel;
      if (level) next.defaultThinkingLevel = level;
      else delete next.defaultThinkingLevel;
      changed = true;
    }

    if (changed) await this.persist(next);
    return toDefaults(next);
  }
}
