import { inLanguage } from "@shared/i18n/current";
import { SOURCE_LANGUAGE } from "@shared/i18n/languages";
import { choosableLanguages } from "@shared/i18n/start";
import type { IntegrationView } from "@shared/integrations";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { IntegrationActions } from "./IntegrationActions";

/**
 * INA-495: the tag beside each integration action, and the name its switch
 * is read by, follow the app's language in every catalog language.
 */

const MAIL: IntegrationView = {
  id: "google",
  kind: "google",
  name: "Google",
  account: "sam@example.com",
  health: "ok",
  paused: false,
  actions: [
    { name: "search_mail", label: "Gmail", effect: "reads", enabled: true, rule: "ask" },
    { name: "archive_mail", label: "Archive", effect: "changes", enabled: true, rule: "ask" },
    { name: "send_message", label: "Send", effect: "sends", enabled: true, rule: "ask" },
  ],
  events: [{ name: "message_arrived", label: "A message arrives", every: 5 }],
};

/** Each row's tag and its switch's name, as Settings draws them in one language. */
function drawn(language: string): { tags: string[]; switches: string[] } {
  const html = inLanguage(language, () =>
    renderToStaticMarkup(
      <IntegrationActions
        integration={MAIL}
        places={{ places: [], tasks: [] }}
        onForget={() => {}}
        onAction={() => {}}
        onRule={() => {}}
      />,
    ),
  );
  const rows = html.match(/<li data-integration-(?:action|event)=.*?<\/li>/gs) ?? [];
  return {
    tags: rows.map((row) => /text-transform:uppercase[^>]*>([^<]*)</.exec(row)?.[1] ?? ""),
    switches: rows.flatMap(
      (row) => /<button[^>]*role="switch"[^>]*aria-label="([^"]*)"/.exec(row)?.[1] ?? [],
    ),
  };
}

describe("an integration action's tag and switch in Settings", () => {
  it("reads in English and in German, in the words each language's help page prints", () => {
    expect(drawn("en")).toEqual({
      tags: ["reads", "changes", "sends", "tells"],
      switches: ["Gmail on", "Archive on", "Send on"],
    });
    expect(drawn("de")).toEqual({
      tags: ["liest", "ändert", "sendet", "meldet"],
      switches: ["„Gmail“ einschalten", "„Archive“ einschalten", "„Send“ einschalten"],
    });
  });

  it.each(choosableLanguages().filter((tag) => tag !== SOURCE_LANGUAGE))(
    "leaves no tag or switch name in English in %s",
    (language) => {
      const { tags, switches } = drawn(language);
      expect(tags).toHaveLength(4);
      for (const english of ["reads", "changes", "sends", "tells", ""])
        expect(tags).not.toContain(english);
      expect(switches).toHaveLength(3);
      for (const [at, label] of ["Gmail", "Archive", "Send"].entries()) {
        expect(switches[at]).toContain(label);
        expect(switches[at]).not.toBe(`${label} on`);
      }
    },
  );
});
