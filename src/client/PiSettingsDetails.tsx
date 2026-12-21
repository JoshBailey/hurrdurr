import type { PiSettingsInfo } from '../shared/types';
import { SettingsEntryRows, visibleSettingsEntries } from './SettingsEntries';

/** Read-only projection of Pi's remaining global settings. */
export function PiSettingsDetails({ info }: { info: PiSettingsInfo }) {
  const entries = visibleSettingsEntries(info.entries);
  return (
    <details className="advanced-options settings-info settings-info-disclosure">
      <summary>Other Pi settings</summary>
      <div className="advanced-options-body settings-info-body">
        <p className="form-note settings-info-note">
          Read-only from Pi&apos;s global settings.json. Project .pi/settings.json overrides are not
          shown.
        </p>
        {entries.length > 0 && (
          <section className="settings-info-section" aria-labelledby="settings-other-heading">
            <h3 id="settings-other-heading">Other Pi settings ({entries.length})</h3>
            <dl className="settings-info-list">
              <SettingsEntryRows entries={entries} />
            </dl>
          </section>
        )}
      </div>
    </details>
  );
}
