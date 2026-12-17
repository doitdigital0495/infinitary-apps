import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OUTLOOK_MAILBOX_TYPES } from "@shared/outlook";
import { z } from "zod";

/**
 * Saved Outlook sign-in metadata (`userData/integrations/outlook-sign-ins.json`,
 * 0600 inside the 0700 integrations folder): separate from `mcp.json` and
 * `mcp-sign-ins.json` so older builds keep reading existing files intact.
 *
 * No access token, refresh token, or client secret is ever written here: only
 * the bound Microsoft account identity, Entra public client ID, single-tenant
 * or consumers authority endpoints, granted scopes, and the Secrets reference
 * (`key`) that owns the refresh token.
 */

const OUTLOOK_SIGN_INS_FILE = "outlook-sign-ins.json";

const outlookSignInSchema = z
  .object({
    /** Server ID in `mcp.json`. */
    id: z.string().min(1).max(48),
    mailboxType: z.enum(OUTLOOK_MAILBOX_TYPES),
    /** Configured single tenant GUID/domain, or `"consumers"` for personal accounts. */
    tenantId: z.string().min(1).max(128),
    /** Resolved tenant GUID from Microsoft's ID token (`tid`), pinned across renewals. */
    boundTenantId: z.string().min(1).max(128),
    /** Bound account object/subject ID (`oid` or `sub`), pinned across renewals. */
    accountId: z.string().min(1).max(256),
    /** Bound Microsoft account email / UPN displayed on the row. */
    account: z.string().min(1).max(256),
    /** Entra public client ID (GUID); no client secret is stored or used. */
    clientId: z.string().min(1).max(128),
    /** Authority base URL (`https://login.microsoftonline.com/<tenant>/oauth2/v2.0`). */
    authority: z.string().min(1).max(2048),
    /** Token endpoint URL (`<authority>/token`). */
    tokenEndpoint: z.string().min(1).max(2048),
    /** Hidden Secrets entry reference holding the rotating refresh token. */
    key: z.string().min(1).max(64),
    scopes: z.array(z.string().min(1).max(256)).max(32),
    signedInAt: z.number(),
  })
  .strict();

export type OutlookSavedSignIn = z.infer<typeof outlookSignInSchema>;

const UNREADABLE = "[integrations] the Outlook sign-ins file could not be read; using none";

export class OutlookSignInStore {
  private unread: unknown[] = [];

  constructor(readonly root: string) {}

  /**
   * Read every Outlook sign-in record this build understands, `[]` when the
   * file does not exist yet, or `undefined` when the file exists but cannot be
   * parsed as a list (so later saves never clobber a newer build's records).
   */
  read(): OutlookSavedSignIn[] | undefined {
    this.unread = [];
    let raw: string;
    try {
      raw = readFileSync(join(this.root, OUTLOOK_SIGN_INS_FILE), "utf8");
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? [] : undefined;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      console.warn(UNREADABLE);
      return undefined;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      console.warn(UNREADABLE);
      return undefined;
    }
    const records = (parsed as { signIns?: unknown }).signIns;
    if (!Array.isArray(records)) {
      console.warn(UNREADABLE);
      return undefined;
    }
    const kept: OutlookSavedSignIn[] = [];
    for (const entry of records) {
      const result = outlookSignInSchema.safeParse(entry);
      if (result.success) kept.push(result.data);
      else this.unread.push(entry);
    }
    if (records.length > 0 && kept.length === 0) {
      console.warn(UNREADABLE);
      return undefined;
    }
    return kept;
  }

  write(signIns: readonly OutlookSavedSignIn[]): void {
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const file = join(this.root, OUTLOOK_SIGN_INS_FILE);
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify({ signIns: [...signIns, ...this.unread] })}\n`, {
      mode: 0o600,
    });
    renameSync(temp, file);
  }
}
