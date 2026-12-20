/**
 * What the view backend's test files share: the views a test made, which each file's own
 * afterEach disposes, and the update checker no test there uses.
 */
import type { UpdateChecker } from "@core/update/updateChecker";
import type { ViewBackend } from "./viewBackend";

export const views: ViewBackend[] = [];

const notUsed = (action: keyof UpdateChecker) => () => {
  throw new Error(`The update checker's ${action} is not used by this test.`);
};

/**
 * This Mac's own update checker, which no test here uses: a test that reaches one of its actions
 * fails saying so. It has no `follow`, `installFollowed` or `unfollow`, like a copy that cannot
 * follow the other Mac's version, because every view's dispose calls `unfollow` when it is there.
 */
export const unusedUpdates: UpdateChecker = {
  getStatus: notUsed("getStatus"),
  checkNow: notUsed("checkNow"),
  setChannel: notUsed("setChannel"),
  openReleasePage: notUsed("openReleasePage"),
  install: notUsed("install"),
  later: notUsed("later"),
};
