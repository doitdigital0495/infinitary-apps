# integration-add names ClickUp's built-in setup

The built-in ClickUp connector (INA-232 approved plan, part clickup-builtin): the first mate's `integration-add` opens ClickUp's setup on a card and never starts a sign-in.
ClickUp connects with the person's own personal API token, typed into a secret field in Settings, so its card opens the ClickUp setup there, not an OAuth flow or the MCP form.

What the first mate is now told, in `integration-add`'s line (its one home):

- `clickup` is the built-in kind for ClickUp.
- The captain's click opens Settings → Integrations at the ClickUp setup, beside Slack's, Outlook's and Bank's setups.

No other sentence changes; the line grows by about 12 tokens.

The one altered served sentence, marked:

- Kept, meaning unchanged and widened: "Connect an integration when asked (kind: github, gitlab, github-enterprise, google for Gmail, Calendar, Drive, Docs and Sheets, bank for read-only bank accounts, inbox for the Infinitary command, … at the Bank setup, or at the MCP form filled in." now reads "… bank for read-only bank accounts, clickup for ClickUp, inbox for the Infinitary command, … at the Bank setup, at the ClickUp setup, or at the MCP form filled in."
