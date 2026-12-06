import { useState } from "react";
import { api, publishing, publishLabel, type AppDetail, type DeploymentSummary } from "../api";
import { Warning } from "../icons";
import { Steps } from "./publish/Steps";

/**
 * A published app's deployment on its app page: status, Start (when stopped), Delete app (typed
 * confirmation). Its versions are in components/Versions.tsx, like every app's.
 */
export function DeploymentSection({
  app,
  deployment,
  onChange,
}: {
  app: AppDetail;
  deployment: DeploymentSummary;
  onChange: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [typed, setTyped] = useState("");

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      await onChange();
      setBusy(false);
    }
  };
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.deleteApp(deployment.id, typed.trim());
      window.location.hash = "#/";
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <section className="sect">
      <div className="row">
        <h2>Deployment</h2>
        <span className="sp" />
        {app.canManage && deployment.liveVersion !== null && !deployment.running && !publishing(deployment) && (
          <button className="btn" disabled={busy} onClick={() => void run(() => api.resume(deployment.id))}>
            Start v{deployment.liveVersion}
          </button>
        )}
        {app.canManage && (
          <button className="btn ghost dng" disabled={busy || confirming} onClick={() => setConfirming(true)}>
            Delete app
          </button>
        )}
      </div>
      {confirming && (
        <form
          className="approve confirm"
          onSubmit={(event) => {
            event.preventDefault();
            void remove();
          }}
        >
          <span>
            <Warning />
            <span>
              Delete <b>{app.title ?? app.name}</b>? Its service, its records and its place in the workspace are
              removed, and this can’t be undone. Its name can’t be used again.
            </span>
          </span>
          <label>
            <span>
              Type <code>{deployment.name}</code> to confirm
            </span>
            <input
              id="delete-confirm"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              autoFocus
            />
          </label>
          <div className="acts">
            <button className="btn dng" disabled={busy || typed.trim() !== deployment.name}>
              Delete app
            </button>
            <button
              type="button"
              className="btn ghost"
              onClick={() => {
                setConfirming(false);
                setTyped("");
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
      <dl className="facts">
        <div>
          <dt>Status</dt>
          <dd>
            <span className={`pub ${deployment.status}`}>{publishLabel[deployment.status]}</span>
          </dd>
        </div>
        <div>
          <dt>Runs on</dt>
          <dd className={deployment.target === "local" ? "" : "m"}>
            {deployment.target === "local" ? "Local" : deployment.target}
          </dd>
        </div>
        <div>
          <dt>Version</dt>
          <dd className="num">{deployment.liveVersion ? `v${deployment.liveVersion}` : "none yet"}</dd>
        </div>
        <div>
          <dt>Service</dt>
          <dd>{deployment.running ? "Running" : "Not running"}</dd>
        </div>
      </dl>
      {publishing(deployment) && <Steps deployment={deployment} />}
      {deployment.status === "failed" && deployment.error && <p className="error">Publishing failed: {deployment.error}</p>}
      {deployment.edit && (
        <p className="note">
          An edit from v{deployment.edit.baseVersion} is open in the Builder
          {deployment.edit.stale ? `, but v${deployment.liveVersion} is live now; it needs a fresh start.` : "."}
        </p>
      )}
      <p className="sub">
        Its versions, with Roll back, are listed under <a href="#versions">Versions</a>.
      </p>
    </section>
  );
}
