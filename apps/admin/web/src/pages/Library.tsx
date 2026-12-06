import { useCallback, useEffect, useRef, useState } from "react";
import { api, stateLabel, type AppSummary } from "../api";
import { ChevronRight, Plus } from "../icons";
import { PublishedApps } from "../components/PublishedApps";

export function Library() {
  const [apps, setApps] = useState<AppSummary[] | null>(null);
  const [total, setTotal] = useState(0);
  const [cursor, setCursor] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Only the newest search's answer is shown.
  const asked = useRef(0);
  // Apps made in the Builder can be edited; the rest are built in.
  const [published, setPublished] = useState<Set<string>>(new Set());
  const load = useCallback(() => {
    const ask = ++asked.current;
    api.apps(q.trim() ? { q: q.trim() } : {}).then((page) => {
      if (ask !== asked.current) return;
      setApps(page.apps);
      setTotal(page.total);
      setCursor(page.nextCursor);
    }, (e: Error) => setError(e.message));
    api.published().then(
      (all) => setPublished(new Set(all.filter((d) => d.status !== "deleted").map((d) => d.appId))),
      () => setPublished(new Set()),
    );
  }, [q]);
  useEffect(() => {
    const timer = setTimeout(load, q ? 200 : 0);
    return () => clearTimeout(timer);
  }, [load, q]);
  const loadMore = async () => {
    if (!cursor) return;
    const page = await api.apps({ ...(q.trim() ? { q: q.trim() } : {}), cursor });
    setApps((current) => [...(current ?? []), ...page.apps]);
    setCursor(page.nextCursor);
  };

  return (
    <>
      <div className="pagehead">
        <h1>Apps</h1>
        {apps && <span className="sub">{total} {total === 1 ? "app" : "apps"}</span>}
        <a className="btn pri" href="#/builder">
          New app
        </a>
      </div>
      <div className="librarybar">
        <input type="search" placeholder="Find an app by name or title" value={q} aria-label="Find an app"
          onChange={(e) => setQ(e.target.value)} />
      </div>
      {error && <p className="error">Couldn’t load apps: {error}. Is the dev stack running?</p>}
      {!apps && !error && (
        <div className="ledger" aria-busy="true">
          <span className="visually-hidden">Loading…</span>
          {[0, 1, 2].map((i) => (
            <div key={i} className="app skel" aria-hidden="true">
              <span />
              <span />
            </div>
          ))}
        </div>
      )}
      {apps && (
        <div className="ledger">
          {apps.map((app) => (
            <a key={app.appId} className="app" href={`#/apps/${app.appId}`}>
              <span className="who">
                <span className="nm">{app.title ?? app.name}</span>
                <span className="ver">
                  <span>{app.name}</span>
                  <span>{app.live ? `v${app.live.version}` : app.version}</span>
                  {app.live && app.live.source !== "bundled" && app.live.source !== "hosted" ? (
                    <span className="made">{app.live.source === "cli" ? "deployed with CLI" : "made in Builder"}</span>
                  ) : published.has(app.appId) ? <span className="made">made in Builder</span> : null}
                </span>
              </span>
              <span>
                <span className={`dot ${app.state}`}>{stateLabel[app.state]}</span>
              </span>
              <span className="figs">
                <span className="fig">
                  <b>{app.toolCount}</b> {app.toolCount === 1 ? "tool" : "tools"}
                </span>
                <span className="fig">
                  <b>{app.viewCount || "no"}</b> {app.viewCount === 1 ? "view" : "views"}
                </span>
                <span className="fig">
                  <b>{app.credentialCount}</b> {app.credentialCount === 1 ? "credential" : "credentials"}
                </span>
              </span>
              <span className="go">
                <ChevronRight />
              </span>
            </a>
          ))}
          {cursor && (
            <button className="app new more" onClick={() => void loadMore()}>
              Show more apps ({total - apps.length} more)
            </button>
          )}
          <a className="app new" href="#/builder">
            <Plus />
            Build a new app
          </a>
        </div>
      )}
      <PublishedApps title="Published apps that aren’t running" stoppedOnly onStarted={load} />
    </>
  );
}
