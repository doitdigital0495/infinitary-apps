import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { OnePasswordVault } from "./client";

const vaultSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  writable: z.boolean().optional(),
});

const recordSchema = z.strictObject({
  version: z.literal(1),
  keyRef: z.string().min(1),
  connectedAt: z.number(),
  vaults: z.array(vaultSchema),
  canWrite: z.boolean(),
  multiVault: z.boolean(),
});

export type OnePasswordRecord = z.infer<typeof recordSchema>;

/**
 * Non-secret metadata for the 1Password service account connection.
 * The service account token itself lives exclusively as a hidden Secrets entry
 * referenced by `keyRef` (docs/integrations.md, "Keys").
 */
export class OnePasswordStore {
  private readonly file: string;

  constructor(integrationsDir: string) {
    this.file = join(integrationsDir, "onepassword.json");
  }

  read(): OnePasswordRecord | undefined {
    if (!existsSync(this.file)) return undefined;
    try {
      const parsed = recordSchema.safeParse(JSON.parse(readFileSync(this.file, "utf8")));
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }

  write(record: Omit<OnePasswordRecord, "version"> & { vaults: OnePasswordVault[] }): void {
    const full: OnePasswordRecord = { version: 1, ...record };
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(full, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  clear(): void {
    rmSync(this.file, { force: true });
  }
}
