import type { IntegrationsView } from "@shared/integrations";
import type { IntegrationBinding } from "../../binding";
import { IntegrationRefusal } from "../../service";
import type { ClickUpIntegrationBinding } from "./clickupIntegration";

export type ClickUpServiceOps = {
  /** Keep the pasted token and add a row for each workspace it reaches. */
  connect(token: Buffer): Promise<IntegrationsView>;
};

export function createClickUpServiceOps(
  bindings: readonly IntegrationBinding[],
  changed: () => IntegrationsView,
): ClickUpServiceOps {
  return {
    connect: async (token) => {
      const binding = bindings.find((entry) => entry.kind === "clickup") as
        | ClickUpIntegrationBinding
        | undefined;
      // i18n-exempt: core refusal string
      if (!binding) throw new IntegrationRefusal("ClickUp is not available in this build.");
      try {
        await binding.connect(token);
      } catch (error) {
        throw new IntegrationRefusal(error instanceof Error ? error.message : String(error));
      }
      return changed();
    },
  };
}
