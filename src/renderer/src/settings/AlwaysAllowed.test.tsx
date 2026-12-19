// INA-7's "set per key" switch, with the captain's choice that a window which
// cannot change a grant shows it read-only with its reason
// (docs/secrets.md, "Always allowed").

import { GRANT_HOME_COMPUTER, type SecretsView } from "@shared/secrets";
import { ElementType, parseDocument } from "htmlparser2";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AlwaysAllowed } from "./AlwaysAllowed";

type Node = {
  type: string;
  name?: string;
  data?: string;
  attribs?: Record<string, string>;
  children?: Node[];
};

function fieldset(readOnly?: string) {
  const view = {
    grants: [],
    grantChoices: {
      projects: [{ key: "WEB", name: "Website" }],
      computers: [{ id: GRANT_HOME_COMPUTER, label: "Studio" }],
      ...(readOnly === undefined ? {} : { readOnly }),
    },
  } as unknown as SecretsView;
  const html = renderToStaticMarkup(
    <AlwaysAllowed
      secret="deploy-key"
      version={1}
      revision="r1"
      view={view}
      act={async () => {}}
      busy={false}
      canWrite={true}
    />,
  );
  const found: Node[] = [];
  const walk = (node: Node) => {
    if (
      node.type === ElementType.Tag &&
      node.name === "fieldset" &&
      node.attribs?.["data-secret-grant"]
    )
      found.push(node);
    for (const child of node.children ?? []) walk(child);
  };
  walk(parseDocument(html) as unknown as Node);
  return { node: found[0], html };
}

describe("the Always allowed switch", () => {
  it("can be changed where the window can confirm or sign", () => {
    const { node, html } = fieldset();
    expect(node?.attribs && "disabled" in node.attribs).toBe(false);
    expect(html).not.toContain("approves uses");
  });

  it("is read-only and says why where nothing can sign", () => {
    const why = "Only a computer that approves uses can change this.";
    const { node, html } = fieldset(why);
    expect(node?.attribs && "disabled" in node.attribs).toBe(true);
    expect(html).toContain(why);
  });
});
