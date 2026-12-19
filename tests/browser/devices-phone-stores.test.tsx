import * as m from "@shared/i18n/messages.generated";
import { phoneAppStores } from "@shared/sitePages";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { PhoneStores } from "../../src/renderer/src/settings/DevicesLinks";
import "../../src/renderer/src/design/styles.css";
import "../../src/renderer/src/settings/devices.css";

/**
 * Get the app on the phone panel (`src/shared/contract-changes/android-system.md`;
 * design skill components/devices/PhoneView): the plan's android-contract part
 * offers Google Play beside the App Store, and the captain chose to show it
 * only once the listing is live, so this draws the panel with a listing
 * address passed in.
 *
 * A phone that already holds the app scanned the App Store code inside it and
 * read that the link is damaged, so each layout names the phone its code is
 * for and sends a phone with the app on to I have the app.
 */

const HAVE_APP = "If Infinitary is already on your phone, press I have the app.";

function sayLines(mount: HTMLElement) {
  return [...mount.querySelectorAll(".fm-devices-panel-say")].map((say) => say.textContent);
}

const PLAY = "https://play.google.com/store/apps/details?id=com.example.app";

function draw(stores: ReturnType<typeof phoneAppStores>) {
  const mount = document.createElement("div");
  mount.style.width = "900px";
  document.body.append(mount);
  const root = createRoot(mount);
  act(() => root.render(<PhoneStores stores={stores} />));
  return {
    mount,
    close: () => {
      act(() => root.unmount());
      mount.remove();
    },
  };
}

test("with a Google Play listing, Get the app shows both stores' codes side by side, App Store first", () => {
  const { mount, close } = draw(phoneAppStores(PLAY));
  try {
    expect(sayLines(mount)).toEqual([
      "Scan a code with your phone’s camera to get Infinitary: the App Store for an iPhone or iPad, Google Play for an Android phone.",
      HAVE_APP,
    ]);
    const stores = [...mount.querySelectorAll<HTMLElement>("[data-phone-store]")];
    expect(
      stores.map((store) => ({
        store: store.dataset.phoneStore,
        label: store.querySelector("[data-phone-code]")?.getAttribute("aria-label"),
        caption: store.querySelector("figcaption")?.textContent,
      })),
    ).toEqual([
      { store: "app-store", label: m.settingsDevicesPhoneAppCodeLabel(), caption: "App Store" },
      {
        store: "google-play",
        label: m.settingsDevicesPhonePlayCodeLabel(),
        caption: "Google Play",
      },
    ]);
    const [apple, play] = stores.map((store) =>
      (store.querySelector("[data-phone-code]") as HTMLElement).getBoundingClientRect(),
    );
    if (!apple || !play) throw new Error("two codes were not drawn");
    expect(play.top).toBe(apple.top);
    expect(play.left).toBeGreaterThanOrEqual(apple.right);
  } finally {
    close();
  }
});

test("with no Google Play listing, Get the app shows the App Store's code alone, for an iPhone or iPad", () => {
  const { mount, close } = draw(phoneAppStores(null));
  try {
    expect(sayLines(mount)).toEqual([
      "Scan this code with an iPhone’s or iPad’s camera to get Infinitary from the App Store.",
      HAVE_APP,
    ]);
    expect(mount.querySelector("[data-phone-store]")).toBeNull();
    expect(
      [...mount.querySelectorAll("[data-phone-code]")].map((code) =>
        code.getAttribute("aria-label"),
      ),
    ).toEqual([m.settingsDevicesPhoneAppCodeLabel()]);
  } finally {
    close();
  }
});
