import { createServer } from "node:http";
import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const PAGE_PORT = 5181;
const FRAME_PORT = 5182;

/**
 * App views (Kanban board, CRM pipeline) run in an iframe on their own origin, so their code can't
 * reach this page. This tiny server only hands out an empty page that loads the view's HTML once,
 * from the page that embeds it.
 */
function viewFrameServer(): Plugin {
  const page = `<!doctype html><meta charset="utf-8"><script>
addEventListener("message", function load(event) {
  if (event.source !== parent || event.origin !== "http://127.0.0.1:${PAGE_PORT}" || !event.data || event.data.type !== "embody-view-html") return;
  removeEventListener("message", load);
  document.open(); document.write(event.data.html); document.close();
});
parent.postMessage({ type: "embody-view-frame-ready" }, "http://127.0.0.1:${PAGE_PORT}");
</script>`;
  return {
    name: "embody-view-frame",
    configureServer(server) {
      const frames = createServer((request, response) => {
        if (request.method !== "GET" || request.url !== "/view") return void response.writeHead(404).end();
        response.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          // Only the admin page may embed it.
          "content-security-policy": `frame-ancestors http://127.0.0.1:${PAGE_PORT}`,
        });
        response.end(page);
      }).listen(FRAME_PORT, "127.0.0.1");
      server.httpServer?.once("close", () => frames.close());
    },
  };
}

// Local only. The dev server adds your gateway token to proxied requests, so it never reaches the
// browser. Requests are Embody action calls (/api/execute/<app>/<action>) and MCP (view resources).
export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, import.meta.dirname, ""), ...process.env };
  const gateway = env.ADMIN_GATEWAY_URL ?? "http://127.0.0.1:4420";
  const workspace = env.ADMIN_WORKSPACE ?? "ws_local0001";
  const proxy = {
    target: gateway,
    // Cloud Run routes by Host, so send the gateway's own host.
    changeOrigin: true,
    rewrite: (path: string) => `/w/${workspace}${path}`,
    configure: (server: { on(event: "proxyReq", handler: (req: { removeHeader(n: string): void; setHeader(n: string, v: string): void }) => void): void }) =>
      server.on("proxyReq", (req) => {
        req.removeHeader("cookie");
        req.setHeader("authorization", `Bearer ${env.ADMIN_TOKEN ?? ""}`);
      }),
  };
  return {
    root: import.meta.dirname,
    plugins: [react(), viewFrameServer()],
    define: { __VIEW_FRAME__: JSON.stringify(`http://127.0.0.1:${FRAME_PORT}/view`) },
    server: {
      host: "127.0.0.1",
      port: PAGE_PORT,
      strictPort: true,
      proxy: { "/api/execute/": proxy, "/mcp": proxy },
    },
  };
});
