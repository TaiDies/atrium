import { useQuery } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import { Button, Input, Spinner, toast, toastError } from '../components/ui';
import { adminApi } from './api';

// Admin panel → Discord: the Discord application the Windows app uses to show what people are doing
// ("Reading a PDF") on their Discord profile.

export function DiscordTab() {
  const { data, refetch } = useQuery({ queryKey: ['admin', 'settings'], queryFn: () => adminApi<{ discord?: { appId: string | null } }>('/settings') });
  const [appId, setAppId] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (data) setAppId(data.discord?.appId ?? '');
  }, [data]);
  const saved = data?.discord?.appId ?? '';
  const value = appId.trim();
  const valid = value === '' || /^\d{17,20}$/.test(value);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await adminApi('/settings/discord', { method: 'PUT', body: { appId: value } });
      toast(value ? 'Discord activity is on for the Windows app' : 'Discord activity is off');
      await refetch();
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="mb-5">
        <h2 className="text-xl font-semibold">Discord</h2>
        <p className="mt-1 max-w-2xl text-sm text-muted">
          People using the Windows app with Discord open can show what they’re doing in Atrium on their Discord profile — “Reading a PDF”, “Editing a
          document”, “In a meeting”. Page names are only shown if they choose to, and each person can turn it off in their settings.
        </p>
      </div>
      {!data ? (
        <Spinner />
      ) : (
        <form onSubmit={save} className="max-w-2xl space-y-4">
          <ol className="list-decimal space-y-1 ps-5 text-sm text-muted">
            <li>
              Create an application at{' '}
              <a href="https://discord.com/developers/applications" target="_blank" rel="noreferrer noopener" className="text-accent hover:underline">
                discord.com/developers
              </a>{' '}
              (its name is what Discord shows, e.g. “Atrium”).
            </li>
            <li>Copy its <b>Application ID</b> (General Information) and paste it below.</li>
            <li>
              Optional: under <b>Rich Presence → Art Assets</b>, upload a picture named <code className="rounded bg-hover px-1">atrium</code> to show beside the activity.
            </li>
          </ol>
          <label className="block space-y-1.5">
            <span className="text-sm font-medium">Discord application ID</span>
            <Input value={appId} onChange={(e) => setAppId(e.target.value)} placeholder="e.g. 1234567890123456789" inputMode="numeric" className="max-w-xs tabular-nums" />
            {!valid && <span className="block text-xs text-danger">An application ID is a long number (17 to 20 digits).</span>}
            <span className="block text-xs text-muted">Leave it empty to turn Discord activity off for everyone.</span>
          </label>
          <Button type="submit" variant="primary" loading={busy} disabled={!valid || value === saved}>
            Save
          </Button>
        </form>
      )}
    </>
  );
}
