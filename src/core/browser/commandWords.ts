/**
 * The words a crewmate reads name its browser by the command it runs
 * (docs/task-browser.md, "What a crewmate has"): `infinitary-browser-axi` in its
 * shell. Every answer, refusal and wake that says how to look again, open a
 * page or stop the browser names the command from here, so the name has
 * one owner.
 */

/** The task browser's command on a crewmate's search path (docs/axi-commands.md). */
export const BROWSER_COMMAND = "infinitary-browser-axi";

export function browserCommand(args?: string): string {
  return `\`${args ? `${BROWSER_COMMAND} ${args}` : BROWSER_COMMAND}\``;
}

/**
 * What a crewmate is told if a site still asks for a sign-in after the captain
 * let it use a kept login: type it with `signin` rather than ask for a sign-in
 * card (docs/task-browser.md, "A kept login").
 */
export function keptLoginEndedWords(site: string): string {
  // i18n-exempt: served to the crewmate's model, never shown to a person
  return `If the page shows its sign-in form, run ${browserCommand("signin")} to type the login the captain kept for ${site}; ask them on a card only if that fails.`;
}
