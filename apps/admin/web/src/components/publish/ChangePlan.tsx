import type { Decisions, PublishPlan } from "../../api";

/** What a new version changes, its decisions as inline controls, and what blocks it. */
export function ChangePlan({
  plan,
  answers,
  onAnswers,
  busy,
  onPublish,
  onCancel,
  onRestart,
}: {
  plan: PublishPlan;
  answers: Decisions;
  onAnswers: (next: Decisions) => void;
  busy: boolean;
  onPublish: () => void;
  onCancel: () => void;
  onRestart: () => void;
}) {
  const choice = (field: string, value: string) => answers.choices.find((a) => a.field === field && a.value === value)?.to ?? "";
  const setChoice = (field: string, value: string, to: string) =>
    onAnswers({
      ...answers,
      choices: [...answers.choices.filter((a) => !(a.field === field && a.value === value)), ...(to ? [{ field, value, to }] : [])],
    });
  const fieldAction = (field: string) => answers.fields.find((a) => a.field === field)?.action ?? "hide";
  const setField = (field: string, action: "hide" | "delete") =>
    onAnswers({ ...answers, fields: [...answers.fields.filter((a) => a.field !== field), { field, action }] });
  const unanswered = plan.decisions.filter((d) => d.required && d.value !== undefined && !choice(d.field, d.value));
  const blocked = plan.stale || plan.unchanged || plan.refused.length > 0 || unanswered.length > 0;
  const records = (n: number) => `${n} record${n === 1 ? "" : "s"}`;
  return (
    <section className="plan" aria-label={`Changes in v${plan.nextVersion}`}>
      <h3>
        v{plan.liveVersion} to v{plan.nextVersion}
        <span className="sub">{records(plan.records)} kept</span>
      </h3>
      {plan.stale && (
        <p className="error">
          The app changed since you started editing: you started from v{plan.baseVersion}, and v{plan.liveVersion} is live
          now.{" "}
          <button className="btn ghost" disabled={busy} onClick={onRestart}>
            Start a new edit from v{plan.liveVersion}
          </button>
        </p>
      )}
      {plan.unchanged && <p className="note">Nothing changed since v{plan.liveVersion}.</p>}
      {plan.refused.length > 0 && (
        <div className="plangroup">
          <h4>Can’t publish</h4>
          <ul className="refused">
            {plan.refused.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        </div>
      )}
      {plan.decisions.length > 0 && (
        <div className="plangroup">
          <h4>Decide</h4>
          <ul className="decisions">
            {plan.decisions.map((d) =>
              d.kind === "remapChoice" && d.value !== undefined ? (
                <li key={`${d.field}:${d.value}`}>
                  <span>
                    Removed {d.fieldLabel} <b>{d.valueLabel}</b>
                    <span className="sub">
                      {d.records ? `${records(d.records)} use it` : "no records use it"}
                    </span>
                  </span>
                  <label>
                    <span>{d.records ? "Move them to" : "Move any to"}</span>
                    <select
                      id={`remap-${d.field}-${d.value}`}
                      value={choice(d.field, d.value)}
                      onChange={(e) => setChoice(d.field, d.value!, e.target.value)}
                    >
                      <option value="">{d.required ? "Choose…" : "Leave as is"}</option>
                      {(d.options ?? []).map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </li>
              ) : (
                <li key={d.field}>
                  <span>
                    Removed the field <b>{d.fieldLabel}</b>
                    <span className="sub">{d.records ? `${records(d.records)} have a value` : "no records have a value"}</span>
                  </span>
                  <label>
                    <span>Its data</span>
                    <select
                      id={`field-${d.field}`}
                      value={fieldAction(d.field)}
                      onChange={(e) => setField(d.field, e.target.value as "hide" | "delete")}
                    >
                      <option value="hide">Hide it, keep the data</option>
                      <option value="delete">Delete the data (can’t be undone)</option>
                    </select>
                  </label>
                </li>
              ),
            )}
          </ul>
          {answers.fields.some((a) => a.action === "delete") && (
            <p className="note">
              Deleted data can’t be brought back, and you won’t be able to roll back to a version that shows it.
            </p>
          )}
        </div>
      )}
      {plan.safe.length > 0 && (
        <div className="plangroup">
          <h4>Safe changes</h4>
          <ul className="safe">
            {plan.safe.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="acts">
        <button id="publish-version" className="btn" disabled={busy || blocked} onClick={onPublish}>
          {busy && <span className="spin" aria-hidden="true" />}
          Publish v{plan.nextVersion}
        </button>
        <button className="btn ghost" onClick={onCancel}>
          Cancel
        </button>
        {unanswered.length > 0 && <span className="sub">Choose a value for every removed choice that records use.</span>}
      </div>
    </section>
  );
}
