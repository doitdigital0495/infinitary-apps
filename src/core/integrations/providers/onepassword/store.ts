import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { OnePasswordVault } from "./client";

const vaultSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
});

/**
 * `service-account` keeps a token as the hidden entry; `desktop` keeps only the
 * account name 1Password's own app signs in, never a password or Secret Key.
 */
export const onePasswordModeSchema = z.enum(["service-account", "desktop"]);
export type OnePasswordMode = z.infer<typeof onePasswordModeSchema>;

const recordSchema = z.strictObject({
  version: z.literal(1),
  /** A record an earlier build saved names no mode and is a service account. */
  mode: onePasswordModeSchema.default("service-account"),
  /** The account name typed for a desktop sign-in, shown in Settings. */
  account: z.string().min(1).optional(),
  keyRef: z.string().min(1),
  connectedAt: z.number(),
  vaults: z.array(vaultSchema),
  multiVault: z.boolean(),
});

export type OnePasswordRecord = z.infer<typeof recordSchema>;

/**
 * Non-secret metadata for the 1Password connection, a service account or the
 * person's own account. The token or account name itself lives exclusively as a
 * hidden Secrets entry referenced by `keyRef` (docs/integrations.md, "Keys").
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
    // A service account keeps the shape the first build wrote, which its strict parser
    // reads on a shared profile; only an own account adds `mode`, and an older build then
    // reads no connection rather than a wrong one.
    const { mode, ...rest } = record;
    const full = { version: 1, ...(mode === "desktop" ? { mode } : {}), ...rest };
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(full, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  clear(): void {
    rmSync(this.file, { force: true });
  }
}
