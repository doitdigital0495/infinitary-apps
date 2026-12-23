/**
 * What ClickUp's answers say, in fewer words: a task, a List's place, a
 * comment. Dates stay ClickUp's own millisecond strings and ids stay its
 * own, so a later call can use them as they are.
 */

export type Json = Record<string, unknown>;

export const record = (value: unknown): Json =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
export const records = (value: unknown): Json[] => (Array.isArray(value) ? value.map(record) : []);
export const asText = (value: unknown): string | null =>
  value === undefined || value === null ? null : String(value);

/** The folder a List sits in, by name; none for a List that sits straight in its Space, whose folder ClickUp hides. */
export function folderPath(folder: unknown): string[] {
  const { name, hidden } = record(folder);
  const shown = typeof name === "string" ? name.trim() : "";
  return hidden === true || !shown ? [] : [shown];
}

/** A List's statuses in their order. */
export function statusNames(statuses: unknown): string[] {
  return records(statuses)
    .slice()
    .sort((a, b) => Number(a.orderindex ?? 0) - Number(b.orderindex ?? 0))
    .map((status) => String(status.status ?? "").trim())
    .filter(Boolean);
}

type FieldFact = { field_id: string | null; name: unknown; type: unknown; value: unknown };

const optionsOf = (field: Json): Json[] => records(record(field.type_config).options);

/** ClickUp answers a chosen drop-down option as its position or its id; the fact is always its id. */
function fieldValue(field: Json): unknown {
  if (field.type !== "drop_down") return field.value ?? null;
  if (field.value === undefined || field.value === null) return null;
  const chosen = optionsOf(field).find(
    (option) => option.id === field.value || Number(option.orderindex) === Number(field.value),
  );
  return chosen ? asText(chosen.id) : null;
}

const isSet = (value: unknown): boolean =>
  value !== null && value !== "" && !(Array.isArray(value) && value.length === 0);

export function fieldFacts(task: Json, everyField: boolean): FieldFact[] {
  return records(task.custom_fields)
    .map((field) => ({
      field_id: asText(field.id),
      name: field.name,
      type: field.type,
      value: fieldValue(field),
    }))
    .filter((fact) => everyField || isSet(fact.value));
}

/** The options each choice field among these tasks offers, by field id. */
export function fieldOptions(
  tasks: readonly Json[],
): Record<string, { id: unknown; label: unknown }[]> {
  const found: Record<string, { id: unknown; label: unknown }[]> = {};
  for (const task of tasks)
    for (const field of records(task.custom_fields)) {
      if (typeof field.id !== "string" || found[field.id]) continue;
      if (field.type !== "labels" && field.type !== "drop_down") continue;
      found[field.id] = optionsOf(field).map((option) => ({
        id: option.id,
        label: option.label ?? option.name,
      }));
    }
  return found;
}

const people = (value: unknown) =>
  records(value).map((person) => ({ id: person.id, username: person.username }));

export function taskFacts(value: unknown, everyField = false): Json {
  const task = record(value);
  const id = asText(task.id);
  const dependencies = records(task.dependencies);
  const subtasks = Array.isArray(task.subtasks) ? records(task.subtasks) : undefined;
  const facts: Json = {
    id,
    custom_id: task.custom_id ?? null,
    name: task.name,
    status: typeof task.status === "string" ? task.status : (record(task.status).status ?? null),
    archived: task.archived === true,
    url: task.url ?? null,
    list: { id: asText(record(task.list).id), name: record(task.list).name ?? null },
    folder_path: folderPath(task.folder),
    space_id: asText(record(task.space).id),
    parent: task.parent ?? null,
    task_type_id: task.custom_item_id ?? null,
    priority: record(task.priority).priority ?? null,
    creator: people(task.creator ? [task.creator] : [])[0] ?? null,
    assignees: people(task.assignees),
    tags: records(task.tags).map((tag) => tag.name),
    due_date: asText(task.due_date),
    start_date: asText(task.start_date),
    date_created: asText(task.date_created),
    date_updated: asText(task.date_updated),
    date_closed: asText(task.date_closed),
    time_estimate: task.time_estimate ?? null,
    time_spent: task.time_spent ?? null,
    points: task.points ?? null,
    waiting_on: dependencies.filter((one) => one.task_id === id).map((one) => one.depends_on),
    blocking: dependencies.filter((one) => one.depends_on === id).map((one) => one.task_id),
    linked: records(task.linked_tasks).map((one) =>
      one.task_id === id ? one.link_id : one.task_id,
    ),
    fields: fieldFacts(task, everyField),
  };
  const description = task.markdown_description ?? task.description;
  if (typeof description === "string" && description.trim()) facts.description = description;
  if (Array.isArray(task.checklists) && task.checklists.length > 0)
    facts.checklists = records(task.checklists).map(checklistFacts);
  if (Array.isArray(task.attachments) && task.attachments.length > 0)
    facts.attachments = records(task.attachments).map(attachmentFacts);
  if (subtasks) {
    facts.subtasks_count = subtasks.length;
    facts.subtasks = subtasks.map((one) => one.id);
  }
  return facts;
}

export function checklistFacts(value: unknown): Json {
  const checklist = record(value);
  const items = (list: unknown): Json[] =>
    records(list).map((item) => ({
      id: item.id,
      name: item.name,
      resolved: item.resolved === true,
      assignee: people(item.assignee ? [item.assignee] : [])[0] ?? null,
      ...(records(item.children).length > 0 ? { children: items(item.children) } : {}),
    }));
  return { id: checklist.id, name: checklist.name, items: items(checklist.items) };
}

export function attachmentFacts(value: unknown): Json {
  const file = record(value);
  return {
    id: file.id,
    name: file.title ?? file.name ?? null,
    size: file.size ?? null,
    type: file.mimetype ?? file.extension ?? null,
    date: asText(file.date),
    url: file.url ?? null,
  };
}

/** The files a comment holds: ClickUp keeps them among the comment's own blocks. */
export function commentFiles(comment: Json): Json[] {
  return records(comment.comment)
    .map((block) => record(block.attachment ?? block.image))
    .filter((file) => typeof file.url === "string")
    .map(attachmentFacts);
}

export function commentFacts(value: unknown): Json {
  const comment = record(value);
  const files = commentFiles(comment);
  return {
    id: asText(comment.id),
    text: comment.comment_text ?? "",
    user: people(comment.user ? [comment.user] : [])[0] ?? null,
    date: asText(comment.date),
    resolved: comment.resolved === true,
    assignee: people(comment.assignee ? [comment.assignee] : [])[0] ?? null,
    reply_count: Number(comment.reply_count ?? 0),
    ...(files.length > 0 ? { files } : {}),
  };
}
