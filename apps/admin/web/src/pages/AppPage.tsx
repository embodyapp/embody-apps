import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, closedReason, publishing, stateLabel, type AppDetail, type CredentialSummary, type DeploymentSummary } from "../api";
import { ChevronLeft, Key, OpenNew } from "../icons";
import { DeploymentSection } from "../components/DeploymentSection";
import { Versions } from "../components/Versions";
import { openEditor } from "../edit";


export function AppPage({ appId }: { appId: string }) {
  const [app, setApp] = useState<AppDetail | null>(null);
  const [credentials, setCredentials] = useState<CredentialSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [issued, setIssued] = useState<{ name: string; token: string } | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [deployment, setDeployment] = useState<DeploymentSummary | null>(null);
  // Code apps (Kanban, CRM, Admin) are edited with the code editor instead of the Builder.
  const [code, setCode] = useState<{ code: boolean; editing: boolean }>({ code: false, editing: false });
  // Bumped after any change so the Versions list reads the release log again.
  const [version, setVersion] = useState(0);




  const load = useCallback(async () => {
    try {
      const detail = await api.app(appId);
      // Only apps published from the Builder or the CLI have a deployment. Read it before showing
      // the page, so a published app never flashes as a built-in one.
      const [published, target] = await Promise.all([
        detail.name === "admin" ? Promise.resolve(null) : api.deployment({ appId }),
        api.codeTarget(appId).catch(() => ({ code: false, busy: null, edit: null })),
      ]);
      setCode({ code: target.code, editing: !!target.edit && ["working", "ready", "failed"].includes(target.edit.status) });
      setApp(detail);
      setDeployment(published);
      setCredentials(detail.canManage ? await api.credentials(appId) : []);
      setVersion((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [appId]);
  useEffect(() => void load(), [load]);
  useEffect(() => {
    if (!publishing(deployment)) return;
    const timer = setTimeout(() => void load(), 700);
    return () => clearTimeout(timer);
  }, [deployment, load]);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      await load();
      setBusy(false);
    }
  };

  if (!app) return error ? <p className="error">{error}</p> : <p className="sub">Loading…</p>;
  const disabled = app.state === "disabled";

  const issue = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const name = String(form.get("name") ?? "").trim();
    const scopes = String(form.get("scopes") ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    void run(async () => {
      const result = await api.issue({
        appId: app.appId,
        name,
        actorType: String(form.get("actorType")),
        role: String(form.get("role")),
        expiresInDays: Number(form.get("expires")),
        scopes,
      });
      setIssued({ name, token: result.token });
      setCopied(false);
      setFormOpen(false);
    });
  };



  const copy = async (token: string) => {
    try {
      await navigator.clipboard.writeText(token);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <>
      <a className="back" href="#/">
        <ChevronLeft />
        Apps
      </a>
      <div className="head">
        <div className="title">
          <div className="row">
            <h1>{app.title ?? app.name}</h1>
            <span className={`dot ${app.state}`}>{stateLabel[app.state]}</span>
          </div>
          <span className="ver">
            <span>{app.name}</span>
            <span>{app.version}</span>
          </span>
        </div>
        <div className="actions">
          {app.name !== "admin" && (
            <button
              className="btn pri"
              disabled={!app.open}
              title={app.open ? "Opens in a new tab" : closedReason(app)}
              onClick={() => window.open(`#/open/${app.appId}`, "_blank", "noopener")}
            >
              Go to app
              <OpenNew />
            </button>
          )}
          {app.canManage && deployment?.liveVersion != null && deployment.status !== "deleted" ? (
            <button
              id="edit-app"
              className="btn"
              disabled={busy || publishing(deployment)}
              onClick={() => void run(() => openEditor(deployment.id))}
            >
              {deployment.edit ? "Continue editing" : "Edit app"}
            </button>
          ) : app.canManage && code.code ? (
            <a id="edit-app" className="btn" href={`#/apps/${app.appId}/edit`}>
              {code.editing ? "Continue editing" : "Edit app"}
            </a>
          ) : (
            <button className="btn" disabled title={app.canManage
              ? "This app can't be edited from here: it runs outside this Admin and isn't a Builder app"
              : "You need the operator role on this app to edit it"}>
              Edit app
            </button>
          )}
          {app.canManage && (
            <button
              className="btn"
              disabled={busy}
              onClick={() =>
                void run(() =>
                  api.setState(app.appId, disabled, app.revision),
                )
              }
            >
              {disabled ? "Enable" : "Disable"}
            </button>
          )}
        </div>
      </div>
      {disabled && (
        <p className="note">Disabled apps stay listed, but every tool call is refused.</p>
      )}
      {error && <p className="error">{error}</p>}
      {!deployment && code.code && (
        <p className="sub builtin">
          <span className="cap">{app.title ?? app.name}</span> is a code app. <b>Edit app</b> describes a change; Claude makes
          it in its code and runs its checks, and you publish it as the next version below. Any earlier version can be rolled
          back.
        </p>
      )}
      {!deployment && !code.code && (
        <p className="sub builtin">
          <span className="cap">{app.title ?? app.name}</span> is built into the gateway. Its versions are tracked below; it is
          rolled back with the gateway itself.
        </p>
      )}

      {deployment && <DeploymentSection app={app} deployment={deployment} onChange={load} />}

      <Versions appId={app.appId} refresh={version} onChange={load} />

      {app.canManage && (
        <section className="sect">
          <div className="row">
            <h2>Who can call this app</h2>
            <span className="sp" />
            <button className="btn" onClick={() => setFormOpen((open) => !open)}>
              {formOpen ? "Cancel" : "New credential"}
            </button>
          </div>

          {formOpen && (
            <form className="issue" onSubmit={issue}>
              <label>
                Name
                <input
                  id="cred-name"
                  name="name"
                  required
                  pattern="[a-zA-Z0-9._@\-]{1,64}"
                  placeholder="release-notes-agent"
                />
              </label>
              <label>
                Type
                <select id="cred-type" name="actorType" defaultValue="agent">
                  <option value="agent">agent</option>
                  <option value="human">human</option>
                </select>
              </label>
              <label>
                Role
                <select id="cred-role" name="role" defaultValue="app-caller">
                  <option value="app-caller">app-caller (call tools)</option>
                  <option value="operator">operator (manage)</option>
                </select>
              </label>
              <label>
                Scopes
                <input id="cred-scopes" name="scopes" placeholder="Default: full access to this app" />
              </label>
              <label>
                Expires
                <select id="cred-expires" name="expires" defaultValue="30">
                  <option value="1">1 day</option>
                  <option value="30">30 days</option>
                  <option value="90">90 days</option>
                </select>
              </label>
              <button className="btn pri" disabled={busy}>
                Create credential
              </button>
            </form>
          )}

          {issued && (
            <div className="token" role="status">
              <p>
                <Key />
                <span>
                  New credential for <b>{issued.name}</b>. Copy it now, it won’t be shown again.
                </span>
              </p>
              <div className="tokrow">
                <code>{issued.token}</code>
                <button className="btn pri" onClick={() => void copy(issued.token)}>
                  {copied ? "Copied" : "Copy"}
                </button>
                <button className="btn ghost" onClick={() => setIssued(null)}>
                  Done
                </button>
              </div>
            </div>
          )}

          <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Type</th>
                <th>Role</th>
                <th>Scopes</th>
                <th>Expires</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {credentials.map((c) => (
                <tr key={c.id} className={c.revoked ? "rev" : ""}>
                  <td className="n">{c.name}</td>
                  <td data-label="Type">{c.actorType}</td>
                  <td data-label="Role">{c.role}</td>
                  <td className="m" data-label="Scopes" title={c.scopes.join(", ")}>
                    {c.scopes.slice(0, 3).join(", ")}
                    {c.scopes.length > 3 && ` +${c.scopes.length - 3} more`}
                  </td>
                  <td className="d" data-label="Expires">
                    {c.revoked ? <span className="pill">revoked</span> : new Date(c.expiresAt).toLocaleDateString()}
                  </td>
                  <td className="r">
                    {c.isYou && <span className="pill">you</span>}
                    {!c.revoked && !c.isYou && (
                      <button
                        className="btn ghost dng"
                        disabled={busy}
                        onClick={() => void run(() => api.revoke(c.id, c.revision))}
                      >
                        Revoke
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </section>
      )}

      <section className="sect">
        <h2>Tools</h2>
        <ul className="tools">
          {app.tools.map((tool) => (
            <li key={tool.name} title={tool.description ?? undefined}>
              {tool.title ?? tool.name}
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
