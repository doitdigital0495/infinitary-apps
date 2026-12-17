# Built-in local Outlook read-and-draft connector

`inf:integrations:add` accepts the built-in local Outlook connector (`infinitary-outlook-mcp --tenant <tenantId>` or `infinitary-outlook-mcp --personal`) with a public Microsoft Entra client ID in `app` and no client secret.
A view's `ThisMac` says `outlookConnector` when its home lists this change.
An older home does not recognize `infinitary-outlook-mcp` and would try to launch it from the search path, so a window whose home does not list this change hides the Outlook chip.
