import { describe, expect, it } from "vitest";
import { centreOf, joinedScreenProblems, showsText } from "../scripts/android-update-check.ts";
import { BRAND_NAME } from "../src/shared/brand.ts";

// scripts/android-update-check.ts reads the updated app through `uiautomator dump` (docs/android.md, "Fork releases").
// The dumps below have the shape uiautomator writes: one <node> per element, the Compose test tag as its resource id.
const node = (attributes: string) =>
  `<node index="0" ${attributes} class="android.view.View" package="com.getinfinitary.app" />`;
const dump = (...nodes: string[]) =>
  `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">${nodes.join("")}</hierarchy>`;

const joined = dump(
  node('text="" resource-id="tab-home" bounds="[0,2100][270,2274]"'),
  node('text="" resource-id="tab-tasks" bounds="[270,2100][540,2274]"'),
  node('text="Your phone is reading your Mac" resource-id="" bounds="[40,300][1040,380]"'),
);
const firstScreen = dump(
  node('text="Welcome aboard Infinitary" resource-id="" bounds="[40,300][1040,380]"'),
  node('text="" resource-id="join-paste" bounds="[40,900][1040,1000]"'),
);

describe("reading the updated app from outside", () => {
  it("finds an element's centre by its test tag, with or without Android's package prefix", () => {
    expect(centreOf(joined, "tab-tasks")).toEqual({ x: 405, y: 2187 });
    expect(
      centreOf(
        dump(node('resource-id="com.getinfinitary.app:id/tab-home" bounds="[0,0][100,50]"')),
        "tab-home",
      ),
    ).toEqual({
      x: 50,
      y: 25,
    });
    expect(centreOf(joined, "tab-activity")).toBeNull();
    // A longer tag that merely ends in the name is another element.
    expect(
      centreOf(dump(node('resource-id="not-tab-home" bounds="[0,0][100,50]"')), "tab-home"),
    ).toBeNull();
  });

  it("finds the card-alert dialog's Not now button in the dump the updated app wrote on first open", () => {
    // Taken from the failed hosted run's dump of the release app (button bounds as uiautomator wrote them).
    const ask = dump(
      node(
        'text="Get a notification for each card?" resource-id="push-ask" bounds="[24,212][289,234]"',
      ),
      node('text="Not now" resource-id="push-not-now" bounds="[101,379][198,427]"'),
      node('text="Turn on" resource-id="push-turn-on" bounds="[206,379][296,427]"'),
    );
    expect(centreOf(ask, "push-not-now")).toEqual({ x: 150, y: 403 });
    expect(centreOf(joined, "push-not-now")).toBeNull();
  });

  it("reads a card's title from an element's text", () => {
    expect(showsText(joined, "Your phone is reading your Mac")).toBe(true);
    expect(showsText(joined, "Welcome aboard Infinitary")).toBe(false);
  });

  it("accepts a phone that opens on its Home tab and refuses one that asks to join again", () => {
    expect(joinedScreenProblems(joined)).toEqual([]);
    expect(joinedScreenProblems(firstScreen)).toEqual([
      "The app asks to join again.",
      "The app shows no Home tab.",
    ]);
  });

  // A release built under the name setting shows the setting's name on the first screen.
  it("refuses a phone that asks to join again under the fork's name too", () => {
    const branded = dump(
      node(`text="Welcome aboard ${BRAND_NAME}" resource-id="" bounds="[40,300][1040,380]"`),
    );
    expect(joinedScreenProblems(branded)).toContain("The app asks to join again.");
  });
});
