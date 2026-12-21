/**
 * The channels a window answers on this computer instead of asking the first mate it shows:
 * this computer's own look and its own installed app. They sit apart from `ViewBackend` because
 * the window beside this computer's own first mate answers its own app the same way.
 */
import type { UpdateChecker } from "@core/update/updateChecker";
import { HERE } from "@shared/deviceNames";
import { type CoreInvokeChannel, parseInvokeRequest } from "@shared/ipc";
import type { ViewLook } from "./viewLook";

/** Channels answered from this Mac's own look. */
export const OWN_LOOK = new Set<CoreInvokeChannel>([
  "inf:shell:preferences",
  "inf:settings:appearance:get",
  "inf:settings:appearance:set",
  "inf:settings:layout:get",
  "inf:settings:layout:set",
]);

/**
 * What a window beside this computer's own first mate asks of that first mate
 * while it shows another: its look, and the list of own styles and themes
 * that look shows, so Remove acts on the list Settings lists
 * (docs/view.md, "Several first mates").
 */
export const WINDOW_LOOK = new Set<CoreInvokeChannel>([
  ...OWN_LOOK,
  "inf:settings:own-list:get",
  "inf:settings:own-list:remove",
]);

/** Channels about the app installed on this Mac: its update notice and release page. */
export const OWN_APP = new Set<CoreInvokeChannel>([
  "inf:update:status",
  "inf:update:check",
  "inf:update:channel",
  "inf:update:open-release",
  "inf:update:install",
  "inf:update:later",
  "inf:update:password-free-off",
]);

export function answerOwnLook(
  look: ViewLook,
  channel: CoreInvokeChannel,
  rawArgs: unknown[],
): unknown {
  switch (channel) {
    case "inf:shell:preferences":
      return look.get();
    case "inf:settings:appearance:get":
      return look.get().appearance;
    case "inf:settings:layout:get":
      return look.get().layout;
    case "inf:settings:appearance:set": {
      const [appearance] = parseInvokeRequest("inf:settings:appearance:set", rawArgs);
      return look.setAppearance(appearance);
    }
    case "inf:settings:layout:set": {
      const [layout] = parseInvokeRequest("inf:settings:layout:set", rawArgs);
      return look.setLayout(layout);
    }
    default:
      throw new Error(`${channel} is not ${HERE.this}'s own.`);
  }
}

export async function answerOwnApp(
  updates: UpdateChecker,
  channel: CoreInvokeChannel,
  rawArgs: unknown[],
): Promise<unknown> {
  switch (channel) {
    case "inf:update:channel": {
      const [next] = parseInvokeRequest("inf:update:channel", rawArgs);
      if (!updates.setChannel)
        throw new Error("This installation does not support changing its update channel here.");
      return updates.setChannel(next);
    }
    case "inf:update:status":
      return updates.getStatus();
    case "inf:update:check":
      return updates.checkNow();
    case "inf:update:open-release":
      await updates.openReleasePage();
      return { ok: true };
    case "inf:update:install": {
      // An Update now from an older view waits as Update does: the checker reads only the yes to
      // updates with no password, which this computer's own window alone gives.
      const [options] = parseInvokeRequest("inf:update:install", rawArgs);
      return updates.install(options);
    }
    case "inf:update:later":
      return updates.later?.() ?? updates.getStatus();
    case "inf:update:password-free-off":
      return updates.passwordFreeOff?.() ?? updates.getStatus();
    default:
      throw new Error(`${channel} is not ${HERE.this}'s own.`);
  }
}
