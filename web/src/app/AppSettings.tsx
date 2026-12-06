import { canCheckUpdates, UpdatesSection } from './AppUpdate';

// Settings → App (only in the Windows and Android apps): updates. (Discord has its own tab.)

/** Whether the App tab has anything to show here. */
export const hasAppSettings = () => canCheckUpdates();

export function AppTab() {
  return (
    <div className="space-y-8">
      {canCheckUpdates() && (
        <section>
          <h3 className="text-base font-semibold">Updates</h3>
          <p className="mt-1 text-sm text-muted">New versions are installed only when you say so.</p>
          <div className="mt-3 rounded-xl border border-line px-4">
            <UpdatesSection />
          </div>
        </section>
      )}
    </div>
  );
}
