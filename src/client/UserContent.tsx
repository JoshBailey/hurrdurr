import type { DisplayContent } from '../shared/types';
import { Markdown } from './Markdown';

const SKILL_COMPONENT =
  /<skill\b(?=[^>]*\bname\s*=\s*["']([^"']+)["'])[^>]*>[\s\S]*?<\/skill\s*>/gi;
const FENCED_CODE = /(```[\s\S]*?```|~~~[\s\S]*?~~~)/g;

function TextWithSkills({ text }: { text: string }) {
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
    return part.trim() ? <Markdown key={index} text={part} /> : null;
  });
}

export function UserContent({ content }: { content: DisplayContent[] }) {
  return (
    <div className="user-content">
      {content.map((block, blockIndex) =>
        block.type === 'image' ? (
          <img
            className="message-image"
            key={blockIndex}
            src={`data:${block.mimeType};base64,${block.data}`}
            alt="Session attachment"
          />
        ) : (
          <div key={blockIndex}>
            {block.text
              .split(FENCED_CODE)
              .map((segment, segmentIndex) =>
                segmentIndex % 2 === 1 ? (
                  <Markdown key={segmentIndex} text={segment} />
                ) : (
                  <TextWithSkills key={segmentIndex} text={segment} />
                ),
              )}
          </div>
        ),
      )}
    </div>
  );
}
