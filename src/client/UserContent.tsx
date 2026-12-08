import { transcriptImageUrl } from '../shared/images';
import type { DisplayContent } from '../shared/types';
import { Markdown } from './Markdown';

const SKILL_COMPONENT =
  /<skill\b(?=[^>]*\bname\s*=\s*["']([^"']+)["'])[^>]*>[\s\S]*?<\/skill\s*>/gi;
const FENCED_CODE = /(```[\s\S]*?```|~~~[\s\S]*?~~~)/g;
const ATTACHED_FILES = /(<attached_files>[\s\S]*?<\/attached_files>)/gi;

function attachmentPaths(block: string): string[] {
  if (!block.startsWith('<attached_files>')) return [];
  return (block.match(/^- .+$/gm) ?? []).map((line) => line.slice(2));
}

function AttachmentSummary({ block }: { block: string }) {
  const paths = attachmentPaths(block);
  return (
    <ul className="message-attachments" aria-label="Attached files">
      {paths.map((path) => {
        const name = path.split(/[\\/]/).at(-1) ?? path;
        return (
          <li
            className="message-attachment"
            key={path}
            title={path}
            aria-label={`Attachment: ${name}`}
          >
            <span aria-hidden="true">📎</span>
            <span>{name}</span>
          </li>
        );
      })}
    </ul>
  );
}

function TextWithAttachments({ text, cwd }: { text: string; cwd?: string }) {
  return text
    .split(ATTACHED_FILES)
    .map((part, index) =>
      attachmentPaths(part).length > 0 ? (
        <AttachmentSummary block={part} key={index} />
      ) : (
        <TextWithSkills text={part} cwd={cwd} key={index} />
      ),
    );
}

function TextWithSkills({ text, cwd }: { text: string; cwd?: string }) {
  return text.split(SKILL_COMPONENT).map((part, index) => {
    if (index % 2 === 1) {
      return (
        <span className="skill-invocation" key={index} aria-label={`Skill invocation: ${part}`}>
          <span aria-hidden="true">✦</span>
          <span className="skill-label">Skill</span>
          <strong>{part}</strong>
        </span>
      );
    }
    return part.trim() ? <Markdown key={index} text={part} cwd={cwd} /> : null;
  });
}

export function UserContent({ content, cwd }: { content: DisplayContent[]; cwd?: string }) {
  return (
    <div className="user-content">
      {content.map((block, blockIndex) =>
        block.type === 'image' ? (
          <img
            className="message-image"
            key={blockIndex}
            src={transcriptImageUrl(block.imageId)}
            alt="Session attachment"
            loading="lazy"
            decoding="async"
          />
        ) : (
          <div key={blockIndex}>
            {block.text
              .split(FENCED_CODE)
              .map((segment, segmentIndex) =>
                segmentIndex % 2 === 1 ? (
                  <Markdown key={segmentIndex} text={segment} cwd={cwd} />
                ) : (
                  <TextWithAttachments key={segmentIndex} text={segment} cwd={cwd} />
                ),
              )}
          </div>
        ),
      )}
    </div>
  );
}
