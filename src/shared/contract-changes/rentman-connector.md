# Built-in Rentman connector

Connecting Rentman at `https://mcp.rentman.net/mcp` shows the row's four effect actions, `read`, `change`, `remove` and `report`, in place of Rentman's per-tool actions, which each mix reads and writes.
Each of the first three takes `resource` (the Rentman tool) and `action` (its verb) in its input; `IntegrationActionView` and the integrations requests keep their shapes.
A row already saved at Rentman's address shows the four actions as soon as its home lists this change, with its sign-in kept and its per-tool rules and yeses ended.
A view's `ThisMac` says `rentmanConnector` when its home lists this change.
An older home would list Rentman's per-tool actions, so a window whose home does not list this change hides the Rentman chip.
