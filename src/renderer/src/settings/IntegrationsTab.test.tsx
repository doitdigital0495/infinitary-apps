import type { IntegrationsView } from "@shared/integrations";
import { MOLLIE_MCP_ADDRESS, MOLLIE_NAME } from "@shared/mollie";
import type { ThisMac } from "@shared/thisMac";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { useShellStore } from "../app/store";
import { IntegrationsTab } from "./IntegrationsTab";

const BASE_VIEW: IntegrationsView = {
  integrations: [],
  addable: [{ kind: "mcp", name: "MCP server" }],
};

const VIEW_WITH_MOLLIE: IntegrationsView = {
  ...BASE_VIEW,
  integrations: [
    {
      id: "mcp-mollie",
      kind: "mcp",
      name: MOLLIE_NAME,
      account: null,
      health: "ok",
      paused: false,
      runs: MOLLIE_MCP_ADDRESS,
      runsAt: { kind: "address", host: "mcp.mollie.com" },
      signIn: true,
      actions: [
        {
          name: "list_payments",
          label: "list_payments",
          effect: "reads",
          enabled: true,
          rule: "ask",
        },
      ],
    },
  ],
};

function pairedThisMac(mollieConnector?: true): ThisMac {
  return {
    role: "view",
    name: "Paired Mac",
    address: "192.168.1.20",
    joinedAt: 0,
    contact: "in-reach",
    readOnly: null,
    heardAt: 1,
    caughtUp: 1,
    ...(mollieConnector ? { mollieConnector: true as const } : {}),
  };
}

afterEach(() => {
  useShellStore.setState({ thisMac: null });
});

describe("IntegrationsTab Mollie paired-view gate", () => {
  it("hides the Mollie chip while thisMac is unresolved or on a paired view without mollieConnector, while keeping existing Mollie MCP rows rendered", () => {
    const unresolvedHtml = renderToStaticMarkup(
      <IntegrationsTab initialView={BASE_VIEW} thisMac={null} />,
    );
    expect(unresolvedHtml).not.toContain('data-integration-mcp-pick="Mollie"');

    const withoutCapHtml = renderToStaticMarkup(
      <IntegrationsTab initialView={BASE_VIEW} thisMac={pairedThisMac()} />,
    );
    expect(withoutCapHtml).not.toContain('data-integration-mcp-pick="Mollie"');

    // Existing ordinary kind: "mcp" Mollie row remains visible and readable on a paired view without mollieConnector.
    const existingRowHtml = renderToStaticMarkup(
      <IntegrationsTab initialView={VIEW_WITH_MOLLIE} thisMac={pairedThisMac()} />,
    );
    expect(existingRowHtml).not.toContain('data-integration-mcp-pick="Mollie"');
    expect(existingRowHtml).toContain('data-integration-row="mcp-mollie"');
    expect(existingRowHtml).toContain("Mollie");
  });

  it("renders the Mollie chip on a paired view with mollieConnector and hides it once a Mollie row is connected", () => {
    const withCapHtml = renderToStaticMarkup(
      <IntegrationsTab initialView={BASE_VIEW} thisMac={pairedThisMac(true)} />,
    );
    expect(withCapHtml).toContain('data-integration-mcp-pick="Mollie"');

    const connectedHtml = renderToStaticMarkup(
      <IntegrationsTab initialView={VIEW_WITH_MOLLIE} thisMac={pairedThisMac(true)} />,
    );
    expect(connectedHtml).not.toContain('data-integration-mcp-pick="Mollie"');
    expect(connectedHtml).toContain('data-integration-row="mcp-mollie"');
  });
});
