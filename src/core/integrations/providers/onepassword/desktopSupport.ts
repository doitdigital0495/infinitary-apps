import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { hostPlatform } from "../../../platform";

export type OnePasswordDesktopState = "available" | "no-app" | "no-screen" | "deferred";

/**
 * Where 1Password's own app keeps the library the SDK's desktop sign-in loads.
 * The SDK searches the same places and has no way to ask which one it found,
 * so Settings repeats the list to say, before a person types anything, whether
 * their own account can be linked on this computer. The SDK's own load stays
 * the authority: this only words the refusal early.
 */
function libraryPaths(platform: NodeJS.Platform, home: string): string[] {
  switch (platform) {
    case "darwin":
      return [
        "/Applications/1Password.app/Contents/Frameworks/libop_sdk_ipc_client.dylib",
        join(home, "Applications/1Password.app/Contents/Frameworks/libop_sdk_ipc_client.dylib"),
      ];
    case "linux":
      return [
        "/usr/bin/1password/libop_sdk_ipc_client.so",
        "/opt/1Password/libop_sdk_ipc_client.so",
        "/snap/bin/1password/libop_sdk_ipc_client.so",
      ];
    case "win32":
      // i18n-exempt: install paths the SDK searches, never shown
      return [
        join(home, "AppData/Local/1Password/op_sdk_ipc_client.dll"),
        "C:/Program Files/1Password/app/8/op_sdk_ipc_client.dll",
        "C:/Program Files (x86)/1Password/app/8/op_sdk_ipc_client.dll",
        join(home, "AppData/Local/1Password/app/8/op_sdk_ipc_client.dll"),
      ];
    default:
      return [];
  }
}

/**
 * Whether 1Password's approval prompt can appear on this computer: its app is
 * installed, and a screen exists for the prompt. A Linux computer with neither
 * `DISPLAY` nor `WAYLAND_DISPLAY` has no screen to show it on; macOS and
 * Windows always have one when a person is signed in.
 */
export async function onePasswordDesktopState(
  options: {
    platform?: NodeJS.Platform;
    env?: Readonly<Record<string, string | undefined>>;
    exists?: (path: string) => boolean;
    home?: string;
    /** Whether a person's own session has a screen, asked only on Linux (src/main/host/sessionScreen.ts). */
    screen?: () => Promise<boolean>;
    /**
     * Whether a link can name its field and section by stable 1Password ids. The SDK
     * gives those ids only together with the values (`items.get`), and a link may not
     * read values before an approved use, so nothing in a release supplies this yet:
     * own-account linking is not offered on any platform. No release sets this: only
     * the unit test does, and the stand-in clients override the state instead.
     */
    fieldIds?: boolean;
  } = {},
): Promise<OnePasswordDesktopState> {
  const platform = options.platform ?? hostPlatform();
  const exists = options.exists ?? existsSync;
  const env = options.env ?? process.env;
  // Checked first so the note names the real reason: installing the app or adding a
  // screen would still leave own-account linking off. A Mac stays on the service account
  // regardless, since the signed release loads no library signed by another team.
  if (platform === "darwin" || !options.fieldIds) return "deferred";
  if (!libraryPaths(platform, options.home ?? homedir()).some((path) => exists(path))) {
    return "no-app";
  }
  if (platform === "linux") {
    // A headless run points DISPLAY at a private display nobody sees, so its own
    // environment says nothing; the session's screen, read before that, does.
    const seen = options.screen
      ? await options.screen()
      : Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
    if (!seen) return "no-screen";
  }
  return "available";
}
