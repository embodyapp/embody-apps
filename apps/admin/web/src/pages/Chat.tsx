import { Fragment, useEffect, useRef, useState, type FormEvent } from "react";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { ChatToolCall } from "../../../src/workspace/chat.js";
import { api, type ChatReply, type StoredConversation } from "../api";
import { asToolResult, execute } from "../workspace";
import { AppView } from "../components/AppView";
import { Warning } from "../icons";

const KEY = "embody-admin-chat";
const STARTERS = [
  "What's on my Kanban board?",
  "Which CRM deals need a follow-up this week?",
  "Which apps are running in this workspace?",
];

type Item =
  | { kind: "user"; text: string }
  | { kind: "assistant"; text: string }
  | {
      kind: "tool";
      call: ChatToolCall;
      status: "waiting" | "running" | "done" | "failed" | "skipped";
      result?: CallToolResult;
    };

/** Rebuild what was said from a saved conversation; app views are shown live only. */
function fromStored(conversation: StoredConversation): Item[] {
  const items: Item[] = [];
  for (const message of conversation.data.messages)
    for (const block of message.content) {
      if (block["type"] === "text" && String(block["text"]).trim())
        items.push({ kind: message.role, text: String(block["text"]) });
      if (block["type"] === "tool_use") {
        const name = String(block["name"]);
        const [app = "", action = name] = name.split("__");
        items.push({
          kind: "tool",
          status: "done",
          call: { id: String(block["id"]), name, app, target: action, input: {}, effect: "read" },
        });
      }
    }
  return items;
}

export function Chat() {
  const [conversationId, setConversationId] = useState<string | null>(() => localStorage.getItem(KEY));
  const [items, setItems] = useState<Item[]>([]);
  const [input, setInput] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [approval, setApproval] = useState<{ call: ChatToolCall; decide: (run: boolean) => void } | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!conversationId) return;
    api.conversation(conversationId).then(
      (stored) => setItems(fromStored(stored)),
      () => {
        localStorage.removeItem(KEY);
        setConversationId(null);
      },
    );
    // Only on first load; later turns update the list directly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    // Newer browsers return a promise here; an effect must return nothing.
    void bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [items, approval]);

  const add = (item: Item) => setItems((current) => [...current, item]);
  const update = (id: string, patch: Partial<Extract<Item, { kind: "tool" }>>) =>
    setItems((current) => current.map((i) => (i.kind === "tool" && i.call.id === id ? { ...i, ...patch } : i)));
  const ask = (call: ChatToolCall) => new Promise<boolean>((decide) => setApproval({ call, decide }));

  /** Runs each tool call the reply asked for, as the person, then hands the results back. */
  async function runTools(reply: ChatReply) {
    const results = [];
    for (const call of reply.toolCalls) {
      add({ kind: "tool", call, status: "waiting" });
      if (!call.app) {
        update(call.id, { status: "failed" });
        results.push({ toolUseId: call.id, content: "There is no such tool.", isError: true });
        continue;
      }
      if (call.effect === "destructive" && !(await ask(call))) {
        setApproval(null);
        update(call.id, { status: "skipped" });
        results.push({ toolUseId: call.id, content: "The person chose not to run this.", isError: true });
        continue;
      }
      setApproval(null);
      update(call.id, { status: "running" });
      const outcome = await execute(call.app, call.target, call.input);
      const result = asToolResult(outcome);
      update(call.id, { status: outcome.ok ? "done" : "failed", result });
      const text = result.content.map((c) => ("text" in c ? c.text : "")).join("\n");
      results.push({
        toolUseId: call.id,
        content: outcome.ok && call.view ? `${text}\n\n(The person can see this in the ${call.app} view.)` : text,
        isError: !outcome.ok,
      });
    }
    return results;
  }

  const send = async (text: string) => {
    if (!text.trim() || pending) return;
    setInput("");
    setPending(true);
    setError(null);
    add({ kind: "user", text: text.trim() });
    try {
      let reply = await api.chat({ ...(conversationId ? { conversationId } : {}), message: text.trim() });
      localStorage.setItem(KEY, reply.conversationId);
      setConversationId(reply.conversationId);
      for (let round = 0; round < 12; round++) {
        if (reply.text.trim()) add({ kind: "assistant", text: reply.text });
        if (reply.done) break;
        const toolResults = await runTools(reply);
        reply = await api.chat({ conversationId: reply.conversationId, toolResults });
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setApproval(null);
      setPending(false);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void send(input);
  };
  const reset = () => {
    localStorage.removeItem(KEY);
    setConversationId(null);
    setItems([]);
    setError(null);
  };

  // Each view (say, the Kanban board) is shown once, for its latest result; older steps stay as chips.
  const latestView = new Map<string, number>();
  items.forEach((item, i) => {
    if (item.kind === "tool" && item.status === "done" && item.call.view) latestView.set(item.call.view.resourceUri, i);
  });

  return (
    <div className="talk">
      <div className="bar">
        <b>Chat</b>
        <span className="sub">every app in this workspace is connected</span>
        <span className="sp" />
        {items.length > 0 && !pending && (
          <button className="btn ghost" onClick={reset}>
            New chat
          </button>
        )}
      </div>
      <div className="thread">
        {items.length === 0 && (
          <div className="starters">
            <h2>Ask anything across your apps.</h2>
            <p className="sub">Try one of these:</p>
            {STARTERS.map((s) => (
              <button key={s} className="starter" onClick={() => void send(s)}>
                {s}
              </button>
            ))}
          </div>
        )}
        {items.map((item, i) =>
          item.kind === "tool" ? (
            <div key={i} className="toolrun">
              <div className={`call ${item.status}`}>
                <span className="tapp">{item.call.app || "?"}</span>
                <span className="tgt">{item.call.target}</span>
                <span className="state">
                  {item.status === "running" && <span className="spin" aria-hidden="true" />}
                  {
                    { waiting: "waiting", running: "running…", done: "done", failed: "failed", skipped: "skipped" }[
                      item.status
                    ]
                  }
                </span>
              </div>
              {item.status === "done" && item.call.view && item.result && latestView.get(item.call.view.resourceUri) === i && (
                <AppView app={item.call.app} view={item.call.view} result={item.result} />
              )}
            </div>
          ) : (
            <div key={i} className={`msg ${item.kind === "user" ? "u" : "b"}`}>
              {item.kind === "assistant" ? <Markdown text={item.text} /> : item.text}
            </div>
          ),
        )}
        {approval && (
          <div className="approve">
            <span>
              <Warning />
              Run <b>{approval.call.target}</b> on <b>{approval.call.app}</b>? This can’t be undone from here.
            </span>
            <code>{JSON.stringify(approval.call.input)}</code>
            <div className="acts">
              <button className="btn dng" onClick={() => approval.decide(true)}>
                Run it
              </button>
              <button className="btn ghost" onClick={() => approval.decide(false)}>
                Skip
              </button>
            </div>
          </div>
        )}
        {pending && !approval && (
          <div className="msg b sub">
            <span className="spin" aria-hidden="true" />
            Working…
          </div>
        )}
        {error && <p className="error">{error}</p>}
        <div ref={bottom} />
      </div>
      <form className="composer" onSubmit={submit}>
        <input
          id="chat-input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask about your apps, or tell them what to do…"
          disabled={pending}
        />
        <button className="btn pri" disabled={pending || !input.trim()}>
          Send
        </button>
      </form>
    </div>
  );
}

/** Just enough Markdown for chat replies (paragraphs, lists, **bold**, `code`), built as React elements, never HTML. */
function Markdown({ text }: { text: string }) {
  const inline = (line: string) =>
    line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) =>
      part.startsWith("**") && part.endsWith("**") && part.length > 4 ? (
        <b key={i}>{part.slice(2, -2)}</b>
      ) : part.startsWith("`") && part.endsWith("`") && part.length > 2 ? (
        <code key={i}>{part.slice(1, -1)}</code>
      ) : (
        part
      ),
    );
  return (
    <div className="md">
      {text.split(/\n{2,}/).map((block, i) => {
        const lines = block.split("\n");
        if (lines.every((l) => /^\s*([-*]|\d+\.)\s+/.test(l)))
          return (
            <ul key={i}>
              {lines.map((l, j) => (
                <li key={j}>{inline(l.replace(/^\s*([-*]|\d+\.)\s+/, ""))}</li>
              ))}
            </ul>
          );
        // One fragment per line, so inline elements on different lines never share a key.
        return (
          <p key={i}>
            {lines.map((l, j) => (
              <Fragment key={j}>
                {j > 0 && <br />}
                {inline(l)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}
