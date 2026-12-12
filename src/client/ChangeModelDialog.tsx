import { useEffect, useState, type FormEvent } from 'react';

import {
  THINKING_LEVELS,
  type ChangeSessionModelInput,
  type ModelInfo,
  type ThinkingLevel,
} from '../shared/types';
import { ModelPicker } from './ModelPicker';

function knownLevel(value?: string): ThinkingLevel | '' {
  return THINKING_LEVELS.find((level) => level === value) ?? '';
}

/**
 * Changes a running Pi session's model and reasoning effort. Both are applied with Pi's
 * own slash commands on the server, so the edit lands on the session branch like one made
 * in the terminal.
 */
export function ChangeModelDialog({
  models,
  currentModel,
  currentThinkingLevel,
  busy,
  onCancel,
  onApply,
}: {
  models: ModelInfo[];
  currentModel?: string;
  currentThinkingLevel?: string;
  busy: boolean;
  onCancel: () => void;
  onApply: (input: ChangeSessionModelInput) => void;
}) {
  const [model, setModel] = useState(currentModel ?? '');
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevel | ''>(
    knownLevel(currentThinkingLevel),
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onCancel]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = model.trim();
    if (!trimmed && !thinkingLevel) return;
    onApply({
      ...(trimmed ? { model: trimmed } : {}),
      ...(thinkingLevel ? { thinkingLevel } : {}),
    });
  };

  const canApply = Boolean(model.trim() || thinkingLevel);

  return (
    <div className="dialog-backdrop" role="presentation" onMouseDown={busy ? undefined : onCancel}>
      <section
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="change-model-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="dialog-handle" />
        <h2 id="change-model-title">Change model</h2>
        <p className="dialog-description">
          Applies to this running Pi session through Pi&apos;s own model and thinking commands.
        </p>
        <form onSubmit={submit}>
          <ModelPicker
            models={models}
            model={model}
            onModelChange={setModel}
            placeholder="Keep current model"
            autoFocus
            thinkingLevel={thinkingLevel}
            onThinkingLevelChange={setThinkingLevel}
          />
          <p className="form-note">
            Choose a model from this machine&apos;s Pi catalog. Effort is clamped to the levels the
            selected model supports; leaving it on “Keep current” changes only the model.
          </p>
          <div className="dialog-actions">
            <button className="secondary-button" type="button" onClick={onCancel} disabled={busy}>
              Cancel
            </button>
            <button className="primary-button" type="submit" disabled={busy || !canApply}>
              {busy ? 'Applying…' : 'Apply'}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
