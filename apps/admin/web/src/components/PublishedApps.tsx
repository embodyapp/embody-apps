import { useCallback, useEffect, useState } from "react";
import { api, type DeploymentSummary } from "../api";
import { openEditor } from "../edit";

/**
 * Apps published from the Builder, each with Edit (opens the Builder on it) or Start when it
 * stopped running (a restarted local stack keeps their records, not their services).
 * `stoppedOnly` lists just the stopped ones, and running ones the catalog forgot (the Library lists the rest).
 */
export function PublishedApps({
  title,
  stoppedOnly = false,
  onStarted,
  onOpenDraft,
}: {
  title: string;
  stoppedOnly?: boolean;
  onStarted?: () => void;
  /** Where Edit opens the draft; by default it goes to the Builder. */
  onOpenDraft?: (draftId: string) => void;
}) {
  const [apps, setApps] = useState<DeploymentSummary[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const all = await api.published();
      setApps(all.filter((d) => d.status !== "deleted" && d.liveVersion !== null && (!stoppedOnly || !d.running || !d.registered)));
    } catch {
      setApps([]); // Not connected yet, or no publish access: nothing to offer.
    }
  }, [stoppedOnly]);
  useEffect(() => void load(), [load]);

  const act = async (d: DeploymentSummary, action: () => Promise<unknown>) => {
    setBusy(d.id);
    setError(null);
    try {
      await action();
      await load();
      onStarted?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  if (apps.length === 0) return null;
  return (
    <section className="published" aria-label={title}>
      <h3>{title}</h3>
      <ul>
        {apps.map((d) => (
          <li key={d.id}>
            <span className="nm">{d.title}</span>
            <span className="sub num">v{d.liveVersion}</span>
            {!d.running ? <span className="pill">Not running</span> : !d.registered && <span className="pill">Not in the workspace</span>}
            <span className="sp" />
            {d.running && d.registered ? (
              <button className="btn" disabled={busy !== null} onClick={() =>
                  void act(d, async () =>
                    onOpenDraft ? onOpenDraft((await api.edit(d.id)).draftId) : openEditor(d.id),
                  )
                }>
                Edit
              </button>
            ) : (
              <button className="btn" disabled={busy !== null} onClick={() => void act(d, () => api.resume(d.id))}>
                {busy === d.id && <span className="spin" aria-hidden="true" />}
                Start
              </button>
            )}
          </li>
        ))}
      </ul>
      {error && <p className="error">{error}</p>}
    </section>
  );
}
