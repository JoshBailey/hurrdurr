import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';

import { THINKING_LEVELS, type ModelInfo, type ThinkingLevel } from '../shared/types';
import { searchModels } from './model-search';

export const THINKING_LABELS: Record<ThinkingLevel, string> = {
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
 * Suggestions render as an in-flow listbox instead of a native `<datalist>`: Android
 * Chrome draws the datalist popup itself and misplaces it over fixed, blurred dialogs
 * while the keyboard is open, and that popup cannot be styled or positioned. The list
 * box also adds token-based fuzzy search ("deepseek latest" finds
 * `deepseek-flash-latest`), which the native control cannot do.
 */
export function ModelPicker({
  models,
  model,
  onModelChange,
  optional = false,
  autoFocus = false,
  label = 'Model',
  placeholder = 'Pi default',
  thinkingLevel,
  onThinkingLevelChange,
}: {
  models: ModelInfo[];
  model: string;
  onModelChange: (value: string) => void;
  optional?: boolean;
  label?: string;
  autoFocus?: boolean;
  placeholder?: string;
  thinkingLevel?: ThinkingLevel | '';
  onThinkingLevelChange?: (value: ThinkingLevel | '') => void;
}) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const listId = useId();
  const labelId = useId();
  const fieldRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const hasCatalog = models.length > 0;
  // A selected id is not a search query, so focus/toggle shows the whole catalog while
  // typing filters it. Without this, reopening a prefilled change-model field would only
  // ever show the current model.
  const suggestions = useMemo(
    () => (open ? searchModels(models, typed ? model : '') : []),
    [open, models, typed, model],
  );
  const active = suggestions.length > 0 ? Math.min(activeIndex, suggestions.length - 1) : -1;
  const optionId = (index: number) => `${listId}-option-${index}`;

  const choose = (option: ModelInfo) => {
    onModelChange(`${option.provider}/${option.id}`);
    setTyped(false);
    setOpen(false);
    inputRef.current?.focus();
  };

  // A tap outside the picker dismisses the list. Options are inside, so a tap first
  // reaches its click handler: a blur-based close would remove the target under the
  // finger on Android.
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (!fieldRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);

  // Keep the highlighted option visible while arrowing through the catalog.
  useEffect(() => {
    if (!open || active < 0) return;
    const element = listRef.current?.children[active] as HTMLElement | undefined;
    element?.scrollIntoView?.({ block: 'nearest' });
  }, [open, active]);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      if (!open) return;
      // Close the list without letting the dialog's window-level Escape handler run.
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!hasCatalog) return;
      event.preventDefault();
      event.stopPropagation();
      if (!open) {
        setActiveIndex(0);
        setOpen(true);
        return;
      }
      if (suggestions.length === 0) return;
      setActiveIndex((current) => {
        const start = Math.min(current, suggestions.length - 1);
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        return (start + delta + suggestions.length) % suggestions.length;
      });
      return;
    }
    const option = open ? suggestions[active] : undefined;
    if (event.key === 'Enter' && option) {
      // Selecting must not submit the dialog or advance the new-session form.
      event.preventDefault();
      event.stopPropagation();
      choose(option);
      return;
    }
    if (event.key === 'Tab' && open) setOpen(false);
  };

  const onToggleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'Escape' || !open) return;
    // Close the list without letting a dialog's Escape handler close the dialog too.
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
    inputRef.current?.focus();
  };

  return (
    <>
      <div className="model-field" ref={fieldRef}>
        <label>
          <span className="field-label" id={labelId}>
            {label}{' '}
            {optional && (
              <span className="optional" aria-hidden="true">
                optional
              </span>
            )}
          </span>
          <span className="model-input">
            <input
              ref={inputRef}
              value={model}
              onChange={(event) => {
                onModelChange(event.target.value);
                setTyped(true);
                setActiveIndex(0);
                setOpen(hasCatalog);
              }}
              onKeyDown={onKeyDown}
              aria-labelledby={labelId}
              role="combobox"
              aria-expanded={open}
              aria-controls={open ? listId : undefined}
              aria-autocomplete="list"
              aria-activedescendant={open && active >= 0 ? optionId(active) : undefined}
              maxLength={200}
              placeholder={placeholder}
              autoComplete="off"
              spellCheck={false}
              autoFocus={autoFocus}
            />
            {hasCatalog && (
              <button
                type="button"
                className="model-toggle"
                aria-label={open ? 'Hide model suggestions' : 'Show model suggestions'}
                aria-expanded={open}
                onKeyDown={onToggleKeyDown}
                onClick={() => {
                  if (open) {
                    setOpen(false);
                    return;
                  }
                  setActiveIndex(0);
                  setOpen(true);
                }}
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 16 16"
                  width="12"
                  height="12"
                  focusable="false"
                >
                  <path d="M8 11.2 2.8 6l1.4-1.4L8 8.4l3.8-3.8L13.2 6z" fill="currentColor" />
                </svg>
              </button>
            )}
          </span>
        </label>
        {open && (
          <ul
            className="model-suggestions"
            id={listId}
            role="listbox"
            aria-label="Models"
            ref={listRef}
          >
            {suggestions.length === 0 ? (
              <li className="model-suggestions-empty" role="presentation">
                No models match “{model.trim()}”.
              </li>
            ) : (
              suggestions.map((option, index) => (
                <li
                  key={`${option.provider}/${option.id}`}
                  id={optionId(index)}
                  role="option"
                  aria-selected={index === active}
                  className="model-suggestion"
                  data-active={index === active ? 'true' : undefined}
                  onPointerEnter={() => setActiveIndex(index)}
                  onClick={() => choose(option)}
                >
                  {option.provider}/{option.id}
                </li>
              ))
            )}
          </ul>
        )}
      </div>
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
