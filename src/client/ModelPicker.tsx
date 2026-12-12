import { THINKING_LEVELS, type ModelInfo, type ThinkingLevel } from '../shared/types';

/** Stable ID so the suggestion list can be associated with the input without markup duplication. */
const MODEL_SUGGESTIONS_ID = 'pi-model-suggestions';

const THINKING_LABELS: Record<ThinkingLevel, string> = {
  off: 'Off',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
};

/**
 * Shared model and effort chooser for the new-session and change-model dialogs.
 *
 * A datalist rather than a select: the catalog can hold hundreds of models, and Pi
 * accepts typed fuzzy patterns as well. Pi applies its own clamping, so every thinking
 * level is offered even when the selected model supports only some of them.
 */
export function ModelPicker({
  models,
  model,
  onModelChange,
  optional = false,
  autoFocus = false,
  placeholder = 'Pi default',
  thinkingLevel,
  onThinkingLevelChange,
}: {
  models: ModelInfo[];
  model: string;
  onModelChange: (value: string) => void;
  optional?: boolean;
  autoFocus?: boolean;
  placeholder?: string;
  thinkingLevel?: ThinkingLevel | '';
  onThinkingLevelChange?: (value: ThinkingLevel | '') => void;
}) {
  return (
    <>
      <label>
        <span className="field-label">
          Model{' '}
          {optional && (
            <span className="optional" aria-hidden="true">
              optional
            </span>
          )}
        </span>
        <input
          value={model}
          onChange={(event) => onModelChange(event.target.value)}
          list={MODEL_SUGGESTIONS_ID}
          maxLength={200}
          placeholder={placeholder}
          autoComplete="off"
          spellCheck={false}
          autoFocus={autoFocus}
        />
      </label>
      {models.length > 0 && (
        <datalist id={MODEL_SUGGESTIONS_ID}>
          {models.map((option) => (
            <option
              value={`${option.provider}/${option.id}`}
              key={`${option.provider}/${option.id}`}
            />
          ))}
        </datalist>
      )}
      {onThinkingLevelChange && (
        <label>
          Effort
          <select
            value={thinkingLevel ?? ''}
            onChange={(event) => onThinkingLevelChange(event.target.value as ThinkingLevel | '')}
          >
            <option value="">Keep current</option>
            {THINKING_LEVELS.map((level) => (
              <option value={level} key={level}>
                {THINKING_LABELS[level]}
              </option>
            ))}
          </select>
        </label>
      )}
    </>
  );
}
