import { z } from "zod";

/**
 * What a computer asks to be shown of the home's integrations: the list, one
 * integration's actions by name, or one action whole. `short` says that it
 * can ask for one action; without it the home answers every action whole
 * (`integration-action-groups.md`).
 */
export const integrationsShownInputSchema = z.object({
  name: z.string().optional(),
  action: z.string().optional(),
  short: z.literal(true).optional(),
});
export type IntegrationsShownInput = z.infer<typeof integrationsShownInputSchema>;
