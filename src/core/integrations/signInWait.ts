import { randomUUID } from "node:crypto";
import * as m from "@shared/i18n/messages.generated";
import { SIGN_IN_WAIT_MS } from "@shared/integrations";

/**
 * The one sign-in waiting for the person's browser, which every way in -
 * an addition, a sign-in and a sign-in again - shares, so a second wait
 * ends the first; `IntegrationsService` holds the only one and shows its
 * page in the view.
 */
export class IntegrationSignInWait {
  /** The sign-in waiting for the person's browser, at most one at a time. */
  private signingIn: AbortController | undefined;
  /**
   * That sign-in's attempt, which Cancel and Open the page again may name so
   * they act on it alone: the window's own for an MCP server it adds, since
   * another window or a retry may start one for the same name meanwhile.
   */
  private signingInAttempt: string | undefined;
  /** The page that sign-in opened, when its kind says (an MCP server's), and how to open it again. */
  signInPage:
    | { name: string; attempt: string; page: string; again: () => Promise<void> }
    | undefined;

  constructor(private readonly changed: () => void) {}

  /**
   * One sign-in waiting for the person's browser, ending any before it;
   * the page it opens shows in the view until `done`.
   */
  waitForSignIn(name: string, attempt: string = randomUUID()) {
    this.signingIn?.abort();
    this.signInPage = undefined;
    const controller = new AbortController();
    this.signingIn = controller;
    this.signingInAttempt = attempt;
    // A page that shows an error and never comes back would otherwise hold
    // the wait, and the form's Connect, until the person cancels.
    let timedOut = false;
    const limit = setTimeout(() => {
      if (this.signingIn !== controller) return;
      timedOut = true;
      this.cancelSignIn();
    }, SIGN_IN_WAIT_MS);
    limit.unref?.();
    controller.signal.addEventListener("abort", () => clearTimeout(limit), { once: true });
    // The wait stops being this sign-in's to end: Cancel, the limit or
    // another sign-in no longer reach it. False when one already had.
    const settle = () => {
      clearTimeout(limit);
      if (this.signingIn !== controller || controller.signal.aborted) return false;
      this.signingIn = undefined;
      this.signingInAttempt = undefined;
      if (this.signInPage) {
        this.signInPage = undefined;
        this.changed();
      }
      return true;
    };
    return {
      /** The words an ended wait refuses with, or undefined while it was not ended. */
      ended: () =>
        controller.signal.aborted
          ? timedOut
            ? m.integrationsSignInTimedOut({ name })
            : m.integrationsSignInCancelled()
          : undefined,
      handle: {
        signal: controller.signal,
        opened: (page: { page: string; again: () => Promise<void> }) => {
          if (this.signingIn !== controller) return;
          this.signInPage = { name, attempt, ...page };
          this.changed();
        },
      },
      settle,
      done: () => void settle(),
    };
  }

  cancelSignIn(attempt?: string): void {
    if (attempt !== undefined && this.signingInAttempt !== attempt) return;
    this.signingIn?.abort();
    this.signingIn = undefined;
    this.signingInAttempt = undefined;
    if (this.signInPage) {
      this.signInPage = undefined;
      this.changed();
    }
  }
}
