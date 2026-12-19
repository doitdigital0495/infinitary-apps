import { describe, expect, it } from "vitest";
import { onePasswordDesktopState } from "./desktopSupport";

// Intent: Settings says, before anything is typed, whether 1Password's prompt can
// appear on the computer that keeps Secrets: its app is installed and a screen exists.
const LINUX_LIBRARY = "/opt/1Password/libop_sdk_ipc_client.so";

describe("onePasswordDesktopState", () => {
  it("is no-app when the app's library is in none of the places the SDK searches", async () => {
    expect(
      await onePasswordDesktopState({
        platform: "linux",
        env: { DISPLAY: ":0" },
        exists: () => false,
      }),
    ).toBe("no-app");
  });

  it("is no-screen on Linux with the app but neither a display nor a Wayland session", async () => {
    expect(
      await onePasswordDesktopState({
        platform: "linux",
        env: {},
        exists: (path) => path === LINUX_LIBRARY,
      }),
    ).toBe("no-screen");
  });

  it("is no-screen when only a headless run's private display is set and no session has a screen", async () => {
    expect(
      await onePasswordDesktopState({
        platform: "linux",
        env: { DISPLAY: ":99" },
        exists: (path) => path === LINUX_LIBRARY,
        screen: async () => false,
      }),
    ).toBe("no-screen");
  });

  it("is available with the app and a screen, and on a Mac with the app alone", async () => {
    expect(
      await onePasswordDesktopState({
        platform: "linux",
        env: { WAYLAND_DISPLAY: "wayland-0" },
        exists: (path) => path === LINUX_LIBRARY,
      }),
    ).toBe("available");
    expect(
      await onePasswordDesktopState({
        platform: "darwin",
        env: {},
        exists: (path) =>
          path === "/Applications/1Password.app/Contents/Frameworks/libop_sdk_ipc_client.dylib",
      }),
    ).toBe("available");
  });

  it("finds the Windows library under the person's own folder", async () => {
    expect(
      await onePasswordDesktopState({
        platform: "win32",
        env: {},
        home: "C:/Users/test",
        exists: (path) => path === "C:/Users/test/AppData/Local/1Password/op_sdk_ipc_client.dll",
      }),
    ).toBe("available");
  });
});
