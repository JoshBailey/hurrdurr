import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  BASE64_PATTERN,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENT_COUNT,
  MAX_TOTAL_ATTACHMENT_BYTES,
} from '../shared/attachments';
import type { PromptAttachment } from '../shared/types';
import { assertCondition } from './errors';

export interface StagedAttachments {
  paths: string[];
  discard: () => Promise<void>;
}

function safeFileName(name: string, index: number): string {
  const basename = name.split(/[\\/]/).at(-1) ?? '';
  let safe = basename.replace(/\p{Cc}/gu, '_').normalize('NFC');
  while (Buffer.byteLength(safe, 'utf8') > 160) safe = safe.slice(0, -1);
  if (!safe || /^\.+$/.test(safe)) safe = 'attachment';
  return `${String(index + 1).padStart(2, '0')}-${safe}`;
}

export function formatPromptWithAttachments(text: string, paths: string[]): string {
  const prompt = text || 'Review the attached file(s).';
  if (paths.length === 0) return prompt;
  const files = paths.map((path) => `- ${path}`).join('\n');
  return `<attached_files>\nThe user attached these local files. Use the read tool to inspect text files and supported images, or other tools as needed for other file types:\n${files}\n</attached_files>\n\n${prompt}`;
}

export class PromptAttachmentStore {
  constructor(private readonly root = tmpdir()) {}

  async stage(attachments: PromptAttachment[]): Promise<StagedAttachments> {
    if (attachments.length === 0) return { paths: [], discard: async () => undefined };
    assertCondition(
      attachments.length <= MAX_ATTACHMENT_COUNT,
      400,
      'invalid_attachments',
      `No more than ${MAX_ATTACHMENT_COUNT} files can be attached to one prompt.`,
    );

    const decoded = attachments.map((attachment) => {
      assertCondition(
        BASE64_PATTERN.test(attachment.data),
        400,
        'invalid_attachment',
        `${attachment.name} is not valid base64 data.`,
      );
      const data = Buffer.from(attachment.data, 'base64');
      assertCondition(
        data.toString('base64') === attachment.data && data.length > 0,
        400,
        'invalid_attachment',
        `${attachment.name} has invalid or empty attachment data.`,
      );
      assertCondition(
        data.length <= MAX_ATTACHMENT_BYTES,
        400,
        'attachment_too_large',
        `${attachment.name} exceeds the per-file attachment limit.`,
      );
      return { attachment, data };
    });
    const totalBytes = decoded.reduce((total, attachment) => total + attachment.data.length, 0);
    assertCondition(
      totalBytes <= MAX_TOTAL_ATTACHMENT_BYTES,
      400,
      'attachments_too_large',
      'The combined attachment size exceeds the per-prompt limit.',
    );

    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const directory = await mkdtemp(join(this.root, 'prompt-'));
    const discard = () => rm(directory, { recursive: true, force: true });
    try {
      const paths: string[] = [];
      for (const [index, { attachment, data }] of decoded.entries()) {
        const path = join(directory, safeFileName(attachment.name, index));
        await writeFile(path, data, { flag: 'wx', mode: 0o600 });
        paths.push(path);
      }
      return { paths, discard };
    } catch (error) {
      await discard().catch(() => undefined);
      throw error;
    }
  }
}
