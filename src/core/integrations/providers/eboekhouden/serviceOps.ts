import type { EboekhoudenConnectInput } from "@shared/eboekhouden";
import type { IntegrationsView } from "@shared/integrations";
import type { IntegrationBinding } from "../../binding";
import { IntegrationRefusal } from "../../service";
import type { EboekhoudenIntegrationBinding } from "./eboekhoudenIntegration";

export type EboekhoudenServiceOps = {
  connect(input: EboekhoudenConnectInput): Promise<IntegrationsView>;
};

/**
 * What Settings asks of the e-Boekhouden kind through the service: the token goes in as a buffer
 * that is zeroed once the binding has kept it, and a refusal carries the binding's own words.
 */
export function createEboekhoudenServiceOps(
  bindings: readonly IntegrationBinding[],
  changed: () => IntegrationsView,
  names: { holder(name: string): unknown },
): EboekhoudenServiceOps {
  return {
    connect: async (input) => {
      const binding = bindings.find((entry) => entry.kind === "eboekhouden");
      // i18n-exempt: core refusal string
      if (!binding) throw new IntegrationRefusal("e-Boekhouden is not available in this build.");
      const token = Buffer.from(input.token, "utf8");
      try {
        await (binding as EboekhoudenIntegrationBinding).connect(
          token,
          (name) => !names.holder(name),
          input.replace,
        );
      } catch (error) {
        throw new IntegrationRefusal(error instanceof Error ? error.message : String(error));
      } finally {
        token.fill(0);
      }
      return changed();
    },
  };
}
