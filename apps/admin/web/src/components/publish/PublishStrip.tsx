import { useCallback, useEffect, useState } from "react";
import { api, publishing, type Decisions, type DeploymentSummary, type PublishPlan } from "../../api";
import { OpenNew } from "../../icons";
import { ChangePlan } from "./ChangePlan";
import { Steps } from "./Steps";

/**
 * The Builder's publish strip: pick a target, publish, watch the steps, then open the app. Each
 * status poll is also what moves publishing on (the gateway runs one step per request). For a
 * published app (an edit draft, or its first draft changed) Publish becomes "Publish vN+1": it
 * shows the change plan first, with a control for every decision.
 */
export function PublishStrip({
  draftId,
  appName,
  onDeployment,
  onOpenDraft,
}: {
  draftId: string;
  appName: string;
  onDeployment?: (deployment: DeploymentSummary | null) => void;
  onOpenDraft?: (draftId: string) => void;
}) {
  const [targets, setTargets] = useState<{ id: string; label: string }[]>([]);
  const [target, setTarget] = useState("local");
  const [deployment, setDeployment] = useState<DeploymentSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [plan, setPlan] = useState<PublishPlan | null>(null);
  const [answers, setAnswers] = useState<Decisions>({ choices: [], fields: [] });
  const [shipping, setShipping] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      const found = await api.deployment({ draftId });
      const shown = found?.status === "deleted" ? null : found;
      setDeployment(shown);
      onDeployment?.(shown);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
      // Keep watching: a failed poll says nothing about the publish itself.
      setRetry((n) => n + 1);
    }
  }, [draftId, onDeployment]);
  useEffect(() => {
    setDeployment(null);
    setError(null);
    setPlan(null);
    setShipping(null);
    void load();
  }, [load]);
  useEffect(() => {
    api.publishTargets().then(
      ({ targets: all }) => {
        // Cloud targets show up once their connection check passed in Settings.
        const list = all.filter((t) => t.ready);
        setTargets(list);
        if (list[0]) setTarget((current) => (list.some((t) => t.id === current) ? current : list[0]!.id));
      },
      () => setTargets([]),
    );
  }, []);
  // Poll while publishing is under way.
  useEffect(() => {
    if (!publishing(deployment)) return;
    const timer = setTimeout(() => void load(), 700);
    return () => clearTimeout(timer);
  }, [deployment, load, retry]);

  const versioned = !!deployment && deployment.liveVersion !== null;
  const nextVersion = deployment ? Math.max(0, ...deployment.releases.map((r) => r.version)) + 1 : 1;

  const publish = async (decisions?: Decisions) => {
    setBusy(true);
    setError(null);
    try {
      const started = await api.publish(draftId, deployment?.target ?? target, decisions);
      setDeployment(started);
      onDeployment?.(started);
      if (decisions) setShipping(started.version);
      setPlan(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const review = async () => {
    setBusy(true);
    setError(null);
    try {
      const found = await api.plan(draftId);
      if (!found) return void (await publish());
      // The plan may show the app moved on (another edit, a rollback): refresh what the strip says.
      void load();
      setPlan(found);
      // Removed fields default to hidden with their data kept.
      setAnswers({
        choices: [],
        fields: found.decisions.filter((d) => d.kind === "removeField").map((d) => ({ field: d.field, action: "hide" })),
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const restart = async () => {
    if (!deployment) return;
    setBusy(true);
    try {
      const { draftId: id } = await api.edit(deployment.id, true);
      onOpenDraft?.(id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const inFlight = publishing(deployment);
  const label = !deployment
    ? "Publish"
    : inFlight
      ? "Publishing…"
      : deployment.status === "failed" && !versioned
        ? "Try again"
        : `Publish v${nextVersion}`;
  const justShipped = shipping !== null && deployment?.status === "live" && deployment.liveVersion === shipping;
  return (
    <div className="pubstrip">
      <div className="pubrow">
        {!deployment && (
          <span className="sub">
            Run {appName} as a real app in this workspace. <a href="#/settings">Set up targets</a>
          </span>
        )}
        {deployment && (inFlight || !versioned || shipping !== null) && <Steps deployment={deployment} />}
        {deployment && versioned && !inFlight && shipping === null && (
          <span className="sub">
            v{deployment.liveVersion} is live
          </span>
        )}
        <span className="sp" />
        {deployment?.liveVersion != null && (
          <>
            <a className="btn ghost" href={`#/apps/${deployment.appId}`}>
              App page
            </a>
            <button
              className="btn"
              disabled={!deployment.running}
              onClick={() => window.open(`#/open/${deployment.appId}`, "_blank", "noopener")}
            >
              Go to app
              <OpenNew />
            </button>
          </>
        )}
        {!deployment && (
          <label className="target">
            <span className="visually-hidden">Publish to</span>
            <select
              id="publish-target"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              disabled={busy || targets.length === 0}
            >
              {targets.length === 0 && <option value="">No targets</option>}
              {targets.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
        )}
        <button
          id="publish"
          className="btn"
          disabled={busy || inFlight || !!plan || (!deployment && targets.length === 0)}
          onClick={() => void (versioned ? review() : publish())}
        >
          {(busy || inFlight) && <span className="spin" aria-hidden="true" />}
          {label}
        </button>
      </div>
      {justShipped && (
        <p className="shipped" role="status">
          v{shipping} is live.
        </p>
      )}
      {plan && (
        <ChangePlan
          plan={plan}
          answers={answers}
          onAnswers={setAnswers}
          busy={busy}
          onPublish={() => void publish(answers)}
          onCancel={() => setPlan(null)}
          onRestart={() => void restart()}
        />
      )}
      {deployment?.status === "failed" && deployment.error && (
        <p className="error">
          Publishing v{deployment.version} failed: {deployment.error}
          {deployment.liveVersion !== null && ` v${deployment.liveVersion} is still live.`}
        </p>
      )}
      {error && (
        <p className="error">
          {error}
          {/changed since you started editing/.test(error) && deployment && (
            <>
              {" "}
              <button className="btn ghost" onClick={() => void restart()}>
                Start a new edit from v{deployment.liveVersion}
              </button>
            </>
          )}
        </p>
      )}
    </div>
  );
}
