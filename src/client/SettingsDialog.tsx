import { useEffect, useState, type FormEvent } from 'react';

import {
  THINKING_LEVELS,
  type ModelInfo,
  type PiDefaults,
  type PiSettingsInfo,
  type PiSubagentSettings,
  type ThinkingLevel,
  type UpdatePiSettingsInput,
} from '../shared/types';
import { ModelPicker, THINKING_LABELS } from './ModelPicker';
import { PiSettingsDetails } from './PiSettingsDetails';
import { SubagentSettingsEditor } from './SubagentSettingsEditor';

const EMPTY_SUBAGENTS: PiSubagentSettings = {
  defaultModel: null,
  defaultProvider: null,
  defaultThinking: null,
  maxThinking: null,
  disableThinking: false,
  overrides: [],
  extra: [],
};

/**
 * Edits Pi's global default model and reasoning effort. The values live in Pi's own
 * settings file rather than a Hurrdurr copy, so new sessions from Hurrdurr and from the
 * terminal share one set of defaults.
 */
export function SettingsDialog({
  models,
  defaults,
  info,
  busy,
  onCancel,
  onSave,
}: {
  models: ModelInfo[];
  defaults?: PiDefaults;
  info?: PiSettingsInfo;
  busy: boolean;
  onCancel: () => void;
  onSave: (input: UpdatePiSettingsInput) => void;
}) {
  const [model, setModel] = useState(defaults?.model ?? '');
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevel | ''>(
    defaults?.thinkingLevel ?? '',
  );
  const [subagentPatch, setSubagentPatch] = useState<UpdatePiSettingsInput['subagents']>();

  useEffect(() => {
    if (!defaults) return;
    setModel(defaults.model ?? '');
    setThinkingLevel(defaults.thinkingLevel ?? '');
  }, [defaults]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onCancel]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!defaults) return;
    const trimmed = model.trim();
    const input: UpdatePiSettingsInput = {
      defaultModel: trimmed || null,
      defaultThinkingLevel: thinkingLevel || null,
    };
    if (subagentPatch) input.subagents = subagentPatch;
    onSave(input);
  };

  return (
    <div className="dialog-backdrop" role="presentation" onMouseDown={busy ? undefined : onCancel}>
      <section
        className="dialog settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="dialog-handle" />
        <h2 id="settings-title">Settings</h2>
        <p className="dialog-description">
          Defaults for new Pi sessions on this machine. Saved to Pi&apos;s settings file, so they
          also apply to sessions started from Pi&apos;s terminal; running sessions keep their
          current model and effort. Subagent defaults and overrides are editable below; other global
          Pi settings remain read-only.
        </p>
        {defaults ? (
          <>
            <form onSubmit={submit}>
              <div className="settings-model-field">
                <ModelPicker
                  models={models}
                  model={model}
                  onModelChange={setModel}
                  label="Default model"
                  optional
                  placeholder="Pi default"
                  autoFocus
                />
                {model.trim() && (
                  <button
                    className="settings-clear-button"
                    type="button"
                    onClick={() => setModel('')}
                    disabled={busy}
                  >
                    Use Pi default
                  </button>
                )}
              </div>
              <label>
                <span className="field-label">
                  Default effort{' '}
                  <span className="optional" aria-hidden="true">
                    optional
                  </span>
                </span>
                <select
                  value={thinkingLevel}
                  onChange={(event) => setThinkingLevel(event.target.value as ThinkingLevel | '')}
                >
                  <option value="">Pi default</option>
                  {THINKING_LEVELS.map((level) => (
                    <option value={level} key={level}>
                      {THINKING_LABELS[level]}
                    </option>
                  ))}
                </select>
              </label>
              <p className="form-note">
                Model choices come from this machine&apos;s Pi catalog. Leaving either field on “Pi
                default” clears the explicit setting.
              </p>
              {info && (
                <SubagentSettingsEditor
                  subagents={info.subagents ?? EMPTY_SUBAGENTS}
                  models={models}
                  busy={busy}
                  onPatchChange={setSubagentPatch}
                />
              )}
              <div className="dialog-actions">
                <button
                  className="secondary-button"
                  type="button"
                  onClick={onCancel}
                  disabled={busy}
                >
                  Cancel
                </button>
                <button className="primary-button" type="submit" disabled={busy}>
                  {busy ? 'Saving…' : 'Save settings'}
                </button>
              </div>
            </form>
            {info && <PiSettingsDetails info={info} />}
          </>
        ) : (
          <>
            <p className="form-note" role="status">
              Loading Pi settings…
            </p>
            <div className="dialog-actions">
              <button className="secondary-button" type="button" onClick={onCancel} disabled={busy}>
                Cancel
              </button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
