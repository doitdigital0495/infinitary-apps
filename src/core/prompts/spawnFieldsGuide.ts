/**
 * The rules of the spawn_crewmate shape fields a turn rarely sets
 * (docs/orchestrator-contract.md, "Guides read when their moment comes"). The
 * first mate reads the spawn-fields guide before setting one of them; the
 * shape group names each.
 */
export const SPAWN_FIELD_RULES = {
  override_speed: "As update_task.crew_speed.",
  override_reasoning: "As update_task.reasoning.",
  override_model_id:
    'The user-named model, as a key from models_by_intelligence_bucket or app_state read models.offered, provider-qualified if the provider matters. Map their everyday name ("Neon") to that key; when no placed model fits, read the off models first. Two names that fit equally: ask on a card. Only when named by the user; it wins when available; otherwise the task waits for a computer serving it. Omit for normal routing.',
  escalate_from:
    "Task (id or key) whose result the user rejected, only under the escalation rule. The host stops that attempt, keeps its branch and report, and runs this one a tier up.",
  runs_on_ask: "As update_task's runs_on.",
  unsafe_data_reader:
    "True only on a read-only task, given the read-only constraint, whose brief reads words strangers can write, such as its project's issues and pull requests. Its crewmate gets no shell or browser and reads only its own project (or with no repo_id an empty folder of its own), the integrations' reads the captain set to Always allow, and public web pages, each new address waiting for the captain's click once it holds something of theirs; every other call it makes waits for the captain's click. It has no folder for files, so it can never open an email's attachment or any other file an integration saves: a brief that needs one is not a reader's.",
  in_folder: "Operate in the project's folder; ships nothing.",
  skipped_plan_because:
    "For a direct build without a chosen basis, which sequences test parts passed. The host shows it unjudged.",
  review_of:
    "Task whose committed work an independent reviewer checks read-only; its fields: the delivery guide. On a planning task it critiques the ready plan card instead.",
  repairs_batch:
    "True only on the one task you start to repair a project's held batch: the host records it as that batch's repair, which the captain sees.",
} as const satisfies Record<string, string>;

/** The guide's text: each field's rule on its own line, as the shape group states it. */
export const SPAWN_FIELDS_GUIDE = Object.entries(SPAWN_FIELD_RULES)
  .map(([name, rule]) => `${name}: ${rule}`)
  .join("\n");
