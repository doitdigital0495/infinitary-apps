import * as m from "@shared/i18n/messages.generated";
import { secretName as nameOf } from "@shared/secretNames";
import type { SecretsView } from "@shared/secrets";
import { askingView, askingViewLists } from "../askedFromAView";
import type { SecretAllowsWhere } from "./approvalCard";
import type { SecretAuthorityChanges } from "./authorityChanges";
import { fromAnotherWindow, SIGNED_SECRET_REMOVALS } from "./fromAWindow";
import type { ProtectedSecrets } from "./protected";
import type { SecretRequests } from "./requests";
import { identitiesOf } from "./settingsUseView";

type Owner = { protected: ProtectedSecrets; requests: SecretRequests };

/**
 * The saved Always allowed rules of the secrets the crew can see, and what may
 * be picked for one; absent where nothing says (`choices`), so an older
 * window's rows offer no switch.
 */
export function grantsView(
  choices: SecretsView["grantChoices"],
  authority: ReturnType<ProtectedSecrets["authority"]>,
  metadata: readonly { ref: string; discoverable?: boolean }[],
  readOnly: string | undefined,
): Pick<SecretsView, "grants" | "grantChoices"> {
  if (!choices) return {};
  const visible = new Set(metadata.filter((entry) => entry.discoverable).map((one) => one.ref));
  return {
    grants: (authority?.grants ?? []).filter((grant) => visible.has(grant.secret)),
    grantChoices: readOnly === undefined ? choices : { ...choices, readOnly },
  };
}

/**
 * Why this window may not change an Always allowed grant, so its switch is
 * read-only: a window of another computer must be an enrolled approving
 * device, and the home's own window needs a computer that can confirm or an
 * approving Mac to sign (`SecretAuthorityChanges.setGrant`).
 */
export function grantsReadOnly(
  authority: ReturnType<ProtectedSecrets["authority"]>,
  allows: SecretAllowsWhere,
  removalMac: string | undefined,
): string | undefined {
  if (fromAnotherWindow()) {
    const device = authority?.devices.some((one) => one.paired === askingView());
    return device && askingViewLists(SIGNED_SECRET_REMOVALS)
      ? undefined
      : m.secretsGrantReadOnlyWindow();
  }
  return allows === "here" || removalMac ? undefined : m.secretsGrantReadOnlyHome();
}

/** A window's `allow-always` or `stop-allow-always`, saved under fresh confirmation; the sentence says what happened. */
export async function changeAlwaysAllowed(
  owner: Owner,
  changes: SecretAuthorityChanges,
  choices: SecretsView["grantChoices"],
  action:
    | {
        kind: "allow-always";
        ref: string;
        version: number;
        revision: string;
        projects: string[];
        computers: string[];
      }
    | { kind: "stop-allow-always"; ref: string },
): Promise<string> {
  const entries = await owner.protected.metadata();
  const entry = entries.find((one) => one.ref === action.ref && one.discoverable);
  if (!choices || !entry) return m.secretsGrantUnchanged();
  const name = nameOf(identitiesOf(entries), entry.ref);
  if (action.kind === "stop-allow-always") {
    const saved = await changes.setGrant(
      owner,
      entry.ref,
      undefined,
      m.secretsGrantConfirmStop({ name }),
      undefined,
      { saved: m.secretsGrantRemoved({ name }), unchanged: m.secretsGrantUnchanged() },
    );
    if (typeof saved === "object") return saved.asked;
    return saved ? m.secretsGrantRemoved({ name }) : m.secretsGrantUnchanged();
  }
  // Only projects and computers the home names count, so a window cannot grant to one it invented.
  const known = {
    projects: new Set(choices.projects.map((project) => project.key)),
    computers: new Set(choices.computers.map((computer) => computer.id)),
  };
  if (
    entry.version !== action.version ||
    ("revision" in entry ? entry.revision : undefined) !== action.revision
  )
    return m.secretsGrantUnchanged();
  const projects = [...new Set(action.projects)].filter((key) => known.projects.has(key));
  const computers = [...new Set(action.computers)].filter((id) => known.computers.has(id));
  if (
    projects.length !== new Set(action.projects).size ||
    computers.length !== new Set(action.computers).size ||
    projects.length === 0 ||
    computers.length === 0
  ) {
    return m.secretsGrantNeedChoices();
  }
  const saved = await changes.setGrant(
    owner,
    entry.ref,
    { projects, computers },
    m.secretsGrantConfirmSave({ name }),
    { ref: entry.ref, version: action.version, revision: action.revision },
    { saved: m.secretsGrantSaved({ name }), unchanged: m.secretsGrantUnchanged() },
  );
  if (typeof saved === "object") return saved.asked;
  return saved ? m.secretsGrantSaved({ name }) : m.secretsGrantUnchanged();
}
