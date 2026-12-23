# Built-in Rentman connector

Connecting Rentman at `https://mcp.rentman.net/mcp` shows actions the app names itself, such as `read_projects` and `set_project_status`, in place of Rentman's per-tool actions, which each mix reads and writes.
`read`, `change`, `remove` and `report`, the four broad actions the row first had, are still taken as old names for them; `IntegrationActionView` and the integrations requests keep their shapes.
A row already saved at Rentman's address shows the app's actions as soon as its home lists this change, with its sign-in kept and its per-tool rules and yeses ended.
A view's `ThisMac` says `rentmanConnector` when its home lists this change.
An older home would list Rentman's per-tool actions, so a window whose home does not list this change hides the Rentman chip.
