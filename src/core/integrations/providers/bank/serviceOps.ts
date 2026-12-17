import type {
  BankAppPrepareResponse,
  BankAppSaveInput,
  BankAspspsResponse,
  BankLinkCancelInput,
  BankLinkFinishInput,
  BankLinkStartInput,
  BankLinkStartResponse,
} from "@shared/bank";
import type { IntegrationsView } from "@shared/integrations";
import type { IntegrationBinding } from "../../binding";
import { IntegrationRefusal } from "../../service";
import type { BankIntegrationBinding } from "./bankIntegration";

export type BankServiceOps = {
  prepare(): Promise<BankAppPrepareResponse>;
  saveApp(input: BankAppSaveInput): Promise<IntegrationsView>;
  aspsps(country?: string): Promise<BankAspspsResponse>;
  linkStart(input: BankLinkStartInput): Promise<BankLinkStartResponse>;
  linkFinish(input: BankLinkFinishInput): Promise<{ id: string; view: IntegrationsView }>;
  linkCancel(input?: BankLinkCancelInput): IntegrationsView;
  clearCache(): void;
  pruneExpiredCache(): void;
};

export function createBankServiceOps(
  bindings: readonly IntegrationBinding[],
  changed: () => IntegrationsView,
  onConnectionChanged: (id: string) => void,
): BankServiceOps {
  const bankBinding = (): BankIntegrationBinding => {
    const binding = bindings.find((entry) => entry.kind === "bank");
    // i18n-exempt: core refusal string
    if (!binding) throw new IntegrationRefusal("Bank accounts are not available in this build.");
    return binding as BankIntegrationBinding;
  };
  const wrap = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      throw new IntegrationRefusal(error instanceof Error ? error.message : String(error));
    }
  };
  return {
    prepare: () => wrap(() => bankBinding().prepareApp()),
    saveApp: async (input) => {
      await wrap(() => bankBinding().saveApp(input));
      return changed();
    },
    aspsps: (country) => wrap(() => bankBinding().listAspsps(country)),
    linkStart: (input) => wrap(() => bankBinding().startLink(input)),
    linkFinish: async (input) => {
      const { id, accountsChanged } = await wrap(() => bankBinding().finishLink(input));
      if (accountsChanged) onConnectionChanged(id);
      return { id, view: changed() };
    },
    linkCancel: (input) => {
      bankBinding().cancelLink(input?.linkId);
      return changed();
    },
    clearCache: () => {
      const binding = bindings.find((entry) => entry.kind === "bank");
      if (binding) (binding as BankIntegrationBinding).clearCache();
    },
    pruneExpiredCache: () => {
      const binding = bindings.find((entry) => entry.kind === "bank");
      if (binding) (binding as BankIntegrationBinding).pruneExpiredCache();
    },
  };
}
