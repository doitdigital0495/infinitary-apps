import type { IntegrationsView } from "@shared/integrations";
import { MOLLIE_MCP_ADDRESS, MOLLIE_NAME } from "@shared/mollie";
import { RENTMAN_MCP_ADDRESS, RENTMAN_NAME } from "@shared/rentman";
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

const VIEW_WITH_RENTMAN: IntegrationsView = {
  ...BASE_VIEW,
  integrations: [
    {
      id: "mcp-rentman",
      kind: "mcp",
      name: RENTMAN_NAME,
      account: null,
      health: "ok",
      paused: false,
      runs: RENTMAN_MCP_ADDRESS,
      runsAt: { kind: "address", host: "mcp.rentman.net" },
      signIn: true,
      actions: [
        { name: "read", label: "Read from Rentman", effect: "reads", enabled: true, rule: "ask" },
      ],
    },
  ],
};

function pairedThisMac(mollieConnector?: true, rentmanConnector?: true): ThisMac {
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
    ...(rentmanConnector ? { rentmanConnector: true as const } : {}),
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

describe("IntegrationsTab Rentman paired-view gate", () => {
  it("hides the Rentman chip while thisMac is unresolved or on a paired view whose home lacks the change, and keeps a saved Rentman row rendered", () => {
    for (const thisMac of [null, pairedThisMac(true)]) {
      const html = renderToStaticMarkup(
        <IntegrationsTab initialView={BASE_VIEW} thisMac={thisMac} />,
      );
      expect(html).not.toContain('data-integration-mcp-pick="Rentman"');
    }
    const existingRowHtml = renderToStaticMarkup(
      <IntegrationsTab initialView={VIEW_WITH_RENTMAN} thisMac={pairedThisMac()} />,
    );
    expect(existingRowHtml).not.toContain('data-integration-mcp-pick="Rentman"');
    expect(existingRowHtml).toContain('data-integration-row="mcp-rentman"');
  });

  it("renders the Rentman chip on the home computer, whatever its contract list says", () => {
    const html = renderToStaticMarkup(
      <IntegrationsTab initialView={BASE_VIEW} thisMac={{ role: "home", left: null }} />,
    );
    expect(html).toMatch(/<button[^>]*type="button"[^>]*data-integration-mcp-pick="Rentman"/);
  });

  it("renders the Rentman chip as a button beside the other picks on a view whose home lists the change, and hides it once connected", () => {
    const html = renderToStaticMarkup(
      <IntegrationsTab initialView={BASE_VIEW} thisMac={pairedThisMac(undefined, true)} />,
    );
    expect(html).toMatch(/<button[^>]*type="button"[^>]*data-integration-mcp-pick="Rentman"/);

    const connectedHtml = renderToStaticMarkup(
      <IntegrationsTab initialView={VIEW_WITH_RENTMAN} thisMac={pairedThisMac(undefined, true)} />,
    );
    expect(connectedHtml).not.toContain('data-integration-mcp-pick="Rentman"');
    expect(connectedHtml).toContain('data-integration-row="mcp-rentman"');
  });
});

describe("IntegrationsTab e-Boekhouden chip", () => {
  // INA-235: the plan's setup is a chip that opens a token form, offered again once a row exists.
  it("shows the e-Boekhouden chip beside a connected e-Boekhouden row, closed until pressed", () => {
    const html = renderToStaticMarkup(
      <IntegrationsTab
        initialView={{
          integrations: [
            {
              id: "eboekhouden",
              kind: "eboekhouden",
              name: "e-Boekhouden",
              account: null,
              health: "ok",
              paused: false,
              actions: [],
            },
          ],
          addable: [{ kind: "eboekhouden", name: "e-Boekhouden" }],
        }}
        thisMac={null}
      />,
    );
    // Only the token form's own chip toggles a form, so it carries aria-expanded.
    expect(html).toMatch(/<button[^>]*data-forge-chip="eboekhouden"[^>]*aria-expanded="false"/);
    expect(html).toContain('data-integration-row="eboekhouden"');
    expect(html).not.toContain("data-eboekhouden-setup");
  });
});
