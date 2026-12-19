import * as m from "@shared/i18n/messages.generated";
import { GRANT_HOME_COMPUTER, type SecretAction, type SecretsView } from "@shared/secrets";
import { useId, useState } from "react";
import { Button } from "../design";

type Act = (action: SecretAction) => Promise<void>;

/**
 * The switch on a crew-visible Secrets row between Asks you and Always
 * allowed (docs/secrets.md, "Always allowed"). Always allowed names at least
 * one project and, apart, each computer it covers; the first mate's computer
 * starts ticked. Each save and each return to Asks you asks this computer's
 * fresh confirmation, so the row changes only once that is given.
 */
export function AlwaysAllowed({
  secret,
  view,
  act,
  busy,
  canWrite,
}: {
  secret: string;
  view: SecretsView;
  act: Act;
  busy: boolean;
  canWrite: boolean;
}) {
  const choices = view.grantChoices;
  const grant = view.grants?.find((one) => one.secret === secret);
  const group = useId();
  const [wantsAlways, setWantsAlways] = useState(false);
  // A project or computer the home no longer lists cannot be unticked, so only the listed ones are edited
  // and saving drops the rest.
  const listed = {
    projects: new Set(choices?.projects.map((project) => project.key)),
    computers: new Set(choices?.computers.map((computer) => computer.id)),
  };
  const [projects, setProjects] = useState<string[]>(
    (grant?.projects ?? []).filter((key) => listed.projects.has(key)),
  );
  const [computers, setComputers] = useState<string[]>(
    grant ? grant.computers.filter((id) => listed.computers.has(id)) : [GRANT_HOME_COMPUTER],
  );
  if (!choices) return null;
  const gone = [
    ...(grant?.projects ?? []).filter((key) => !listed.projects.has(key)),
    ...(grant?.computers ?? []).filter((id) => !listed.computers.has(id)),
  ];
  const always = grant !== undefined || wantsAlways;
  const toggle = (list: string[], set: (next: string[]) => void, one: string) =>
    set(list.includes(one) ? list.filter((kept) => kept !== one) : [...list, one]);
  const saved =
    grant !== undefined &&
    gone.length === 0 &&
    grant.projects.length === projects.length &&
    grant.projects.every((key) => projects.includes(key)) &&
    grant.computers.length === computers.length &&
    grant.computers.every((id) => computers.includes(id));
  const computerLabel = (id: string, label: string) =>
    id === GRANT_HOME_COMPUTER && label === "" ? m.secretsGrantHomeComputer() : label;
  return (
    <fieldset className="fm-secrets-grant" data-secret-grant={secret} disabled={busy || !canWrite}>
      <legend className="fm-secrets-muted">{m.secretsGrantSwitch()}</legend>
      <div className="fm-secrets-actions">
        <label>
          <input
            type="radio"
            name={group}
            checked={grant === undefined && !wantsAlways}
            onChange={() => {
              setWantsAlways(false);
              if (grant) void act({ kind: "stop-allow-always", ref: secret });
            }}
          />
          {m.secretsGrantAsks()}
        </label>
        <label>
          <input
            type="radio"
            name={group}
            checked={grant !== undefined || wantsAlways}
            onChange={() => setWantsAlways(true)}
          />
          {m.secretsGrantAlways()}
        </label>
      </div>
      {always && (
        <div className="fm-secrets-form">
          <p className="fm-secrets-muted">{m.secretsGrantExplain()}</p>
          {grant === undefined && <p className="fm-secrets-muted">{m.secretsGrantDraft()}</p>}
          {gone.length > 0 && (
            <p className="fm-secrets-muted">{m.secretsGrantGone({ names: gone.join(", ") })}</p>
          )}
          <fieldset>
            <legend>{m.secretsGrantProjects()}</legend>
            {choices.projects.length === 0 && (
              <p className="fm-secrets-muted">{m.secretsGrantNoProjects()}</p>
            )}
            {choices.projects.map((project) => (
              <label key={project.key}>
                <span>
                  <input
                    type="checkbox"
                    checked={projects.includes(project.key)}
                    onChange={() => toggle(projects, setProjects, project.key)}
                  />{" "}
                  {project.name} <span className="fm-secrets-mono">{project.key}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <fieldset>
            <legend>{m.secretsGrantComputers()}</legend>
            {choices.computers.map((computer) => (
              <label key={computer.id}>
                <span>
                  <input
                    type="checkbox"
                    checked={computers.includes(computer.id)}
                    onChange={() => toggle(computers, setComputers, computer.id)}
                  />{" "}
                  {computerLabel(computer.id, computer.label)}
                </span>
              </label>
            ))}
          </fieldset>
          <div className="fm-secrets-actions">
            <Button
              variant="primary"
              off={saved || projects.length === 0 || computers.length === 0}
              onClick={() => void act({ kind: "allow-always", ref: secret, projects, computers })}
            >
              {m.secretsGrantSave()}
            </Button>
          </div>
        </div>
      )}
    </fieldset>
  );
}
