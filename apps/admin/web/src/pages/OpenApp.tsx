import { useEffect, useState } from "react";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { api, closedReason, type AppDetail } from "../api";
import { asToolResult, execute } from "../workspace";
import { AppView } from "../components/AppView";
import { ChevronLeft } from "../icons";

type Opened = { view: NonNullable<AppDetail["open"]>["view"]; result: CallToolResult };

/** One app's UI on the whole page: its entry view, run through the gateway as the person. */
export function OpenApp({ appId }: { appId: string }) {
  const [app, setApp] = useState<AppDetail | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stale = false;
    const load = async () => {
      const detail = await api.app(appId);
      if (stale) return;
      setApp(detail);
      document.title = `${detail.title ?? detail.name} · Embody`;
      if (!detail.open) throw new Error(closedReason(detail));
      const result = asToolResult(await execute(detail.name, detail.open.target, {}));
      if (stale) return;
      if (result.isError) throw new Error(result.content.map((c) => ("text" in c ? c.text : "")).join(" "));
      setOpened({ view: detail.open.view, result });
    };
    load().catch((e: Error) => !stale && setError(e.message));
    return () => {
      stale = true;
    };
  }, [appId]);

  return (
    <div className="opened">
      <div className="bar">
        <a className="back" href="#/">
          <ChevronLeft />
          Admin
        </a>
        <span className="divider" aria-hidden="true" />
        <b>{app ? (app.title ?? app.name) : appId}</b>
      </div>
      {error ? (
        <p className="error">{error}</p>
      ) : app && opened ? (
        <AppView app={app.name} view={opened.view} result={opened.result} fill />
      ) : (
        <p className="sub">Loading…</p>
      )}
    </div>
  );
}
