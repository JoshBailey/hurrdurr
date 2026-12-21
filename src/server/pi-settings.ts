import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  THINKING_LEVELS,
  type ModelInfo,
  type PiDefaults,
  type PiSettingEntry,
  type PiSettingValue,
  type PiSettingsInfo,
  type PiSettingsResponse,
  type PiSubagentOverride,
  type PiSubagentSettings,
  type ThinkingLevel,
  type UpdatePiSettingsInput,
  type UpdatePiSubagentOverrideInput,
  type UpdatePiSubagentSettingsInput,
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
// Keep these aligned with the strict API schemas in app.ts.
const AGENT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const PROVIDER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const MODEL_PATTERN = /^[A-Za-z0-9~*._/@:+][A-Za-z0-9._/@:*+~-]*$/;
const INHERIT_MODEL = 'inherit';

function isSettingsObject(value: unknown): value is SettingsObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function rawString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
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

function normalizeAgentName(value: unknown): string {
  const agent = typeof value === 'string' ? value.trim() : '';
  assertCondition(
    agent.length >= 1 && agent.length <= 100 && AGENT_NAME_PATTERN.test(agent),
    400,
    'invalid_request',
    'Agent names must be 1-100 characters using letters, digits, dots, underscores, or hyphens.',
  );
  return agent;
}

function normalizeProvider(value: unknown): string {
  const provider = typeof value === 'string' ? value.trim() : '';
  assertCondition(
    provider.length >= 1 && provider.length <= 100 && PROVIDER_PATTERN.test(provider),
    400,
    'invalid_request',
    'Choose a Pi provider ID.',
  );
  return provider;
}

function normalizeModel(value: unknown): string {
  const model = typeof value === 'string' ? value.trim() : '';
  assertCondition(
    model.length >= 1 && model.length <= 200 && MODEL_PATTERN.test(model),
    400,
    'invalid_request',
    'Choose a Pi model ID.',
  );
  return model;
}

function normalizeThinking(value: unknown, allowFalse: boolean): ThinkingLevel | false {
  if (allowFalse && value === false) return false;
  assertCondition(
    typeof value === 'string' && (THINKING_LEVELS as readonly string[]).includes(value),
    400,
    'invalid_request',
    `Thinking level must be one of: ${THINKING_LEVELS.join(', ')}.`,
  );
  return value as ThinkingLevel;
}

/** Apply one tri-state field: undefined stays untouched, null deletes, otherwise replace. */
function applyField(target: SettingsObject, key: string, value: unknown): boolean {
  const hasKey = Object.prototype.hasOwnProperty.call(target, key);
  if (value === null) {
    if (!hasKey) return false;
    delete target[key];
    return true;
  }
  if (hasKey && target[key] === value) return false;
  target[key] = value;
  return true;
}

function assertProviderAvailable(catalog: ModelInfo[], provider: string): void {
  assertCondition(
    catalog.some((candidate) => candidate.provider === provider),
    400,
    'unknown_provider',
    'Choose a provider from the Pi model catalog on this machine.',
  );
}

function assertModelAvailable(catalog: ModelInfo[], model: string, providerHint?: string): void {
  // Exact `provider/id` is unambiguous even when a bare id exists in another provider.
  const exact = catalog.filter((candidate) => `${candidate.provider}/${candidate.id}` === model);
  if (exact.length === 1) return;
  if (exact.length > 1) {
    throw new ServiceError(
      400,
      'ambiguous_model',
      'Model ID matches more than one model. Specify provider/id.',
    );
  }
  const byId = catalog.filter((candidate) => candidate.id === model);
  if (byId.length === 1) return;
  if (byId.length > 1) {
    if (providerHint) {
      const scoped = byId.filter((candidate) => candidate.provider === providerHint);
      if (scoped.length === 1) return;
      if (scoped.length > 1) {
        throw new ServiceError(
          400,
          'ambiguous_model',
          'Model ID matches more than one model. Specify provider/id.',
        );
      }
      throw new ServiceError(
        400,
        'unknown_model',
        'Choose a model from the Pi model catalog on this machine.',
      );
    }
    throw new ServiceError(
      400,
      'ambiguous_model',
      'Model ID matches more than one model. Specify provider/id.',
    );
  }
  throw new ServiceError(
    400,
    'unknown_model',
    'Choose a model from the Pi model catalog on this machine.',
  );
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

  update(input: UpdatePiSettingsInput): Promise<PiSettingsResponse> {
    // Serialize our own read-modify-write cycles so two settings requests cannot drop
    // each other's changes.
    const result = this.queue.then(() => this.apply(input));
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async apply(input: UpdatePiSettingsInput): Promise<PiSettingsResponse> {
    const settings = await this.load();
    const next: SettingsObject = { ...settings };
    let changed = false;
    let catalogPromise: Promise<ModelInfo[]> | undefined;
    const catalog = (): Promise<ModelInfo[]> => {
      catalogPromise ??= this.models.list().catch(() => {
        throw new ServiceError(
          503,
          'model_catalog_unavailable',
          'The Pi model catalog is unavailable. Try again, or change settings in Pi’s terminal.',
        );
      });
      return catalogPromise;
    };

    if ('defaultModel' in input) {
      const model = input.defaultModel?.trim() ?? null;
      if (model) {
        const available = await catalog();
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

    if (input.subagents !== undefined) {
      changed = (await this.applySubagents(settings, next, input.subagents, catalog)) || changed;
    }

    if (changed) await this.persist(next);
    return { defaults: toDefaults(next), info: projectSettingsInfo(next) };
  }

  private async applySubagents(
    settings: SettingsObject,
    next: SettingsObject,
    patch: UpdatePiSubagentSettingsInput,
    catalog: () => Promise<ModelInfo[]>,
  ): Promise<boolean> {
    const rawSubagents = settings.subagents;
    assertCondition(
      rawSubagents === undefined || isSettingsObject(rawSubagents),
      409,
      'subagent_settings_invalid',
      "Pi's subagents setting must be an object before Hurrdurr can change it.",
    );
    const subagents: SettingsObject = isSettingsObject(rawSubagents) ? { ...rawSubagents } : {};
    assertCondition(
      subagents.agentOverrides === undefined || isSettingsObject(subagents.agentOverrides),
      409,
      'subagent_settings_invalid',
      "Pi's subagents.agentOverrides setting must be an object before Hurrdurr can change it.",
    );
    let changed = false;

    if (patch.defaultProvider !== undefined) {
      if (patch.defaultProvider === null) {
        changed = applyField(subagents, 'defaultProvider', null) || changed;
      } else {
        const provider = normalizeProvider(patch.defaultProvider);
        assertProviderAvailable(await catalog(), provider);
        changed = applyField(subagents, 'defaultProvider', provider) || changed;
      }
    }

    if (patch.defaultModel !== undefined) {
      if (patch.defaultModel === null) {
        changed = applyField(subagents, 'defaultModel', null) || changed;
      } else {
        const model = normalizeModel(patch.defaultModel);
        // Only pi-subagents' own defaultProvider disambiguates bare model IDs; Pi's
        // top-level defaultProvider does not affect subagent model resolution.
        const providerHint = rawString(subagents.defaultProvider);
        assertModelAvailable(await catalog(), model, providerHint);
        changed = applyField(subagents, 'defaultModel', model) || changed;
      }
    }

    if (patch.defaultThinking !== undefined) {
      if (patch.defaultThinking === null) {
        changed = applyField(subagents, 'defaultThinking', null) || changed;
      } else {
        const thinking = normalizeThinking(patch.defaultThinking, false);
        changed = applyField(subagents, 'defaultThinking', thinking) || changed;
      }
    }

    if (patch.maxThinking !== undefined) {
      if (patch.maxThinking === null) {
        changed = applyField(subagents, 'maxThinking', null) || changed;
      } else {
        const thinking = normalizeThinking(patch.maxThinking, false);
        changed = applyField(subagents, 'maxThinking', thinking) || changed;
      }
    }

    if (patch.disableThinking !== undefined) {
      assertCondition(
        typeof patch.disableThinking === 'boolean',
        400,
        'invalid_request',
        'disableThinking must be true or false.',
      );
      changed = applyField(subagents, 'disableThinking', patch.disableThinking) || changed;
    }

    if (patch.overrides !== undefined) {
      const overridesChanged = await this.applyOverridePatches(subagents, patch.overrides, catalog);
      changed = overridesChanged || changed;
    }

    if (changed) next.subagents = subagents;
    return changed;
  }

  private async applyOverridePatches(
    subagents: SettingsObject,
    overrides: UpdatePiSubagentOverrideInput[],
    catalog: () => Promise<ModelInfo[]>,
  ): Promise<boolean> {
    assertCondition(
      Array.isArray(overrides),
      400,
      'invalid_request',
      'Subagent overrides must be a list.',
    );
    const rawOverrides = subagents.agentOverrides;
    assertCondition(
      rawOverrides === undefined || isSettingsObject(rawOverrides),
      409,
      'subagent_settings_invalid',
      "Pi's subagents.agentOverrides setting must be an object before Hurrdurr can change it.",
    );
    const agentOverrides: SettingsObject = isSettingsObject(rawOverrides)
      ? { ...rawOverrides }
      : {};
    const seen = new Set<string>();
    let changed = false;

    for (const update of overrides) {
      assertCondition(
        isSettingsObject(update),
        400,
        'invalid_request',
        'Each subagent override must be an object.',
      );
      const agent = normalizeAgentName(update.agent);
      assertCondition(
        !seen.has(agent),
        400,
        'invalid_request',
        `Duplicate subagent override for "${agent}".`,
      );
      seen.add(agent);

      const hasTarget = Object.prototype.hasOwnProperty.call(agentOverrides, agent);
      const existing = agentOverrides[agent];
      if (hasTarget) {
        assertCondition(
          isSettingsObject(existing),
          409,
          'subagent_settings_invalid',
          `Pi's "${agent}" subagent override must be an object before Hurrdurr can change it.`,
        );
      }

      if (update.remove === true) {
        assertCondition(
          update.model === undefined &&
            update.defaultProvider === undefined &&
            update.thinking === undefined,
          400,
          'invalid_request',
          'Removing a subagent override cannot be combined with other changes.',
        );
        if (hasTarget) {
          delete agentOverrides[agent];
          changed = true;
        }
        continue;
      }
      assertCondition(
        update.remove === undefined || typeof update.remove === 'boolean',
        400,
        'invalid_request',
        'remove must be true or false.',
      );

      const target: SettingsObject = isSettingsObject(existing) ? { ...existing } : {};
      let targetChanged = false;

      if (update.defaultProvider !== undefined) {
        if (update.defaultProvider === null) {
          targetChanged = applyField(target, 'defaultProvider', null) || targetChanged;
        } else if (update.defaultProvider === false) {
          targetChanged = applyField(target, 'defaultProvider', false) || targetChanged;
        } else {
          const provider = normalizeProvider(update.defaultProvider);
          assertProviderAvailable(await catalog(), provider);
          targetChanged = applyField(target, 'defaultProvider', provider) || targetChanged;
        }
      }

      if (update.model !== undefined) {
        if (update.model === null) {
          targetChanged = applyField(target, 'model', null) || targetChanged;
        } else if (update.model === false) {
          targetChanged = applyField(target, 'model', false) || targetChanged;
        } else {
          const model = normalizeModel(update.model);
          if (model !== INHERIT_MODEL) {
            // A present override defaultProvider (including `false`, which disables the
            // fallback in pi-subagents) is authoritative; only an absent key falls back
            // to the subagents defaultProvider. Pi's top-level defaultProvider never applies.
            const providerHint = Object.prototype.hasOwnProperty.call(target, 'defaultProvider')
              ? rawString(target.defaultProvider)
              : rawString(subagents.defaultProvider);
            assertModelAvailable(await catalog(), model, providerHint);
          }
          targetChanged = applyField(target, 'model', model) || targetChanged;
        }
      }

      if (update.thinking !== undefined) {
        if (update.thinking === null) {
          targetChanged = applyField(target, 'thinking', null) || targetChanged;
        } else {
          const thinking = normalizeThinking(update.thinking, true);
          targetChanged = applyField(target, 'thinking', thinking) || targetChanged;
        }
      }

      if (!targetChanged) continue;
      if (Object.keys(target).length === 0) {
        if (hasTarget) {
          delete agentOverrides[agent];
          changed = true;
        }
      } else {
        agentOverrides[agent] = target;
        changed = true;
      }
    }

    if (changed) {
      if (Object.keys(agentOverrides).length === 0) delete subagents.agentOverrides;
      else subagents.agentOverrides = agentOverrides;
    }
    return changed;
  }
}
