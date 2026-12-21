import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';

import {
  THINKING_LEVELS,
  type ModelInfo,
  type PiSettingEntry,
  type PiSubagentOverride,
  type PiSubagentSettings,
  type ThinkingLevel,
  type UpdatePiSubagentOverrideInput,
  type UpdatePiSubagentSettingsInput,
} from '../shared/types';
import { ModelPicker, THINKING_LABELS } from './ModelPicker';
import { REDACTED_SETTING, SettingsEntryRows, visibleSettingsEntries } from './SettingsEntries';

const AGENT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const EXPLICIT_FALSE_THINKING = 'false';

type DefaultThinkingDraft = ThinkingLevel | '';
type ThinkingDraft = ThinkingLevel | '' | typeof EXPLICIT_FALSE_THINKING;

interface DefaultsDraft {
  model: string;
  modelHidden: boolean;
  defaultProvider: string;
  providerHidden: boolean;
  thinking: DefaultThinkingDraft;
  thinkingHidden: boolean;
  maxThinking: DefaultThinkingDraft;
  maxThinkingHidden: boolean;
  disableThinking: boolean;
}

interface OverrideDraft {
  key: string;
  agent: string;
  isNew: boolean;
  removed: boolean;
  model: string;
  modelHidden: boolean;
  defaultProvider: string;
  providerHidden: boolean;
  thinking: ThinkingDraft;
  thinkingHidden: boolean;
  extra: PiSettingEntry[];
}

interface InitialSubagentState {
  defaults: DefaultsDraft;
  overrides: OverrideDraft[];
  originalByKey: Map<string, OverrideDraft>;
}

function isThinkingLevel(value: string): value is ThinkingLevel {
  return (THINKING_LEVELS as readonly string[]).includes(value);
}

function levelDraft(value: string | null): DefaultThinkingDraft {
  return value && isThinkingLevel(value) ? value : '';
}

function defaultThinkingDraft(value: string | false | null): DefaultThinkingDraft {
  if (value === false) return 'off';
  if (typeof value === 'string' && isThinkingLevel(value)) return value;
  return '';
}

function overrideThinkingDraft(value: string | false | null): ThinkingDraft {
  if (value === false) return EXPLICIT_FALSE_THINKING;
  if (typeof value === 'string' && isThinkingLevel(value)) return value;
  return '';
}

function isRedacted(value: string | false | null): boolean {
  return value === REDACTED_SETTING;
}

function createOverrideDraft(override: PiSubagentOverride): OverrideDraft {
  const modelHidden = isRedacted(override.model);
  const providerHidden = isRedacted(override.defaultProvider);
  const thinkingHidden = isRedacted(override.thinking);
  return {
    key: `existing:${override.agent}`,
    agent: override.agent,
    isNew: false,
    removed: false,
    model: modelHidden ? '' : (override.model ?? ''),
    modelHidden,
    defaultProvider: providerHidden ? '' : (override.defaultProvider ?? ''),
    providerHidden,
    thinking: thinkingHidden ? '' : overrideThinkingDraft(override.thinking),
    thinkingHidden,
    extra: override.extra,
  };
}

function createInitialState(subagents: PiSubagentSettings): InitialSubagentState {
  const modelHidden = isRedacted(subagents.defaultModel);
  const providerHidden = isRedacted(subagents.defaultProvider);
  const thinkingHidden = isRedacted(subagents.defaultThinking);
  const maxThinkingHidden = isRedacted(subagents.maxThinking);
  const overrides = subagents.overrides.map(createOverrideDraft);
  return {
    defaults: {
      model: modelHidden ? '' : (subagents.defaultModel ?? ''),
      modelHidden,
      defaultProvider: providerHidden ? '' : (subagents.defaultProvider ?? ''),
      providerHidden,
      thinking: thinkingHidden ? '' : defaultThinkingDraft(subagents.defaultThinking),
      thinkingHidden,
      maxThinking: maxThinkingHidden ? '' : levelDraft(subagents.maxThinking),
      maxThinkingHidden,
      disableThinking: subagents.disableThinking,
    },
    overrides,
    originalByKey: new Map(overrides.map((override) => [override.key, override])),
  };
}

/**
 * Builds the smallest `subagents` patch that turns the initial redacted projection into
 * the user's draft. Omitted fields stay unchanged, cleared fields become `null`, hidden
 * values never leave the browser, and existing overrides only carry changed fields.
 */
function buildSubagentPatch(
  initial: InitialSubagentState,
  defaults: DefaultsDraft,
  overrides: OverrideDraft[],
): UpdatePiSubagentSettingsInput | undefined {
  const patch: UpdatePiSubagentSettingsInput = {};
  let changed = false;
  const originalDefaults = initial.defaults;

  if (!originalDefaults.modelHidden) {
    const model = defaults.model.trim();
    if (model !== originalDefaults.model.trim()) {
      patch.defaultModel = model || null;
      changed = true;
    }
  }
  if (!originalDefaults.providerHidden) {
    const provider = defaults.defaultProvider.trim();
    if (provider !== originalDefaults.defaultProvider.trim()) {
      patch.defaultProvider = provider || null;
      changed = true;
    }
  }
  if (!originalDefaults.thinkingHidden && defaults.thinking !== originalDefaults.thinking) {
    patch.defaultThinking = defaults.thinking || null;
    changed = true;
  }
  if (
    !originalDefaults.maxThinkingHidden &&
    defaults.maxThinking !== originalDefaults.maxThinking
  ) {
    patch.maxThinking = defaults.maxThinking || null;
    changed = true;
  }
  if (defaults.disableThinking !== originalDefaults.disableThinking) {
    patch.disableThinking = defaults.disableThinking;
    changed = true;
  }

  const overridePatches: UpdatePiSubagentOverrideInput[] = [];
  for (const draft of overrides) {
    if (!draft.isNew) {
      if (draft.removed) {
        overridePatches.push({ agent: draft.agent, remove: true });
        continue;
      }
      const original = initial.originalByKey.get(draft.key);
      if (!original) continue;
      const update: UpdatePiSubagentOverrideInput = { agent: draft.agent };
      let fieldChanged = false;

      if (!original.modelHidden) {
        const model = draft.model.trim();
        if (model !== original.model.trim()) {
          update.model = model || null;
          fieldChanged = true;
        }
      }
      if (!original.providerHidden) {
        const provider = draft.defaultProvider.trim();
        if (provider !== original.defaultProvider.trim()) {
          update.defaultProvider = provider || null;
          fieldChanged = true;
        }
      }
      if (!original.thinkingHidden && draft.thinking !== original.thinking) {
        update.thinking =
          draft.thinking === ''
            ? null
            : draft.thinking === EXPLICIT_FALSE_THINKING
              ? false
              : draft.thinking;
        fieldChanged = true;
      }
      if (fieldChanged) overridePatches.push(update);
      continue;
    }

    const update: UpdatePiSubagentOverrideInput = { agent: draft.agent };
    let fieldSet = false;
    const model = draft.model.trim();
    if (model) {
      update.model = model;
      fieldSet = true;
    }
    const provider = draft.defaultProvider.trim();
    if (provider) {
      update.defaultProvider = provider;
      fieldSet = true;
    }
    if (draft.thinking !== '') {
      update.thinking = draft.thinking === EXPLICIT_FALSE_THINKING ? false : draft.thinking;
      fieldSet = true;
    }
    if (fieldSet) overridePatches.push(update);
  }

  if (overridePatches.length > 0) {
    patch.overrides = overridePatches;
    changed = true;
  }
  return changed ? patch : undefined;
}

function HiddenValue({ label }: { label: string }) {
  return (
    <div className="settings-subagent-field" role="group" aria-label={label}>
      <span className="field-label">{label}</span>
      <p className="settings-subagent-hidden">Configured in Pi terminal (hidden)</p>
    </div>
  );
}

function ThinkingOptions({ includeFalse }: { includeFalse?: boolean }) {
  return (
    <>
      <option value="">Not set</option>
      {includeFalse && <option value={EXPLICIT_FALSE_THINKING}>Off (explicit false)</option>}
      {THINKING_LEVELS.map((level) => (
        <option value={level} key={level}>
          {THINKING_LABELS[level]}
        </option>
      ))}
    </>
  );
}

/**
 * Edits Pi's global `subagents` block from the redacted projection. Hidden credential or
 * `!command` values stay untouched, unknown keys are preserved by the backend, and the
 * component reports a minimal diff patch to the Settings dialog. The section starts
 * collapsed so the top-level Settings dialog opens on the session defaults alone.
 */
export function SubagentSettingsEditor({
  subagents,
  models,
  busy,
  onPatchChange,
}: {
  subagents: PiSubagentSettings;
  models: ModelInfo[];
  busy: boolean;
  onPatchChange: (patch: UpdatePiSubagentSettingsInput | undefined) => void;
}) {
  const [initial] = useState(() => createInitialState(subagents));
  const [defaults, setDefaults] = useState(initial.defaults);
  const [overrides, setOverrides] = useState(initial.overrides);
  const [adding, setAdding] = useState(false);
  const [newAgent, setNewAgent] = useState('');
  const [newModel, setNewModel] = useState('');
  const [newProvider, setNewProvider] = useState('');
  const [newThinking, setNewThinking] = useState<ThinkingDraft>('');
  const [addError, setAddError] = useState<string>();
  const [confirmingRemove, setConfirmingRemove] = useState<string>();
  const nextKey = useRef(0);

  const patch = useMemo(
    () => buildSubagentPatch(initial, defaults, overrides),
    [initial, defaults, overrides],
  );

  useEffect(() => {
    onPatchChange(patch);
  }, [patch, onPatchChange]);

  const updateDefault = <K extends keyof DefaultsDraft>(key: K, value: DefaultsDraft[K]) => {
    setDefaults((current) => ({ ...current, [key]: value }));
  };

  const updateOverride = (key: string, changes: Partial<OverrideDraft>) => {
    setOverrides((current) =>
      current.map((draft) => (draft.key === key ? { ...draft, ...changes } : draft)),
    );
  };

  const resetAddForm = () => {
    setNewAgent('');
    setNewModel('');
    setNewProvider('');
    setNewThinking('');
    setAddError(undefined);
  };

  const cancelAdd = () => {
    resetAddForm();
    setAdding(false);
  };

  const addOverride = () => {
    const agent = newAgent.trim();
    if (!agent) {
      setAddError('Enter an agent name.');
      return;
    }
    if (agent.length > 100 || !AGENT_NAME_PATTERN.test(agent)) {
      setAddError(
        'Agent names must be 1-100 characters using letters, digits, dots, underscores, or hyphens, starting with a letter or digit.',
      );
      return;
    }
    if (overrides.some((draft) => draft.agent === agent)) {
      setAddError(`An override for "${agent}" already exists.`);
      return;
    }
    if (!newModel.trim() && !newProvider.trim() && newThinking === '') {
      setAddError('Set a model, provider, or thinking level for the new override.');
      return;
    }
    const draft: OverrideDraft = {
      key: `new:${nextKey.current++}`,
      agent,
      isNew: true,
      removed: false,
      model: newModel,
      modelHidden: false,
      defaultProvider: newProvider,
      providerHidden: false,
      thinking: newThinking,
      thinkingHidden: false,
      extra: [],
    };
    setOverrides((current) => [...current, draft]);
    resetAddForm();
    setAdding(false);
  };

  const onAddKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Enter' || event.defaultPrevented) return;
    if (!(event.target instanceof HTMLInputElement)) return;
    event.preventDefault();
    addOverride();
  };

  const requestRemove = (draft: OverrideDraft) => {
    if (draft.isNew) {
      setOverrides((current) => current.filter((item) => item.key !== draft.key));
      return;
    }
    if (draft.extra.length > 0) {
      setConfirmingRemove(draft.key);
      return;
    }
    updateOverride(draft.key, { removed: true });
  };

  const confirmRemove = (key: string) => {
    updateOverride(key, { removed: true });
    setConfirmingRemove(undefined);
  };

  const visibleSubagentExtras = visibleSettingsEntries(subagents.extra);

  return (
    <details className="advanced-options settings-subagents">
      <summary>Subagents</summary>
      <p className="form-note settings-subagents-note">
        Subagent defaults and per-agent overrides are saved to Pi&apos;s settings file. Values set
        from Pi&apos;s terminal secret or command sources stay hidden and unchanged.
      </p>

      <div className="settings-subagent-defaults">
        {defaults.modelHidden ? (
          <HiddenValue label="Subagent default model" />
        ) : (
          <div className="settings-model-field">
            <ModelPicker
              models={models}
              model={defaults.model}
              onModelChange={(value) => updateDefault('model', value)}
              label="Subagent default model"
              optional
              placeholder="Parent session or Pi default"
            />
            {defaults.model.trim() !== '' && (
              <button
                className="settings-clear-button"
                type="button"
                onClick={() => updateDefault('model', '')}
                disabled={busy}
              >
                Use fallback
              </button>
            )}
          </div>
        )}

        {defaults.providerHidden ? (
          <HiddenValue label="Subagent default provider" />
        ) : (
          <label>
            <span className="field-label">
              Subagent default provider{' '}
              <span className="optional" aria-hidden="true">
                optional
              </span>
            </span>
            <input
              type="text"
              value={defaults.defaultProvider}
              onChange={(event) => updateDefault('defaultProvider', event.target.value)}
              placeholder="No preference"
              maxLength={100}
              autoComplete="off"
              spellCheck={false}
            />
          </label>
        )}

        <div className="settings-subagent-grid">
          {defaults.thinkingHidden ? (
            <HiddenValue label="Subagent default thinking" />
          ) : (
            <label>
              <span className="field-label">Subagent default thinking</span>
              <select
                value={defaults.thinking}
                onChange={(event) =>
                  updateDefault('thinking', event.target.value as DefaultThinkingDraft)
                }
              >
                <option value="">Not set</option>
                {THINKING_LEVELS.map((level) => (
                  <option value={level} key={level}>
                    {THINKING_LABELS[level]}
                  </option>
                ))}
              </select>
            </label>
          )}

          {defaults.maxThinkingHidden ? (
            <HiddenValue label="Max thinking" />
          ) : (
            <label>
              <span className="field-label">Max thinking</span>
              <select
                value={defaults.maxThinking}
                onChange={(event) =>
                  updateDefault('maxThinking', event.target.value as DefaultThinkingDraft)
                }
              >
                <option value="">No limit</option>
                {THINKING_LEVELS.map((level) => (
                  <option value={level} key={level}>
                    {THINKING_LABELS[level]}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        <label className="settings-checkbox-field">
          <input
            type="checkbox"
            checked={defaults.disableThinking}
            onChange={(event) => updateDefault('disableThinking', event.target.checked)}
          />
          <span>Disable thinking</span>
        </label>
      </div>

      {subagents.extra.length > 0 && (
        <div className="settings-subagent-extras">
          <h4>Other subagent settings</h4>
          <p className="form-note settings-subagent-extras-note">
            Read-only and preserved when saving.
          </p>
          {visibleSubagentExtras.length > 0 ? (
            <dl className="settings-info-list">
              <SettingsEntryRows entries={subagents.extra} />
            </dl>
          ) : (
            <p className="settings-info-muted">Configured in Pi terminal (hidden)</p>
          )}
        </div>
      )}

      <div className="settings-subagent-overrides-section">
        <h4>Agent overrides</h4>
        {overrides.length > 0 ? (
          <ul className="settings-subagent-overrides">
            {overrides.map((draft) => {
              const visibleExtras = visibleSettingsEntries(draft.extra);
              return (
                <li className="settings-subagent-override" key={draft.key}>
                  <div className="settings-subagent-override-header">
                    <span className="settings-info-override-name">{draft.agent}</span>
                    {!draft.removed && confirmingRemove !== draft.key && (
                      <button
                        type="button"
                        className="settings-override-button settings-override-remove"
                        onClick={() => requestRemove(draft)}
                        disabled={busy}
                        aria-label={`Remove override for ${draft.agent}`}
                      >
                        Remove
                      </button>
                    )}
                  </div>

                  {draft.removed ? (
                    <div className="settings-subagent-removed">
                      <p className="form-note">Will be removed when you save.</p>
                      <button
                        type="button"
                        className="settings-override-button"
                        onClick={() => updateOverride(draft.key, { removed: false })}
                        disabled={busy}
                        aria-label={`Undo remove for ${draft.agent}`}
                      >
                        Undo
                      </button>
                    </div>
                  ) : confirmingRemove === draft.key ? (
                    <div
                      className="settings-subagent-confirm"
                      role="group"
                      aria-label={`Confirm removal of ${draft.agent}`}
                    >
                      <p className="form-note" role="alert">
                        Removing the override for “{draft.agent}” also deletes its extra fields.
                      </p>
                      <div className="settings-subagent-confirm-actions">
                        <button
                          type="button"
                          className="secondary-button"
                          onClick={() => setConfirmingRemove(undefined)}
                          disabled={busy}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="danger-confirm-button"
                          onClick={() => confirmRemove(draft.key)}
                          disabled={busy}
                          aria-label={`Confirm remove override for ${draft.agent}`}
                        >
                          Remove override
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="settings-subagent-override-fields">
                        {draft.modelHidden ? (
                          <HiddenValue label={`Model for ${draft.agent}`} />
                        ) : (
                          <div className="settings-model-field">
                            <ModelPicker
                              models={models}
                              model={draft.model}
                              onModelChange={(value) => updateOverride(draft.key, { model: value })}
                              label={`Model for ${draft.agent}`}
                              optional
                              placeholder="Agent or subagent default"
                            />
                          </div>
                        )}

                        <div className="settings-subagent-grid">
                          {draft.providerHidden ? (
                            <HiddenValue label={`Default provider for ${draft.agent}`} />
                          ) : (
                            <label>
                              <span className="field-label">
                                Default provider for {draft.agent}{' '}
                                <span className="optional" aria-hidden="true">
                                  optional
                                </span>
                              </span>
                              <input
                                type="text"
                                value={draft.defaultProvider}
                                onChange={(event) =>
                                  updateOverride(draft.key, {
                                    defaultProvider: event.target.value,
                                  })
                                }
                                placeholder="No preference"
                                maxLength={100}
                                autoComplete="off"
                                spellCheck={false}
                              />
                            </label>
                          )}

                          {draft.thinkingHidden ? (
                            <HiddenValue label={`Thinking for ${draft.agent}`} />
                          ) : (
                            <label>
                              <span className="field-label">Thinking for {draft.agent}</span>
                              <select
                                value={draft.thinking}
                                onChange={(event) =>
                                  updateOverride(draft.key, {
                                    thinking: event.target.value as ThinkingDraft,
                                  })
                                }
                              >
                                <ThinkingOptions includeFalse />
                              </select>
                            </label>
                          )}
                        </div>
                      </div>

                      {draft.extra.length > 0 && (
                        <div className="settings-subagent-extras">
                          <p className="form-note settings-subagent-extras-note">
                            Extra fields are read-only and preserved when saving.
                          </p>
                          {visibleExtras.length > 0 ? (
                            <dl className="settings-info-list">
                              <SettingsEntryRows entries={draft.extra} />
                            </dl>
                          ) : (
                            <p className="settings-info-muted">
                              Configured in Pi terminal (hidden)
                            </p>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="settings-info-empty">No agent overrides configured.</p>
        )}

        {adding ? (
          <div className="settings-add-override-panel" onKeyDown={onAddKeyDown}>
            <h4>New override</h4>
            <label>
              <span className="field-label">Agent name</span>
              <input
                type="text"
                value={newAgent}
                onChange={(event) => {
                  setNewAgent(event.target.value);
                  setAddError(undefined);
                }}
                placeholder="e.g. reviewer"
                maxLength={100}
                autoComplete="off"
                spellCheck={false}
                autoFocus
              />
            </label>
            <div className="settings-model-field">
              <ModelPicker
                models={models}
                model={newModel}
                onModelChange={(value) => {
                  setNewModel(value);
                  setAddError(undefined);
                }}
                label="New override model"
                optional
                placeholder="Agent or subagent default"
              />
            </div>
            <div className="settings-subagent-grid">
              <label>
                <span className="field-label">
                  New override default provider{' '}
                  <span className="optional" aria-hidden="true">
                    optional
                  </span>
                </span>
                <input
                  type="text"
                  value={newProvider}
                  onChange={(event) => {
                    setNewProvider(event.target.value);
                    setAddError(undefined);
                  }}
                  placeholder="No preference"
                  maxLength={100}
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <label>
                <span className="field-label">New override thinking</span>
                <select
                  value={newThinking}
                  onChange={(event) => {
                    setNewThinking(event.target.value as ThinkingDraft);
                    setAddError(undefined);
                  }}
                >
                  <ThinkingOptions includeFalse />
                </select>
              </label>
            </div>
            {addError && (
              <p className="settings-subagent-error" role="alert">
                {addError}
              </p>
            )}
            <div className="settings-subagent-actions">
              <button
                type="button"
                className="secondary-button"
                onClick={cancelAdd}
                disabled={busy}
              >
                Cancel
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={addOverride}
                disabled={busy}
              >
                Add override
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            className="secondary-button settings-add-override"
            onClick={() => setAdding(true)}
            disabled={busy}
          >
            Add override
          </button>
        )}
      </div>
    </details>
  );
}
