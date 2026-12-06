import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

/**
 * The workspace as the person sees it: every app's actions through the gateway, with their own
 * credential (the dev proxy adds it). Used by the chat page to run tool calls and host app views.
 */
export async function execute(
  app: string,
  target: string,
  input: object,
  options: { signal?: AbortSignal; view?: { id: string; generation: string } } = {},
): Promise<{ ok: boolean; body: unknown }> {
  const response = await fetch(`/api/execute/${encodeURIComponent(app)}/${encodeURIComponent(target)}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(options.view
        ? { "x-embody-genui-generation": options.view.generation, "x-embody-genui-view": options.view.id }
        : {}),
    },
    body: JSON.stringify(input),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  return { ok: response.ok, body: await response.json().catch(() => null) };
}

export function asToolResult({ ok, body }: { ok: boolean; body: unknown }): CallToolResult {
  if (ok)
    return {
      content: [{ type: "text", text: JSON.stringify(body) }],
      ...(body !== null && typeof body === "object" && !Array.isArray(body)
        ? { structuredContent: body as Record<string, unknown> }
        : {}),
    };
  const error = (body as { error?: { code?: string; message?: string } } | null)?.error;
  return {
    isError: true,
    content: [{ type: "text", text: error?.message ?? "The action failed" }],
    _meta: { "embody/errorCode": error?.code ?? "UNCERTAIN_OUTCOME" },
  };
}

let mcp: Promise<Client> | undefined;
/** One MCP session for reading app views (their HTML resources). */
function connection() {
  mcp ??= (async () => {
    const client = new Client(
      { name: "Embody admin chat", version: "0.1.0" },
      { capabilities: { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } } },
    );
    await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", window.location.origin)));
    return client;
  })().catch((error: unknown) => {
    mcp = undefined;
    throw error;
  });
  return mcp;
}

export async function viewHtml(uri: string): Promise<string> {
  const session = connection();
  const result = await (await session)
    .readResource({ uri })
    // The gateway pins a session to the apps as they were when it opened, so an app that was
    // re-enabled or redeployed since needs a new one.
    .catch(async () => {
      if (mcp === session) mcp = undefined;
      return (await connection()).readResource({ uri });
    });
  const content = result.contents[0];
  if (!content || content.uri !== uri || !("text" in content) || content.mimeType !== "text/html;profile=mcp-app")
    throw new Error("This view could not be loaded");
  return content.text;
}
