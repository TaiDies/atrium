import { RotateCcw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toastError } from '../components/ui';
import { ACTIVITIES, type ActivityId, customLabels, LABEL_MAX, resetCustomLabels, setAccountPref, setCustomLabel, useAccountPrefs } from '../lib/discord';
import { Row, Switch } from './NotificationSettings';

// Settings → Discord (only in the Windows app, when the server has a Discord application ID): whether
// Discord shows what you're doing, whether it names the page, and the words used for each activity.

export function DiscordTab() {
  const prefs = useAccountPrefs();
  const on = prefs.data?.discordActivity !== 'off';
  const names = prefs.data?.discordNames === 'on';
  const labels = customLabels(prefs.data);
  const changed = Object.keys(labels).length;
  const set = (key: string, value: string | null) => void setAccountPref(key, value).catch(toastError);
  const groups = [...new Set(ACTIVITIES.map((a) => a.group))];

  return (
    <div className="space-y-8">
      <section>
        <h3 className="text-base font-semibold">Discord</h3>
        <p className="mt-1 text-sm text-muted">While Discord is open on this computer, your Discord profile can show what you’re doing in Atrium.</p>
        <div className="mt-3 divide-y divide-line rounded-xl border border-line px-4">
          <Row title="Show what I’m doing on Discord" hint="Like “Reading a PDF”, “Editing a document” or “In a meeting” — in your own words if you change them below.">
            <Switch on={on} disabled={!prefs.isSuccess} onChange={(v) => set('discordActivity', v ? null : 'off')} />
          </Row>
          <Row title="Show page names" hint="Also show the name of the page or file you have open. Off: only the activity.">
            <Switch on={names} disabled={!prefs.isSuccess || !on} onChange={(v) => set('discordNames', v ? 'on' : null)} />
          </Row>
        </div>
      </section>

      <section className={on ? undefined : 'opacity-60'}>
        <div className="flex items-end justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold">What Discord says</h3>
            <p className="mt-1 text-sm text-muted">Write each activity your own way, like “Studying” instead of “Reading a PDF”. Leave a box empty for the usual words.</p>
          </div>
          {changed > 0 && (
            <button className="flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs text-muted hover:bg-hover hover:text-fg" onClick={() => void resetCustomLabels().catch(toastError)}>
              <RotateCcw size={12} /> Reset all ({changed})
            </button>
          )}
        </div>
        {groups.map((group) => (
          <div key={group} className="mt-4">
            <div className="mb-1 text-xs font-medium tracking-wide text-muted uppercase">{group}</div>
            <div className="divide-y divide-line rounded-xl border border-line">
              {ACTIVITIES.filter((a) => a.group === group).map((a) => (
                <LabelRow key={a.id} id={a.id} fallback={a.label} value={labels[a.id] ?? ''} disabled={!prefs.isSuccess} prefs={prefs.data} />
              ))}
            </div>
          </div>
        ))}
      </section>
    </div>
  );
}

function LabelRow({ id, fallback, value, disabled, prefs }: { id: ActivityId; fallback: string; value: string; disabled: boolean; prefs: Record<string, string> | undefined }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const save = () => {
    if (text.trim() === value.trim()) return;
    void setCustomLabel(prefs, id, text).catch((err) => {
      setText(value);
      toastError(err);
    });
  };
  return (
    <label className="flex items-center gap-3 px-4 py-2">
      <span className="w-48 shrink-0 text-sm text-muted max-sm:w-32">{fallback}</span>
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        placeholder={fallback}
        maxLength={LABEL_MAX}
        disabled={disabled}
        dir="auto"
        aria-label={`Words for “${fallback}”`}
        className="min-w-0 flex-1 rounded-lg border border-line bg-bg px-2 py-1 text-sm disabled:opacity-50"
      />
      {value && (
        <button type="button" className="shrink-0 rounded p-1 text-muted hover:bg-hover hover:text-fg" title="Back to the usual words" aria-label="Back to the usual words" onClick={() => void setCustomLabel(prefs, id, '').catch(toastError)}>
          <RotateCcw size={13} />
        </button>
      )}
    </label>
  );
}
