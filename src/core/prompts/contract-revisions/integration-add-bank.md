# integration-add names Bank's built-in setup

The built-in read-only Bank accounts connector (INA-101 approved plan, part 2, built in INA-105): the first mate's `integration-add` opens Bank's guided setup on a card and never starts a sign-in.
Bank connects through the person's own Enable Banking restricted-mode application and bank authorization, so its card opens the Bank setup in Settings, not a direct OAuth flow or the MCP form.

What the first mate is now told, in `integration-add`'s line (its one home):

- `bank` is the built-in kind for read-only bank accounts.
- The captain's click opens Settings → Integrations at the Bank setup, beside Slack's and Outlook's setups and the existing places the click opens.

No other sentence changes; the line grows by about 12 tokens (`node scripts/served-sentences.ts` reported 0 removed or altered sentences in the fixed prompt/tool snapshot).

The one altered served sentence, marked:

- Kept, meaning unchanged and widened: "Connect an integration when asked (kind: github, gitlab, github-enterprise, google for Gmail, Calendar, Drive, Docs and Sheets, inbox for the Infinitary command, or mcp with name and runs for a server that asks for a sign-in, Slack's being https://mcp.slack.com/mcp and Outlook's being infinitary-outlook-mcp; optional host): app_change puts up the captain's card, and their click opens Settings → Integrations with the sign-in started, at the command's switch, at Slack's or Outlook's setup, or at the MCP form filled in." now reads "… google for Gmail, Calendar, Drive, Docs and Sheets, bank for read-only bank accounts, inbox for the Infinitary command, … at Slack's or Outlook's setup, at the Bank setup, or at the MCP form filled in."
