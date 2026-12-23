import { ForgeError } from "../../forge";

/**
 * A commit's JSON body as the form fields Bitbucket takes it in
 * (docs/integrations.md, "Bitbucket"): each text field once, and a list as
 * one field per item.
 */
export function formOf(body: string): FormData {
  const form = new FormData();
  const parsed: unknown = JSON.parse(body);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
    // i18n-exempt: served to the crewmate in the gateway's answer
    throw new ForgeError("refused", "A commit's body is a JSON object of its fields.", true);
  for (const [name, value] of Object.entries(parsed))
    for (const item of Array.isArray(value) ? value : [value]) {
      if (typeof item !== "string")
        // i18n-exempt: served to the crewmate in the gateway's answer
        throw new ForgeError("refused", `${name} must be text, so nothing was sent.`, true);
      form.append(name, item);
    }
  return form;
}
