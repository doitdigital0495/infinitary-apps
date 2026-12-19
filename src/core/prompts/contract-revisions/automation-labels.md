# The first mate labels automations through the catalog

The captain asked to group automations by labels or tags (the automation-labels part of the approved plan).
`app_change` gains one action over `inf:automation:list`, `automation-labels` (asked), in the existing `automation` area: it replaces one rule's labels by id, and `app_state` reads each rule's `labels` beside its name.
`schedule_prompt` gains an optional `labels` list for the rule it makes, its home the tool's own parameter.
The action's line says the limits (1 to 32 characters, ignoring case, at most 8), that a label change never raises the rule's revision or takes back a waiting run, and that it reaches a rule from a project file and the Heartbeat rule.
It says nothing about what a label means: moving a name's prefix into a label is the captain's ask, done by the first mate's judgment, never by code.
The fixed part grows by the action's line and the parameter's description, a few dozen tokens by the app's count.
