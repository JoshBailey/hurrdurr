import type { ReactNode } from 'react';

import type {
  PiSettingEntry,
  PiSettingValue,
  PiSettingsInfo,
  PiSubagentOverride,
  PiSubagentSettings,
} from '../shared/types';
import { JsonBlock } from './JsonBlock';

const REDACTED = '[redacted]';

function Muted({ children }: { children: ReactNode }) {
  return <span className="settings-info-muted">{children}</span>;
}

function isContainer(
  value: PiSettingValue,
): value is PiSettingValue[] | Record<string, PiSettingValue> {
  return typeof value === 'object' && value !== null;
}

/**
 * Primitives and flat arrays stay inline; objects and arrays containing containers fold
 * through `JsonBlock` instead of dumping raw JSON.
 */
function rendersInline(value: PiSettingValue): boolean {
  if (!isContainer(value)) return true;
  return Array.isArray(value) && value.every((item) => !isContainer(item));
}

function isRedacted(value: PiSettingValue): boolean {
  return value === REDACTED;
}

/**
 * Removes redacted values and nested redacted key/value pairs from a value before it is
 * shown. The backend still redacts them defensively; the UI simply does not render them.
 */
function stripRedacted(value: PiSettingValue): PiSettingValue | undefined {
  if (isRedacted(value)) return undefined;
  if (Array.isArray(value)) {
    return value.map(stripRedacted).filter((item): item is PiSettingValue => item !== undefined);
  }
  if (isContainer(value)) {
    const cleaned: Record<string, PiSettingValue> = {};
    for (const [key, child] of Object.entries(value)) {
      const stripped = stripRedacted(child);
      if (stripped !== undefined) cleaned[key] = stripped;
    }
    return cleaned;
  }
  return value;
}

function visibleEntries(entries: PiSettingEntry[]): PiSettingEntry[] {
  const visible: PiSettingEntry[] = [];
  for (const entry of entries) {
    const value = stripRedacted(entry.value);
    if (value !== undefined) visible.push({ key: entry.key, value });
  }
  return visible;
}

function SettingValue({ entry }: { entry: PiSettingEntry }) {
  if (!rendersInline(entry.value)) {
    return <JsonBlock value={entry.value} label={entry.key} />;
  }
  return <code className="settings-info-value">{JSON.stringify(entry.value)}</code>;
}

function InfoRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="settings-info-row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function EntryRows({ entries }: { entries: PiSettingEntry[] }) {
  return (
    <>
      {visibleEntries(entries).map((entry) => (
        <InfoRow key={entry.key} label={entry.key}>
          <SettingValue entry={entry} />
        </InfoRow>
      ))}
    </>
  );
}

function ThinkingValue({ value }: { value: string | false | null }): ReactNode {
  if (value === false) return 'off';
  if (value === null) return <Muted>Pi default</Muted>;
  return value;
}

function OverrideRow({ override }: { override: PiSubagentOverride }) {
  const thinkingVisible = override.thinking !== REDACTED;
  const modelVisible = override.model !== REDACTED;
  const providerVisible =
    override.defaultProvider !== null && override.defaultProvider !== REDACTED;
  return (
    <li className="settings-info-override">
      <span className="settings-info-override-name">{override.agent}</span>
      <dl className="settings-info-list">
        {modelVisible && (
          <InfoRow label="Model">{override.model ?? <Muted>Pi default</Muted>}</InfoRow>
        )}
        {providerVisible && <InfoRow label="Default provider">{override.defaultProvider}</InfoRow>}
        {thinkingVisible && (
          <InfoRow label="Thinking">
            <ThinkingValue value={override.thinking} />
          </InfoRow>
        )}
        <EntryRows entries={override.extra} />
      </dl>
    </li>
  );
}

function SubagentsSection({ subagents }: { subagents: PiSubagentSettings }) {
  return (
    <section className="settings-info-section" aria-labelledby="settings-subagents-heading">
      <h3 id="settings-subagents-heading">Subagents</h3>
      <dl className="settings-info-list">
        {subagents.defaultModel !== REDACTED && (
          <InfoRow label="Default model">
            {subagents.defaultModel ?? <Muted>Pi default</Muted>}
          </InfoRow>
        )}
        {subagents.defaultProvider !== REDACTED && (
          <InfoRow label="Default provider">
            {subagents.defaultProvider ?? <Muted>Not set</Muted>}
          </InfoRow>
        )}
        {subagents.defaultThinking !== REDACTED && (
          <InfoRow label="Default thinking">
            <ThinkingValue value={subagents.defaultThinking} />
          </InfoRow>
        )}
        {subagents.maxThinking !== REDACTED && (
          <InfoRow label="Max thinking">{subagents.maxThinking ?? <Muted>Not set</Muted>}</InfoRow>
        )}
        <InfoRow label="Disable thinking">{subagents.disableThinking ? 'Yes' : 'No'}</InfoRow>
        <EntryRows entries={subagents.extra} />
      </dl>
      <h4>Agent overrides</h4>
      {subagents.overrides.length > 0 ? (
        <ul className="settings-info-overrides">
          {subagents.overrides.map((override) => (
            <OverrideRow key={override.agent} override={override} />
          ))}
        </ul>
      ) : (
        <p className="settings-info-empty">No agent overrides configured.</p>
      )}
    </section>
  );
}

/** Read-only projection of Pi's global settings, collapsed beneath the editable defaults. */
export function PiSettingsDetails({ info }: { info: PiSettingsInfo }) {
  const entries = visibleEntries(info.entries);
  return (
    <details className="advanced-options settings-info settings-info-disclosure">
      <summary>Read-only Pi settings</summary>
      <div className="advanced-options-body settings-info-body">
        <p className="form-note settings-info-note">
          Read-only from Pi&apos;s global settings.json. Project .pi/settings.json overrides are not
          shown.
        </p>
        {info.subagents && <SubagentsSection subagents={info.subagents} />}
        {entries.length > 0 && (
          <section className="settings-info-section" aria-labelledby="settings-other-heading">
            <h3 id="settings-other-heading">Other Pi settings ({entries.length})</h3>
            <dl className="settings-info-list">
              <EntryRows entries={entries} />
            </dl>
          </section>
        )}
      </div>
    </details>
  );
}
