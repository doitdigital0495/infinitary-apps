# Built-in read-only Mollie connector

Connecting Mollie at `https://mcp.mollie.com/mcp` pins read-only OAuth scopes, refuses any granted `.write` scope, and starts every non-read or unknown Mollie tool switched off.
`IntegrationActionView` may carry an optional `tool` field for `startsOff` actions (stripped for views that do not list this change), and `inf:integrations:configure` accepts an optional `actionTools` map binding switches to the displayed tool identity.
A view's `ThisMac` says `mollieConnector` when its home lists this change.
An older home would connect Mollie's address without the read-scope lock, so a window whose home does not list this change hides the Mollie chip.
