import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { mountGenUiWeb } from "@embody/genui/web";
import { resolveGenUiPayload } from "@embody/genui/payload";
import { previewBindings, previewDocument } from "../../../src/builder/presentation.js";
import { readTool } from "../../../src/builder/spec.js";
import { api, type DeploymentSummary, type DraftRecord, type PreviewProps } from "../api";
import { PublishStrip } from "../components/publish/PublishStrip";
import { PublishedApps } from "../components/PublishedApps";
import { DRAFT_KEY } from "../edit";

// Only the id of the draft you're working on is kept in the browser; everything else is in the app.
const KEY = DRAFT_KEY;
const STARTERS = [
  "Upcoming bookings: invitee, event type, date, start time and status, with Confirm, Cancel and Mark completed.",
  "An app for time-off requests: employee, start and end date, and a status. Show a card with Approve and Reject buttons.",
  "A list of support tickets with title, customer, priority and status, with a Close button.",
];
type Turn = DraftRecord["data"]["history"][number];

export function Builder() {
  const [draftId, setDraftId] = useState<string | null>(() => localStorage.getItem(KEY));
  const [record, setRecord] = useState<DraftRecord | null>(null);
  const [preview, setPreview] = useState<PreviewProps | null>(null);
  const [pendingTurn, setPendingTurn] = useState<Turn | null>(null);
  const [input, setInput] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"chat" | "code">("chat");
  const [code, setCode] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [deployment, setDeployment] = useState<DeploymentSummary | null>(null);
  const openDraft = useCallback((id: string) => {
    localStorage.setItem(KEY, id);
    setDraftId(id);
    setError(null);
  }, []);

  const load = useCallback(async (id: string | null) => {
    setCode(null);
    if (!id) {
      setRecord(null);
      setPreview(null);
      return;
    }
    try {
      const [draft, shown] = await Promise.all([api.draft(id), api.preview(id)]);
      setRecord(draft);
      setPreview(shown);
    } catch (e) {
      // A draft that no longer exists (for example a fresh local stack) starts over.
      localStorage.removeItem(KEY);
      setDraftId(null);
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => void load(draftId), [draftId, load]);

  const send = async (text: string) => {
    if (!text.trim() || pending) return;
    setInput("");
    setPending(true);
    setError(null);
    setPendingTurn({ role: "user", text: text.trim() });
    try {
      const answer = await api.reply(text.trim(), draftId);
      if (answer.draftId && answer.draftId !== draftId) {
        localStorage.setItem(KEY, answer.draftId);
        setDraftId(answer.draftId);
      } else await load(answer.draftId);
      if (!answer.draftId) setError(answer.reply);
    } catch (e) {
      setInput(text);
      setError((e as Error).message);
    } finally {
      setPendingTurn(null);
      setPending(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void send(input);
  };
  const reset = () => {
    localStorage.removeItem(KEY);
    setDraftId(null);
    setError(null);
  };
  const showCode = async () => {
    setTab("code");
    if (draftId && code === null) setCode((await api.exportConfig(draftId)).source);
  };
  const copyConfig = async () => {
    if (!draftId) return;
    const source = code ?? (await api.exportConfig(draftId)).source;
    setCode(source);
    try {
      await navigator.clipboard.writeText(source);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setTab("code");
    }
  };

  const spec = record?.data.spec;
  // An edit of a published app names the version it started from.
  const editing = record?.data.appDeploymentId
    ? (deployment?.releases.find((r) => r.releaseId === record.data.baseReleaseId)?.version ?? null)
    : undefined;
  const history = [...(record?.data.history ?? []), ...(pendingTurn ? [pendingTurn] : [])];
  return (
    <div className="bld">
      <section className="left">
        <div className="bar">
          {editing === undefined ? (
            <b>{spec?.appName ?? "New app"}</b>
          ) : (
            <span className="editing">
              <b>Editing {spec?.appName}</b>
              {editing !== null && <span className="ver num">v{editing}</span>}
            </span>
          )}
          <span className="sp" />
          {draftId && (
            <button className="btn ghost" onClick={reset}>
              Start over
            </button>
          )}
        </div>
        <div className="chat">
          {history.length === 0 && (
            <div className="starters">
              <h2>Describe the app and the UI you want.</h2>
              <p className="sub">Try one of these:</p>
              {STARTERS.map((s) => (
                <button key={s} className="starter" onClick={() => void send(s)}>
                  {s}
                </button>
              ))}
              <PublishedApps title="Or change an app you published" onOpenDraft={openDraft} />
            </div>
          )}
          {history.map((turn, i) => (
            <div key={i} className={`msg ${turn.role === "user" ? "u" : "b"}`}>
              {turn.text}
            </div>
          ))}
          {pending && (
            <div className="msg b sub">
              <span className="spin" aria-hidden="true" />
              Designing…
            </div>
          )}
          {error && <p className="error">{error}</p>}
        </div>
        {spec && preview && (
          <dl className="summary">
            <div>
              <dt>Entity</dt>
              <dd>{spec.entity.name}</dd>
            </div>
            <div>
              <dt>Fields</dt>
              <dd className="m">{spec.entity.fields.map((f) => f.name).join(", ")}</dd>
            </div>
            <div>
              <dt>View</dt>
              <dd>{spec.view.kind}</dd>
            </div>
            <div>
              <dt>Buttons</dt>
              <dd className="num">{spec.buttons.length}</dd>
            </div>
            <div>
              <dt>Sample rows</dt>
              <dd className="num">{preview.rows.length}</dd>
            </div>
          </dl>
        )}
        <form className="composer" onSubmit={submit}>
          <input
            id="builder-input"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={spec ? "Describe what to change…" : "Describe your app…"}
            disabled={pending}
          />
          <button className="btn pri" disabled={pending || !input.trim()}>
            Send
          </button>
        </form>
      </section>

      <section className="right">
        <div className="bar">
          <span className="seg">
            <button className={tab === "chat" ? "on" : ""} onClick={() => setTab("chat")}>
              Chat
            </button>
            <button className={tab === "code" ? "on" : ""} onClick={() => void showCode()}>
              Code
            </button>
          </span>
          <span className="sp" />
          <span className="sub">sample data</span>
          {draftId && (
            <button className="btn" onClick={() => void copyConfig()}>
              {copied ? "Copied" : "Copy config"}
            </button>
          )}
        </div>
        {draftId && spec && (
          <PublishStrip draftId={draftId} appName={spec.appName} onDeployment={setDeployment} onOpenDraft={openDraft} />
        )}
        {!preview && (
          <p className="empty sub">Your app’s view will appear here, the way it looks inside Claude.</p>
        )}
        {preview && tab === "chat" && <Preview props={preview} onChange={setPreview} />}
        {preview && tab === "code" && <pre className="code">{code ?? "Loading…"}</pre>}
      </section>
    </div>
  );
}

/** The draft's view, rendered by the standard GenUI renderer; buttons run `preview.press`. */
function Preview({ props, onChange }: { props: PreviewProps; onChange: (next: PreviewProps) => void }) {
  const mount = useRef<HTMLDivElement>(null);
  const latest = useRef(onChange);
  latest.current = onChange;

  useEffect(() => {
    if (!mount.current) return;
    const document = previewDocument(props);
    const bindings = previewBindings(document);
    const view = mountGenUiWeb(mount.current, document, {
      callableTargets: ["preview.press"],
      resolveAction: (id, values) => resolveGenUiPayload(bindings[id], values),
      onEvent: async (event) => {
        if (event.intent !== "invoke") return { status: "rejected" };
        try {
          const next = await api.press(event.payload);
          queueMicrotask(() => latest.current(next));
          return { status: "confirmed" };
        } catch {
          return { status: "rejected" };
        }
      },
    });
    return () => view.dispose();
  }, [props]);

  return (
    <div className="chat preview">
      <div className="msg u">{props.spec.previewPrompt}</div>
      <div className="call">{readTool(props.spec)}</div>
      <div className="msg b">Here’s what I found.</div>
      <div className="view" ref={mount} />
    </div>
  );
}
