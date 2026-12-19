import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { forgeSignInStateSchema } from "@shared/forges";
import { integrationIdSchema, integrationNameSchema } from "@shared/integrations";
import { z } from "zod";

const rowSchema = z.strictObject({
  id: integrationIdSchema,
  /** The row's default name until the person renames it; numbered on a clash. */
  name: integrationNameSchema,
  workspaceId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  workspace: z.string().min(1).max(200),
  health: forgeSignInStateSchema,
  /** The token now kept does not reach this workspace; only a token that does clears it. */
  unreached: z.boolean().optional(),
});
export type ClickUpRowRecord = z.infer<typeof rowSchema>;

const recordSchema = z.strictObject({
  version: z.literal(1),
  /** The hidden Secrets entry that holds the API token; never the token itself. */
  keyRef: z.string().min(1).max(64),
  connectedAt: z.number(),
  /** Who the token belongs to, as ClickUp names them, and their id. */
  user: z.string().min(1).max(200),
  userId: z.string().min(1).max(64),
  rows: z.array(rowSchema),
});
export type ClickUpRecord = z.infer<typeof recordSchema>;

/**
 * Non-secret facts of the ClickUp connection, `clickup.json` (0600) in the
 * integrations folder (docs/integrations.md, "ClickUp"): one row per workspace
 * the token reaches, written whole.
 */
export class ClickUpStore {
  private readonly file: string;

  constructor(integrationsDir: string) {
    this.file = join(integrationsDir, "clickup.json");
  }

  present(): boolean {
    return existsSync(this.file);
  }

  read(): ClickUpRecord | undefined {
    if (!existsSync(this.file)) return undefined;
    try {
      const parsed = recordSchema.safeParse(JSON.parse(readFileSync(this.file, "utf8")));
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }

  write(record: Omit<ClickUpRecord, "version">): void {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ version: 1, ...record }, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  clear(): void {
    rmSync(this.file, { force: true });
  }
}
