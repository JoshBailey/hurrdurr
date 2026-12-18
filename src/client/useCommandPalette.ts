import { useState, type KeyboardEvent, type RefObject } from 'react';

import type { SessionCommandInfo } from '../shared/types';
import {
  completionDraft,
  filterCommands,
  parseCommandDraft,
  unavailableCommandReason,
} from './command-draft';

/**
 * Shared slash-command palette state, completion, and keyboard behavior for prompt
 * textareas. It reads the draft and reports completions; submission, attachments, and
 * draft clearing stay with the caller.
 */
export function useCommandPalette({
  draft,
  commands,
  enabled,
  onDraftChange,
  onCommandError,
  textareaRef,
}: {
  draft: string;
  commands: SessionCommandInfo[];
  enabled: boolean;
  onDraftChange: (draft: string) => void;
  onCommandError?: (message: string | undefined) => void;
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
}) {
  const [paletteIndex, setPaletteIndex] = useState(0);
  const [paletteDismissed, setPaletteDismissed] = useState(false);
  const commandDraft = parseCommandDraft(draft);
  const paletteOpen = Boolean(
    commandDraft && !commandDraft.hasArguments && !paletteDismissed && enabled,
  );
  const query = commandDraft?.query ?? '';
  const visibleCommands = paletteOpen ? filterCommands(commands, query) : [];
  const activeIndex = visibleCommands.length
    ? Math.min(paletteIndex, visibleCommands.length - 1)
    : 0;
  const exactCommand =
    commandDraft && commandDraft.name
      ? commands.find((command) => command.name === commandDraft.name)
      : undefined;
  const commandLine = commandDraft?.hasArguments ? exactCommand : undefined;

  const resetPalette = () => {
    setPaletteDismissed(false);
    setPaletteIndex(0);
  };

  const selectCommand = (command: SessionCommandInfo) => {
    if (command.policy === 'unavailable') {
      onCommandError?.(unavailableCommandReason(command));
      return;
    }
    onCommandError?.(undefined);
    setPaletteIndex(0);
    onDraftChange(completionDraft(command));
    setPaletteDismissed(true);
    textareaRef?.current?.focus();
  };

  /**
   * Handle palette navigation keys. Returns true when the key was consumed so the
   * caller skips its own Enter-to-submit handling.
   */
  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!paletteOpen) return false;
    if (event.key === 'Escape') {
      event.preventDefault();
      setPaletteDismissed(true);
      return true;
    }
    if (visibleCommands.length === 0) return false;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      setPaletteIndex((activeIndex + delta + visibleCommands.length) % visibleCommands.length);
      return true;
    }
    if (event.key === 'Tab' || event.key === 'Enter') {
      if (event.nativeEvent.isComposing) return true;
      const command = visibleCommands[activeIndex];
      if (command) {
        event.preventDefault();
        selectCommand(command);
        return true;
      }
      return false;
    }
    return false;
  };

  return {
    commandDraft,
    paletteOpen,
    visibleCommands,
    query,
    activeIndex,
    commandLine,
    setPaletteIndex,
    resetPalette,
    selectCommand,
    handleKeyDown,
  };
}
