import type { ReactNode } from 'react';

import type { PiSettingEntry, PiSettingValue } from '../shared/types';
import { JsonBlock } from './JsonBlock';

/** Marker the backend substitutes for credential-looking keys and `!command` values. */
export const REDACTED_SETTING = '[redacted]';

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
  return value === REDACTED_SETTING;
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

export function visibleSettingsEntries(entries: PiSettingEntry[]): PiSettingEntry[] {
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

export function SettingsEntryRows({ entries }: { entries: PiSettingEntry[] }) {
  return (
    <>
      {visibleSettingsEntries(entries).map((entry) => (
        <InfoRow key={entry.key} label={entry.key}>
          <SettingValue entry={entry} />
        </InfoRow>
      ))}
    </>
  );
}
