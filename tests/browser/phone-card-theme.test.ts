import { expect, test } from "vitest";
import { commands, page } from "vitest/browser";

/**
 * The captain's photo of a card in the Android app ("in android app I see the cards body en default theme still"):
 * the card wore Rosé Pine, and its body stood on Chromium's own dark canvas, #121212. Chromium draws a frame with no
 * background over an opaque canvas whenever the frame's color-scheme differs from its page's, so the phone's card page
 * must wear each theme its body does. The real card page script, with stand-ins only for the phone's native answers.
 */

/** The card's surface in the captain's photo, which the body must let through. */
const CARD = "#322c4e";

const BODY = `<h3>Why</h3><p>The fork's Android check built a debug app but kept no file.</p>`;

/** The color-scheme the body's own document draws in now. */
function bodyScheme(): Promise<unknown> {
  return commands.evaluateInFrame(
    { title: "Card body" },
    (() => getComputedStyle(document.documentElement).colorScheme).toString(),
  );
}

/** The drawn color two pixels inside the body's top left corner, read from a screenshot: no style names the canvas. */
async function behindBody(): Promise<string> {
  const frame = document.querySelector<HTMLIFrameElement>("iframe");
  if (!frame) throw new Error("The card page drew no body");
  const shot = await page.screenshot({ element: frame, save: false });
  const bytes = Uint8Array.from(atob(shot), (character) => character.charCodeAt(0));
  const picture = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
  const canvas = new OffscreenCanvas(picture.width, picture.height);
  const context = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D;
  context.drawImage(picture, 0, 0);
  const [red, green, blue] = context.getImageData(2, 2, 1, 1).data;
  return `#${[red, green, blue].map((part) => (part ?? 0).toString(16).padStart(2, "0")).join("")}`;
}

test("a phone card's body stands on the card's own surface in a dark theme and in each theme after it", async () => {
  let drawn = 0;
  window.webkit = {
    messageHandlers: {
      cardHost: {
        async postMessage(message) {
          const { type } = message as { type: string };
          if (type === "drawn") drawn += 1;
          // The body holds no script, so native code has nothing to hash.
          return type === "hash" ? [] : null;
        },
      },
    },
  };
  await import("../../ios/Infinitary/CardRuntime/cardHost");
  document.body.style.cssText = `margin:0;background:${CARD}`;

  await window.phoneCard.mount({
    body: BODY,
    theme: "dark",
    colorTheme: "rose-pine",
    fill: [],
    readOnly: false,
    actions: [],
    width: "wide",
  });
  await expect.poll(() => drawn).toBeGreaterThan(0);
  expect(await bodyScheme()).toBe("dark");
  await expect.poll(behindBody).toBe(CARD);

  // The iPhone app keeps the page and tells it each new theme.
  window.phoneCard.theme("light", "rose-pine-dawn");
  await expect.poll(bodyScheme).toBe("light");
  await expect.poll(behindBody).toBe(CARD);
  window.phoneCard.theme("dark", null);
  await expect.poll(bodyScheme).toBe("dark");
  await expect.poll(behindBody).toBe(CARD);
});
