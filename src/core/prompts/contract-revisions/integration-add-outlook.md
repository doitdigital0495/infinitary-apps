# integration-add names Outlook's built-in setup

The approved Outlook read-and-draft connector plan (SCR-149 / INA-37): the first mate's `integration-add` opens Outlook's guided setup on a card and never starts a sign-in.
Outlook signs in through a public Microsoft Entra app registered in the person's own tenant or Microsoft account, so its card opens Outlook's setup in Settings, not the MCP form.

What the first mate is now told, in `integration-add`'s line (its one home):

- Outlook's built-in local connector is `mcp` with runs `infinitary-outlook-mcp`.
- The captain's click opens Outlook's setup for it, beside Slack's setup and the existing places the click opens.

No other sentence changes; the line grows by about 12 tokens.

The one altered served sentence, marked:

- Kept, meaning unchanged and widened: "Connect an integration when asked (kind: … Slack's being https://mcp.slack.com/mcp; optional host): … at Slack's setup, or at the MCP form filled in." now reads "… Slack's being https://mcp.slack.com/mcp and Outlook's being infinitary-outlook-mcp; optional host): … at Slack's or Outlook's setup, or at the MCP form filled in."
