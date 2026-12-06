import { PUBLISH_STEPS, type DeploymentSummary } from "../../api";

/** Where a deployment is: each step done, running, failed or waiting. */
export function Steps({ deployment }: { deployment: DeploymentSummary }) {
  // "Records" shows only for a version that moves records to new values.
  const migrates = !!deployment.releases.at(-1)?.migration?.remap.length;
  const steps = PUBLISH_STEPS.filter(([status]) => status !== "migrating" || migrates);
  const order = steps.map(([status]) => status as string);
  // A failed deployment stopped at the step recorded just before "failed".
  const reached =
    deployment.status === "failed"
      ? (deployment.history.at(-2)?.status ?? "pending")
      : deployment.status === "deleted"
        ? "live"
        : deployment.status;
  const at = order.indexOf(reached);
  return (
    <ol className="steps" aria-label="Publishing steps">
      {steps.map(([status, word], index) => {
        const state =
          deployment.status === "live" || index < at
            ? "done"
            : index === at
              ? deployment.status === "failed"
                ? "failed"
                : "running"
              : "waiting";
        return (
          <li key={status} className={state} aria-current={state === "running" ? "step" : undefined}>
            {state === "running" && status !== "live" && <span className="spin" aria-hidden="true" />}
            {word}
            {status === "live" && deployment.status === "live" && deployment.liveVersion !== null && (
              <span className="ver"> v{deployment.liveVersion}</span>
            )}
          </li>
        );
      })}
    </ol>
  );
}
