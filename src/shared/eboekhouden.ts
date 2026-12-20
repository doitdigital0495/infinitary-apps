import { z } from "zod";

/**
 * Shared shapes for the e-Boekhouden integration kind (docs/integrations.md, "e-Boekhouden"). The
 * API token is typed only into `SecretField`, goes to the core once and is kept as a hidden Secrets
 * entry, so nothing here ever carries it back to a window.
 */

/** Label under which every e-Boekhouden answer is fenced as data from outside. */
export const EBOEKHOUDEN_DATA_FENCE = "eboekhouden-data";

/** How long fenced e-Boekhouden data stays in saved conversations before a note replaces it. */
// i18n-exempt: matched against settingsOutsideDataEboekhoudenData in savedOutsideData.ts
export const EBOEKHOUDEN_DATA_KEPT = { days: 30, what: "e-Boekhouden data" } as const;

/** The default name of a row, numbered when another connection already holds it. */
// i18n-exempt: product name
export const EBOEKHOUDEN_NAME = "e-Boekhouden";

/**
 * Connect a new row with a token, or replace the token of the row `replace` names. Replacing
 * checks the new token with a session and one read before it takes the old one's place, and it is a new identity, so no standing yes carries over.
 */
export const eboekhoudenConnectInputSchema = z.strictObject({
  token: z.string().trim().min(1).max(4096),
  replace: z.string().min(1).max(64).optional(),
});
export type EboekhoudenConnectInput = z.infer<typeof eboekhoudenConnectInputSchema>;
