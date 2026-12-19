import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { forgeSignInStateSchema } from "@shared/forges";
import { integrationIdSchema, integrationNameSchema } from "@shared/integrations";
import { z } from "zod";

const recordSchema = z.strictObject({
  id: integrationIdSchema,
  name: integrationNameSchema,
  /** The administration's own id, as `GET /v1/administration` names it. */
  administration: z.string().min(1).max(64),
  company: z.string().min(1).max(200),
  /** The hidden Secrets entry that holds the API token; the token itself is never saved here. */
  keyRef: z.string().min(1).max(64),
  connectedAt: z.number(),
  health: forgeSignInStateSchema,
});
export type EboekhoudenRecord = z.infer<typeof recordSchema>;

const fileSchema = z.strictObject({ version: z.literal(1), rows: z.array(recordSchema) });

/**
 * `eboekhouden.json` (0600): one record per connected administration, with the reference of its
 * hidden token entry and never the token. Settings -> Integrations -> Remove deletes the record and
 * forgets the entry.
 */
export class EboekhoudenStore {
  private readonly file: string;

  constructor(integrationsDir: string) {
    this.file = join(integrationsDir, "eboekhouden.json");
  }

  /** Whether a record file is there, read or not, so a damaged one still counts as a connection to keep. */
  present(): boolean {
    return existsSync(this.file);
  }

  read(): EboekhoudenRecord[] {
    if (!existsSync(this.file)) return [];
    try {
      const parsed = fileSchema.safeParse(JSON.parse(readFileSync(this.file, "utf8")));
      return parsed.success ? parsed.data.rows : [];
    } catch {
      return [];
    }
  }

  write(rows: readonly EboekhoudenRecord[]): void {
    if (rows.length === 0) {
      rmSync(this.file, { force: true });
      return;
    }
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ version: 1, rows }, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}
