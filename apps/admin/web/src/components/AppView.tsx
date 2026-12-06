import { useEffect, useRef, useState } from "react";
import { createGenUiAppBridge } from "@embody/genui/apps";
import { PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { ChatToolCall } from "../../../src/workspace/chat.js";
import { asToolResult, execute, viewHtml } from "../workspace";

type View = NonNullable<ChatToolCall["view"]>;

/**
 * Hosts one app view (for example the Kanban board) the way Claude does: an isolated iframe on its
 * own origin, the tool result handed over through the MCP Apps bridge, and only the actions the
 * view declared callable, run through the gateway with the person's credential.
 */
export function AppView({
  app,
  view,
  result,
  fill = false,
}: {
  app: string;
  view: View;
  result: CallToolResult;
  /** Take the parent's remaining height instead of following the view's own size. */
  fill?: boolean;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(360);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const iframe = frame.current;
    if (!iframe) return;
    const frameOrigin = new URL(__VIEW_FRAME__).origin;
    let host: ReturnType<typeof createGenUiAppBridge> | undefined;
    let disposed = false;
    const html = viewHtml(view.resourceUri);
    const onReady = (event: MessageEvent) => {
      if (event.source !== iframe.contentWindow || event.origin !== frameOrigin) return;
      if ((event.data as { type?: string } | null)?.type !== "embody-view-frame-ready") return;
      window.removeEventListener("message", onReady);
      host = createGenUiAppBridge({
        appId: app,
        generation: view.generation,
        currentGeneration: () => view.generation,
        callableTargets: view.callable.map((c) => c.target),
        tools: view.callable.map((c) => ({
          target: c.target,
          appId: app,
          tool: {
            name: c.name,
            inputSchema: { type: "object", ...c.inputSchema },
            _meta: { ui: { resourceUri: view.resourceUri, visibility: ["model", "app"] } },
          },
        })),
        callTool: async (name, input, signal) => {
          const callable = view.callable.find((c) => c.name === name);
          if (!callable) return asToolResult({ ok: false, body: { error: { code: "FORBIDDEN", message: "Not callable from this view" } } });
          return asToolResult(await execute(app, callable.target, input, { signal, view }));
        },
        publishOutcome: async () => {},
      });
      host.bridge.onsizechange = ({ height: next }) => {
        if (typeof next === "number" && next > 0) setHeight(Math.min(Math.ceil(next), 1400));
      };
      host.bridge.oninitialized = () => {
        host!.bridge.setHostContext({ theme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light", displayMode: "inline" });
        void host!.bridge.sendToolResult(result);
      };
      const target = iframe.contentWindow!;
      void host.bridge.connect(new PostMessageTransport(target, target)).then(() =>
        html.then(
          (text) => !disposed && target.postMessage({ type: "embody-view-html", html: text }, frameOrigin),
          (e: Error) => setError(e.message),
        ),
      );
    };
    window.addEventListener("message", onReady);
    iframe.src = __VIEW_FRAME__;
    return () => {
      disposed = true;
      window.removeEventListener("message", onReady);
      host?.dispose();
    };
  }, [app, view, result]);

  if (error) return <p className="error">{error}</p>;
  return (
    <iframe
      ref={frame}
      className={fill ? "appview fill" : "appview"}
      title={`${app} view`}
      sandbox="allow-scripts allow-same-origin"
      style={fill ? undefined : { height }}
    />
  );
}
