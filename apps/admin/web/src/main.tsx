import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Library } from "./pages/Library";
import { AppPage } from "./pages/AppPage";
import { CodeEditPage } from "./pages/CodeEdit";
import { Builder } from "./pages/Builder";
import { Chat } from "./pages/Chat";
import { OpenApp } from "./pages/OpenApp";
import { Settings } from "./pages/Settings";
import { api } from "./api";
import "./styles.css";

function useHash() {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const update = () => setHash(window.location.hash);
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  return hash.replace(/^#\/?/, "");
}

function useWorkspace() {
  const [workspace, setWorkspace] = useState<string | null>(null);
  useEffect(() => {
    api.whoami().then(
      (s) => setWorkspace(s.workspaceId),
      () => setWorkspace(null),
    );
  }, []);
  return workspace;
}

function App() {
  const route = useHash();
  const workspace = useWorkspace();
  const [section, id, sub] = route.split("/");
  // An opened app gets the whole window, without the admin header.
  if (section === "open" && id) return <OpenApp key={id} appId={id} />;
  const page =
    section === "apps" && id && sub === "edit" ? (
      <CodeEditPage key={id} appId={id} />
    ) : section === "apps" && id ? (
      <AppPage appId={id} />
    ) : section === "builder" ? (
      <Builder />
    ) : section === "chat" ? (
      <Chat />
    ) : section === "settings" ? (
      <Settings />
    ) : (
      <Library />
    );
  return (
    <>
      <header className="top">
        <a className="brand" href="#/" aria-label="Embody admin, all apps">
          <span className="mark" aria-hidden="true">
            e
          </span>
          <span className="word" aria-hidden="true">
            embody<span className="period">.</span>
          </span>
          <span className="appname" aria-hidden="true">
            Admin
          </span>
        </a>
        <nav>
          <a className={section === "chat" ? "on" : ""} href="#/chat">
            Chat
          </a>
          <a className={!["builder", "chat", "settings"].includes(section ?? "") ? "on" : ""} href="#/">
            Apps
          </a>
          <a className={section === "builder" ? "on" : ""} href="#/builder">
            Builder
          </a>
          <a className={section === "settings" ? "on" : ""} href="#/settings">
            Settings
          </a>
        </nav>
        <span className={workspace ? "ws" : "ws off"}>{workspace ?? "not connected"}</span>
      </header>
      <main className={section === "builder" || section === "chat" || sub === "edit" ? "full" : "page"}>{page}</main>
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
