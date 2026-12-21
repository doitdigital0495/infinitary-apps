import { formatNumber } from "./i18n/format.ts";
import * as m from "./i18n/messages.generated.ts";

/**
 * The ask card's own words (INF-4239, direction A; INF-5516's plan): Add
 * and Save, never Keep, in the person's language. Its title names the
 * secrets alone; who asks is said under the reason.
 */
export const SECRET_ASK_CARD_WORDS = {
  /** One or two secrets by name, more by count; Replace when every secret on the card replaces a saved one. */
  title: (names: readonly string[], replace: boolean) => {
    const [first = "", second = ""] = names;
    if (names.length > 2)
      return replace
        ? m.secretsAskReplaceMany({ count: names.length })
        : m.secretsAskTitleMany({ count: names.length });
    if (names.length === 2)
      return replace
        ? m.secretsAskReplaceTwo({ first, second })
        : m.secretsAskTitleTwo({ first, second });
    return replace
      ? m.secretsAskReplaceOne({ name: first })
      : m.secretsAskTitleOne({ name: first });
  },
  /** Under the reason: who wrote it, the task by its title. */
  asked: (task: string | null) =>
    task ? m.secretsAskAskedTask({ task }) : m.secretsAskAskedFirstMate(),
  /** The heading over the asker's how-to. */
  how: (many: boolean) => (many ? m.secretsAskHowMany() : m.secretsAskHowOne()),
  /** Under the how-to: who wrote it, and to check each address. */
  by: (task: string | null) => (task ? m.secretsAskByCrewmate() : m.secretsAskByFirstMate()),
  /** Beside a field's name: the place it is saved under, and the version it replaces. */
  place: (place: string) => m.secretsAskPlace({ place }),
  replaces: (version: number) => m.secretsAskReplaces({ version: formatNumber(version) }),
  get placeholder() {
    return m.secretsAskPlaceholder();
  },
  /** Under the fields: where each value goes, and what the crew gets. */
  note: (many: boolean) => (many ? m.secretsAskNoteMany() : m.secretsAskNoteOne()),
  /** The fields' group, for screen readers. */
  get fields() {
    return m.secretsAskFields();
  },
  /** Shown only where the window draws no field: an older window or phone. */
  get elsewhere() {
    return m.secretsAskElsewhere();
  },
  save: (many: boolean) => (many ? m.secretsAskSaveMany() : m.secretsAskSaveOne()),
  get dontSave() {
    return m.secretsAskDontSave();
  },
  get unlock() {
    return m.secretsAskUnlock();
  },
  /** Save's answer when storage was locked: the card itself then says why and offers Unlock. */
  get notSaved() {
    return m.secretsAskNotSaved();
  },
  /**
   * The warning at the top of a card while storage is locked, which holds
   * Unlock instead of Save (`still` after an Unlock that left it locked). On a
   * Mac the Keychain's Allow reads an item once and keeps no trust, so only
   * Always Allow opens Secrets.
   */
  lock: (still: boolean, mac: boolean) => ({
    title: still ? m.secretsAskStillLockedTitle() : m.secretsAskLockedTitle(),
    how: still
      ? SECRET_ASK_CARD_WORDS.stillLocked(mac)
      : mac
        ? m.secretsAskLockedHowMac()
        : m.secretsAskLockedHow(),
  }),
  /**
   * The warning and button while the store lacks what a first key needs
   * (docs/secrets.md, "When the store needs setting up"), on the card and in
   * Settings: Set up keyring makes a missing keyring through the store's own
   * prompt; with no store, the words name what to install and Check again
   * reads it once more. `still` after a press that left it missing.
   */
  setup: (setup: "no-keyring" | "no-store", still: boolean) =>
    setup === "no-keyring"
      ? {
          title: still ? m.secretsAskStillNoKeyringTitle() : m.secretsAskNoKeyringTitle(),
          how: still ? m.secretsAskStillNoKeyringHow() : m.secretsAskNoKeyringHow(),
          button: m.secretsAskSetUpKeyring(),
        }
      : {
          title: still ? m.secretsAskStillNoStoreTitle() : m.secretsAskNoStoreTitle(),
          how: m.secretsAskNoStoreHow(),
          button: m.secretsAskCheckAgain(),
        },
  /**
   * The card's notice in place of Unlock or Set up keyring where the first
   * mate's computer has no screen for the store's prompt.
   */
  noScreen: (computer: string) => m.secretsAskNoScreen({ computer }),
  /** What to do after an Unlock that left storage locked, on the card and in Settings. */
  stillLocked: (mac: boolean) => (mac ? m.secretsAskStillLockedMac() : m.secretsAskStillLocked()),
  get recovery() {
    return m.secretsAskRecovery();
  },
  get unavailable() {
    return m.secretsAskUnavailable();
  },
  get stale() {
    return m.secretsAskStale();
  },
  get empty() {
    return m.secretsAskEmpty();
  },
  get closed() {
    return m.secretsAskClosed();
  },
  get gone() {
    return m.secretsAskGone();
  },
  /** The line a seen card keeps once its ask ended. */
  get ended() {
    return m.secretsAskEnded();
  },
};
