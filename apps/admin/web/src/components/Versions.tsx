import { Fragment, useCallback, useEffect, useState } from "react";
import { api, releaseStateLabel, sourceLabel, type ReleaseRow, type VersionsPage } from "../api";
import { Warning } from "../icons";

const short = (digest: string) => (digest.startsWith("sha256:") ? digest.slice(7, 19) : digest);

/**
 * Every version of an app, whatever deployed it, from the gateway's release log: newest first,
 * 20 at a time. Roll back is offered only where the kept release can run again; otherwise the
 * reason is shown in its place.
 */
export function Versions({ appId, refresh, onChange }: { appId: string; refresh: number; onChange: () => Promise<void> }) {
  const [page, setPage] = useState<VersionsPage | null>(null);
  const [more, setMore] = useState<ReleaseRow[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [rollingTo, setRollingTo] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const first = await api.versions(appId);
      setPage(first);
      setMore([]);
      setCursor(first.nextCursor);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [appId]);
  useEffect(() => void load(), [load, refresh]);

  const loadMore = async () => {
    if (!cursor) return;
    const next = await api.versions(appId, cursor);
    setMore((rows) => [...rows, ...next.items]);
    setCursor(next.nextCursor);
  };
  const rollback = async (row: ReleaseRow) => {
    setBusy(true);
    setError(null);
    let failure: string | null = null;
    try {
      // A code app's gateway restarts with that version: wait until it is back.
      if ((await api.rollbackTo(appId, row.releaseId)) === null) await api.waitForGateway();
    } catch (e) {
      failure = (e as Error).message;
    } finally {
      setRollingTo(null);
      await load();
      setError(failure);
      await onChange();
      setBusy(false);
    }
  };

  if (!page) return error ? <p className="error">{error}</p> : null;
  const rows = [...page.items, ...more];
  const liveRow = rows.find((r) => r.live);
  return (
    <section className="sect" id="versions">
      <div className="row">
        <h2>Versions</h2>
        <span className="sp" />
        <span className="sub">
          {liveRow ? `v${liveRow.version} is live · ${sourceLabel[liveRow.source]}` : "No live version"}
        </span>
      </div>
      {error && <p className="error">{error}</p>}
      <div className="tablewrap releases versions">
        <table>
          <thead>
            <tr>
              <th>Version</th>
              <th>From</th>
              <th>By</th>
              <th>When</th>
              <th>Changes</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const offered = page.canRollback && r.rollbackBlocked === null;
              return (
                <Fragment key={r.releaseId}>
                  <tr className={r.live ? "" : "rev"}>
                    <td className="n num" data-label="Version">
                      v{r.version}
                      <span className="digest" title={`${r.artifact.kind} ${r.artifact.digest}`}>
                        {short(r.artifact.digest)}
                      </span>
                    </td>
                    <td data-label="From">
                      {sourceLabel[r.source]}
                      {r.runner?.provider && r.runner.provider !== "gateway-image" ? (
                        <span className="sub"> · {r.runner.provider === "local" ? "Local" : r.runner.provider}</span>
                      ) : null}
                    </td>
                    <td data-label="By">{r.createdBy}</td>
                    <td className="d" data-label="When">
                      {new Date(r.createdAt).toLocaleString()}
                      {r.revisions > 1 && <span className="sub"> · {r.revisions} revisions</span>}
                    </td>
                    <td data-label="Changes" className="changes">
                      {r.changes.length ? (
                        <ul>
                          {r.changes.slice(0, 6).map((c) => (
                            <li key={c}>{c}</li>
                          ))}
                          {r.changes.length > 6 && <li className="sub">and {r.changes.length - 6} more</li>}
                        </ul>
                      ) : (
                        <span className="sub">No summary</span>
                      )}
                    </td>
                    <td className="r">
                      {r.live ? (
                        <span className="dot ready">Live</span>
                      ) : offered ? (
                        <button className="btn" disabled={busy} title={`Make v${r.version} the live version again`}
                          onClick={() => setRollingTo(r.releaseId)}>
                          Roll back
                        </button>
                      ) : (
                        <span className="why">
                          <span className="pill">{releaseStateLabel[r.state]}</span>
                          {r.rollbackBlocked && r.state === "kept" && <span className="sub">{r.rollbackBlocked}</span>}
                        </span>
                      )}
                    </td>
                  </tr>
                  {rollingTo === r.releaseId && (
                    <tr className="confirmrow">
                      <td colSpan={6}>
                        <div className="approve confirm">
                          <span>
                            <Warning />
                            <span>
                              Roll back to <b>v{r.version}</b>? It becomes the live version
                              {liveRow ? ` and v${liveRow.version} is kept` : ""}. Records stay as they are
                              {r.source === "bundled" ? "; the gateway restarts with it, which takes a few seconds" : ""}.
                            </span>
                          </span>
                          <div className="acts">
                            <button id="rollback-confirm" className="btn dng" disabled={busy} onClick={() => void rollback(r)}>
                              Roll back to v{r.version}
                            </button>
                            <button type="button" className="btn ghost" onClick={() => setRollingTo(null)}>
                              Cancel
                            </button>
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {cursor && (
        <button className="btn ghost more" onClick={() => void loadMore()}>
          Show older versions
        </button>
      )}
    </section>
  );
}
