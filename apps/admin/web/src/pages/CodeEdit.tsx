import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, type AppDetail, type CodeEdit } from "../api";
import { ChevronLeft, Warning } from "../icons";

const STARTERS: Record<string, string[]> = {
  kanban: ["Add a due date to cards and show it on the board", "Let people archive a list"],
  crm: ["Add a phone number to contacts", "Show the deal value on each pipeline card"],
  admin: ["Show each app's credential count on the Library rows"],
};
const changeLabel = { added: "Added", modified: "Changed", deleted: "Removed" } as const;

/**
 * Editing a code app (Kanban, CRM, Admin) from Admin: describe a change, the coding agent makes it
 * in the app's source and runs its typecheck and tests, you read what changed, then Publish makes
 * it the next version (the local gateway restarts with it). Nothing is live before Publish.
 */
export function CodeEditPage({ appId }: { appId: string }) {
  const [app, setApp] = useState<AppDetail | null>(null);
  const [edit, setEdit] = useState<CodeEdit | null>(null);
  const [code, setCode] = useState<boolean | null>(null);
  const [busyApp, setBusyApp] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [acting, setActing] = useState<string | null>(null);
  const [showDiff, setShowDiff] = useState(false);

  const load = useCallback(async () => {
    try {
      const [detail, target] = await Promise.all([api.app(appId), api.codeTarget(appId)]);
      setApp(detail);
      setCode(target.code);
      setBusyApp(target.busy);
      setEdit(target.edit);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [appId]);
  useEffect(() => void load(), [load]);
  // The agent works for minutes: look again every few seconds while it does.
  useEffect(() => {
    if (edit?.status !== "working") return;
    const timer = setTimeout(() => void api.codeGet(edit.id).then(setEdit, (e: Error) => setError(e.message)), 3000);
    return () => clearTimeout(timer);
  }, [edit]);

  const act = async (name: string, fn: () => Promise<unknown>) => {
    setActing(name);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setActing(null);
    }
  };
  const send = (text: string) =>
    act("send", async () => {
      const next = edit && ["ready", "failed"].includes(edit.status) ? await api.codeReply(edit.id, text) : await api.codeStart(appId, text);
      setEdit(next);
      setInput("");
    });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (input.trim()) void send(input.trim());
  };
  const publish = () =>
    act("publish", async () => {
      await api.codePublish(edit!.id);
      await api.waitForGateway();
      window.location.hash = `#/apps/${appId}`;
    });
  const discard = () =>
    act("discard", async () => {
      await api.codeDiscard(edit!.id);
      setEdit(null);
    });

  if (!app || code === null) return error ? <p className="error page">{error}</p> : <p className="sub page">Loading…</p>;
  if (!code)
    return (
      <div className="page">
        <a className="back" href={`#/apps/${appId}`}>
          <ChevronLeft />
          {app.title ?? app.name}
        </a>
        <p className="error">This app can't be edited here: only code apps on the local stack, next to their source, can be.</p>
      </div>
    );
  const working = edit?.status === "working";
  const open = edit && ["working", "ready", "failed"].includes(edit.status) ? edit : null;
  return (
    <div className="bld code-edit">
      <section className="left">
        <div className="bar">
          <a className="back inline" href={`#/apps/${appId}`} aria-label="Back to the app">
            <ChevronLeft />
          </a>
          <span className="editing">
            <b>Editing {app.title ?? app.name}</b>
            <span className="ver">code</span>
          </span>
        </div>
        <div className="chat">
          {!open && (
            <div className="starters">
              <h2>What should change in {app.title ?? app.name}?</h2>
              <p className="sub">
                Claude changes the app's code and runs its checks. You see what changed before anything goes live.
              </p>
              {(STARTERS[app.name] ?? []).map((s) => (
                <button key={s} className="starter" disabled={!!busyApp} onClick={() => void send(s)}>
                  {s}
                </button>
              ))}
              {busyApp && <p className="note">{busyApp} is being edited right now; try again when it's done.</p>}
            </div>
          )}
          {open?.messages.map((m, i) => (
            <div key={i} className={`msg ${m.role === "user" ? "u" : "b"}`}>
              {m.text}
            </div>
          ))}
          {working && (
            <div className="msg b sub">
              <span className="spin" aria-hidden="true" />
              Changing the code and running its checks… this takes a few minutes.
            </div>
          )}
          {error && <p className="error">{error}</p>}
        </div>
        <form className="composer" onSubmit={submit}>
          <input
            id="code-edit-input"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={open ? "Ask for another change…" : "Describe the change…"}
            disabled={working || !!acting}
          />
          <button className="btn pri" disabled={working || !!acting || !input.trim()}>
            Send
          </button>
        </form>
      </section>

      <section className="right">
        <div className="bar">
          <b>What changed</b>
          <span className="sp" />
          {open && open.status !== "working" && (
            <button className="btn ghost" disabled={!!acting} onClick={() => void discard()}>
              Discard
            </button>
          )}
          {open && (
            <button id="code-publish" className="btn pri" disabled={!open.canPublish || !!acting} onClick={() => void publish()}
              title={open.canPublish ? "Build it and make it the next version" : "Needs changes and passing checks"}>
              {acting === "publish" && <span className="spin" aria-hidden="true" />}
              {acting === "publish" ? "Publishing and restarting…" : "Publish new version"}
            </button>
          )}
        </div>
        <div className="code-review">
          {!open && <p className="sub">Changes appear here once Claude has made them.</p>}
          {open && working && <p className="sub">Working…</p>}
          {open && !working && (
            <>
              {open.changes.length === 0 ? (
                <p className="sub">No files changed.</p>
              ) : (
                <ul className="files">
                  {open.changes.map((c) => (
                    <li key={c.path}>
                      <span className={`pill ${c.change}`}>{changeLabel[c.change]}</span>
                      <code>{c.path}</code>
                    </li>
                  ))}
                </ul>
              )}
              {open.checks.length > 0 && (
                <ul className="checks">
                  {open.checks.map((c) => (
                    <li key={c.name}>
                      <span className={`dot ${c.ok ? "ready" : "unavailable"}`}>{c.ok ? "Passed" : "Failed"}</span>
                      <b>{c.name}</b>
                      {!c.ok && <pre>{c.output}</pre>}
                    </li>
                  ))}
                </ul>
              )}
              {open.changes.length > 0 && !open.canPublish && (
                <p className="note">
                  <Warning /> Publishing needs the typecheck and tests to pass. Ask Claude to fix what failed.
                </p>
              )}
              {open.diff && (
                <>
                  <button className="btn ghost" onClick={() => setShowDiff((v) => !v)}>
                    {showDiff ? "Hide the code" : "Show the code changes"}
                  </button>
                  {showDiff && <pre className="diff">{open.diff}</pre>}
                </>
              )}
            </>
          )}
        </div>
      </section>
    </div>
  );
}
