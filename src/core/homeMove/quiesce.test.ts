import { describe, expect, it, vi } from "vitest";
import { quiesceServices as services } from "../../../tests/helpers/quiesceServices";
import { quiesce } from "./wiring";
import { HOME_MOVE_WORDS } from "./words";

/**
 * Intent: the move's last copy waits for an allowance reading already inside
 * the sensor, and is withheld (the stop throws, so the move fails and the
 * first mate starts again) when that reading outlasts the quota stop's limit.
 */
describe("the move's stop", () => {
  it("does not return while a reading is still inside the sensor", async () => {
    let finish: (quiet: boolean) => void = () => {};
    const stopped = quiesce(
      services(() => new Promise<boolean>((resolve) => (finish = resolve))),
      () => {},
    );
    let returned = false;
    void stopped.then(() => (returned = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(returned).toBe(false);
    finish(true);
    await expect(stopped).resolves.toBeUndefined();
  });

  it("throws, so no copy is sent, when the reading outlasted the quota stop's limit", async () => {
    await expect(
      quiesce(
        services(async () => false),
        () => {},
      ),
    ).rejects.toThrow(HOME_MOVE_WORDS.quotaNotQuiet());
  });
});
