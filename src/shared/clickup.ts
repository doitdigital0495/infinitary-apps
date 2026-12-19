import { z } from "zod";

/**
 * Shared shapes and bounds for the ClickUp integration kind
 * (docs/integrations.md, "ClickUp"): the person's own personal API token,
 * kept as a hidden Secrets entry and spent only through the `clickup-api`
 * broker, one row per ClickUp workspace the token reaches.
 */

/** Label under which every ClickUp answer is fenced as data from outside. */
export const CLICKUP_DATA_FENCE = "clickup-data";

/** How long fenced ClickUp words stay in saved conversations before a note replaces them. */
// i18n-exempt: matched against settingsOutsideDataClickUpData in savedOutsideData.ts
export const CLICKUP_DATA_KEPT = { days: 30, what: "ClickUp data" } as const;

/** The one origin the token is ever sent to. */
export const CLICKUP_API_URL = "https://api.clickup.com";

/** The pasted token: ClickUp personal tokens are about 45 characters. */
export const clickupConnectInputSchema = z.strictObject({
  token: z.string().min(1).max(512),
});
export type ClickUpConnectInput = z.infer<typeof clickupConnectInputSchema>;

/** What Settings shows about one ClickUp row. */
export const clickupRowViewSchema = z.strictObject({
  workspaceId: z.string().min(1).max(64),
  workspace: z.string().min(1).max(200),
});
export type ClickUpRowView = z.infer<typeof clickupRowViewSchema>;
