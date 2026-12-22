# Integrations are listed by group, then by name, then one action whole

Part 1 of INA-426's approved plan, built on the captain's Approve and build ("I want it much more detailed"): connectors are getting many small actions in place of a few broad ones, and the old list named every action with its required inputs.
The first mate's `integrations` tool now answers in three steps: bare, how many actions each group has at each rule; with `name`, one integration's actions by name; with the new `action` too, that one's input schema.
An unsafe data reader's tool of the same name and a crewmate's command (`show <name> <action>`) answer the same way.
A name a broad action had before it was split still works and follows the rule of the one smaller action the call means; the answers say so when it is met, so no fixed text does.
Its homes are `INTEGRATIONS_TOOL_DESCRIPTION`, `READER_INTEGRATIONS_TOOL_DESCRIPTION` and `CREWMATE_INTEGRATIONS_LINE`.
The first mate's fixed context grows by about 25 tokens: 15 words in the description and one optional parameter.

The altered served sentences:

1. First mate, `integrations`, kept (says all it did): "List integrations the captain connected outside their projects; with name, one's actions: effect, rule (allow runs, ask waits for their click, never is off) and input schema; ..." is now "List integrations the captain connected outside their projects, counting each group's actions by rule (allow runs, ask waits for their click, never is off); with name, one's actions by name; with action too, that one's input schema; ...".
2. Reader, `integrations`, kept (says all it did): "With name, one's actions: effect, rule as it holds for you (...) and input schema." is now "It counts each group's actions by the rule as it holds for you: .... With name, one's actions by name; with action too, that one's input schema."
3. Crewmate's integrations line, kept: "`show <name>` for one's actions, and" is now "`show <name>` for one's actions, `show <name> <action>` for one action's input, and".
