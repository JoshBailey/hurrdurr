import {
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type ChangeEvent,
  type KeyboardEvent,
} from 'react';

import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENT_COUNT,
  MAX_TOTAL_ATTACHMENT_BYTES,
} from '../shared/attachments';
import type { AgentStatus, PromptAttachment, SessionCommandInfo } from '../shared/types';
import { CommandHint, CommandPalette } from './CommandPalette';
import { parseCommandDraft, unavailableCommandReason } from './command-draft';
import { SubmitButton } from './SubmitButton';
import { useCommandPalette } from './useCommandPalette';

interface DraftAttachment extends PromptAttachment {
  id: string;
  size: number;
}

let attachmentSequence = 0;

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function readAttachment(file: File): Promise<DraftAttachment> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') {
        reject(new Error(`${file.name} could not be read as a data URL.`));
        return;
      }
      const comma = reader.result.indexOf(',');
      if (!reader.result.startsWith('data:') || comma < 0) {
        reject(new Error(`${file.name} could not be encoded.`));
        return;
      }
      attachmentSequence += 1;
      resolve({
        id: `attachment-${attachmentSequence}`,
        name: file.name || 'attachment',
        mimeType: file.type || 'application/octet-stream',
        data: reader.result.slice(comma + 1),
        size: file.size,
      });
    };
    reader.onerror = () => reject(new Error(`${file.name} could not be read.`));
    reader.onabort = () => reject(new Error(`Reading ${file.name} was cancelled.`));
    reader.readAsDataURL(file);
  });
}

export function PromptComposer({
  status,
  draft,
  canPrompt,
  busy,
  commands = [],
  onDraftChange,
  onSubmit,
  onRunCommand,
  onStop,
}: {
  status: AgentStatus;
  draft: string;
  canPrompt: boolean;
  busy: boolean;
  commands?: SessionCommandInfo[];
  onDraftChange: (draft: string) => void;
  onSubmit: (text: string, attachments: PromptAttachment[]) => Promise<boolean>;
  onRunCommand?: (command: SessionCommandInfo, argument: string) => Promise<boolean>;
  onStop: () => Promise<boolean>;
}) {
  const [attachments, setAttachments] = useState<DraftAttachment[]>([]);
  const [attachmentError, setAttachmentError] = useState<string>();
  const [commandError, setCommandError] = useState<string>();
  const [readingFiles, setReadingFiles] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const submittingRef = useRef(false);
  const hasContent = Boolean(draft.trim()) || attachments.length > 0;
  const unavailable = busy || readingFiles;
  const palette = useCommandPalette({
    draft,
    commands,
    enabled: canPrompt,
    onDraftChange,
    onCommandError: setCommandError,
    textareaRef,
  });

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = 'auto';
    textarea.style.height = `${textarea.scrollHeight}px`;
  }, [draft]);

  const changeDraft = (value: string) => {
    palette.resetPalette();
    setCommandError(undefined);
    onDraftChange(value);
  };

  const addFiles = async (files: File[]) => {
    if (files.length === 0 || unavailable) return;
    setAttachmentError(undefined);
    const errors: string[] = [];
    const selected: File[] = [];
    let totalBytes = attachments.reduce((total, attachment) => total + attachment.size, 0);
    const availableSlots = MAX_ATTACHMENT_COUNT - attachments.length;

    for (const file of files) {
      const name = file.name || 'attachment';
      if (selected.length >= availableSlots) {
        errors.push(`You can attach up to ${MAX_ATTACHMENT_COUNT} files at once.`);
        break;
      }
      if (file.size === 0) {
        errors.push(`${name} is empty and was not attached.`);
      } else if (file.size > MAX_ATTACHMENT_BYTES) {
        errors.push(`${name} is larger than ${formatFileSize(MAX_ATTACHMENT_BYTES)}.`);
      } else if (totalBytes + file.size > MAX_TOTAL_ATTACHMENT_BYTES) {
        errors.push(
          `Attachments can total at most ${formatFileSize(MAX_TOTAL_ATTACHMENT_BYTES)} per message.`,
        );
      } else {
        selected.push(file);
        totalBytes += file.size;
      }
    }

    if (selected.length === 0) {
      setAttachmentError(errors.join(' '));
      return;
    }

    setReadingFiles(true);
    const results = await Promise.allSettled(selected.map(readAttachment));
    const accepted: DraftAttachment[] = [];
    for (const result of results) {
      if (result.status === 'fulfilled') accepted.push(result.value);
      else {
        errors.push(
          result.reason instanceof Error ? result.reason.message : 'A file could not be read.',
        );
      }
    }
    setAttachments((current) => [...current, ...accepted]);
    setAttachmentError(errors.length > 0 ? errors.join(' ') : undefined);
    setReadingFiles(false);
  };

  const selectFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    void addFiles(files);
  };

  const paste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const itemImages = Array.from(event.clipboardData.items ?? [])
      .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null);
    const images =
      itemImages.length > 0
        ? itemImages
        : Array.from(event.clipboardData.files ?? []).filter((file) =>
            file.type.startsWith('image/'),
          );
    if (images.length === 0) return;
    event.preventDefault();
    void addFiles(images);
  };

  const clearComposer = () => {
    onDraftChange('');
    setAttachments([]);
    setAttachmentError(undefined);
    setCommandError(undefined);
  };

  const submit = async () => {
    const text = draft.trim();
    if ((!text && attachments.length === 0) || !canPrompt || unavailable || submittingRef.current) {
      return;
    }
    if (text.startsWith('/')) {
      if (attachments.length > 0) {
        setCommandError(
          'Commands cannot be combined with attachments. Remove the attachments or send a normal message.',
        );
        return;
      }
      const parsed = parseCommandDraft(text);
      const command = parsed
        ? commands.find((candidate) => candidate.name === parsed.name)
        : undefined;
      if (!command) {
        setCommandError(
          parsed
            ? `/${parsed.name || ''} is not available in Hurrdurr's command palette. Choose a suggested command or use Pi's terminal.`
            : "Choose a command from the palette or use Pi's terminal.",
        );
        return;
      }
      if (command.policy === 'unavailable') {
        setCommandError(unavailableCommandReason(command));
        return;
      }
      if (!onRunCommand) {
        setCommandError('Commands are not available for this session right now.');
        return;
      }
      submittingRef.current = true;
      try {
        const sent = await onRunCommand(command, parsed?.argument.trim() ?? '');
        if (sent) clearComposer();
      } finally {
        submittingRef.current = false;
      }
      return;
    }
    if (text.startsWith('!')) {
      setCommandError(
        "Shell commands (! and !!) are only available in Pi's terminal, not from the prompt box.",
      );
      return;
    }
    setCommandError(undefined);
    submittingRef.current = true;
    try {
      const sent = await onSubmit(
        text,
        attachments.map(({ name, mimeType, data }) => ({ name, mimeType, data })),
      );
      if (sent) clearComposer();
    } finally {
      submittingRef.current = false;
    }
  };

  const stop = async () => {
    if (status !== 'working' || unavailable || submittingRef.current) return;
    submittingRef.current = true;
    try {
      await onStop();
    } finally {
      submittingRef.current = false;
    }
  };

  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (palette.handleKeyDown(event)) return;
    if (event.key !== 'Enter' || event.shiftKey) return;
    if (event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (canPrompt && !unavailable) void submit();
  };

  return (
    <div className="composer-wrap">
      {palette.paletteOpen && (
        <CommandPalette
          commands={commands}
          visibleCommands={palette.visibleCommands}
          query={palette.query}
          activeIndex={palette.activeIndex}
          onActiveChange={palette.setPaletteIndex}
          onSelect={palette.selectCommand}
        />
      )}
      {palette.commandDraft && (
        <CommandHint draft={palette.commandDraft} command={palette.commandLine} />
      )}
      {attachments.length > 0 && (
        <ul className="attachment-list" aria-label="Pending attachments">
          {attachments.map((attachment) => (
            <li className="attachment-item" key={attachment.id}>
              {attachment.mimeType.startsWith('image/') ? (
                <img
                  className="attachment-thumbnail"
                  src={`data:${attachment.mimeType};base64,${attachment.data}`}
                  alt=""
                />
              ) : (
                <span className="attachment-file-icon" aria-hidden="true">
                  ▤
                </span>
              )}
              <span className="attachment-description" title={attachment.name}>
                <strong>{attachment.name}</strong>
                <span>{formatFileSize(attachment.size)}</span>
              </span>
              <button
                className="attachment-remove"
                type="button"
                onClick={() =>
                  setAttachments((current) =>
                    current.filter((candidate) => candidate.id !== attachment.id),
                  )
                }
                disabled={unavailable}
                aria-label={`Remove ${attachment.name}`}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      {attachmentError && (
        <p className="attachment-error" role="alert">
          {attachmentError}
        </p>
      )}
      {commandError && (
        <p className="command-error" role="alert">
          {commandError}
        </p>
      )}
      <div className="composer">
        <input
          className="visually-hidden-file-input"
          ref={fileInputRef}
          type="file"
          multiple
          tabIndex={-1}
          aria-hidden="true"
          onChange={selectFiles}
        />
        <div className="composer-input">
          <button
            className="attach-button"
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={unavailable || attachments.length >= MAX_ATTACHMENT_COUNT}
            aria-label="Attach files"
            title={`Attach up to ${MAX_ATTACHMENT_COUNT} files, or paste images into the message (${formatFileSize(MAX_ATTACHMENT_BYTES)} each)`}
          >
            <span aria-hidden="true">📎</span>
          </button>
          <textarea
            ref={textareaRef}
            value={draft}
            onChange={(event) => changeDraft(event.target.value)}
            onKeyDown={keyDown}
            onPaste={paste}
            placeholder={canPrompt ? 'Message Pi… (/ for commands)' : 'Draft next message…'}
            aria-label="Message Pi"
            aria-describedby="attachment-input-help"
            aria-busy={readingFiles}
            rows={1}
            disabled={busy}
          />
        </div>
        <span id="attachment-input-help" className="visually-hidden">
          Attach files with the attachment button, or paste images from the clipboard. Shift plus
          Enter adds a newline. Type slash to open the Pi command palette.
        </span>
        <SubmitButton
          status={status}
          disabled={status === 'working' ? unavailable : !hasContent || !canPrompt || unavailable}
          onSubmit={() => void submit()}
          onStop={() => void stop()}
        />
      </div>
      {readingFiles && (
        <p className="attachment-status" role="status">
          Reading selected files…
        </p>
      )}
    </div>
  );
}
