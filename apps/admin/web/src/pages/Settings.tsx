import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, type CheckResult, type GcpTarget, type TargetView } from "../api";

// The same rules the server checks (gcpTargetSchema), so the browser points at the field.
const SECRET = "[A-Za-z0-9_\\-]{1,255}";
const ACCOUNT = "[a-z0-9\\-]+@[a-z0-9\\-]+\\.iam\\.gserviceaccount\\.com";
const FIELDS: { name: keyof GcpTarget; label: string; placeholder: string; pattern: string; optional?: boolean; hint?: string }[] = [
  { name: "project", label: "Project", placeholder: "my-project", pattern: "[a-z][a-z0-9\\-]{4,28}[a-z0-9]" },
  { name: "region", label: "Region", placeholder: "europe-north1", pattern: "[a-z]+-[a-z]+[0-9]{1,2}" },
  {
    name: "image",
    label: "Spec runtime image",
    placeholder: "us-central1-docker.pkg.dev/my-project/embody/spec-runtime@sha256:…",
    pattern: "[a-z0-9\\-]+-docker\\.pkg\\.dev/[a-z0-9\\-]+/[a-z0-9._\\-]+/[a-z0-9._\\/\\-]+@sha256:[a-f0-9]{64}",
    hint: "In Artifact Registry, by digest (…@sha256:…), from the image release script",
  },
  { name: "runtimeServiceAccount", label: "Runtime service account", placeholder: "embody-app-runtime@my-project.iam.gserviceaccount.com", pattern: ACCOUNT },
  { name: "databaseAdminSecret", label: "Database admin URL secret", placeholder: "embody-db-admin", pattern: SECRET, hint: "Secret Manager secret id" },
  { name: "databaseCaSecret", label: "Database CA secret", placeholder: "embody-db-ca", pattern: SECRET, optional: true, hint: "PEM, for Supabase and similar" },
  { name: "cloudSqlInstance", label: "Cloud SQL instance", placeholder: "my-project:europe-north1:embody", pattern: "[a-z0-9\\-]+:[a-z0-9\\-]+:[a-z0-9\\-]+", optional: true },
  { name: "impersonate", label: "Deploy as", placeholder: "embody-deployer@my-project.iam.gserviceaccount.com", pattern: ACCOUNT, optional: true },
];

/** Where published apps can run. Cloud targets hold ids only; credentials stay in the cloud. */
export function Settings() {
  const [targets, setTargets] = useState<TargetView[] | null>(null);
  const [kinds, setKinds] = useState<string[]>([]);
  const [editing, setEditing] = useState<GcpTarget | "new" | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, CheckResult>>({});
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const listed = await api.publishTargets();
      setTargets(listed.targets);
      setKinds(listed.kinds);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => void load(), [load]);

  const check = async (id: string) => {
    setBusy(id);
    setError(null);
    try {
      const result = await api.checkTarget(id);
      setResults((all) => ({ ...all, [id]: result }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
      await load();
    }
  };
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const config = Object.fromEntries(
      FIELDS.flatMap(({ name }) => {
        const value = String(form.get(name) ?? "").trim();
        return value ? [[name, value]] : [];
      }),
    ) as unknown as GcpTarget;
    setBusy("save");
    setError(null);
    try {
      const saved = await api.saveTarget(config);
      setEditing(null);
      await load();
      // A target is only usable after its check, so run it right away.
      await check(saved.id);
    } catch (e) {
      setError((e as Error).message);
      setBusy(null);
    }
  };
  const remove = async (id: string) => {
    setBusy(id);
    setError(null);
    try {
      await api.removeTarget(id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
      await load();
    }
  };

  const status = (t: TargetView) =>
    t.ready ? (
      <span className="dot ready">Ready</span>
    ) : t.check && !t.check.ok ? (
      <span className="pub failed">Check failed</span>
    ) : (
      <span className="pill">Not checked</span>
    );
  return (
    <>
      <div className="pagehead">
        <h1>Settings</h1>
      </div>
      <section className="sect first">
        <div className="row">
          <h2>Publish targets</h2>
          <span className="sp" />
          {kinds.includes("gcp") && (
            <button className="btn" disabled={editing !== null} onClick={() => setEditing("new")}>
              Add Google Cloud
            </button>
          )}
        </div>
        <p className="sub lede">
          Where the Builder publishes apps. Set a Google Cloud project up once with the <code>infra/gcp</code> module
          (Terraform or OpenTofu), then enter its outputs here. Only ids are stored; passwords stay in Secret Manager.
        </p>
        {error && <p className="error">{error}</p>}

        {editing && (
          <form className="issue target-form" onSubmit={(e) => void save(e)}>
            {FIELDS.map((f) => (
              <label key={f.name} className={f.name === "image" ? "wide" : ""}>
                <span>
                  {f.label}
                  {f.optional && <span className="opt"> optional</span>}
                </span>
                <input
                  id={`target-${f.name}`}
                  name={f.name}
                  required={!f.optional}
                  placeholder={f.placeholder}
                  pattern={f.pattern}
                  title={f.hint ?? f.placeholder}
                  defaultValue={editing === "new" ? "" : (editing[f.name] ?? "")}
                  readOnly={editing !== "new" && (f.name === "project" || f.name === "region")}
                  spellCheck={false}
                  autoComplete="off"
                />
                {f.hint && <small>{f.hint}</small>}
              </label>
            ))}
            <div className="acts">
              <button className="btn pri" disabled={busy !== null}>
                {busy === "save" ? "Saving…" : "Save and check"}
              </button>
              <button type="button" className="btn ghost" onClick={() => setEditing(null)}>
                Cancel
              </button>
            </div>
          </form>
        )}

        {!targets && !error && <p className="sub">Loading…</p>}
        {targets && (
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Target</th>
                  <th>Status</th>
                  <th>Last check</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {targets.map((t) => (
                  <tr key={t.id}>
                    <td className="n">
                      {t.label}
                      <span className="ver">
                        <span>{t.id}</span>
                      </span>
                    </td>
                    <td data-label="Status">{status(t)}</td>
                    <td className="d" data-label="Last check">
                      {t.builtIn ? "built in" : t.check ? new Date(t.check.at).toLocaleString() : "never"}
                    </td>
                    <td className="r">
                      {!t.builtIn && (
                        <span className="rowacts">
                          <button className="btn" disabled={busy !== null} onClick={() => void check(t.id)}>
                            {busy === t.id && <span className="spin" aria-hidden="true" />}
                            {busy === t.id ? "Checking…" : "Check"}
                          </button>
                          <button
                            className="btn ghost"
                            disabled={busy !== null || editing !== null}
                            onClick={() => t.config && setEditing(t.config)}
                          >
                            Edit
                          </button>
                          <button className="btn ghost dng" disabled={busy !== null} onClick={() => void remove(t.id)}>
                            Remove
                          </button>
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {targets
          ?.filter((t) => !t.builtIn && (results[t.id] ?? t.check))
          .map((t) => {
            const result = results[t.id] ?? t.check!;
            return (
              <div key={t.id} className="checks">
                <h3>
                  Connection check: {t.label}
                </h3>
                <ol>
                  {result.steps.map((step) => (
                    <li key={step.name} className={step.ok ? "ok" : "bad"}>
                      <b>{step.name}</b>
                      <span>{step.detail ?? (step.ok ? "OK" : "Failed")}</span>
                    </li>
                  ))}
                </ol>
              </div>
            );
          })}
      </section>
    </>
  );
}
