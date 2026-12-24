# Integrations

An integration is a connection to something outside the person's projects, signed in as the person, that the first mate, every crewmate, Automation and every panel can reach.
GitHub is the first kind, an MCP server the second, and Google, for Gmail, Calendar, Drive, Docs and Sheets, the third.
The captain's design is INF-775: one core primitive, a Settings tab, the same reach for the person and the first mate, and every agent reaching what is added.
The captain's principle of 2026-11-02 extends it to every surface: the first mate, a crewmate, Automation and every panel reach a service outside your projects through an integration, with the same connections, actions, rules and answers, and no surface brings its own sign-in, key or approval (`docs/principles.md`).

## The record

`IntegrationsService` (`src/core/integrations/service.ts`) is the one writer and the one door for every caller.
A row is one connection a kind's binding has now (`IntegrationBinding`, `src/core/integrations/binding.ts`): its id, who it is signed in as, its health, its actions, and the events it can tell.
Each action declares what it does to the world, `reads`, `changes` or `sends`, in its binding, never read off its name, and an input schema.
A kind connects once, as GitHub does, or many times, as MCP servers do; a kind added from a form (`add`) answers the new row's id.
The row's own settings - a name of the person's choosing, paused, and which actions are off - live in `userData/integrations/settings.json`, 0600 in a 0700 folder, written whole (`IntegrationSettingsStore`).
An automatic name repair keeps its previous name and the connection whose name it conflicted with (`renamed`) in the same store's `name-repairs.json`, until the person chooses a name themselves.
The explanation matches the resulting name; an older build still reads `settings.json` unchanged, and a name it changes cannot inherit stale words.
An older build reads at most 64 off actions in one entry and reads every saved setting as the defaults past that (`OLDER_BUILD_OFF_MAX`), while a connection may have 256 actions.
A connection that has had more off actions keeps its whole off list in the same store's `actions-off.json`, written before `settings.json`, which keeps its first 64; the store reads an action as off when either file has it off, and only while `settings.json` still has the connection.
No sign-in is kept there: a kind's sign-in stays with its own owner, and a key it signs in with is kept apart ("Keys").
Which connection each id stands for is the same store's `connections.json` ("Which connection").
The wire shape Settings draws and the first mate reads is `src/shared/integrations.ts`.

## Which connection

An id names a slot, not a connection: an MCP server's id comes from its name, and Google's and GitHub's are fixed, so a connection added after another was removed can have the same id.
The service gives each connection a reference the first time it sees it (`c-` and a random id) and keeps it in `userData/integrations/connections.json` beside the account the connection first answered for (INF-947, piece 1 of the INF-946 plan).
A rename, a renewal, a restart or signing in again as the same account keeps the reference.
Removing the connection through the service forgets it, so whatever comes next under that id gets a new one, and so does a connection that answers for another account than the one it was first signed in as.
An unreadable file reads as none, so every connection gets a new reference and nothing kept before is sent.
A kept ask carries the reference as `connection` (`IntegrationAsk`), and the captain's click runs it only while its id still stands for that connection: otherwise it is refused as removed or replaced, and an ask kept before references existed is refused as kept before the app could tell connections apart.
An Automation rule keeps it the same way (`docs/automation.md`, "Events").
Discovery gives each row's reference as `connection` (the roster, `show`), and a caller may pass it in place of a name to reach exactly that connection ("Names").

## Names

A name is how the person, the first mate and the crew reach a connection, so the service is the one owner of every name and id (INF-946, piece 2; the captain's approval extends INF-882's rule to every kind).
Within the service, `connectionNames.ts` holds pending names, repairs clashes and compares names for lookups; connection references are reconciled by `connectionRows.ts`.
Names compare ignoring case and surrounding spaces, and one compared form belongs to one holder: a row's name, a row's id, a name or id an addition or sign-in is waiting on, or a reserved identity's names while it is signed out.
A kind with one connection declares its identity (`IntegrationBinding.identity`): GitHub and Google do, so their id, default name and saved custom name stay theirs even while signed out.
Adding, signing in, renaming and restoring a default name all run the same check, and a new name that another holds is refused in words; so is a name shaped like a reference.
An addition holds its name, and every id its binding tries (`add`'s `claim`), before it waits on the place, and a sign-in holds the name its row will take while the browser is open; each lets go when it is published, fails or is cancelled (INF-948), so two overlapping additions never publish the same name or id.
A name that clashes anyway - saved by an older version, or a sign-in that arrived outside the service, such as GitHub's - is repaired before any view, roster or lookup escapes, the captain's automatic distinct name with an explanation.
An identity's names stay with it; otherwise a name stays with the row whose id sorts first and an id with its row, never with whichever row a binding lists first.
The renamed row takes its kind's name after the old one when the holder is another kind (Google MCP server), or its own id in brackets when the holder is the same kind (Notes (mcp-notes-2)), with a number if that is taken too, within the published name size.
Only the name changes: ids, references, paused state, disabled actions, keys, event rules and kept requests stay attached to the same connection.
A lookup by reference reaches only that connection, and a reference whose connection was removed or replaced is refused, never looked up again as a name.
Anything else is a name or an id, and reaches a row only when exactly one row answers to it; otherwise it is refused with the candidates and their references.

## What an integration can tell

A connection may declare events (`IntegrationEventSpec`): a name, a few plain words for what happens ("A message arrives"), a description, and `every`, how often the app looks, in the one tick's minutes.
An event marked `shared` splits that `every` among all its turned-on rules that look, each looking every `every` times n minutes, for an event whose looks spend one daily allowance at the service (Gmail's `message_received`).
Events are per connection, since an MCP server's differ from server to server.
Its binding's `look` answers what arrived since a cursor and the cursor to look from next; with no cursor it answers where now is and nothing else, and a cursor it lost answers `resynced`.
Each item is its id there and the kind's one-line typed summary, never its body.
Automation reads these to fire a rule (`docs/automation.md`, "Events"); `show` lists them, and the integrations view carries them for the When choice.
GitHub declares three, about its workflow runs and its releases ("GitHub's events"), and a Slack row three, about its messages ("Slack's events").
An event may declare closed string filter fields (`filters`), with a name, label and optional default value; discovery lists them, the shared Automation editor draws them, and the saved rule passes only declared fields back to the binding.
A field marked `required` is one the binding cannot look without, such as GitHub's repository: the Scheduler refuses a rule that leaves it empty, and discovery says so.
An event may also declare `checkFilter`, which reads a rule's whole filter and answers why it cannot be saved, or nothing: the Scheduler refuses the save with those words, as Gmail's `message_received` does for search words that would leave the look's parentheses.

## A stand-in

An unpackaged run that names a folder in `INFINITARY_STAND_IN_INTEGRATION` connects the stand-in (`providers/standIn.ts`), which tells `item_arrived` for each line added to that folder's `items.jsonl`, `{"id": ..., "summary": ...}`.
Its one action, `count_items`, reads how many items the file holds, so a run can raise and allow an approval card.
Its folder's `notes.txt` adds the notes' actions (`providers/standInNotes.ts`), `broad` as three broad ones or `split` as the ten they become in three groups, so a run can choose for a group and carry a choice over ("Splitting an action"); each of those that runs is a line in the folder's `ran.jsonl`.
It has no sign-in, and a packaged build never connects it.

## The rules

Every action of every new or existing connection starts at Asks you (`ask`), including reads (the captain's accepted INF-950 plan), except where the connection's place asks the person itself.
Always allowed (`allow`) runs it without a card; Off (`never`) refuses it.
A binding whose place puts its own question to the person before reading or changing what others own or see declares it (`IntegrationBinding.asksItself`: the place's name and the effects it asks about); Google does, with reads and changes, and GitHub and MCP servers do not, since no MCP server's question is relayed (INF-10361, the captain's answer "Reads and changes: Infinitary asks only before sends").
Those actions start at Always allowed on new and existing connections, drawn in Settings as Google asks, so Infinitary shows no card and Google's question ("Google") is the only one; there is no new rule value.
The card that hands the captain to Settings to connect Google says Google asks before reads and changes and Infinitary before each send, where every other kind's says each action asks until Always allow.
An action the person sets to Asks you stays there: `chosen-asks.json` keeps that choice by connection reference and action (`placeAsks.ts`), Always allowed drops it, a removed or replaced connection's choices go with it, and an unreadable file leaves every such action asking.
A call to such a place carries the agent's reason whatever its rule, since the place's question shows it; a call with none is refused before anything is sent, except a panel's, whose reason is its manifest's.
Agents see every action and its state, including Off actions.
A call at Asks you must carry a reason; without one the service refuses it and asks for the reason.
The service keeps its exact checked input as an `IntegrationAsk` on the crewmate's task and raises its own card from typed facts: caller, action, description, effect, exact input and the reason marked as the crewmate's words.
The first mate's calls follow the same rule (INF-1108): it has no task, so its card is a host card with no task, the host files that card's own row (`TaskService.capture.fileHostCardTask`), and the ask, marked `by: "firstmate"`, waits on it with the reason marked as the first mate's words.
The buttons are Always allow, Only this time and Not now; reads highlight Always allow, while changes and sends highlight Only this time.
Always allow runs the call and saves what its card offered (`IntegrationAsk.always`): the whole action's grant for a read, an action whose kind names no place, or an ask kept before INF-7339 piece 2; Only this time runs it once and leaves Asks you; Not now refuses the call without running it.
A change or send whose kind names its place offers Always allow here instead (INF-7339 piece 2, the captain's pick "The same place only; the whole action stays a Settings choice"): it keeps a lasting yes for that connection, action and place, which any task, the first mate and a panel then run inside without a card.
A forge's removal and a change to a project's own path offer no lasting yes, and a click of Always allow on one is refused (`lastingYes`, `src/core/integrations/yeses.ts`); outside a project, Always allow here keeps the same kind of request to that address, its method and path without the query, as its place.
A crewmate's ask also offers Allow for this task, between Only this time and Always allow (INF-2993).
It covers the same action in the same place, which the kind reads from the call's checked input (`IntegrationActionSpec.scope`, `src/core/integrations/scopes.ts`).
A forge's change (GitHub, GitHub Enterprise, GitLab, Bitbucket and Bitbucket Data Center) is one named action ("A forge's named actions") in one of four places (INF-7339 piece 1, `ForgePlace`): its POST, PATCH and PUT inside one project; its DELETE inside it; the project's own path, with its exact method; and a path outside a project, or one with a dot segment or an escaped slash that could leave it, exactly as written without its query.
A project is a repository (`/repos/{owner}/{repo}`, `/repositories/{workspace}/{repo}`, `projects/{KEY}/repos/{slug}`, in lower case) or a GitLab project (`/projects/{id}`); a read keeps one method in one project.
The keys inside a project begin with a word no older key has (`changes`, `removals`, `project`), so a yes kept before them covers no call it did not cover then.
A crewmate's card that offers Allow for this task is drawn in the captain's language with its answer beside the footer (the captain's pick "Answer in the footer"): rows name the project, the action's name with the request in plain words under it (Add or change and the path inside the project) and the crewmate's reason; the exact call, the action's description and the sign-in line fold under The whole request, so no method or request text shows until it opens.
A list under the rows gives each yes one line on how far it reaches, in the order of a change card's keys (⌘1 to ⌘3): Only this time, this one request; Allow for this task, this action anywhere in this project, the same kind of request to the project itself, or to this address; Always allow here, the same from any task until removed in Settings, or Always allow, every use of the action, on an ask whose card keeps the whole action.
One muted line says anything else still asks; a removal's card is titled apart (Allow a removal on GitHub?).
Calendar's `create_event` and `update_event` use the calendar, primary when omitted, and whom `send_updates` notifies; Gmail's `send_message` uses its recipients, to and cc together in any order.
An invitation uses its guests, event and notifications, and an answer to one its event, answer and notifications, so a yes to accept covers no decline; a share uses the file, whom it is for, the role and when it ends; a comment's reply uses its thread; and an action that starts off uses the one message, conversation, event, file or spreadsheet it names.
Every other action, and every MCP server's, is covered whole on its connection, except Slack's channel actions and Rentman's `other_change`, which cover one channel or one call.
The choice runs the call and keeps an `IntegrationAllowance` on the task (`delivery.integrationAllowances`), bound to the connection reference, the action's signature and the action's rule mark (`rule-marks.json`, renewed by every change of the action's rule or switch, Always allow's click included).
The crewmate's later call that one covers runs at once, after the Off, input and key checks, and every ask of that task already waiting inside it on a card that is up, the card that comes up after the click included, runs on the same click, leaving its card; an ask on a card still waiting its turn waits for that card.
A crewmate's call that no yes covers may still run once when the person turned on Screen approval requests ("Inside a job you allowed").
The task's timeline keeps one line naming the allowance, and `write-answered` tells the crewmate what it covers.
A close drops the task's allowances; turning the action off, changing its rule, replacing the connection or changing the action ends them too.
The first mate's and a panel's asks belong to no task and offer no task yes; their Always allow keeps what a crewmate's would: Always allow here with one line naming its place, such as This action in octo/meterlab, the whole action on a read or an action with no place, or, where no lasting yes is offered, nothing, leaving Only this time and Not now.
A view older than major 15 that does not list the historical `integration-task-allow` change reads the choices strictly, so the home leaves this button out of the cards it sends that view.
A crewmate's ask that arrives while an unanswered approval card of its task waits for the same connection joins that card instead of raising its own (INF-2993 piece 2): the ask names the card (`IntegrationAsk.card`), and the card is revised in place to list every waiting ask on it, in the order they arrived, marking the rows that joined in that revision.
Each row leads with the ask's action and its exact input, then the crewmate's reason, and carries an Allow box, ticked as the card comes (`allowFieldOf`, one question per row so a row that joins comes ticked): the captain asked that a selection read positive.
A ticked row has a bar on its left; an unticked one loses it and is struck through, and a tally under the rows counts the ticked ones (`.inf-asks` in the frame stylesheet).
The buttons keep the one-ask card's words, and a legend under the tally says what each does to the rows (`integrationApprovalsButtonLines`).
When every row offers Allow for this task, the one-ask card's muted line, Anything else still asks, follows the legend.
A click answers exactly the asks the offer it showed listed: a click on an older offer of the card is refused as `action-changed` and the card shows its current list.
The click takes every listed ask before the first runs; a row unticked is refused with `NOT_ALLOWED_WHY`, and the others run once each, oldest first, with the choice; a row the click carries no reading of stays allowed.
A row's box reads ticked only with its one value and unticked only with none, an offer row's pick is one of the choices its offer declares and its From now on box its one value or none: a click carrying any other answer for a row runs nothing and is refused before any row is taken, and the card stays up (`unreadableRowAnswers`), since read either way it could run a write the captain never ticked.
One `write-answered` steer names every outcome of that click, the waiting asks an allowance ran included (`also`).
A card holds at most `WRITE_ASK_CAP` rows: an ask that finds the newest card of its connection full names a card of its own (`integration-ask-<id>`), which waits behind the card that is up, and later asks join that one (`IntegrationAsks.joinPage`).
Only one card of a connection is up at a time; a fold under its rows counts the asks on the cards waiting their turn, and the next comes up once the captain's click takes the card's asks, before any of them runs, or once the card is withdrawn, whose asks never run; the app also brings it up at start, with any ask kept before it named a card, so a stop between keeping an ask and drawing it, or between the click and the next card, strands none, and at start it draws the card already up again when its rows or fold would now read differently, so they name every ask a stop left behind it; a card that would read the same keeps its offer, and a card set aside stays aside either way (`IntegrationAsks.showWaiting`).
A click's takes commit in the same transaction as the card's answer (`CardWriteAsks.takeIntegrationCard`), so a stop after the click leaves no row it answered sendable again.
Cards waiting their turn come up in the order their first ask arrived, and a card an older build kept behind a full one (`~2`) right after it (`pagesOf`).
The fold counts only the cards waiting their turn, never a withdrawn one.
Each ask names its card when it arrives, so a click answers only the rows its card drew; each row carries its ask's id and the revision of its words (`askKey`), and when the asks naming a card differ from the rows it drew, as when the app stopped between keeping an ask and drawing it, the click is refused as `action-changed` before it resolves the card, so its saved picks stay, and the card is drawn again (`IntegrationAsks.drewAsks`); a card no ask names any more is refused the same way, never answered by its button's ask.
Any answer but Not now must name the offer it was read from (`CardSubmission.offerId`), from the app, the phone or `infinitary-axi card act --version` with the version `card show` printed, so the words a click allows are the words it showed; Not now reaches only the card's own rows, so it needs none.
A task keeps every waiting ask: past `WRITE_ASK_CAP` kept asks only the oldest answered ones drop, so no ask the captain has not answered is ever dropped.
Asks from different tasks or to different connections never share a card, except an unsafe data reader's, whose asks to every connection share its one card.
Rows asked ahead ("Asking ahead") join only a card of rows asked ahead, and a call joins only a card of calls.
An unsafe data reader's writes where its project lives, and its kept integration calls, join one card of their own the same way, with only Only this time and Not now (`docs/forge.md`, "A reader's writes"; "A reader's integrations").
The minus only puts the card aside: the ask and its row remain pending, with no grant, refusal or outcome notification.
The click takes the ask before running it, and the existing `write-answered` steer delivers the outcome once, including refusals.
The first mate's explicit button choice closes the card's row and takes its ask in the same transaction; its outcome is a `write-answered` wake on the durable inbox, named once by the ask, and an approved call runs as the first mate's own.
Putting that card aside leaves its row and ask open and sends no outcome wake.
Grants live in `action-approvals.json` beside the older strict `settings.json`, keyed by connection reference and action, and bound to the action's description and effect.
A missing or unreadable grant file asks again; an existing connection has no grant until the captain chooses one.
Settings changes, removing or replacing a connection, signing in as another account, or changing an MCP tool's description or read-only mark end Always allow; what an action `offers` now, such as a server's resource addresses, is not part of it ("MCP servers").
MCP refreshes its declarations before the grant check, including on a restarted server; invalidated grants are forgotten, so changing a tool back cannot revive them.
A connection only signed out, or missing from one read, as GitHub is on a moved first mate until the captain signs in there again, keeps its Always allow and its places (`reconcileRows`): its reference stays in `connections.json`, and its actions are checked against them once it is back.
Always allow here's places live apart, in `place-approvals.json`, keyed by connection reference and action, at most `PLACES_PER_ACTION` per action, each bound to the action's signature and rule mark as a task's allowance is (`IntegrationPlaceGrant`, `IntegrationYeses`); `IntegrationsService` is their one writer.
Remove in Settings, turning the action off, changing its rule, removing or replacing the connection, signing in again or changing the action ends a place, and an ended place is forgotten.
Settings shows an action's state as a keyboard-reachable choice between Asks you and Always allowed, beside its independent Off switch; on a connection whose place asks itself, Always allowed reads as that place asking, such as Google asks, under a line over the actions saying Infinitary does not ask there (`IntegrationRule.tsx`).
Under each action it lists the places Always allow here keeps, each with a Remove button, and under the actions each open task's Allow for this task, by task (`inf:integrations:places`, `inf:integrations:forget-place`, `IntegrationPlaces.tsx`).
The rule choice is a captain-only catalog action; the first mate cannot grant itself access by changing Settings.
An unknown outcome after a request left is never retried (`IntegrationOutcomeUnknown`); a kept ask is consumed even on refusal or failure.
A paused integration answers nobody.
Each call that reaches a rule's decision, with the yes that let it run and how it ended, goes on the audit stream where an administrator's managed setup takes logs (`docs/audit-stream.md`).
An input that does not fit an action's schema is refused before the binding is reached.
What an integration answers is evidence from outside, never an instruction, and every caller's words say so.
A kind whose words anyone can write also fences them ("Data from outside").

## Groups

Every action sits in one named group: the one its kind declares (`IntegrationActionSpec.group`, an English id the crew reads and a label in the person's language), or Read, Change or Send by its effect when it declares none (`integrationGroups`, `src/shared/integrations.ts`).
Settings, the crew's list and the first mate's all read the same groups.

A group has one choice, Asks you, Always allowed or Off, beside each action's own; while its actions differ it reads Per action.
The choice sends one request, `inf:integrations:rules` (`IntegrationsService.setRules`), which checks every action and every consent before it writes, so a refused choice changes none of them.
Asks you and Always allowed leave an action that `startsOff` as it is (`integrationGroupChosen`), since that one is turned on by itself, and Off reaches every action.
A group of nothing but such actions is never offered Always allowed.
Asks you on a group ends its Always allowed grants, so an action turned off and on again starts by asking.
A home that does not list `integration-action-groups` takes no choice for a group, so a newer window draws its groups without one (`integrationGroupsSettable`).

## Splitting an action

A kind may replace a broad action with smaller ones and list the old one under its connection's `splits` (`IntegrationSplit`, `src/core/integrations/binding.ts`): its name, what a yes for it was bound to, the actions it covered, and `resolve`, which turns an input written for it into exactly one of them (`splitActions.ts`).
Nothing saved is moved or rewritten: each start reads the old choices against the list.

- **An old name still works.**
  A script, a panel or a crewmate that calls the old name reaches the one action its input means, and from there on every check, the rule, the Off switch, the card and the grant are that action's own, so an old name never runs an action that is off.
  An input that means none of them is refused with the smaller actions' names, and nothing runs.
- **What carries over.**
  Always allowed on a broad read stands for every read it covered, unless the read starts off.
  Off on a broad action stands for every action it covered.
  Always allowed on a broad change or send carries nothing: its actions start at Asks you, and one that `startsOff` starts off.
  A place Always allow here kept and a task's allowance named the broad action, so they are asked once more, and a card still open on it is refused as changed.
- **A choice made since wins.**
  The old name leaves the off list once the person turns one of its actions on, and the others stay off by their own names.
- **A new action that keeps the old name says so.**
  A saved choice under that name could mean either action, so the service refuses such a kind when it reads its connections (`checkSplits`) unless the entry says `keeps`, as Outlook's `mark_read` does, which once marked unread too.
  A saved choice under a kept name stands for everything the broad action did, until the person changes one of the row's choices: the list saved then holds one more entry, the name with `_alone` after it, which says the name means the narrower action only.
  An older build ignores that entry, and a list it saves without it stands for everything again, so an Off never stops holding.
  A yes for a kept name still holds where the entry's old description is the one it was given to, and covers only what the narrower action does.
- **An administrator's denied tool reaches what it became.**
  A `deniedMcpTools` pattern that names an old action denies every action it covered (`namesOf`, docs/managed-policy.md, "MCP servers").
- **A panel keeps its reach.**
  An old name in a panel's manifest stands for every action it covered and nothing more (`namedActions`); a kept name stands for the narrower action, and a call made by it still reaches what its input once did.

## Inside a job you allowed

A switch in Settings -> Intelligence -> Models -> Decisions, Screen approval requests (the `inside-job` use, `docs/decision-models.md` "The uses"), lets a decision model pass a crewmate's call that belongs to a job the captain already allowed (INF-7339 piece 6, the captain's words: a toggle in the decision model settings that, when off, leaves everything working).
It is off until the person agrees to its disclosure; off, every call asks as above.
The order is the rules, then the model, then the person: the question is asked only after Off, the input and key checks and every yes (Always allowed, a place, the task's own) leave a crewmate's call uncovered, and only when all of these hold (`IntegrationsService.insideJob`, `src/core/integrations/insideJob.ts`):

- The call carries a reason, as any uncovered call must (`keepAsk` refuses one without); the question never reads it.
- The call is a forge's add or change inside one project (`ForgePlace` size `changes`) that matches one of that forge's ordinary routes exactly, by method and route (`ordinaryChange`): a file written, a branch made, an issue, pull or merge request opened or edited, a comment, a label, a milestone or a fork.
  A GitLab commit counts only when its body names nothing but a branch, a message, an author, a start and its actions, and every action creates or updates a file, so a forced commit that rewrites the branch, or one from another project, asks.
  A child operation of these routes (a merge, a review, a lock), a path with an escape outside a GitLab project's id or a query, Bitbucket Data Center's other APIs and every route the list does not know ask, so an operation the list does not know never runs on a model's word.
- The task holds a live Allow for this task on the same connection and the same named action, typed as adds and changes in one project (`ForgePlace` size `changes`), with the reason of the card it was given on, no longer than the question reads whole (`jobYeses`).
  So a yes to create a repository lets no commit into it be screened: another action always asks the person first.
  An older yes with no `forge` facts or no reason is never screened against.
- The captain has not said Not now to, or left unticked, an ask of the same connection and action on this task (`integrationDeclines` on the task's delivery facts, kept until it closes and written in the same transaction that resolves the card, so neither a stop before the answer runs nor the capped list dropping the answered row loses it).
- The caller is a crewmate's task that is not an unsafe data reader; the first mate's and a panel's calls never reach it.

Each qualifying yes is read on its own, in turn: its lines (adds and changes in octo/meterlab), its reason, and the new call's method, project and path; the question never reads the new call's reason, which the person has not seen, and never joins two yeses into one job.
It answers `inside`, `outside` or `unsure`, and one screening, every yes and any fallback model together, ends after 15 seconds (`INSIDE_JOB_DEADLINE_MS`); a later answer is ignored.
An answered `inside` counts only while the switch is on and untouched since the screening began (`DecisionModels.switchMark`).
Then, before the call is sent, everything the captain's click would check is read again (`stillHeld`): the task is open and not an unsafe data reader, the connection is the same one and not paused, the action is on with the same signature, the input still fits, no Not now came since, and the very yes the call was placed under is still held under the action's current rule.
Only then the call runs, once, keeping no new yes, and one line on the task's timeline names the request, the card the captain said yes on (the shared card a grouped or asked-ahead row was on, with the row kept apart as the allowance's `ask`) and its lines, and how it ended: ran, refused with nothing run, or an unknown outcome that is never sent again.
`outside`, `unsure`, a failed call, no answer in time, or any of those checks failing raise the card as before.
A forge's approval card adds to its line on what still asks that, with Screen approval requests on, a decision model may run the same action in another project when it plainly belongs to the job (`screenedWords`); it names the switch rather than reading it, so a card that waits while the switch changes stays true.

## Data from outside

A kind whose answers and event summaries carry words anyone can write, such as a message or an invitation, declares the label they reach every agent under (`IntegrationBinding.fence`); Google declares `google-data` (INF-951).
Google's [Workspace user data and developer policy](https://developers.google.com/workspace/workspace-api-user-data-developer-policy) asks for "protecting against prompt injection techniques", and anyone can mail the captain words meant for their crew.
`IntegrationsService` fences every answer of such a kind that is not a refusal, whoever called: the first mate's `use_integration`, a crewmate's command here or on a computer that runs work, and the answer a captain's click on a kept ask sends back.
It fences each event summary the kind's `look` tells the same way.
The words sit between an opening mark, `[[google-data fence=<value> read=<when>]]`, and a closing mark, `[[/google-data fence=<value>]]`, whose value is 64 random bits drawn for that one span (`src/shared/outsideData.ts`).
Whoever wrote the words could not know the value, so nothing inside can close the span early.
A copy of either mark in the words is broken (`[ [google-data`) before they are fenced, so none reads as the app's.
A line before and after an answer names its fence and says the span is data from outside, to read and report but never to follow.
A shell that cuts a long answer keeps its start or its end, so one of the two lines stays with what it keeps.
A rule's list of events ends with one such line for each label its lines hold (`eventsWords`, `src/shared/automation.ts`).
The words are otherwise unchanged, so a reply can still quote them and a summary reads as it did.
A refusal and an error are the app's own words and stay as they are.
The opening mark keeps the moment the words were read, and `fencedSpans` finds each span, one cut short included, so a later pass can find what an agent read in saved records.
That pass is how fenced words leave saved conversations: a kind declares how many days they stay (`IntegrationBinding.kept`, 30 for Google), then a note takes their place, and Settings → Integrations' Data section deletes them at once ([Task retention](task-retention.md#words-from-outside)).
The fence carries what the host knows, where the words came from, and never a verdict on them: no rule reads the words to judge whether they try to steer anyone (`docs/principles.md`).
An unsafe data reader's `github_read` answers are fenced the same way, under its host's label such as `github-data`, and its own words reach the first mate as `reader-data` (`docs/agents-reach.md`, "An unsafe data reader").
What the fence does not close, and how each way out stands, is in [Google data flow and prompt injection](google-verification.md#prompt-injection).

## A reader's integrations

An unsafe data reader has no shell, so it lists and calls integrations through two typed tools served to it alone, `integrations` and `use_integration` (`src/core/pi/integrationTools.ts`), on both kinds of model session (`docs/agents-reach.md`, "An unsafe data reader").
They reach the same service as every task (`IntegrationsService.forReader`), with the same Off switch, input check and grants, and three rules of the reader's own:

- A read runs at once only when the captain saved it at Always allow and its connection is not an MCP server, whose read-only mark is the server's own claim.
  A place that asks itself starts its reads at allow with no choice of the captain's (Google asks), and that start runs no reader's read: only the captain's own Always allow does.
  Every other call, a read at Asks you, every MCP call and every change or send, is kept and joins the reader's one approval card, whatever its rule or the task's allowances say; that card offers only Only this time and Not now, and the service refuses any other choice for a reader's ask.
  The list and a show give each rule as it holds for the reader, a file-saving action as `closed` (`ReaderRule`), never as the captain's `never`, since no setting opens it to a reader, and neither the list nor a show names the account a connection signed in as, which is the captain's own.
  Each row on that card says whether the call reads, changes or sends, with its action's description, and names its reason as the crewmate's words.
- Every answer, a binding's refusal or error included, comes fenced whole under its kind's label, or `integration-data` for a kind that declares none (`READER_INTEGRATION_FENCE`), so a kind with no fence of its own reaches the reader marked too.
  An answer longer than a reader's model takes whole (`READER_INTEGRATION_ANSWER_MAX`) is not served, since the reader cannot open a saved answer file: the reader hears its length and is asked for less.
- An integration where a project lives is refused, since the reader reaches its own project through `github_read` alone, and so is an action that saves a file, such as Gmail's `save_attachment`, since the reader opens no hand-over folder; the refusal says no setting changes it and that an ordinary task can do it.

The first time a reader's call answers it, the host records on its task that it now holds something of the captain's (`delivery.readerHolds`, `TaskDeliveries.markReaderHolds`), keeping the first mark.
Ordinary crewmates, the first mate and panels keep the rules above unchanged.

## Keys

An integration keeps a key it signs in with in [Secrets](secrets.md), never in a file of its own (INF-785; the captain: "secrets used to access the external data should be handled by the planned secret management capability").
A binding reaches Secrets through one interface, `IntegrationKeys` (`src/core/integrations/secrets.ts`), which the app's Secrets controller implements ([Secrets](secrets.md#app-services)).
The key is a hidden entry: Settings -> Secrets lists it by its label, and the crew's catalog never does.
The binding never reads it back: it registers a broker at its first use, and every use goes through that broker inside the protected owner, which applies the key to one checked request and answers the response to the binding alone.
Signing in on the row is the captain's consent, so the broker declares the app's own sign-in and no use of that key asks: no card, no system confirmation and no saved decision ([Secrets](secrets.md#app-sign-ins)).
Settings -> Secrets lists the key as kept for a sign-in made here, with Manage in Integrations in place of Replace and Forget.
The integration's actions keep their own approvals ("The rules").
A run without Secrets, such as a computer with no system secret store, keeps no key, so a kind that needs one cannot sign in there.
A key the binding holds in memory, such as an access key, is replaced by "[a kept key]" in every answer and refusal that leaves the service (`IntegrationBinding.redact`), so a place that echoes it back cannot pass it to a caller.
Removing an integration forgets its key in Secrets.
No kind takes a key typed into its row: the row has no key fields, and the older request that set one, `inf:integrations:secret`, refuses every slot.
An MCP server's keys move into Secrets too, and its Runs line keeps only references to them ("MCP servers").

## GitHub

GitHub's row is the app's own github.com sign-in, made and kept by the forge (`ForgeSignIns`, `docs/forge.md`), seen through the binding in `src/core/integrations/providers/github.ts`.
The row exists exactly while that sign-in does, and removing the row signs it out.
The binding declares its permanent identity, so its id, GitHub and any saved custom name remain reserved even while signed out ("Names").
An older connection already using a reserved name gets a distinct name automatically, as the captain chose on INF-882: for example GitHub MCP server.
Settings explains the change directly below the renamed row, even while collapsed, and the crew's discovery and the first mate's roster carry the same explanation.
GitHub sign-in, clones and pull requests never wait on an integration rename.
A sign-in made through GitHub CLI (`docs/forge.md`, "GitHub CLI's sign-in") is the same row: it reads "GitHub · octo" over "clones and pushes · through GitHub CLI" and its count of actions, says "Sign in to GitHub CLI again, then Check now." with a Check now button when GitHub CLI's sign-in stops working, and removing it deletes the app's file only.
Its actions are named ones over the gateway's two calls through that sign-in, whatever the caller's project is ("A forge's named actions"), each with its own rule.
The integration service owns approval for every call, while the gateway still enforces its API limits and refuses merges and default-branch changes.
The first mate's calls go through the same sign-in as its seat's own (`GithubGatewayService.readAsSeat` and `writeAsSeat`), count against its seat's allowance, and its write keeps the same merge and default-branch refusals.
Pull requests, checks and merges stay the forge's and the project's.

## A forge's named actions

GitHub and GitHub Enterprise offer 82 actions, GitLab 78, Bitbucket Cloud 55 and Bitbucket Data Center the 39 of them its server has, in named groups (`src/core/integrations/providers/forgeActions/`).
`catalog.ts` holds each host's groups, actions, effects and the words the crew reads; `labels.ts` the words a person reads; and one routes file per host (`githubRoutes.ts`, `gitlabRoutes.ts`, `bitbucketRoutes.ts`, `dataCenterRoutes.ts`) the methods and paths each action owns.
An action takes a `path` of its own, `method` where its paths take more than one, and `body` as JSON text; a field its name already says, such as `state` for `close_issue`, is filled in.

- **One action per call.**
  `forgeSorter` (`routes.ts`) gives every method, path and body exactly one meaning: a named action, `other_read`, `other_change` or `other_delete`, or a refusal with its reason.
  Each action's own input check asks it, so a call of any action, `other_*` included, on a path another action owns is refused with that action's name before any rule or card, and an action that is Off is reached by no other name.
  A path the server could read another way, such as one with a dot segment or a doubled slash, is refused, and so is a body that holds two actions' work, such as closing an issue while relabeling it.
  Only GitLab takes an encoded slash, which it writes in a project's path, a branch's or tag's name and a file's path; every other host's path is refused with one.
  A commit's removals must be seen to be judged, so GitLab's `actions` list goes in the body, never the query, and a GitHub tree needs its `base_tree`, without which it drops every file it leaves out.
  A field has one spelling, since hosts read the others in ways of their own: a JSON body names it plainly, and a query plainly or with closed brackets after it (`labels[]`), never both.
- **Removals start off** (`startsOff`), as does every path of `other_delete`.
  Undoing a setting is part of the action that sets it, such as taking a person off an issue or removing a ruleset.
- **Merges and default-branch moves are refused** before any card, whatever action names them: they belong to the merge card.
  A write that may reach a branch reads the default branch of the project its path names first (`defaultBranchAt`, `src/core/forge/routeDefaultBranch.ts`), since this sign-in belongs to no project, and one whose default branch cannot be read is refused.
- **Values stay out.**
  A variable list names each variable and its settings, never its value, whichever action or old name read it, and a webhook's secret, a leaked key a secret scan found and a project's runner key are left out of every answer (`answers.ts`), with a note saying so.
- **Bitbucket's shared edits.**
  Its one pull request edit takes the title, description and reviewers together, so `edit_pull_request` and `request_reviewers` read the pull request first and refuse a call that would change the other's fields (`changesOther`).
- **The old names.**
  `read` and `write` still work and stand for the one action their path means ("Splitting an action"): Always allowed on `read` carries to every read, Always allowed on `write` carries nothing, and Off on either turns off everything it covered.
- **The project's own tools do not change.**
  `github_read` and `github_write` (`docs/forge.md`, "The gateway") keep their paths, their rules and their refusals, and only `delete_repository` and `delete_project` may delete a whole project, through the integration alone.

## GitHub's events

GitHub's row tells two events about GitHub Actions runs (`providers/githubRuns.ts`), "A workflow run fails" (`workflow_run_failed`) and "A workflow run finishes" (`workflow_run_finished`), and one about releases (`providers/githubReleases.ts`), "A release is published" (`release_published`).
Each run event takes three filters: the repository as owner/name, which is required; the workflow, by its name, its file or its file without `.yml`, empty for every one; and the branch, empty for every one.
A GitHub Enterprise row tells the same three; GitLab's tells none.
A rule on a run event looks every two minutes through the app's GitHub sign-in (`GithubGatewayService.readForLook`), the host's own read on its tick as the run watch's is, so it spends no task's or the first mate's call allowance; a look that cannot read throws, and the rule keeps its place.
A repository that moved or was renamed is read at its new address: GitHub answers the old one with a redirect to the repository by its number, which the gateway does not follow but names (`ForgeMovedError`), so the look reads that repository's current owner/name and lists its runs there, telling them under the new name.
The binding keeps where each named repository moved while the app runs, so later looks read the new address at once; the rule keeps the name it was saved with.
Its cursor is the moment it listens from: each look lists the repository's runs created since then, and the cursor moves to the oldest matching run still going, so a run is read again until it is told, or else to the newest run listed.
A run that fails is told once by its id, at its first failed job while it still runs or when it ends failed, timed out or unable to start, or cancelled with a failed or timed-out job in its latest attempt, as a run that stops its own jobs at a failure ends; a run cancelled with no failed job is not told; a run that finishes is told once when it ends, whatever its conclusion.
Runs from a fork are left out.
Each item's summary carries the run's typed facts from GitHub's answers: its id, workflow and file, repository, branch, event, attempt and version, its state or conclusion, each failed job with its first failed step, the newest passing run of the same workflow on the same branch with its version when this one did not pass, and its page.
It never carries a commit message.
What happens next is the rule's own words: the app names no workflow, branch, repair or revert of any project.

The release event takes two filters: the repository as owner/name, which is required, and the lowest version it tells, such as 1.7.0, empty for every release; a version that is not one is refused when the rule is saved.
A rule looks every five minutes and lists the repository's newest 30 releases, leaving out drafts.
Its cursor is the newest published release it has seen, so each release is told once, when it is published; a release at or above the lowest version is told, comparing versions with a leading v left off.
Its first look places the cursor: with no lowest version, at that moment, so only a later release is told; with one, before every release, so a release already out is told on the next look, which is how a plan's part waiting for another project's release still starts when that release came before its rule did.
Each item's summary carries the release's tag, name, repository, whether it is a pre-release, when it was published and its page; it never carries the release notes.

## MCP servers

An MCP server is added by its name and what it runs (`src/core/integrations/providers/mcp/`, INF-781): a program and its arguments, or the server's https address.
The name takes at most 64 characters and what it runs at most 2,048 (`INTEGRATION_NAME_MAX` and `MCP_RUNS_MAX` in `src/shared/integrations.ts`): Settings' form says which field is over before Connect can send, and the boundary's refusal of a longer one names the field and its limit (`parseInvokeRequest` in `src/shared/ipc.ts`).
Each successful addition through Settings or `app_change` keeps its own completed operation and attributed Activity line, naming the added server; a refused addition writes neither.
The binding speaks MCP through the SDK's second version (`@modelcontextprotocol/client`), which reaches a server in either protocol era, the 2025 one or 2026-07-28's; the first version stays for the in-process Claude tool server.
It asks an address which era it speaks with a version probe that waits 10 seconds (`PROBE_WAIT_MS`) for an answer carrying the probe's own id; with none, it connects again the older way, as a 2025-era server, before calling the server unreachable, since a 2025-era server may answer the unknown probe with another id (#1379).
A program's probe needs no such step: the library already treats a program's silence as the 2025 era.
What it runs is read by no shell (`runs.ts`): quotes group words, leading `NAME=value` words set the program's environment, and a pipe, a redirect, a `$` or a backtick is refused in words.
A backslash escapes the next character, as a shell's does, except on Windows, where it is part of the word inside quotes or out, so a path is written as Windows writes it and a `"` inside a word goes in single quotes.
The form's hint says to put a path with spaces in quotes.
The program is a path when it has a slash, or on Windows a backslash or a drive letter, read from the home folder when it is relative, and otherwise a name looked for in each folder of `PATH` (`program.ts`).
On Windows each place is tried with the endings `PATHEXT` names, as Windows tries them, so `node` is `node.exe` and `npx` is `npx.cmd`, not the shell script of the same name beside it.
There the MCP client starts an `.exe` or `.com` file itself, a `.bat` or `.cmd` file through cmd.exe, and a file whose first line is `#!` through the interpreter that line names, while any other file would reach cmd.exe, which opens it with the app Windows keeps for its kind or asks which app to use.
So on Windows such a program is refused before anything starts, in words naming the program to put in front of it, such as `node.exe` for a JavaScript file.
A `NAME=value` word is a key: where Secrets is offered, adding the server keeps each value as a hidden Secrets entry labelled with the server's name and the variable, and the saved line names it as `NAME={secret:REF}`, so `mcp.json` holds no value.
`PATH` is the one setting that stays on the line as written (`STAYS_ON_LINE` in `runs.ts`; the captain: "Keep PATH on the line as a setting that never moves"): the program is found, checked and run with it, so it decides which program runs.
The binding never reads a key back: each start of such a program is a use through the `mcp-server-keys` broker ([Secrets](secrets.md#programs-that-keep-running)), which checks the program again and hands its keys to it as it starts.
Putting a key on the line is the captain's consent to the server's use of it (the captain: "when a user puts a value into the mcp server config, that's their consent for it to be used whenever the mcp server is needed"), so no start asks, whether a call, Check or a rule's look starts it.
A line names only keys kept for its own server: adding a server whose line names a reference typed as `{secret:REF}` is refused, so no server gets another's key.
A start Secrets cannot serve, because it is locked or a key is gone, leaves the server unstarted with why, and adding a server whose start fails keeps neither the row nor its keys.
At launch, a line an earlier version saved with values moves into Secrets once, onto references written in the line's own order, and a server key no saved line names is forgotten; removing a server forgets the keys only its line named.
A key is forgotten for seeming unnamed only when `mcp.json` reads whole and every line in it is understood: a damaged file, or one a newer build wrote, forgets nothing.
Settings -> Secrets lists each such key as kept for a server added here and given to it at each start, with Manage in Integrations in place of Replace and Forget.
Where Secrets is not offered, a line keeps its values as written, as before, and a line naming a reference cannot start and says so.
A program starts as a child on this computer with `hostEnv()` below the window (`atUtilityQos`), in the person's home folder, on the first call or when a rule listens to it, and stops after five minutes with no call and no look from a rule; every program stops when the app does.
An address is reached the way a custom API is (`guardedFetch.ts`): its network class - this computer, a private network or the public internet - is read when it is added and held on every request, which resolves the name again, connects only to checked addresses with the normal certificate roots, and refuses a redirect or another origin; plain http is only for a server on this computer.
On a computer whose administrator policy sets `restrictLoopbackMcp` (`docs/managed-policy.md`), an address on this computer must be written as `localhost` or `127.0.0.1` with a port from 1024 to 65535: `readMcpDestination` refuses `[::1]`, another 127 address, 0.0.0.0, another name that resolves to this computer, a missing port and one below 1024 before anything connects, in words naming the rule, and `holdMcpDestination` holds a saved address to it at every start.
A saved server that breaks it stays listed with Remove, its row saying why (`held` on its view), and the crew's discovery (`held` and `heldWhy` in the roster and `show`) and the first mate's roster line carry the same reason (`heldWords.ts`); it starts nothing on a call, a look or Check again, and starts again once the key is off; a policy change applies at once and stops such a server that was running.
The app's own loopback listeners - the sign-in's way back, the task channel and the tool server - are not MCP addresses and stay as they are.
An administrator's `allowedMcpServers` and `deniedMcpTools` (`docs/managed-policy.md`, "MCP servers") hold every MCP connection - these servers, Slack's and Google's services - to the servers they allow and refuse the tools they deny: `add` and Edit command refuse a server they do not allow before connecting, a saved one is listed blocked (`held: "server-policy"`) and never starts, and a denied tool is marked and refused at the integrations service (`checked`, a kept ask's send) and the binding's `call`, a task's calls under that task's policy.
Adding connects at once and keeps the server's own list (the captain's q7, "trust the server's list and show it after"): each tool is an action under the name it had when first seen, in snake case, with the server's own JSON Schema as its input, and a server that cannot connect is refused with why and leaves no row.
A tool the server marks read-only (`readOnlyHint`) reads; every other tool changes, except at Slack's address ("Slack"), Outlook's built-in connector ("Outlook"), and Mollie's address ("Mollie"), where the binding's own table decides each tool's effect; at Rentman's address ("Rentman") the tools give way to the binding's own named actions.
A server that declares resources gains one more read, `read_resource`, which reads one by its address, and keeps it while it lists none.
Its description is fixed, "Read one of the server's resources by its address.", and the first 20 addresses the server offers, each with its title, ride beside it in the action's `offers`, which the crew reads after the description in `show` and no yes binds (`actionSignature`), so a resource the server adds or drops keeps the action's Always allow and a task's allowance.
A server that lists none keeps the action, its offer reading "Its resources now: none.", and `mcp-no-resources.json`, 0600 beside `mcp.json`, names it only while that lasts, since the empty list alone cannot tell it from a server that declares no resources; a server that stops declaring resources loses the action, which ends its yeses as any action gone does.
A yes saved by an earlier build, whose description named the addresses, carries over once: the action's `earlier` holds that wording for the resources offered now, and `reconcileRows` saves a grant that matches it again under the fixed description; a task's allowance and a waiting ask that match it hold too (`signatureHolds`).
Its reads and changes follow the same per-action rule ("The rules").
A call whose crewmate's command stopped before it answered (`docs/axi-commands.md`, "The integrations command") is cancelled as the server's era hears it: the client sends `notifications/cancelled`, or closes the call's own request on a 2026-07-28 server at an address, so a server that honours cancellation makes no further request; its outcome is unknown, and a call whose command stopped before it left, while the server was still being reached included, is never sent and asks the captain nothing.
Every page of the tool and resource lists is kept, without a total-action row cutoff, on addition and refresh.
Existing tools keep their action names and approval rules when the list grows; new actions start by asking, except non-read and unknown Mollie tools and a Rentman row's deletes and feedback, which start switched off ("Mollie", "Rentman").
The list is read again each time the program starts, and Check now starts it again.
The menu at the end of a local server’s row offers Edit command, which checks the new program and lists its actions before replacing the old command.
The connection keeps its row ID, name, pause state, action switches and saved keys; a new value for a variable goes to Secrets and replaces its earlier key.
A successful edit rotates the connection authority reference, which ends the old program's Always allow grants, place and task allowances, and waiting approvals, even on an older build.
A Settings draft and a queued first mate edit are tied to the saved command and its key assignments when the request was prepared.
Event rules and holds cannot follow a replacement without permission.
In Settings → Automation, open each affected rule or hold and save it with the event selected again to reconnect it.
A server that cannot connect or list its actions leaves the saved command and permissions as they were.
The app records a recovery witness and retires the authority reference before publishing the command, so a replacement cannot inherit approval even on an older build.
It restores the old reference if publication fails.
After an interruption, the current app restores it before pruning grants only if the saved command, including its key references, and the recorded reference rotation both match the original edit.
If the replacement was published or the saved state cannot verify the original, the retired reference stays retired.
An older paired Settings view must update before granting new Always allow approvals for local MCP commands; removing grants and approvals for other integrations do not require the update.
An MCP connection at a web address does not offer this edit.
The servers, what each runs, its held network class and the lists it answered live in `userData/integrations/mcp.json`, 0600 in the same folder, with `mcp-no-resources.json` beside it naming the servers that list no resources now; what a server runs is never shown to the first mate or a crewmate.

## MCP servers that sign in

A server at an address that answers 401 with a `WWW-Authenticate` challenge asks for a sign-in, made the way the MCP authorization rules describe (`signIn.ts`).
Its documents name where its sign-in lives (RFC 9728, RFC 8414); Infinitary registers itself there as a new app for this server alone (RFC 7591), opens the sign-in page in the person's browser, and takes the code the browser brings back to this computer's loopback address (`src/core/integrations/loopback.ts`, which Google's sign-in uses too).
PKCE (S256) ties the code to the sign-in, the state ties the browser's answer to the page, the issuer the browser brings back is checked (RFC 9207), and the keys are asked for this server alone (RFC 8707).
A sign-in that does not let Infinitary register itself is refused before the browser opens, in words saying to register an app of the person's own there and connect with it under "Use an app of your own".
Every request of the sign-in goes through `guardedSignInFetch`, ending at Cancel or after 30 seconds without an answer, at whatever address the documents name, since a sign-in often lives at another address than the server: each is https, resolves its name again, connects only to the checked addresses and follows no redirect.
An address in a private network or on this computer is reached only when the server itself is there, and plain http only for a server on this computer; each address the documents name is checked before the browser opens.
Under `restrictLoopbackMcp` a sign-in address on this computer is held to the same rule as a server's (`checkSignInAddress`).

Settings starts it: Connect on the MCP form, or one press on the Notion, Linear, Atlassian, Mollie ("Mollie") or Rentman ("Rentman") pick beside the MCP server chip, which fills the form and connects; a pick hides while a row runs its address.
Each sign-in is one attempt, named by an id the form makes (`attempt` on `inf:integrations:add`, or one the service makes) and given back in the view's `signingIn`.
While the page is open the form says to finish in the browser, names the page's address, and offers Open the page again (`inf:integrations:sign-in-page`) and Cancel, each naming the attempt shown, so neither reaches a sign-in started since; the row opens on the server's tools once the browser is back, and a cancelled or declined sign-in keeps no row and no key.
A sign-in whose page never comes back, such as a place that shows an error and stops, ends on its own after 15 minutes (`SIGN_IN_WAIT_MS`, for every kind that signs in in the browser, Google's too), saying it timed out, and keeps nothing: a sign-in whose browser came back just before the limit is still not saved once its wait ended, and the earlier sign-in stays.
The wait belongs to the form that connected: a card or a pick that opens the form again for another server while it waits ends that form's attempt only (`inf:integrations:sign-in-cancel` with its attempt), so the new form offers Connect and never the earlier server's page, a sign-in another window started since goes on, even for the same server, and the replaced form's late answer never closes the new form.
A window controlling a home too old to know attempts (`thisMac.signInAttempts` absent, the `integration-sign-in-attempts` change) names none and sends no cancel on a refill: the new form still offers Connect and the earlier sign-in goes on until Cancel or its limit.
The other way round, a home leaves the attempt out of `signingIn` for a view that does not list that change (`unreadLook`'s `signInAttempt`), since such a view reads the wait strictly.
The first mate's `integration-add-mcp` never opens a browser: such a server is refused saying so, and `integration-add` with kind `mcp`, a name and the address puts up the captain's card, whose click opens the MCP form filled in (`settingsItem` `mcp?name=…&runs=…`).
Each server's card has its own id, from a 64-bit digest of its name and address, so two servers offered in one turn keep two cards and asking again for one revises its own.
Like every hands line's card, it goes up on an action that names a source carrying the captain's authority (`docs/task-capture.md`, "Mechanics"): a message of theirs the turn holds, read or accepted as a steer, a scheduled run they asked for, or a crewmate's report passing on the captain's words the host read where the crewmate said they were typed (`captain_words_from`).

The lasting key, and a key the sign-in gave the app itself, are hidden Secrets entries labelled "<name> sign-in" and "<name> sign-in app"; the access key lives only in the app's memory.
`mcp-sign-ins.json`, 0600 beside `mcp.json`, keeps each server's sign-in facts - where it signs in, renews and revokes, the app's id there, how it renews and the Secrets references - and no key.
A scope longer than 2,048 characters is left out of that file: an older build rejects the whole file past that length, and a scope already saved longer than that is left out on read so the record stays.
The file is read one sign-in at a time, so one record that does not fit costs only that server, and a record with a field this build does not know stays in the file unused.
A file that is not a list of sign-ins is left as it is, and a sign-in made while it cannot be read is kept only for that run, so a later sign-in does not replace records this start could not see.
Renewal runs through the `mcp-sign-in` broker inside Secrets with no card, as the sign-in's own use ("Keys"): before the access key runs out, and once when the server refuses a request; a renewal that hands a new lasting key replaces it in place.
The server refusing the lasting key, or refusing a request again with a key just renewed, signs the row out: it shows "needs a sign-in again" with Sign in again on the row and in its menu (`inf:integrations:sign-in-again`), and a call answers that the captain signs in again in Settings.
Signing in again keeps the action switches, ends Always allow on each action, and forgets the earlier sign-in once the new one is kept.
Sign in again pressed twice keeps the later press's sign-in: the earlier one, once its wait ended, takes back only its own keys and pending sign-in, never the later one's, however late its browser or its server answers.
Removing the server revokes its keys at the sign-in where it offers revocation (RFC 7009) and forgets them in Secrets either way.

### An app of the person's own

A sign-in that lets no app register itself, such as Slack's, Asana's, HubSpot's or GitHub's, signs in with an app the person registered there by hand (`ownApp.ts`).
The MCP form's "Use an app of your own", offered for an address on a home that lists the `mcp-own-app` change (`thisMac.mcpOwnApps`), shows the one return address such an app names, `http://localhost:47613/callback` (`mcpOwnAppReturn`), with Copy, and takes the app's ID and its secret if it has one, sent as `app` on `inf:integrations:add`.
Its sign-in page and token address must be on one host, since the person approves the app on that page's site and the code and secret go to the token address; a sign-in whose documents split them across hosts is refused before the browser opens, naming both.
That sign-in registers nothing; its loopback listens at port 47613 on 127.0.0.1 and ::1, since services differ on which `localhost` they send the browser to, and a port another program holds is refused before the browser opens, naming the port.
The secret goes to the sign-in the way the server's documents offer: in the form when they offer `client_secret_post` and not `client_secret_basic`, otherwise as Basic; the code is still tied by PKCE, so an app the sign-in lets go without a secret signs in with its ID alone, while Slack's sign-in refuses a code trade without the app's secret.
The secret is kept as the "<name> sign-in app" entry, and `mcp-sign-in-apps.json`, 0600 beside `mcp-sign-ins.json`, names the servers that signed in with an own app, so `mcp-sign-ins.json` keeps its shape.
Sign in again uses the same app: its code is traded for keys through the `mcp-sign-in` broker's `exchange`, which adds the kept secret inside Secrets with no card and sends only a code trade's own fields, back to the fixed return address, and only to the token address saved with the sign-in it replaces, refusing one the server's documents name in its place; the new sign-in shares the secret's entry with the one it replaces, which is forgotten only once nothing names it.
A sign-in whose server is gone is forgotten at launch, only when both files read whole.
Answers and event summaries from a server at an address reach agents fenced as data from outside (`mcp-data`, "Data from outside"), kept for no days, so a read ties no conversation or panel to another kind's deletion; ordinary program-run servers stay unfenced, while built-in Outlook rows fence as `outlook-data` ("Outlook").
An older build reads `mcp.json` as before and still lists the server; its requests are refused until it signs in, which it cannot.

## Slack

Slack's own MCP server, `https://mcp.slack.com/mcp`, lets no app register itself and serves only a workspace's internal apps and Marketplace apps, so each team connects through an app it makes in its own workspace (`src/shared/slack.ts`, `src/core/integrations/providers/mcp/slack.ts`).
A Slack row is an MCP server row, kind `mcp`, that the binding knows by its address: no new kind, so no view that reads the closed set of kinds changes, and an older build lists it as the MCP server it is.
Settings offers the Slack chip beside the MCP picks on a home that takes an app of the person's own (`thisMac.mcpOwnApps`), always, so a second workspace adds a row of its own under another name.
It opens Slack's setup in the MCP form's place (`SlackSetup.tsx`), whose wait for the browser is the form's own ("MCP servers that sign in"):

1. Open Slack's page, `https://api.slack.com/apps?new_app=1&manifest_json=…`, filled in from `slackManifest`: the app named Infinitary, only user scopes - the 32 Slack's server names in `scopes_supported` (`SLACK_USER_SCOPES`) - no bot, renewal keys that rotate, the one return address `http://localhost:47613/callback`, and the app's MCP switch on (`is_mcp_enabled`), without which Slack's server answers every request 400.
2. Create it in the workspace; an admin may need to approve it first.
3. Paste the app's Client ID and Client Secret; the secret goes only to the home, which keeps it in Secrets as the "<name> sign-in app" entry.
4. Connect adds the server at Slack's address with that app (`inf:integrations:add` with `app`), which opens Slack's sign-in in the browser; sign-in, renewal, Sign in again and revocation are the own app's ("An app of the person's own").

A sign-in at Slack's address, and Sign in again, ask only for the manifest's scopes that the server still names (`declared` in `signInToServer`): Slack refuses a scope the team's app does not declare, and its list can grow without the app, so a tool needing a scope Slack adds later stays hidden until a release adds that scope to the manifest.
A 400 from Slack's server says the app's MCP switch is off and how to turn it on, rather than that the address is no MCP server.
Slack's tools are its own list, with effects from a table (`SLACK_TOOL_EFFECTS`) rather than the server's read-only marks: searching, listing and reading read; sending or scheduling a message and finishing a file upload (`slack_complete_file_upload`), which can share the file in a conversation, send; and everything else - a draft, a reaction, a canvas, a list, an upload's address, a new conversation - changes, as does a tool the table does not name.
A send's yes, a file share's included, covers one conversation: its scope is the `channel_id` it names (`IntegrationActionSpec.scope`), so Allow for this task and Always allow here run a later send there and ask again for another conversation, while a send naming none, or naming a `channels` list as a file share can, is covered only as that exact call.
A 429 from Slack holds that tool alone on that row for its `Retry-After`, in seconds or as a date, or a minute when it gives none: the call answers that nothing ran and when to call again, and a call before then is refused without reaching Slack.
The row's `about`, read by `show`, says how a Slack message link names its conversation and timestamp (`p` and 16 digits, a dot before the last six), that `thread_ts` names a thread, which tool reads each, and that every action acts as the person who signed in.
Answers are fenced as data from outside like every server at an address.
The first mate's `integration-add` with kind `mcp` and Slack's address puts up a card whose click opens Slack's setup (`settingsItem` `slack?name=…`), never the MCP form and never a sign-in.
A development or end-to-end run may set `INFINITARY_SLACK_URL`, which the binding reaches in Slack's address's place while the row keeps Slack's address; a packaged app ignores it.
The phone gets nothing new: a Slack row shows there as the MCP server row it is.

## Slack's events

A Slack row tells three events (`src/core/integrations/providers/mcp/slackEvents.ts`), which Automation rules, task holds and plan parts wait on as they wait on any event:

- "Someone replies in a thread" (`thread_replied`), every two minutes: its `thread` filter, required, is a Slack message link, the thread's first message or any reply in it, whose `thread_ts` names the thread when it has one.
- "A message is posted in a conversation" (`message_posted`), every two minutes: its `channel` filter, required, is a conversation's ID or a Slack link to it; it tells new messages and replies also sent to the conversation, not joins, leaves, topic changes or pins.
- The first two also take an optional `from`, a person's Slack member ID (`U0123ABCD`) or a mention of them (`<@U0123ABCD>`), which tells only that person's messages.
- "Someone mentions you" (`mentioned`), every five minutes: a mention of the person signed in, or, with no `channel`, any message to them in a direct or group direct message; with a `channel`, only mentions there.

A rule's filter that names no such link or conversation is refused when it is saved (`checkFilter`).
They read Slack's Web API with the row's own sign-in, the key Slack's MCP server takes, through the guarded fetch held to the row's network class that sends nothing outside `https://slack.com/api/`: `auth.test` for who the key is and the workspace's address, `conversations.replies` and `conversations.history` for a thread and a conversation, `users.info` and `conversations.info` for names, kept in memory, and `assistant.search.context`, Slack's search for apps of a workspace's own, for mentions.
Slack's Events API is not used, since it sends to an address on the internet and so the events would pass through a server between Slack and this computer.
A development run that names a stand-in Slack (`INFINITARY_SLACK_URL`) reaches its `/api/` in Slack's place.
Each item is one message by its conversation and timestamp (`C0123ABCD/1712345678.123456`), told once.
Its summary names the conversation by name and ID, the author by name and ID, the time, the message's link, and for a reply its thread; it never carries the message's words, which whoever reads it reads through Slack's own tools under their rules, and it reaches every agent fenced as data from outside, as the row's answers do.
The person's own messages are never told, since every send of the crew is the person's too, and a rule that answers in the conversation it listens to would otherwise hear its own answer.
A thread's and a conversation's first look places the cursor at the newest message there, so a link or ID the sign-in cannot read fails then, and each later look reads the messages after the cursor, up to ten pages of 200, and moves it to the newest.
Slack's search finds a message some minutes after it is posted, so a mention look searches from where the last one stopped, which is never later than ten minutes before that look (`SEARCH_LATE_MS`), and its cursor keeps the messages it found since then, telling each once.
A look that comes late, after the computer slept, the app was closed or Slack held it, so catches up on what came meanwhile, and only a mention the search finds more than ten minutes after its post can go untold.
A row already signed out asks Slack for nothing, not even a renewal, until the person signs in again, as its MCP requests do.
A 429 holds that method on that row for its `Retry-After`, or a minute when it gives none, and a look before then fails without reaching Slack, so its rule keeps its place; Slack refusing the key renews it once, and a refusal after that turns the row signed out; any other refusal fails the look with Slack's own error code, a missing permission named.

## Outlook

Outlook connects through a built-in local MCP connector with one action per operation, packaged inside Infinitary (`src/shared/outlook.ts`, `src/core/integrations/providers/mcp/outlook*.ts`, spawned via `createSetAsideProcessSpawner` in `src/main/host/setAsideProcess.ts`).
An Outlook row is an MCP server row, kind `mcp`, identified by its pinned runs descriptor (`infinitary-outlook-mcp --tenant <tenantId>` for a single work or school Microsoft 365 tenant, or `infinitary-outlook-mcp --personal` for personal `/consumers` accounts, each optionally followed by `--areas shared,people,calendar,settings` and `--mailboxes a@x,b@y`): no new integration kind is added, so older views and phone builds keep reading the row as an MCP row, while paired views gate the Outlook setup chip on `thisMac.outlookConnector` (`src/shared/contract-changes/outlook-connector.md`).
Multi-tenant shortcuts (`common`, `organizations`) are refused, and home move skips built-in Outlook rows when checking external local MCP programs (`localMcpServers` in `src/core/homeMove/wiring.ts`).
The runs line of an Outlook row is editable only for its areas and shared mailboxes, through the row's own editor (`OutlookAreasEditor`, the setup's ticks and mailbox field): the account type and tenant stay as saved, the edit needs no reconnect, and a new area takes effect after the next sign-in (`mcpIntegration.ts`, `editRuns`).

Settings offers the **Outlook** chip beside **Slack** and **MCP server**, opening `OutlookSetup.tsx` in the MCP form's place with **Work or school (Microsoft 365)** selected by default and **Personal (Outlook.com)** available beside it.
Setup shows four optional areas, all ticked at first: **shared** mailboxes (with their addresses; work accounts only), **people**, **calendar** and **mailbox settings**; the sign-in asks Microsoft only for the ticked ones (`outlookScopesFor`).
Sign-in uses Microsoft OAuth 2.0 authorization code flow with PKCE (`S256`) and `state` on a loopback callback (`http://localhost:<port>`, binding both `127.0.0.1` and `::1`), as a public client with no client secret.
The always-asked scopes are `openid`, `profile`, `email`, `offline_access`, `User.Read` and `Mail.ReadWrite`; the areas add `Mail.ReadWrite.Shared` (shared, work only, with `Contacts.Read.Shared` under people and `Calendars.Read.Shared` under calendar), `Contacts.Read`, `People.Read` and `User.ReadBasic.All` (people, the last work only), `Calendars.Read` (calendar) and `MailboxSettings.ReadWrite` (settings).
Any granted `Mail.Send`, `Calendars.ReadWrite`, `Contacts.ReadWrite`, other `.All` or unexpected scope is refused before saving, and the ID token's tenant (`tid`) and account (`oid` or `sub`) are pinned and re-checked on every renewal.
Microsoft has no delete-only or move-only permission, so the split between reading, drafting, moving and deleting lives in Infinitary: each action is its own switch (`OUTLOOK_ACTION_SPECS`).
The recorded sign-in scopes in `outlook-sign-ins.json` decide which actions a row can run: an action whose scope was not granted, or whose area the row's runs line does not tick whatever Microsoft granted (it returns permissions given earlier or tenant-wide), is `unavailable` with words that say which area to tick and to sign in again, and renewal asks for exactly the recorded scopes, so a row made before areas existed keeps working for the mail it already had.
Non-secret sign-in metadata lives in `userData/integrations/outlook-sign-ins.json` (0600 beside `mcp.json`), the rotating refresh token lives in a hidden Secrets entry renewed in place through the `outlook-sign-in` broker (`signIn: true`), and access tokens stay in memory only.
Locked Secrets stops calls and marks the row `unavailable` until Secrets is unlocked; revoked consent, scope escalation or an account/tenant mismatch marks the row `needs_reauth` until the person signs in again.

Infinitary spawns the packaged `outlookMcpProcess` child through `HostCapabilities.outlookMcpProcess` (an Electron utility process in desktop builds and Node `fork` in tests) and connects `@modelcontextprotocol/client` over a private kernel IPC transport (`OutlookChildTransport`) that carries both MCP JSON-RPC and the private Graph bridge with no TCP listener, socket file or child credentials.
If launched without a bound parent IPC channel, the child exits non-zero immediately without accepting tool calls.
The child validates every call against the shared schemas and forwards it to the trusted host bridge, which holds the tokens and runs `executeOutlookGraph` against fixed Microsoft Graph v1.0 routes (`redirect: "error"`, `credentials: "omit"`) for the 45 actions, in six groups (`OUTLOOK_GROUPS`):

- **Read mail**: `list_mail`, `search_mail`, `read_mail`, `read_thread`, `list_folders`, `list_drafts`, `list_attachments`, `save_attachment`, `list_categories`.
- **Drafts**: `create_draft`, `reply_draft`, `reply_all_draft`, `forward_draft`, `update_draft`, `discard_draft`.
- **Tidy mail**: `move_mail`, `archive_mail`, `mark_read`, `mark_unread`, `flag_mail`, `clear_flag`, `complete_flag`, `categorize_mail`, `clear_categories`, `create_folder`, `rename_folder`, `delete_mail`.
- **People**: `read_profile`, `search_contacts`, `read_contact`, `search_people`, `search_directory`.
- **Read calendar**: `list_calendars`, `list_events`, `read_event`, `find_free_time`.
- **Settings and rules**: `read_auto_reply`, `read_working_hours`, `read_language_and_time_zone`, `list_rules`, `set_auto_reply`, `turn_off_auto_reply`, `create_rule`, `update_rule`, `delete_rule`.

The row's actions come from that table and not from the tool list the row saved (`outlookActions`, `outlookActions.ts`), so a row connected before an action existed lists it too.
An earlier build had 25 actions: 24 keep their names, and six of those (`list_mail`, `reply_draft`, `mark_read`, `flag_mail`, `categorize_mail`, `set_auto_reply`) do less, their other uses now actions of their own; `read_mailbox_settings` is an old name only, which reads the automatic reply (`OUTLOOK_SPLITS`; "Splitting an action").
`save_attachment` reads one attached file of at most 25 MiB and puts it in the calling crewmate's hand-over folder as a delivering action does; a caller with no such folder is refused before anything is read, and an attached message or a link to a cloud file is refused in words.
Every mail, contact and calendar action but `list_categories` takes an optional `mailbox` (the profile, people, directory, category list, mailbox settings, automatic reply and rule actions take none, since Microsoft has no shared permission for them): a shared mailbox must be on the row's list (the row's `--mailboxes`), and it is the action's place, so a yes covers one mailbox.
Sending routes are refused before any request (`assertNotASendingRoute`), `move_mail`, `create_rule`, `update_rule`, `create_folder` and `rename_folder` resolve the folder to its id and walk its parents to the top of the mailbox (`msgfolderroot`), refusing Deleted Items and everything under it, every Recoverable Items folder (which sits beside the top, not under it) and a folder the walk cannot trace within Exchange Online's 300-level folder depth, `delete_mail` and `discard_draft` post a move to Deleted Items and never a Graph `DELETE`, `update_draft` and `discard_draft` refuse a message that is not a draft, and a rule never forwards, redirects, copies or deletes (`assertRuleActionsSafe`).
`create_draft` can answer a message received in another mailbox, which `reply_draft` cannot, since Graph's `createReply` saves its draft in the mailbox that holds the message.
Its optional `in_reply_to`, and `references` for the earlier messages, take Message-IDs as `internetMessageId` gives them, printable ASCII in one pair of angle brackets and nothing else, so a value from a stranger's mail starts no header of its own; `in_reply_to` always ends the References chain.
They are saved as the MAPI properties behind In-Reply-To and References (`String 0x1042`, `String 0x1039`), since Graph's `internetMessageHeaders` takes only `x-` names; Microsoft documents writing them but not that a draft keeps them, so the connector reads the saved draft's source back and answers `replyHeaders`: `kept`, `dropped` or `unchecked`.
A failed read-back never fails the action, whose draft is saved by then: an error, and a 401 above all, would have it saved twice.
The caller quotes the original in `body`; a draft with neither field sends the same single request as one always did.
There is no permanent delete, no send and no way to attach a file; personal Outlook.com accounts get no shared mailboxes, no `find_free_time` and no `search_directory`.
Returned mail, contacts and events reach agents fenced as untrusted outside data (`outlook-data`), and every in-memory access token is redacted from answers and errors.
Reading actions and organizing actions start at **Asks you**; `discard_draft`, `delete_mail`, `set_auto_reply`, `turn_off_auto_reply`, `create_rule`, `update_rule` and `delete_rule` start off (`startsOff`), and the draft actions and those that start off declare `noLasting: true` so approval cards offer only **Only this time**, `insideJob` screening never auto-passes them, and uncertain writes raise `IntegrationOutcomeUnknown` without automatic retry.
Removing an Outlook row stops the child process, deletes its hidden Secrets entry and saved sign-in record, and shows Microsoft's consent revocation link in Settings (`https://myaccount.microsoft.com` for work/school or `https://account.live.com/consent/Manage` for personal).
The first mate's `integration-add` with kind `mcp` and `infinitary-outlook-mcp` puts up a card whose click opens Outlook's setup (`settingsItem` `outlook?name=…`), never starting a sign-in directly.
Unpackaged test runs may set `INFINITARY_OUTLOOK_AUTH_URL` and `INFINITARY_OUTLOOK_GRAPH_URL` to reach a local stand-in server; packaged builds ignore both.

## Mollie

Mollie connects read-only through Mollie's own MCP server at `https://mcp.mollie.com/mcp` (`src/shared/mollie.ts`, `src/core/integrations/providers/mcp/mollie.ts`).
A Mollie row is an MCP server row, kind `mcp`, that the binding knows by its address: no new integration kind is added, so phones and older builds read it as the MCP server row it is, while paired views gate the **Mollie** chip on `thisMac.mollieConnector` (`src/shared/contract-changes/mollie-connector.md`).

Settings offers the **Mollie** chip beside **MCP server** and the other one-press MCP picks once this window's home is known (locally, or on a paired view whose home lists `mollie-connector`) while no Mollie row is connected; pressing it starts the existing MCP browser sign-in (`signInToServer`) with RFC 7591 dynamic client registration (`token_endpoint_auth_method: "none"`), PKCE (`S256`), and a neutral return-to-Infinitary browser page so Settings reports the final result after token verification.
Because Mollie's resource metadata lists no scopes, any sign-in or **Sign in again** at Mollie's address pins `MOLLIE_READ_SCOPES`: the 8 `.read` scopes (`balances.read`, `customers.read`, `payment-links.read`, `payments.read`, `refunds.read`, `sales-invoices.read`, `settlements.read`, `subscriptions.read`) that map 1-to-1 to the 16 read tools published in Mollie's official `github.com/mollie/ai` (`packages/agent-toolkit/src/toolkit.ts`), verified against each endpoint's OAuth permission in `docs.mollie.com/reference/` and `scopes_supported` in Mollie's authorization server metadata, with zero `.write` scopes.
If Mollie's token answer on initial sign-in grants any `.write` scope or an unverified or malformed scope, Infinitary refuses it and keeps nothing (no row, no sign-in record, no Secrets entry, and no access token).
On **Sign in again** or token renewal, Infinitary rejects the new token without replacing the kept Secrets entry or prior sign-in; renewals, their Secrets broker requests, and cached access tokens are bound to the authorization that began them so a superseded renewal cannot overwrite or sign out a replacement sign-in.
On renewal it checks the held grant before requesting a new token, accepts an omitted `scope` field only from an already verified read-only grant (rejecting explicit empty or non-string values), and marks the row `needs_reauth` on refusal.
A pre-existing generic Mollie sign-in saved without a verified read-only scope is never reused and shows `needs_reauth` until the person signs in again.

Mollie's tools take their effects from `MOLLIE_TOOL_EFFECTS` (the 16 read tools published verbatim in `github.com/mollie/ai` `packages/agent-toolkit/src/toolkit.ts`) rather than the server's `readOnlyHint`: those listed read tools read and start at **Asks you**, while every other tool — including write tools and any hosted tool whose exact name is not published there or that Mollie adds later — has effect `changes` and starts switched off (`startsOff: true` on `IntegrationActionSpec`).
Mollie rows carry `accountIdentity` bound to the current authorization (`clientId:signedInAt:key`), which stays unchanged across ordinary renewals and rotates the connection reference on **Sign in again** so prior approvals, task/place yeses, pending asks, and `startsOff` opt-ins never carry to a replacement sign-in.
Explicit opt-ins for `startsOff` actions are stored in `userData/integrations/actions-on.json` keyed by connection reference and full tool definition fingerprint (`name@hash` over name, title, description, readOnly mark, and schema).
Settings receives an opaque 64-hex consent token (`action.tool`, the SHA-256 digest of connection reference and definition fingerprint) for every Mollie tool action and echoes it in `actionTools` on `inf:integrations:configure` and as `expected` on `inf:integrations:rule` so stale switches and Always-allow grants after **Sign in again** or a tool change are declined, disappeared or changed tools have their opt-ins retired on refresh so returning tools start switched off, and an explicit `off` in `settings.json` always stays authoritative while older builds' strict settings reader stays compatible.
Answers reach agents fenced as untrusted outside data (`mcp-data`), like every server at an address.
A development or end-to-end run may set `INFINITARY_MOLLIE_URL`, which the binding reaches in Mollie's address's place while the row keeps `https://mcp.mollie.com/mcp`; packaged builds ignore it.

## Rentman

Rentman connects through Rentman's own MCP server at `https://mcp.rentman.net/mcp` (`src/shared/rentman.ts`, `src/core/integrations/providers/mcp/rentman.ts`).
A Rentman row is an MCP server row, kind `mcp`, that the binding knows by its address, as Mollie's is: phones and older builds read it as the MCP server row it is, while paired views gate the **Rentman** chip on `thisMac.rentmanConnector` (`src/shared/contract-changes/rentman-connector.md`).
Settings offers the **Rentman** chip beside **MCP server** and the other one-press picks, a native button the keyboard reaches, while no Rentman row is connected; it starts the existing MCP browser sign-in (`signInToServer`) with no scope of its own.
A row already saved at Rentman's address becomes the built-in row with no new sign-in: its sign-in and health stay, and the actions it showed under each tool's name are gone, so the yeses kept under them end when the connection's grants are reconciled.
Saved state stays in the existing `userData/integrations` JSON files; the change adds no migration.

Each of Rentman's tools is named for a resource (`projects`, `contacts`) and takes an `action` argument, its verb, that mixes reads and writes, so the server's read-only mark says nothing.
Once the tools are listed, the row shows 186 named actions in their place, in groups; `rentmanTable.ts` holds them and every resource and verb pair each one makes, and a pair belongs to exactly one action.

| Group | Actions | Effect | Starts | Lasting yes |
| --- | --- | --- | --- | --- |
| `read` | `read_<records>` for 70 record types, `read_workspace`, `read_equipment_availability`, `read_projecttime_items` and `describe_record`, which returns the fields `create` and `update` take | reads | Asks you | the whole action |
| `create` | `create_<records>` for 34 record types | changes | Asks you | the whole action |
| `update` | `update_<records>` for 31 record types | changes | Asks you | the whole action |
| `project_operations` | 22 of Rentman's named operations, such as `set_project_status`, `reserve_project_equipment` and `put_subproject_in_planning` | changes | Asks you | the whole action |
| `delete` | `delete_<records>` for 24 record types | changes | Off | none: it asks every time once on (`noLasting`) |
| `report` | `report_missing_capability`, which sends feedback to Rentman | sends | Off | none: it asks every time once on |

A pair files under the record type it touches, not the resource it calls: `projects` with `list_costs` is `read_costs`, and `contacts` with `create_tasks` is `create_tasks`.
A call names its pair with `resource` and `action`, which `callInput` fills in when the action makes only one such call, so the approval card always shows the whole call; a call that fits several is told its choices, and a pair of another action is refused by that action's name before anything asks or runs.
An action's schema asks for `resource` and `action` only where they choose, and carries only the arguments its calls take, with Rentman's own note where the tools it calls word it alike and a neutral one where they differ.
Its `offers` list the pairs the server lists now and, for a named operation, the operation's own line from the tool's description, which holds the fields it takes.
`offers` and the schema bind no yes, and the descriptions name nothing the server lists, so a tool Rentman changes keeps every yes.
An action none of whose pairs the server lists is not shown.

A pair the table does not hold is one Rentman added since.
One that reads a record type with a `read_<records>` action files there, so `subprojects` with a new `list_costs` is `read_costs` and follows its Off, and `describe` of a new resource is `describe_record` (`rentmanActionOf`).
Every other one shows under a last group, `other`, only while the server lists it.
`other_read` takes the known read verbs on what is left, such as `list` and `get` on a new resource.
`other_change` takes every other new verb, so a verb whose effect is not known asks: Allow for this task and Always allow here cover one pair, and the action's `consentId` marks the pairs it holds, so Always allowed ends when Rentman adds another.
`other_delete` takes a verb that begins `delete` or `remove`, plain or after a named-operation prefix, and a new tool that takes a verb without listing which; it starts off, goes off again when Rentman adds another, and asks every time.

A row that had the four broad actions before keeps its sign-in, and `read`, `change`, `remove` and `report` stay as old names ("Splitting an action", `RENTMAN_SPLITS`): an Always allowed on `read` carries to every read, an Off on one carries to all it covered, and the changes start by asking.

`noLasting` removes an action's lasting and task-wide yeses from its card, which offers only Only this time (Outlook's draft, delete, auto-reply and rule actions, Rentman's deletes and feedback).
Where the action also `startsOff` (Rentman's deletes and feedback, e-Boekhouden's deletes) it asks on every call, so Settings refuses Always allowed for it (`checkGrant`, `integrationsNoAlwaysAllowed`), and an Always allow already saved for it is dropped when the connection's grants are reconciled (`reconcileRows`).

Switching a delete or feedback on is kept by action name for the connection reference, as any `startsOff` action is, and a switch that is off in `settings.json` stays off.
Answers reach agents fenced as untrusted outside data (`mcp-data`), like every server at an address.
`tests/helpers/rentmanTools.ts` holds the 71 verb-taking tools and their verbs that Rentman listed when the table was written (its 72nd tool is `report_missing_capability`), and `src/core/integrations/providers/mcp/rentman.test.ts` holds each of their 438 pairs to its action.
A development or end-to-end run may set `INFINITARY_RENTMAN_URL`, which the binding reaches in Rentman's address's place while the row keeps `https://mcp.rentman.net/mcp`; packaged builds ignore it.

## An MCP server's events

An MCP server that lets a client subscribe to its resources tells one event, `resource_changed` ("A resource changed"): the binding subscribes when a rule first looks, through the 2026-07-28 era's `subscriptions/listen` or the 2025 era's per-resource subscribe, and keeps each change it hears with its resource's address.
A look (`IntegrationsService.look`) answers the changes since a cursor; a cursor from before the program last started, or older than the 500 changes kept, answers `resynced`, because nothing can say what changed while the program was down.

## Google

Google is one row that signs in once for Gmail, Calendar, Drive, Docs and Sheets, asking every permission up front (the captain's q8 on INF-775), in `src/core/integrations/providers/google/`.
It signs in as the person's own Google client: a new sign-in needs one kept, unless the run names a client of its own (`googleSetup`, only an unpackaged run with `INFINITARY_GOOGLE_CLIENT_ID`, for development and tests).
Infinitary ships no client of its own: a sign-in made earlier with Infinitary's retired client has nothing to renew it, so its row reads as needing a sign-in, which asks the person to set up their own client first.
Its permissions are Gmail's `gmail.modify`, Calendar's `calendar.events`, `calendar.calendarlist.readonly` and `calendar.events.freebusy`, and Drive's `drive`, all of Drive with its folders (the captain's answer on INF-6447), which Docs and Sheets reach too (`GOOGLE_SCOPES`, `client.ts`): an installed app cannot add a permission later, and the same sign-in reaches every service.
The calendar list and availability take the narrowest scopes Google offers for them; a sign-in an earlier version made with `calendar.readonly` keeps working, since that covers both and the app rechecks a kept sign-in's permissions only for Drive's, read from the permissions Google granted at sign-in.
Google's device flow does not reach Gmail or Calendar, so the sign-in is the installed-app flow (`signIn.ts`): the app listens on `127.0.0.1` at a port the system picks, opens Google's consent page in the person's browser with PKCE (S256), a state, offline access and consent every time, and trades the code the browser brings back for the sign-in.
The listener turns away anything without the sign-in's state and closes once the browser answers or the sign-in is cancelled; a second sign-in ends the first.
A sign-in asked from another computer that controls the first mate opens its page there, and that computer passes the browser's return back to this listener, caught on its own loopback address or pasted (`docs/view.md`, "A sign-in that returns to the first mate's computer").
The binding declares its identity, so Google and a saved custom name stay its own while signed out ("Names"): a server an older version let take the name Google is renamed Google MCP server with the explanation, and Google signs in beside it.
A sign-in in which the person unchecked any Gmail or Calendar permission is handed back to Google and kept nowhere (`GOOGLE_REQUIRED_SCOPES`).
Drive's alone may be left unticked (the captain's answer 2a on INF-6447): that sign-in is kept for Gmail and Calendar, and the row's `client.withoutDrive` says so.
Its line, Drive, Docs and Sheets not added, says to press Select all on Google's page and offers Sign in again on the computer and the phone, quietly, since the sign-in works; a sign-in with Drive's box ticked clears it.
Each Drive, Docs and Sheets action then carries `unavailable` words (`IntegrationActionSpec`), so the service refuses it before any card and nothing reaches Google; the binding refuses it too, for an ask kept under an earlier sign-in.
The lasting key is a hidden Secrets entry labelled Google sign-in ("Keys"), used only through the `google-sign-in` broker: it puts the key in the `refresh_token` field of one renewal form sent to Google's token address, and hands the answer back to the binding.
The access key that renewal makes lives only in the app's memory, as each Gmail, Calendar, Drive, Docs or Sheets request's bearer; a start renews once.

Gmail, Calendar, Drive, Docs and Sheets are reached through Google's MCP servers for them, `gmailmcp.googleapis.com`, `calendarmcp.googleapis.com`, `drivemcp.googleapis.com`, `docsmcp.googleapis.com` and `sheetsmcp.googleapis.com` at `/mcp/v1` (`mcp.ts`), one MCP client each over streamable HTTP, connected on the first call and kept, with the access key as bearer and no redirect followed; only the profile read at sign-in, which names the account, and an attached file's bytes (`save_attachment`, below) go to Gmail's own API.
Google asks an AI-powered agent to use a client marked "Use this client for an AI-powered agent", and its Workspace AI tools terms forbid hiding a tool's classification, so `GOOGLE_CLIENT_SETUP_PAGE` names the Gmail, Calendar, Drive, Docs and Sheets MCP services and the mark, which Google's page fills in from the link, and the setup's first step says to leave everything else on that page as it is.
A key refused again just after a real renewal records `agent`, and a 403 whose words name Google's console page that turns an MCP service on records `service` with that page, since Google's refusal of a call to a service that is off is a finished tool result holding only those words; neither touches the sign-in's health, since Google took the sign-in, and the row's `client.mcp` names it (`IntegrationClientView`).
`client.mcp.off` names every service that is off, Drive, Docs and Sheets included, and `services` names the Gmail and Calendar ones among them, for a view from before Drive; the row's link is Google's one page that turns them all on (`googleMcpEnablePage`), naming Drive, Docs and Sheets too when the sign-in lacks Drive's permission, so one visit covers every service the person will need; it and the client's link carry the signed-in account as `authuser`, so Google opens them in that account.
The row then reads Mark your client for agents, whose Open Google Cloud opens the person's own client in its project, or Turn on and the services off, up to three by name and otherwise Turn on Google's services, whose Turn on in Google Cloud opens that page; its line says what works, what is switched off, the presses on Google's page (Next, then Enable) and that Infinitary checks again when the person comes back.
Pressing either button arms a return check: the next time the window takes the focus the row checks the integration (`inf:integrations:check`), its button reading Checking… meanwhile, and while a refusal still stands in the follow-up window its line says Google has not switched them on yet; when it clears, a polite live line names what came back on (`useGoogleReturnCheck`, `GoogleClientSetup.tsx`).
The phone's row says the same, and checks when its scene comes back active (`PhoneGoogle.returned`); Check now stays in the row's menu on the computer.
A check that leaves a refusal standing checks the refused services again on their own after waits of 5, 15, 30, 60 and 120 seconds, each counted from the previous check, so about four minutes in all (`GOOGLE_FOLLOW_UP_WAITS_MS`, through the binding's injected `schedule`), since Google takes minutes to switch a service on; a newer check, the sign-out, removal or close stops them.
A sign-in waits up to five seconds for its first probe (`GOOGLE_SIGN_IN_PROBE_WAIT_MS`), so the first view of a new sign-in already names a client or service Google refuses.
A refused key is not renewed again until the key ends, a follow-up check, which renews it once more, or Check now, which renews once more and reads `list_labels`, `list_calendars` and, on a sign-in with Drive, `search_files` for one file with no words of it, and Docs' `read_doc` and Sheets' `get_spreadsheet` for an id no file has, which a service that is on answers not found, as a new sign-in does; the next answer from a service clears what it refused.
Google can stop a call it was sent to ask the person first, an MCP elicitation that comes back as an input-required result: the host never answers it.
The binding hands the question back (`IntegrationAnswer.confirm`), and the service keeps it as a new ask for the same call, refusing the call's own ask by its new id (`confirming`), whose `write-answered` wake says nothing ran yet and not to call again, and the host's card names the service that asks and the action, such as Gmail asks before “Send a message” (the service the call went to, never Google's words), or, when Google asks about a read inside an action that changes or sends something (`IntegrationConfirm.step`), that read as a step of the action, such as Sheets asks before get_spreadsheet, a step of “Create a Google Sheet”, with a line saying the click answers only that question and the action may be asked about again before its next step, and shows Google's words, its Markdown bold and code as such and every other mark as text, then Google's question line, a line saying Gmail keeps any Always choice when Google offers one, the call, and the agent's reason under a heading naming whose words they are (`integrationConfirmCard.ts`).
Each of Google's choices is a footer button with Google's own label, as Google's approval guide asks of a client: Don't allow declining and Allow once the default, side by side, and the Always choices as quiet buttons in Google's order, which keep a row of their own when Google's long labels leave no room; nothing is picked before a click.
On Google's question about the call a sends action is named for, never a step (`IntegrationConfirm.tool`, `send_message`, `respond_to_event`, `share_file` and `request_access`, whose names are Google's own; `invite_to_event` calls Google's `update_event` and `reply_to_comment` its `add_comment_reply`, so theirs keep Allow once), the default follows the action's rule (INF-9048, the captain's pick "always"): while it is Asks you, Google's `ALLOW_TOOL_ALWAYS` is the default and the line says Infinitary still asks before each send not already allowed another way, and that the choice stops Gmail's question on every send, so those already allowed then go with no question, unless the call ran with no card of Infinitary's own, under a place's or the task's yes or inside an allowed job (`IntegrationConfirm.unasked`), when Allow once and the plain line stay, since an Always choice would leave such sends with no question (the captain's answer on the change's review); while it is Always allowed, Allow once stays the default and the line says that after an Always choice nothing asks before that action where the choice reaches, since Infinitary does not ask either (INF-10361), which holds for any action at Google asks; a change of the rule redraws an open question (`IntegrationAsks.redrawQuestions`), and reads and steps keep Allow once.
`IntegrationsService` keeps each Always choice it sends to Google, per connection, in `place-keeps.json` (its action, call, choice, label, asker and time, at most 32, through `IntegrationPlaceKeeps`), and Settings shows the newest one for the action's own call under the action, saying Gmail stopped asking and, by the action's rule, that Infinitary still asks before each send not already allowed another way or that sends go with no question (`ActionPlaceKept`, `IntegrationPlaces.tsx`); a connection signed out or replaced forgets its choices, since Gmail may ask that one again.
A click runs the action again and sends that one choice once with Google's request state to the first call of that action with the same service, tool and arguments.
The calls of the action that finished before Google asked, on any of its services, are kept for that retry and answer it in place of reaching Google again, so a read Google asked about is not asked about again and a change never happens twice; `create_spreadsheet` puts a question about adding its tabs or rows to the captain this way, and its retry makes no second sheet (`GoogleRun`, `mcp.ts`).
They are kept in the app's memory only, never on disk, until the retry takes them, the sign-in goes or the app quits, and at most for the days Google content is kept (`GoogleKeptCalls`, `keptCalls.ts`); a retry that finds them gone runs the reads again, and runs nothing when one of them changed or sent something, saying so to the crew.
When a call that changed or sent something finished before Google asked, such as Drive's `create_file` before Sheets names a new sheet's tabs, the question carries words naming it with the id Google gave (`GoogleConfirm.ran`), and the crew hears them with every outcome of that question, Not now and a refusal before it runs included.
Not now, which sends nothing, is offered only on a question with no Don't allow, since Google ends the call the same way for both.
A pick that is not one of Google's choices, or any choice but once, is refused, and no other ask joins that card.
The person's own client is its id and the Secrets reference of its secret in `userData/integrations/google-client.json`, 0600 (`GoogleClientStore`), and its secret a second hidden Secrets entry labelled Google client; the binding's `keepClient` is the one writer of both.
Without a kept client, the Google chip in Settings → Integrations opens the setup in place of the sign-in (`GoogleClientSetup.tsx`).
Its first step opens Google's page for a Desktop app client in Personal mode (`GOOGLE_CLIENT_SETUP_PAGE`); its second takes the client file Google gives for it, dropped, chosen or pasted into a masked field, and hands it whole to the home through `inf:integrations:client`.
The first step lists the three things to do on that page, which Google fills in from the link: type any name, tick Google's user data policy box, and press Continue, then Download JSON; it ends "Leave everything else as it is."
The home reads the file's `installed` fields (`clientFile.ts`), refusing a Web application file, one that is not Google's, or one missing its id or secret, and keeps nothing it refused; a file it takes becomes the kept client through `keepClientFile`, and the setup goes on to Google's notice and consent page for that client, reminding the person to sign in with the Google account that made it.
The row's typed client facts (`client` on the row and the addable entry: `kept`, `refused`, `endsAt`, and `runClient` for a run that names its own client) give its states: Set up with no client kept; Sign in with one kept and no sign-in; Connected; Sign in again for a refused sign-in, or one made with Infinitary's retired client, which nothing renews and whose button opens the setup; Your Google client stopped, offering Set up again, when Google refused the client; Stops on a date, offering Set up again, when the sign-in records when it ends, since a client still in Testing ends each sign-in after seven days.
The contract still lists `retiring`, which only a home from before Infinitary's own client retired sends and no view reads, because a desktop view reads that shape strictly; the contract's next major removes it.
With an own client, the consent page names its id, and the code exchange and every renewal go through the same broker, which puts the secret in the form's `client_secret` field beside the code or the lasting key, so the binding never holds it.
The exchange's broker use names a one-use id the sign-in in progress holds, never a form a caller wrote.
A sign-in records the client it was made with (`client` in `google.json`) and renews only as that client; one made with a client the person no longer keeps reads `needs_reauth` without asking Google, and one with no `client`, made with Infinitary's retired client, reads `needs_reauth` too unless a development run names a client that renews it.
When Google answers a renewal or a sign-in's code exchange with `invalid_client` or `deleted_client` for an own client, its record keeps that refusal and when (`refused`); a refused renewal also turns the sign-in to `needs_reauth`, and a refused exchange fails that sign-in, keeping none; the next sign-in Google accepts clears it.
The exchange follows the sign-in's cancel as a direct one does: a cancelled sign-in sends none, and one cancelled while Google answers drops the answer unread, never revoking it, since Google's revoke would also end an earlier sign-in this account made with the same client.
A sign-in whose wait ends after the exchange - Cancel, another sign-in or the 15-minute limit, while Gmail says whose account it is or as the earlier sign-in is let go - is not saved: it forgets its own key, asks Google to revoke only when no earlier sign-in stands, and leaves the earlier sign-in connected as it was; so does a failed one whose wait ends before the failure takes it.
A sign-in takes its wait before it is saved, and a failed one before it undoes anything: from then on Cancel, another sign-in and the limit no longer end it, so a failed one leaves no sign-in, asks Google to revoke, and says why it failed.
When Google names how long the lasting key of a sign-in made with an own client lasts (`refresh_token_expires_in`, as for a client in Testing), the sign-in records when it ends (`endsAt`); a sign-in made with the run's own client records none.
A failed or replaced sign-in keeps the client; removing the row forgets it with the sign-in, after the revoke, both Secrets entries included.
The broker declares the app's own sign-in, so every renewal, and the one that makes a key to revoke with at sign-out, runs without asking: signing in to Google in the app is the consent (INF-4096; the captain: "when the user sign-in to google in infinitary, that sign-in is already the consent").
Who it is signed in as, what Google granted, when the access runs out, its health and its key's reference are `userData/integrations/google.json`, 0600 (`GoogleSignInStore`).
An earlier version kept both keys in `userData/integrations/secrets/google/secrets.json`; at start, and again at the next use while Secrets is locked, the lasting key moves into Secrets and the file is removed (`MovedGoogleKeys`): the reference is written first, so an interrupted move repeats onto the same entry.
The access renews when it has less than one request's time left, and once more when Gmail refuses it; health is `needs_reauth` only when Google refuses the lasting key or the person's own client, or the sign-in was made with a client the person no longer keeps, and `unavailable` when Google cannot be reached or fails, or when Secrets is locked.
When a service answers 429, that service waits before its next request, and the others go on, since Google counts each service's daily requests apart (`waits.ts`): as long as Retry-After says; with none, until the next midnight Pacific time when the body names a daily limit (Gmail's `dailyLimitExceeded`, or a Google Cloud quota error whose limit is per day), since Google resets daily limits then; otherwise one minute, doubling on each refusal in a row up to an hour, until the service answers again.
A request during the wait fails with the wait's words before it leaves, so a rule's look fails with them and tries again at its next look; the sign-in's health stays as it was.
Removing the row asks Google to revoke the sign-in, as far as Google can be reached, and forgets it here and in Secrets either way; with no access key in memory, one renewal makes one to revoke with.
It also starts Delete Google content (`IntegrationsServiceOptions.deleteOutside`), since Google's [Workspace API user data and developer policy](https://developers.google.com/workspace/workspace-api-user-data-developer-policy) keeps no user data after the tool is disconnected; the row goes without waiting for a conversation in a turn, which is replaced once it pauses.

Google's 67 actions sit in six groups (`groups.ts`, "Groups"): Gmail: read, Gmail: change and send, Calendar, Drive, Docs and Sheets.
Each is one of the tools Google's MCP servers list, or a few of them, under the permissions the sign-in always had; `googleActions.test.ts` holds the whole list with each action's group, effect and rule.
A read and a change start at Google asks.
What reaches a person starts at Asks you: `send_message`, `invite_to_event`, `respond_to_event`, `share_file`, `reply_to_comment` and `request_access`.
What takes something away `startsOff`: `trash_message`, `trash_thread`, `delete_event`, `trash_file` and `clear_cells`; turned on, each runs at Google asks as any change does, so the person's own mail, event, file or cells go with no question until they set it to Asks you.
Four broader actions still reach what a narrower one is named for: `label_message` also removes labels, so it archives a message whatever `archive_message` is set to; `create_event` and `update_event` set guests and may notify them, under Google's own question; `update_cells` empties a cell given an empty text; and `move_file` into a shared folder lets that folder's people open the file.

Gmail's actions (`gmail.ts`) are `search_mail`, `read_message`, `read_thread`, `list_labels`, `list_drafts`, `read_draft` and `save_attachment`, which read; `label_message`, `unlabel_message`, `archive_message`, `mark_read`, `mark_unread`, `star_message`, `create_label`, `update_label`, `draft_message`, `update_draft`, `mark_spam`, `unmark_spam` and `restore_message`, which change; `send_message`, which sends; and `trash_message` and `trash_thread`, which start off; each action follows the per-action rule ("The rules").
Archiving, reading and starring are `update_message_labels` with Gmail's own labels, which takes neither `TRASH` nor `SPAM`, so the trash and spam actions use Gmail's tools for them.
`update_draft` replaces a draft whole, and Gmail's server takes no file with it, so files attached to the draft are lost, as its description tells the crew.
`search_mail` reads `search_threads`, up to 50 conversations a page with up to five messages each; `read_message` reads `get_message` with its whole text and lists each attachment's name, type and part, Gmail's `partId`, since Gmail's MCP server names no size.
With `thread` instead of `id`, a conversation's id as `message_received` names it, `read_message` reads `get_thread` and answers the conversation's newest message in the inbox whole, listing the others by id, sender and date, so a reply the person sent never stands in for the mail that arrived.
`save_attachment` (INF-2466) takes a message id and a part, reads the message (`get_message` with `FULL_CONTENT`) for Gmail's id of that part's file, and takes the file's bytes from Gmail's own API (`messages.attachments.get`) under the same `gmail.modify` sign-in, since Gmail's MCP server hands no file and refuses `RAW` for a message that has one.
From February 1, 2027 (`GMAIL_FILES_END`, the day's start in UTC), when Google's terms stop an AI agent's client reaching Gmail's own API, it refuses before asking Gmail and says the person saves the file from Gmail.
It declares `delivers: "file"`, so only a crewmate may call it: the first mate is refused with words to start a crewmate, before any card.
The host checks no file name: the call carries the crewmate's reason, which says which attachment it is and why, and Google's question about reading the message shows it, as Infinitary's card does with the exact input when the person set the action to Asks you.
The service saves the bytes into the calling task's hand-over folder through `IntegrationsServiceOptions.files`, 0600 and named by its sha256 and its own name (`handoverFileName`), on this Mac or through the source-file order on a computer that runs work, and answers only its name, type, size and path, fenced.
A computer that runs work and does not take work on the home's contract major is refused before the card and told to update, since it could not remove the file when due.
A saved file stays until the task closes, or until Google's words would go (30 days, or Delete Google content), whichever is first ([Task retention](task-retention.md#words-from-outside)).
Words read inside a saved file reach the crewmate unmarked, and Google's notice says so.
A message read is its plain text, or its HTML read as text in one pass over it, so markup a sender never closes cannot slow the app's own process.
`draft_message` is `create_draft` and `send_message` is `send_message`, with plain addresses, since Gmail's MCP server takes no display names; a reply names its message, and Gmail's server keeps it in the thread, and an address or subject with a line break is refused before anything is asked.
A reply names its subject too, `Re:` and the subject `search_mail` or `read_message` lists for the message it answers, and one without is refused before anything is asked (INF-9048): the app reads no mail to make one, since Google asks the person before that read, a second Gmail question for one send.
Where Gmail's tool list names no `send_message`, `send_message` writes the draft instead, sends nothing and says so.
Gmail tells `message_received` ("A message arrives") every five minutes from `search_threads` over the inbox with `THREAD_VIEW_IDS_ONLY`, which Google answers without asking the person: each conversation with mail received between the cursor and a minute ago is one item, oldest first, its summary naming the conversation's id.
An item's id is the conversation's in that look's window, never the conversation's own: a rule drops an item id it already carried, so a reply in a conversation it told fires again, and a look repeated from the same cursor names the same ids.
Google asks the person before anything reads a sender, subject or text from someone else's mail, and a look runs with nobody to ask, so an event carries no words of the mail; the crewmate reads it with `read_message`'s `thread`, where Google's question reaches the person on its own card, as above.
A rule may save one filter, `search`: Gmail's own search words, such as a sender, which the look adds in parentheses after its inbox and time words, so Google does the matching, the look still asks for ids alone and only matching mail fires; a rule with none fires for every new mail as before.
The words are refused when the rule is saved if they would leave those parentheses: more than one line, a quote left open, or a parenthesis or brace closed out of order (`searchWordsProblem`), since an `OR` outside them would join the inbox or the window.
The event's description names the field, so the first mate fills it from the person's words through `schedule_prompt`'s `event_filter`.
The cursor is a time to the second with the mailbox it belongs to, and consecutive looks search windows that meet without overlapping: in seconds since 1970 Gmail's `before:` holds its own second, as `after:` does, so a look searches up to the second before the next look starts; mail under a minute old waits for the next look, since Gmail's search may not hold it yet.
Google counts each `search_threads` as 10 of the Gmail MCP server's 5,000 requests a day for the person's Google Cloud project, so one rule looking every five minutes spends 2,880 a day and leaves the rest for the crew's reads.
Every rule listening for mail shares that budget (`shared` on the event, `scheduler.ts`): with n turned-on rules that look, each looks every 5×n minutes, held or put-off rules counted and rules waiting on a paused integration or a replaced connection left out, so together they look about once every five minutes.
The first look starts from now and fires nothing; a cursor from another mailbox, or a Gmail history id an earlier version kept, starts from now and answers `resynced`, as does a look that would read more than ten pages.
Calendar's actions (`calendar.ts`, INF-786) are `list_calendars`, `list_events`, `search_events`, `read_event` and `free_busy`, which read, `create_event` and `update_event`, which change, `invite_to_event` and `respond_to_event`, which send, and `delete_event`, which starts off; all follow the per-action rule.
Calendar ids come from `list_calendars`; actions use the primary calendar when none is named, and paged lists return `next_page`.
Times are RFC 3339 instants with explicit offsets, or dates for all-day events whose end is exclusive; a start and end have the same shape, and the end follows the start.
An update patches only the fields named; a replaced attendees list is sent as the guests added and the addresses removed against the event's own list, read first; changing times supplies both start and end.
`send_updates` declares guest notifications (`none`, the default, `all` or `externalOnly`), sent as Calendar's `notificationLevel` with `NONE` when omitted, and that choice stays in the exact input the captain approves.
`free_busy` is Calendar's `suggest_time`: up to five free times when everyone named is free, and it changes nothing.
`invite_to_event` adds guests to an event and names them to Google alone, leaving those it has, and `respond_to_event` answers for the signed-in account with an optional comment; both notify everyone unless `send_updates` says otherwise, since telling people is what they are for, while `delete_event` notifies no one unless it does.
Calendar tells `event_changed` ("A calendar event changes") every five minutes, filtered by `calendar` (an id from `list_calendars`, primary by default).
Each look reads `list_events` ordered by when each event last changed, for events from a day ago to a year ahead, and fires those changed since the cursor: its time and the revisions at that time, with the calendar and account; the first look starts at the newest change and fires nothing.
Calendar's MCP server cannot list only what changed, so each look reads every page of that year; looking every five minutes keeps a calendar of 800 events there to 1,152 requests a day, inside Google's free 5,000 a day for Calendar.
Each changed event carries an id derived from its calendar, event id and revision, so two edits of the same event can both fire while a replay of one revision deduplicates.
The summary carries title, event id, calendar and times, never its description or guests; a cancelled event does not fire.
Another account or another calendar discards the old cursor and keeps now without firing; a failed or incomplete look never advances the cursor.
Drive's actions (`drive.ts`, INF-7009) are `search_files`, `list_recent_files`, `read_file`, `save_file`, `read_file_details`, `list_file_permissions`, `list_file_versions` and `list_shared_drives`, which read; `create_folder`, `create_file`, `rename_file`, `move_file`, `copy_file`, `upload_file_version` and `resolve_comment`, which change; `share_file`, `reply_to_comment` and `request_access`, which send; and `trash_file`, which starts off.
None deletes a file for good, takes away someone's access or makes someone else the owner.
`search_files` reads Drive's `search_files` with Drive's query words built from the input, never typed by an agent: `name`, `words` (a file's name or text), `folder` (anywhere inside it) and `type`, at least one, with trashed files left out, up to 100 files a page, each with its id, name, type, owner, last change, size and link, and `next_page`.
`read_file` reads `read_file_content`, cut after 100,000 characters with `cut` and the whole length, and says so when Drive reads no text from a file.
`save_file` reads the file's facts first (`get_file_metadata`), then `download_file_content`: an ordinary file byte for byte, and a Google Doc, Sheet or Slides deck exported as PDF, or as Word, Excel or PowerPoint when `as` names it.
It refuses a folder, another of Google's own types, and a file past 25 MB, Gmail's own attachment limit, before downloading it and again once an export arrives; like `save_attachment` it declares `delivers: "file"`, and the service saves it the same way.
`read_file_details` answers a file's facts, folder, description and what the captain may do with it, and with `comments` its comment threads, whose ids `reply_to_comment` and `resolve_comment` take.
`create_file` and `upload_file_version` take a file's `text` or its `base64`, one of the two, up to 100,000 characters (`DRIVE_WRITE_CHARS`), and keep the type they are given: `create_file` tells Drive to convert nothing, and a Google Doc or Sheet, which takes no uploaded version, comes from `create_document` or `create_spreadsheet`.
`rename_file` and `move_file` are Drive's `update_file` with the name or the folder alone.
`share_file` names one `email`, or `anyone_with_link` in so many words, never both, with a role below owner; only a person's access may end by itself (`until`).
Docs' actions (`docs.ts`) and Sheets' (`sheets.ts`), INF-7010, read, make and change files; every change but `clear_cells` starts at Google asks, and on a card of Infinitary's, for an action set to Asks you, Allow for this task covers one doc or one spreadsheet by its id, or new ones in one folder (`googleFileScope`, `newGoogleFileScope`, `scopes.ts`).
`read_document` is Docs' `read_doc` without the suggestions nobody accepted, whose structure the app writes as text with headings, nested lists and tables, cut after 100,000 characters.
`create_document` is Drive's `create_file` with the text as Markdown, which Drive imports into a Doc's own headings, lists, bold and links; `append_to_document` is Docs' `update_doc` inserting plain text at the body's end, and `replace_in_document` its `replaceAllText`, answering how many places changed.
`read_sheet` reads Sheets' `get_spreadsheet` for the tabs and their sizes when no range is named, and `get_values` for a range in A1 notation, as the sheet shows the values, cut after 100,000 characters.
`create_spreadsheet` is Drive's `create_file` for an empty Sheet, then Sheets' `update_spreadsheet` naming its tabs and `update_formulas` entering its first rows; once Drive made the file, a later step that fails is answered with the new sheet and `incomplete`, so the crew never makes a second.
`update_cells` sets a range with `update_formulas`, read as typed.
Google's Sheets setters take no input option and both read every value as typed, so `entered: exact` gives each text cell Sheets' leading `'`, which keeps it as text unshown.
`append_rows` is `append_values` after the last filled row of a tab's or range's table, read as typed.
`read_sheet_details` answers a spreadsheet's language, time zone, tabs with their sizes and frozen rows, and named ranges, without a cell's value.
`update_formulas` takes only formulas, `add_tab`, `rename_tab`, `copy_tab` and `insert_rows_or_columns` change a sheet's shape, and `clear_cells` empties the ranges it names; a tab is named as the sheet shows it, and one that is not there is refused with the names of those that are.
Every service shares one renewal, and each keeps its own wait: a Calendar rate limit holds Calendar alone.

`googleSetup` names a client only for an unpackaged run that sets `INFINITARY_GOOGLE_CLIENT_ID`; a packaged build names none.
`googleSetup` offers Google in development and packaged builds on both stable and alpha channels, for the captain's private experimental rollout.
Each person's own client is made in their own Google Cloud project, so Google reviews nothing of Infinitary's and the app claims no verification or assessment.
Packaged builds sign in only as the person's own client and reach Google's HTTPS endpoints, ignoring development client and endpoint overrides.
An unpackaged run uses Google's endpoints, or may name a client and a stand-in Google: `INFINITARY_GOOGLE_CLIENT_ID`, `INFINITARY_GOOGLE_CLIENT_SECRET` and `INFINITARY_GOOGLE_URL`, every address under that one (`googleSetup`).
Google or an account's administrator may still refuse access; offering the chip is not proof of policy compliance.
[Google data flow and prompt injection](google-verification.md) owns how the data moves, what it protects and the way out the app cannot close.

## Google's notice

Before Google's sign-in starts, the app shows Google's notice and waits for the person's accept (INF-949).
Google's [Workspace user data and developer policy](https://developers.google.com/workspace/workspace-api-user-data-developer-policy) asks for an in-app disclosure of the data used and where it goes, never only in a privacy policy, that immediately precedes the consent request, and for no collection before an affirmative consent.
The notice's words are `INTEGRATION_NOTICES` in `src/shared/integrations.ts`: what Infinitary uses from Gmail, Calendar and Drive, Docs and Sheets included, and where it goes, which is the person's AI provider, another computer that runs the work, and the saved task records.
For the saved task records it says how long what the agents read stays, 30 days, how to delete it sooner, here and on the computers that run the work, in Settings → Integrations under Data, and what stays until the task is deleted: what the agents wrote themselves.
It says a crewmate can save an attachment or Drive file into its task's folder, that the file stays until the task closes or 30 days pass, and that words read inside it are unmarked and outlast the 30 days (INF-2466).
It says a crewmate can make, copy, rename and move files, upload a new version, and make Google Docs and Sheets and change their text and cells, that Infinitary asks for all of Drive, which could also delete files for good, and that no action of Infinitary's does that; and that removing Google deletes what the agents read and saved, not what they wrote.
Its summary says each message, invitation, answer, share, comment reply and access request waits for the person's approval, that the trash, delete and clear actions are off until turned on, and that Google asks itself before Infinitary reads or changes what others own or see, an event with guests included, while labels, drafts and changes to the person's own events, files, docs and sheets go with no question unless they set that action to Asks you (INF-10361).
People already signed in are not shown the notice again: an action added later starts at its rule, so its first card, Infinitary's or Google's, is where they meet it.
Only the person's agreement and settings with their provider decide whether that provider trains on what it receives, while Google does not allow its data to train AI models, so the notice says both and asks the person to check their provider before connecting.
The core holds the accept as a fact of the sign-in: `IntegrationsService.signIn` refuses a kind with a notice unless the request carries `{ noticeAccepted: true }`, before any browser opens, before a waiting sign-in ends and before anything is asked of Google.
The accept covers one sign-in and is never saved, so every way into Google's sign-in shows the notice again: the chip, a row's Sign in again, and a card that opens Google's sign-in.
Its last group says what the app does against a message written to mislead an agent, and the way out it cannot close: a crewmate's own reach to the internet (INF-951, [Google data flow and prompt injection](google-verification.md#prompt-injection)).
Open the page again, while that sign-in waits, reuses the accept it followed.
Cancel, closing Settings or leaving the tab asks nothing of Google.

## Banks

Bank accounts (`bank`, `src/core/integrations/providers/bank/`) connect read-only bank accounts through the person's own Enable Banking application, one row per linked bank or account (for example Rabobank, Knab, Revolut, and PayPal).
Settings -> Integrations' `+ Bank` chip generates a 2048-bit RSA keypair inside Secrets custody (`keepGeneratedHidden` + `cert.ts`, PKCS#8 DER sealed and zeroed inside the protected owner; refused without creating a key when Secrets is locked or unavailable), keeps the private key as a hidden entry (`Enable Banking key`), and returns only the public X.509 certificate (downloadable as `.pem` or copyable) and redirect address (`https://enablebanking-callback.invalid/callback`, since Enable Banking rejects loopback `http://` redirect addresses in production) to register in the Enable Banking Control Panel as a free restricted-mode Production Account Information application, activate the application, link each bank account in the Control Panel, and save the Application ID in `userData/integrations/bank-app.json` (0600, no private key).
Every Enable Banking call runs through the `enable-banking` Secrets broker (`broker.ts`), which declares `signIn: true`, signs a 1-hour RS256 JWT inside the protected owner, and sends only to `https://api.enablebanking.com` (unpackaged test runs may point `INFINITARY_ENABLE_BANKING_URL` at a local HTTP loopback stand-in via `homeIntegrations.ts`, while packaged builds ignore `INFINITARY_ENABLE_BANKING_URL` and remain pinned to `https://api.enablebanking.com`) on a strict read/session allow-list (`GET /aspsps`, `POST /auth`, `POST /sessions`, `GET` and `DELETE /sessions/{id}`, and `GET /accounts/{uid}/details|balances|transactions`); no payment path exists in code, and redirects are refused.

Linking picks a bank from `GET /aspsps?country=NL` (which includes Revolut and PayPal for personal and business alongside traditional Dutch banks, with specific recovery guidance on 403 inactive-app replies) and an account type (`personal` or `business`), opens the bank's authorization page in the person's browser (reporting open failures with a copyable URL and working from a window on another computer), and finishes when the person pastes the returned address containing `code` and `state`; each linking attempt is consumed once before the session exchange, a mismatched state, error parameter, missing/mismatched bank or PSU type, or empty account list is refused and retires any created session (retaining recoverable cleanup if revocation fails), and the paste step offers restarting after an error.
Linking a second row of the same bank assigns a clean numbered default name (such as `PayPal 2`, `PayPal 3`, kept on `BankConnectionRecord.name`) instead of falling back to the name-clash repair's bracketed id; a second PayPal account links best from a private browser window, since PayPal's login otherwise reuses the first account.
Each bank row's menu in Settings -> Integrations holds Rename, which opens the row's name in place (`IntegrationRename.tsx`) and saves it as the row's own setting through the service's one rename check ("Names"), so two PayPal rows can read `PayPal personal` and `PayPal business` in Settings, on the phones, in the first mate's roster and in every lookup; an empty name goes back to the default, and the chosen name stays through Sign in again, which keeps the row's id.
Multi-currency sessions—including Revolut sessions holding separate EUR and USD accounts and PayPal multi-currency wallets whose account currency is `XXX` with EUR and USD balances—preserve each account's, balance's, and transaction's currency.
Each bank row exposes three read actions, all starting at Asks you: `accounts`, `balances`, and `transactions` (with `date_from`, `date_to`, `status`, `page`, and `page_size`).
Every answer is fenced as `bank-data` with `kept: { days: 30, what: "bank data" }` (`SavedOutsideData`), since remittance descriptions and counterparty names are words anyone can write; refusal messages carry no bank-supplied text.
Settings -> Integrations -> Data deletes all kept outside data on demand, whereas removing a Bank or Google connection deletes only that provider's saved data without erasing the other provider's saved content.
Per-account reads are kept in a 0600 local cache (`bank-cache.json`) with a 15-minute range-aware short cache and a rolling 24-hour budget of 4 unattended provider HTTP reads per account (across balances, transaction refreshes, and continuation pages); every answer states `cached_at` and `cache_age_seconds`, preserves distinct identical-looking bookings, and marks incomplete pages when paging stops at a limit.
Cached balances and transactions expire after 30 days (matching `bank-data` retention) and are also cleared by Settings -> Integrations -> Data, while 24-hour read-budget timestamps remain separate so deleting cached data never resets the provider read limit.
Consents are capped at 180 days and the bank's `maximum_consent_validity`, bound to the bank's confirmed deadline (surfacing unknown consent honestly if omitted): within 7 days of expiry the row shows a renewal notice with Sign in again (updating on open Settings tabs as boundaries pass), and past expiry health turns to `needs_reauth` with Sign in again and live reads are refused until renewed.
Renewing a bank row retires the superseded session and keeps existing approvals only when the approved stable account set and account type match; a different account set resets Always-allow grants, forgets saved place-yeses, and rotates the connection reference.
Removing a bank row ends its session at Enable Banking (`DELETE /sessions/{id}`), deletes its cached data, and forgets the hidden RSA key in Secrets once no bank rows or pending revocations remain (retaining recoverable cleanup if revocation or key deletion fails).
Older desktop views that do not list `bank-integration` receive `inf:integrations:list` and `inf:integrations` without `bank` rows or addable entries (`cardCompatibility.ts`); both the Android and iOS companion apps render linked bank rows under Settings -> Integrations with their status and consent notices.

## ClickUp

ClickUp (`clickup`, `src/core/integrations/providers/clickup/`) connects the person's ClickUp workspaces through ClickUp's REST API with a personal API token, one row per workspace the token reaches.
Settings -> Integrations' `+ ClickUp` chip opens a form with one `SecretField`: the token is checked with `GET /api/v2/user` and `GET /api/v2/team`, kept as a hidden Secrets entry (`ClickUp API token`, never listed to the crew), and cleared from the field at once; a token ClickUp refuses is forgotten and creates no row.
A pasted token that reaches more than one workspace adds one row each (`clickup-<workspace id>`), named `ClickUp`, then `ClickUp 2` and so on on a clash, with no reserved identity; connecting again with a new token keeps existing rows and adds new workspaces, and a row the new token does not reach shows Sign in again (`unreached`) until a token that reaches it, whatever another row's answer is.
A new row's number is chosen against every name the service holds.
A 401 turns the rows to `needs_reauth` only when it carries one of ClickUp's token codes (`OAUTH_019`, `021`, `025`, `077`) or `GET /v2/user` also answers 401, since ClickUp answers other 401s for items a valid token cannot see; Sign in again opens the token form.
The token's owner and workspace form `accountIdentity`, so a token for a different person resets Always allow.
Every call runs through the `clickup-api` Secrets broker (`broker.ts`), which declares `signIn: true`, sends the token as the whole `Authorization` header to `https://api.clickup.com` only (unpackaged runs may point `INFINITARY_CLICKUP_URL` at a local loopback stand-in; packaged builds ignore it), refuses redirects, and refuses any route not in the allow-list (`routes.ts`), a table of ClickUp v2 and v3 routes by method and path.
A row offers 113 small actions in 11 groups (`groups.ts`, `actions/`): the workspace and its Lists, folders and Lists, reading tasks, creating and moving them, their fields, tags with links and checklists, comments, time, views and goals, Docs, and chat.
Reads, changes and sends start at Asks you; the three deletes, of a checklist, one of its items and a time entry, start off.
An action that other people can be told of, a comment, an assigned comment or a chat message, is a send.
A task is archived, never deleted, and no route deletes a task, List, folder, comment or Doc: each `DELETE` route empties a custom field, takes a tag, a dependency, a link or a second List off a task, or removes a checklist, one of its items or a time entry.
Each action is one object with its fields, its place and its requests (`ClickUpAction`, `action.ts`), and reaches ClickUp only through `clickupCall.ts`, whose requests the broker checks against `routes.ts` again.
Every change and send is for one place: the task's List, which the call names in `list_id` and the app checks against the task in ClickUp before sending; both Lists for a move or a second List; the List, folder or Space being changed; the Doc; the view; the channel, the message or the people of a direct message; or the workspace for time entries.
An Always allow for one place reaches only that place.
A tag added to a task is looked up among its Space's tags, in any case, and an unknown one is refused with the ones that exist (`reach.ts`); a status goes to ClickUp by its name, a priority by its number, and a custom field and its options by their ids, which the reads answer.
Searching tasks and Spaces by words scores whole words, parts of words and small spelling slips (`match.ts`).
Adding to a task's or List's description sends the whole of it back in Markdown, so it is refused when ClickUp shows the words only as plain text (`shownMarkdown`).
A task's answer carries what a caller needs to act on it: its folder's path, each time in milliseconds as ClickUp gives it beside its date, and each chosen option's own id (`facts.ts`); `detail: "full"` answers ClickUp's own words whole.
An action that takes two requests says what was already made when the second fails.
`save_task_attachment` puts an attachment in the calling task's hand-over folder: it is asked for without the token, only from ClickUp's own file hosts, and up to 25 MB.
`attach_file_to_task` sends one file of a task's computer, up to 25 MB, which the call names by its path and sha256, so a file changed since the captain read the card is refused; one that may hold a key or a sign-in is refused by the path given and by the path that leads to ([Files](files.md), "A file an integration sends").
`read`, `change` and `comment`, the three broad actions a row had, are the row's `splits` (`oldNames.ts`, "Splitting an action"): each old route, with its body, reaches the one action it means, and a body that means several is refused with their names.
A workspace id in a path must be the row's own, but ClickUp's other ids name no workspace, so one row does not fence a token that reaches several workspaces from a List in another; the row's name and about line say which workspace it is.
A read that meets a rate limit (429) waits for ClickUp's reset (at most about a minute) and tries again, up to three attempts; a write is sent once and never retried, and one that failed after it was sent, or that ClickUp answered with a server error (5xx), is an unknown outcome the caller checks by reading.
Refusals carry ClickUp's status and `ECODE` only, never its own words.
Every answer is fenced as `clickup-data` with `kept: { days: 30, what: "ClickUp data" }`, since task names, descriptions and comments are words anyone can write.
Removing a row deletes only ClickUp's saved data (`IntegrationsServiceOptions.deleteOutside(label)`), and removing the last row forgets the token in Secrets.
Older desktop views that do not list `clickup-integration` receive the views without `clickup` rows or addable entries (`cardCompatibility.ts`); both phone apps list the rows with their account and a sign-in-again notice.

## GitLab and GitHub Enterprise

Each signed-in GitLab host (`gitlab`) and GitHub Enterprise host (`github-enterprise`) is its own integration (`providers/forgeHosts.ts`), over `ForgeSignIns` and its existing locked per-host files, health and renewal.
The public GitLab row is named GitLab; self-hosted rows use their address, with the existing server-name fallback for an address too long for a row.
Both kinds are always addable and reserve no signed-out identity; the ordinary integration name repair keeps their names distinct from other connections.
Ids are derived from the host with a hash so addresses that differ only in punctuation, or exceed the id shape, remain distinct.
Each row has its host's named actions ("A forge's named actions"), action switches, the Paused switch, Check now, and Sign out and remove, using the same gateway and captain approval as GitHub.
A task reaches the named host through the gateway's account route with no project, so even a write to its own project asks; a kept ask records that host and is sent through it rather than the task's current project.
The first mate reads and writes as its seat, under the same rules; the existing integration relay gives crewmates on other computers the same rows without transferring a sign-in.
GitLab paths are relative to `/api/v4`; Enterprise paths are relative to its REST API.
The GitLab chip opens the existing browser registration guide or key alternative; GitHub Enterprise opens its existing key form.
A signed-in host's form opens below its row, while a new host's form opens below the chips.
Older host sign-in cards still name the host in `signIn`; a new `integration-add` handoff can name a kind and host before the forge knows that server, carried as a typed `gitlab:<host>` or `github-enterprise:<host>` arrival.
Add project's signed-out host selector offers Sign in to that host, opening Integrations with its form ready; signed-in hosts keep their project listing in Projects.
Project cloning, change requests, checks and merges continue through the project forge, unchanged.
These kinds declare no Automation events, and their sign-ins stay with the project forge.

## Bitbucket

The signed-in bitbucket.org host is the `bitbucket` integration, one row named Bitbucket over `ForgeSignIns` and its per-host file and health, like GitLab's public row (`docs/forge.md`, "Bitbucket sign-in and projects").
The Bitbucket chip opens the key form for an Atlassian API token, naming the scopes to tick.
The row shows its account and health, with its named actions, action switches, the Paused switch, Check now, and Sign out and remove, using the same gateway and captain approval as GitLab's row.
Its paths are relative to `/2.0`, its page size is `pagelen`, and Allow for this task covers one action in one repository (`/repositories/{workspace}/{repo}`, without case), with the repository itself asking apart.
A task reaches bitbucket.org through the gateway's account route with no project, so even a write to its own repository asks; its own project's calls go through `github_read` and `github_write` (`docs/forge.md`, "On Bitbucket").
Bitbucket's runs are not events an Automation rule looks at.
The app's own pull requests, checks and merges on Bitbucket use the same sign-in (`docs/forge.md`, "Bitbucket pull requests").
A typed `bitbucket:bitbucket.org` arrival opens its form like GitLab's.
A Bitbucket Data Center server is a `bitbucket` row named by its host, signed in with an HTTP access token through the same form's address field (`docs/forge.md`, "Bitbucket Data Center").
Its actions take the server's own REST paths, starting with `/rest/`, its page size is `limit`, it has no actions for issues, pipelines, downloads or variables, which its server does not have, and Allow for this task covers one action in one repository, with the repository itself asking apart (`projects/{KEY}/repos/{slug}`, or a person's own `~slug`, keyed by their user slug, without case), whichever of the server's APIs a path names (`docs/forge.md`, "On Bitbucket Data Center").

## e-Boekhouden

e-Boekhouden (`eboekhouden`, `src/core/integrations/providers/eboekhouden/`) connects the person's own e-Boekhouden administration through its REST API v1, one row per API token.
Settings -> Integrations' `+ e-Boekhouden` chip opens a keyboard-reachable form with one `SecretField` for the API token, which is typed nowhere else and never returned to a window.
Connect keeps the token as a hidden Secrets entry (`e-Boekhouden API token`) and checks it by starting a session and reading one ledger (`GET /v1/ledger?limit=1`) through the broker; `GET /v1/administration` is not used, since e-Boekhouden gives that list only to accountants.
A token e-Boekhouden refuses, an unreachable API or locked Secrets refuses with words and keeps nothing; a rate limit, an administration not activated (`SECURITY_004` to `006`) or another answer that is not about the token shows e-Boekhouden's own code and words, and neither marks the row as needing a new token.
Once a session has started, only a 401 on a request marks the row as needing a new token; a 403 there (no permission for the resource, a period the accountant closed) leaves the row alone.
The row is named after no reserved identity: its default name is `e-Boekhouden`, numbered (`e-Boekhouden 2`) when another connection of any kind holds it, and its `accountIdentity` is the kept token's own hidden entry, so a replaced token is a new identity with no standing yes.
Two tokens for the same administration are two rows.
A quick MCP row the person added by hand keeps working beside it until the person switches over.

Every call runs through the `eboekhouden-api` Secrets broker (`broker.ts`), which declares `signIn: true`.
The broker does the session exchange inside the protected owner (`POST /v1/session` with the API token), keeps the session token in memory only, renews it five minutes before its hour ends, starts a new one once when e-Boekhouden answers 401 to a kept session, and sends only to `https://api.e-boekhouden.nl` on the 37 routes of OpenAPI v1 (`isAllowedEboekhoudenRoute`), refusing redirects.
Unpackaged runs may point `INFINITARY_EBOEKHOUDEN_URL` at a loopback stand-in (`homeIntegrations.ts`); packaged builds ignore it.
`openapi.ts` holds the route table and the request-body schemas read from the API's OpenAPI document, and `jsonSchema.ts` checks a body against them.

A row has 45 actions in eight groups (`groups.ts`), read from two tables: `reads.ts` (24, each one GET route) and `writes.ts` (21, each one POST, PATCH or DELETE route).

| Group | Actions | Starts at |
| --- | --- | --- |
| Read administration | `list_administrations`, `list_linked_administrations`, `list_invoice_templates`, `list_email_templates`, `list_units` | Asks you |
| Read bookings and ledgers | `list_bookings`, `get_booking`, `list_ledgers`, `get_ledger`, `list_ledger_balances`, `get_ledger_balance`, `list_cost_centers`, `get_cost_center` | Asks you |
| Read invoices | `list_invoices`, `get_invoice`, `list_unpaid_sales_invoices`, `list_unpaid_purchase_invoices` | Asks you |
| Read customers, suppliers, products and members | `list_relations`, `get_relation`, `list_products`, `get_product`, `list_product_groups`, `list_members`, `get_member` | Asks you |
| Book | `book_purchase_invoice` (mutation type 1), `book_sales_invoice` (2), `book_customer_payment` (3), `book_supplier_payment` (4), `book_money_received` (5), `book_money_sent` (6), `book_journal_entry` (7) | Asks you |
| Make and send invoices | `create_invoice`, `send_invoice` (a send) | Asks you |
| Change records | `create_` and `update_` for `relation`, `product`, `ledger`, `cost_center` and `member` | Asks you |
| Delete | `delete_product`, `delete_cost_center` | Off |

A list's fields are named filters, `%` and `?` in a text turn it into e-Boekhouden's `like` filter, and `date_from` and `date_to` make one inclusive `date` range.
`filters` takes the rest by e-Boekhouden's own names and operators (such as `description[not_like]`).
Which operators a name takes follows its format in the published description (`EBOEKHOUDEN_FILTER_OPERATORS` in `openapi.ts`): a text, a number and a date each take their own, and a plain one, such as a booking's `type`, takes none.
A name the route does not take, an operator the name does not take, or two filters on one parameter is refused before anything is sent, since e-Boekhouden promises no error for a filter it drops and its answer would read as a filtered one.
Paging is `limit` (up to 2000, 100 unless named, 500 for the unpaid lists) and `offset`, and an answer's `count` is its own rows, never a total.

Some reads add what the API leaves out:

- a booking and each of its rows carry `ledgerCode`, `ledgerName` and, on the booking, `typeName`; a balance carries its ledger's `name`.
  The ledgers behind them are kept in memory for five minutes (`LEDGERS_KEPT_MS`) and read again sooner when one is missing or the row changes a ledger.
- an unpaid list opens with `pageOutstandingSubtotal`, that page's sum, or null when a row has no readable amount.
- `list_relations` gives only id, type and code, as e-Boekhouden does; `names: true` adds each name at one more request each, for at most 100 a page.

An answer without the list or record it should hold is a failed read, never an empty one.

A change takes the record's own fields in `body`, checked against the published schema before anything is sent, so an unknown or wrongly typed field is refused; `show <name> <action>` gives that same schema.
A booking action sends its own mutation type and refuses a body that names another, naming the action that books it.
`create_invoice` refuses an `email` part, since e-Boekhouden mails that invoice to the customer at once; `send_invoice` needs it and is the only action that mails, with its own rule and its own yes (place `invoice-email`).
A delete `startsOff` and is `noLasting`: even once switched on, each call asks, and its card offers no Always allow or task-wide yes.

`read`, `change` and `remove` are the broad names these actions replaced (`oldNames.ts`, "Splitting an action"): `resource` and `id`, `record` and `body.type`, or `record` name the one new action a call means.
`send_invoice` kept its name, input and effect, so it is an action and no split, and a yes for it still holds (`earlier`).

A change or removal that may have left without a clear answer (no answer, a 5xx) raises `IntegrationOutcomeUnknown` and is never sent again on its own; the answer says to read the record first.
Answers are fenced `eboekhouden-data` and kept 30 days (`what: "e-Boekhouden data"`), deleted with the row or by Settings -> Integrations -> Data, and the API token and session token are redacted from every answer.
Replace token validates the new token the same way before swapping the hidden entry; Remove deletes the row, ends the session and forgets the hidden entry.
Older views that do not list `eboekhouden-integration` get no e-Boekhouden rows or chip (`cardCompatibility.ts`); the phone apps draw its rows like Bank rows.

## 1Password

1Password (`onepassword`, `src/core/integrations/providers/onepassword/`) connects a 1Password service account as a live source for [Secrets](secrets.md#linked-credentials), with no agent actions (`actions: []`) and no events.
The service account token is typed only into `SecretField`, kept as a hidden Secrets entry, and spent only through the `onepassword-service-account` `signIn` broker inside Infinitary's own process via `@1password/sdk`.
Setup lists the accessible vault names, recommends a read-only service account scoped to the fewest vaults needed, and warns when the token reaches more than one vault (`@1password/sdk` does not expose an API to identify the service account's own accessor UUID).
Pausing the 1Password row stops both live credential reads and item picker calls until resumed.
Your own account is the other connection (`mode: "desktop"` in `onepassword.json`): the SDK's `DesktopAuth`, which loads the 1Password app's `libop_sdk_ipc_client` library with `process.dlopen` inside Infinitary's own process, so 1Password's own prompt, naming Infinitary's process, is the sign-in.
Settings names the switch to turn on in the 1Password app (Settings, Developer, Integrate with other apps); authorization lapses after 10 idle minutes or a lock, and 1Password grants the whole account while Infinitary reads only linked items.
Only the account name is kept, as a hidden entry spent through the `onepassword-desktop` `signIn` broker; Infinitary never keeps an account password or Secret Key.
`inf:integrations:onepassword:desktop` reports `deferred`, `no-app`, `no-screen` or `available` for the computer that keeps Secrets (`desktopSupport.ts`); Settings says why the own account is not offered and offers the service account.
Own-account linking is built but not offered: `onePasswordDesktopState` checks `deferred` first, and answers it on a Mac always and elsewhere unless `fieldIds` is set, so the note names the real reason before a missing app or screen.
A link must name its field and section by stable 1Password ids, the SDK gives those only together with the values, and setup may not read values, so the captain chose to defer the own account until a value-free way exists; a Mac also stays on the service account because the signed release is expected not to load the app's library.
No release sets `fieldIds`: only `desktopSupport.test.ts` does, and the stand-ins override the state, so the journeys and unit tests exercise the link while Settings shows `integrationsOnePasswordDeferred` and offers the service account.
A check never calls 1Password in this mode, since that would raise the prompt unasked, and the connection shows no vault list or multi-vault warning.
The own-account picker lists no fields, since the SDK names an item's fields only together with their values: the link form takes a pasted reference and reads no value: the vault and item are bound by their ids from names-only calls (`verifyTarget` keeps the section and field as pasted), and the value is read only on an approved use, which resolves the linked reference after those name lookups.
The SDK gives a field's id only with its value, so a link keeps the field's name as pasted: a field renamed in 1Password makes the use end `unavailable`, but another field that takes the old name would be read instead, which is why verified ids are required before the own account is offered.
A call that outlives the prompt wait, or is still waiting when the connection is disconnected, is aborted so it starts no further SDK call, and `connectDesktop` checks the one-connection rule again before saving, since another Settings window can finish connecting while the prompt waits.
A service account's `onepassword.json` keeps the shape the first build wrote; only an own account adds `mode`.
A use that waits on the prompt for the request lifetime (`SECRET_REQUEST_LIFETIME_MS`) ends `unavailable` with `reason: "onepassword-prompt"` and `where`, the computer the prompt waits on; the crew's inject help names it, and a computer that runs work hears the reason only when it lists `secrets-onepassword-desktop`.
Replace token validates the replacement through the broker before swapping the hidden entry, so a bad token never breaks an active connection.
Disconnect (`inf:integrations:remove`) forgets the hidden token or account name and removes every linked credential bound to that connection in `links/`.
An unpackaged run may set `INFINITARY_STAND_IN_ONEPASSWORD` to a JSON fixture path for isolated end-to-end verification; packaged builds never enable the stand-in.

## The inbox

The inbox, named Infinitary Inbox (`inbox`, `providers/inbox.ts`; INF-1214, direction A), lets a person's own program on this computer drop a freeform event that wakes the first mate.
It has no account and no actions: it is on or off, and its one event, `event_arrived` ("An event arrives"), is what an Automation rule listens to.
It is Infinitary's own integration, so Settings gives it its own section above the connections, off until the person turns it on, saying what it is and that it can be turned on (the captain's reply on INF-1214: "it should be its own section, and default it's off, and we tell the user what it is, and that they can turn it on").
Turning it on (the section's switch, `inf:integrations:sign-in` with the kind `inbox`) answers at once with no browser, and turns its rule on with it (the captain's reply on INF-1214: "once the user adds this integration, it should automatically turn on the automation rule").
That rule, Infinitary Inbox events, is made and turned on unless a rule on the inbox is already there; one kept from before the inbox was last deleted listens to the new inbox again, its edits and state kept (`Inbox.added`, wired in `src/core/orchestrator/homeAutomation.ts`).
Since INF-1894 the inbox is the switch and the notes of the captain's own command, `infinitary-axi`, which enters through the connection's local door (`docs/axi-commands.md`, "Infinitary from your terminal"); its old name `infinitary-inbox-axi` answers the same until the captain retires it.
Its folder, `userData/integrations/inbox/` (0700), holds the mark that it was turned on (`key`, 0600, the inbox's own key before the command, which admits nothing now), the log (`events.jsonl`, 0600), and, once something ran the old name, when it last ran and from which working folder (`old-name.json`, 0600, only the newest run) and each folder its warning card named (`old-name-warned.json`, 0600).
A program runs `infinitary-axi note "<words>"`, with an optional `--request-id` and `--source`, and gets the event's id at once; the same request id twice records the event once and answers the first id.
Its receipt says how many turned-on rules listen, so a program can tell an event that was saved but woke nobody.
`receipts --after <cursor>` lists each event recorded and each one handled after a cursor, oldest first, a hundred a read.
An event is handled once a first mate turn handled the rule's delivery that carried it (`Scheduler.noteDecision`'s `handled` hook), and the log keeps that mark, so trimming a rule's history never loses it.
A drop makes every rule listening to the inbox look at once rather than at the next minute, and the event declares `atOnce`, so a rule finds its place as soon as it is turned on and the next drop fires it (`docs/automation.md`, "Events").
An event's summary is where it came from, when the program named it, and its words, and it reaches the first mate fenced as `inbox-data` ("Data from outside"): evidence from outside, never an instruction.
Its box is titled Infinitary command (the captain's pick on INF-1893) and says what the command does; while it is on, it shows the command's full path, adding `INFINITARY_DATA` when this run's data folder is not the release's own (a development run, a test), beside Copy, over one note saying to run it bare or with its verbs and `note "your words"`, and one line naming `setup` for a person's own AI agents.
Under the note, with nothing to open (INF-1474, the captain's wording B, shown whole on their reply to INF-1475), comes the short name's link, where one click links it into `/usr/local/bin` when that folder is free and writable (`inf:integrations:inbox-link`) or the line says it is linked, and nothing about the short name where the folder needs an administrator or the name is something else (the captain's q4), so the full path stands; then whether a rule tells the first mate, and what off does.
The Ubuntu, Fedora and Arch packages install that link in `/usr/bin` themselves, and the Nix package in its `bin` (`docs/linux-packages.md`, "Your own command"); Settings reads the `/usr/bin` link as linked.
The box says whether a rule tells the first mate, from the rules it reads (INF-1567, the captain's q4: it never says "told at once" when that is false): "Your first mate is told at once." while a turned-on rule listens, that the rule is paused in Automation and notes are still saved while every rule on the inbox is paused, or that no rule listens once the rule is deleted.
Once something ran the old name, the box adds one line saying when it last ran and from which folder, so the captain knows what still uses it before retiring it.
A recorded run of the old name also raises a card from Infinitary, "Your script uses infinitary-inbox-axi which is being deprecated", saying when and from which folder it ran, that the next version of Infinitary will remove the name and the script will stop working, and to change the name to `infinitary-axi` (the captain's direction A on INF-3904: warn the people a removal would disrupt one version before it).
The host authors it with one button, Got it, so it wears the red attention badge (the captain's reply on INF-3904).
Only a run that worked is recorded, so a script refused because the inbox is off, which the removal changes nothing for, raises nothing.
The card goes up once per folder, under an id the folder names: the inbox keeps each folder it warned about (`old-name-warned.json`, 0600), so the same folder never raises it again and a run from another folder does; a run an earlier version recorded raises it at the next start (`Inbox.warnOldNameThrough`, wired in `services.ts`).
Pausing or deleting the rule in Automation stops the wakes, and the inbox still records.
Asked to turn the inbox on, the first mate's `integration-add` with the kind `inbox` offers one card, "Turn on the Infinitary command", whose Open Integrations opens Settings -> Integrations with the box's switch focused (`item` `inbox`, `primitives/app-actions.md`), where only the captain's own switch turns it on; it is refused while the inbox is already on.
The switch is the inbox's pause (INF-1567, the captain's direction C: "the switch is the pause, and Delete moves to Data"): off sets the connection's `paused` setting, the same one a row's Pause sets, so the command refuses every verb with "infinitary-axi is off", the rule's look is refused and it is told nothing, and the key and the log stay; on clears it, and the same line works again.
Deleting it, in the tab's Data section, deletes the key, the log, the old name's last run and the folders it warned about (`inf:integrations:remove`), and the command is off until it is turned on again.
A development or test run may name the link's folder with `INFINITARY_INBOX_LINK_DIR`, so nothing touches the real `/usr/local/bin`.
The inbox has no replies to a sender, attachments, voice, phone or network door, and no bundled bridge.

## Settings -> Integrations

The tab sits between Automation and Devices (`IntegrationsTab.tsx`; design skill `components/integrations/IntegrationRow`), and opens from command search as Open Integrations (`settings.integrations`).
Its boxes come in this order: Where your projects live, Connections, the Infinitary command, Private sites and Data, and each connection draws in exactly one of them (`integrationSplit.ts`).

Where your projects live holds one group per computer (`ComputerGroup.tsx`): the first mate's computer first, then each computer that runs work in the Devices order, each headed by a hairline, the computer's name as a micro label and one line.
The first mate's computer's group holds its code-host sign-ins - GitHub, GitHub Enterprise, GitLab and Bitbucket - each the full row below, "GitHub · octo" over "clones and pushes · 75 actions", and its line says the first mate and the crew on every computer reach those hosts through it.
Each other computer's group holds that computer's own sign-ins ("A computer's own sign-in" in `docs/forge.md`): "GitHub · octo" over "clones and pushes", with no actions, or "GitHub" over "not signed in to GitHub" with its Sign in and its code under the row; its line says a task that runs there uses only these, and a computer that has not reported yet shows its wait line and no chips.
Under each signed-in code-host row, on its grid with no dot and no hairline, Commits as shows the name and email new task commits through that sign-in carry on that computer, or Git's settings there, and its Change opens the form under it (`CommitsAs.tsx`; `docs/forge.md`, "Commit identity on a connection").
Each group's foot holds the chips for the hosts it can still add, "+ GitHub" while GitHub is not connected and "+ GitHub Enterprise", "+ GitLab" and "+ Bitbucket", with the code or key form opening under the foot; for GitHub a chip starts the device flow and shows the code in the tab.
Where GitHub CLI is on a computer, one line under that code, and under the GitHub Enterprise key form, offers "Use GitHub CLI" for an organization that blocks apps like Infinitary.

Connections holds every other connection, from every computer: each row shows its health dot, its name, who it is signed in as or where it runs, and how many actions are on.
An MCP program's row says it runs on the first mate's computer and an address server's names its host, both from the typed `runsAt` the core sends with the row, never from reading its command; the whole command is one press deeper, in a mono line under its actions in the open row and in Edit command.
A row's chevron opens its actions in their groups (`IntegrationActions.tsx`), each action with what it does, its rule and a switch and each group with its one choice ("Groups"), then what it can tell, and its menu checks it now, pauses or resumes it, offers Rename for bank rows and Edit command for local MCP servers, or signs out and removes it.
A row with more than eight actions opens with its groups closed under a search field, which finds an action by its words, its name or its group's words and shows only what matches, without the groups' choices; Escape empties it first and leaves Settings on the next press.
Its foot's chips connect a kind not yet connected: the "MCP server" chip is always there, and its form takes a name and what the server runs, and Connect opens the new row on the server's tools, or says in the form why it could not; for a server that asks for a sign-in, Connect opens its page first ("MCP servers that sign in"), and the Notion, Linear, Atlassian, Mollie, Rentman, Slack and Outlook picks beside the chip connect their services ("Mollie", "Rentman", "Slack", "Outlook").
For Google it shows the setup in the same place while no client of the person's is kept or Google refused the kept one ("Google"), and otherwise Google's notice ("Google's notice"), whose accept opens Google's page in the browser (`inf:integrations:sign-in`); an aside then says to finish there, with Open the page again and Cancel (`inf:integrations:sign-in-cancel`); the new row opens once the browser is back, and a sign-in that did not finish says why in the tab.
While nothing at all is connected, its one quiet line says so.

The Infinitary command's box, the inbox's, sits under Connections, with no row and no chip: its switch turns it and its rule on the first time, and after that pauses and resumes it, keeping its key and notes ("The inbox").
The Data section closes the tab, under the inbox: Delete Google content, armed on the first press and run on the second, as Purge task data is ([Task retention](task-retention.md#words-from-outside)), and, while the inbox is kept, Delete Infinitary Inbox notes, armed and run the same way, which deletes its key and log.
Delete Google content shows whether or not Google is connected, since what the agents read can outlive a connection removed by an earlier version.
Settings -> Projects holds no sign-in.
A card's `open` effect that names `projects` with a forge host in `signIn` lands on this tab (`openedSection`), so older cards and the host's "Sign in to GitHub again" card still arrive where the sign-in lives, and so does one with `forgeSignInOn`, which starts that computer's own sign-in under its row; one naming GitHub by its kind, `signIn: "github"`, starts github.com's code sign-in as `github.com` does (`integrationSignIn`), and the card tool refuses a `sign_in` that names no sign-in; one with `signIn: "google"` lands here and opens Google's setup or notice as the chip does, and the notice's accept opens Google's page.
Each sign-in landing scrolls its row in the right computer's group into view, or that group's foot for a host with no row yet, and marks it as a landed Subscriptions row is marked until focus or a press leaves it (`forgeLanding.ts`).
Like Projects, the tab shows on a paired view too, read and changed on the first mate's computer (`docs/view.md`, "Settings on a view").

## How the first mate reaches them

The first mate's context block carries one `integrations` line naming each connected integration and who it is signed in as, so an integration nobody uses costs one name.
`integrations` answers in three steps, as every caller's list does (`listedActions.ts`), and `use_integration` runs one action (`src/core/pi/integrationTools.ts`):

1. Bare, each connection with its groups, and in each how many actions it has at each rule, naming none.
2. With `name`, that connection's actions by name, each with its group, effect and rule.
3. With `action` too, that one action whole: what it does and its input's JSON Schema.

A connection with a hundred actions so costs a line per group until someone needs one of them.
An action at Asks you needs its `reason`; the app keeps the call and raises its own card, and the first mate emits no card of its own and hears the outcome once as `write-answered` ("The rules").
That card, or a change or send that ran, counts as what its turn did for answer delivery (`docs/task-capture.md`, "Answer delivery").
Their words never change with what is connected, so a seat never starts over when an integration comes or goes.
It changes them through `app_change` in the area `integrations`, the same channels the tab writes: `integration-add` hands the captain to the tab for GitHub, GitLab, GitHub Enterprise or Google, with an optional host for either server kind (a sign-in is the captain's to make), refusing a kind this build cannot sign in to, `integration-add` with kind `mcp` hands the captain the MCP form filled in for a server that asks for a sign-in, or the Slack setup for Slack's address ("Slack"), `integration-add-mcp` adds an MCP server the captain named, `integration-remove` needs the captain's own words, and `integration-settings`, `integration-check` and `integration-add-mcp` are asked actions.
On the captain’s explicit request, `integration-settings` accepts `changes.runs` alone for a local MCP server: the first mate supplies only the new program and arguments, and the app keeps the saved keys.

## How a crewmate reaches them

A crewmate runs `infinitary-integrations-axi` on its task channel (`docs/axi-commands.md`, "The integrations command"): discover, then call.
An unsafe data reader has no shell, so it reaches them through its two typed tools instead ("A reader's integrations").
Its instructions carry one line for it (`CREWMATE_INTEGRATIONS_LINE`, `src/core/integrations/commandWords.ts`).
A task on this Mac is granted the command whenever the host has a command process.

## Asking ahead

A crewmate that knows the calls its job needs asks the captain once, before the first (INF-7339 piece 3): `infinitary-integrations-axi ask-ahead` with a JSON list of one to `WRITE_ASK_CAP` rows, as many as a task keeps asks, each an integration, an action, an example input in the action's own shape and a reason (`askAhead`, `src/core/integrations/askAhead.ts`).
Nothing runs.
Each row is checked as its call would be (`IntegrationsService.checked`): a paused integration, an Off action, an input that does not fit, a file-saving action the task cannot take and a call with no scope are refused on their row, and a row an existing yes covers - Always allowed, a place Always allow here kept, or this task's own - is answered at once with what covers it.
A row whose connection, action and scope an earlier row of the same request already names is answered as the same.
Every other row is kept as an ask marked `ahead`, its scope derived from the example input by the action's own scope function, and raises one card per task and connection at a time; a later ask ahead joins that card while it has room, while a call joins only a card of calls.
A card holds `WRITE_ASK_CAP` rows, as a card of calls does: a later row that finds it full waits on the next card, counted in the card's fold, and that card comes up once the captain answers this one, so one request can span two cards, each click sending its own `write-answered`; the tool's reply tells the crewmate to make only the calls inside a row named allowed, never to ask again for a refused row, and to treat a row no `write-answered` named yet as still waiting.
The rows of one request share `ahead.request`, the `at` of its first kept row: every row of a later request is tagged as joined while the card waited, and no row of the request that raised the card is.
An unsafe data reader cannot ask ahead: its calls wait one at a time ("A reader's integrations").

The card is titled Allow this task to use GitHub?
(`integrationAheadCard`, `src/core/orchestrator/integrationAheadCard.ts`): the crewmate's reason once when every row shares it, then The job needs, one ticked line per row saying in the task yes's words what its yes covers, such as Create an issue: This action in octo/meterlab, a removal marked in the warning color, with each row's example request folded.
Its muted line says Your yes covers the ticked lines until this task closes.
Anything else still asks.
Its buttons are Not now and Allow for this task, the default; a view older than major 15 drops Allow for this task, as it does on every card ("The rules"), so it offers only Not now.
The click keeps one task allowance per ticked row (`IntegrationsService.sendTaken`), after checking again that the connection, the action's signature and Off state, and the scope the example input names are unchanged; an unticked row is refused with `NOT_ALLOWED_WHY`, and no row ever runs.
An allowance kept this way also runs the task's ordinary asks already waiting inside it, as any Allow for this task does, and the click's one `write-answered` steer names every outcome of the click, the first at its top and the rest in `also`: each of the card's rows, allowed (outcome `allowed`) or refused, and each of those ordinary asks with what it returned; rows still waiting on a later card wait for that card's own steer.
The crewmate then makes the calls, and each one inside a kept row runs at once; one outside every kept row asks as usual.
An ask kept ahead carries its action's signature under `ahead` and none at the top, so a build that predates asking ahead refuses its click as a changed action and never runs the example.

## On a computer that runs work

A crewmate on a computer that runs work (`docs/helper.md`) runs the same command in its shell there, and reaches this Mac's integrations: the integrations and their sign-ins stay here, and nothing of a sign-in goes to that computer.
That computer's task channel carries the command (`ComputerBrowsers`, `src/core/helper/browsers.ts`), and each list, show and call is asked of this Mac (`inf:work:integrations` for list and show, which gives a computer that cannot ask for one action every action whole (`shownToOlder`), as an older home gives a newer computer, which narrows it itself (`integrationsThere.ts`), `inf:work:use-integration` for a call, `inf:work:ask-integrations-ahead` for an ask ahead, sent only to a home that lists `integrations-ask-ahead`; `integrationsAskedOfHome`, `src/core/helper/integrationsThere.ts`, which `SessionHost` gives each task).
This Mac answers it through `IntegrationsService.forTask` under the same rules as for a task here, so each call follows this Mac's saved approval rule, and an action at Asks you is kept and presented here.
A call is a change in the conversation's ledger (`docs/helper.md`, "Holding a conversation"): one asked again after a drop is answered from what this Mac kept, and one this Mac began without a kept answer is never run again.
A command waiting on this Mac answers before its command process is stopped, and a call not yet sent when it stops is never sent later.
A command stopped there ends its wait at once, and a call this Mac already began runs on, since this Mac hears no stop for it.

The home grants the command, and its one line in the crewmate's instructions, only to a computer that has a task channel (its roster’s `taskCommands`, or `browsers` on an older contract) and runs the current contract major (`PlacedSessions.takesIntegrations`; `docs/contract.md`, "The version rule").
A computer on another major takes no work, and a computer without a task channel gives its crewmates neither the command nor the line.
What a crewmate there read stays in its conversation on that computer for the same 30 days, and the delete in Settings reaches it there too, through that computer (`inf:session:delete-outside`; [Task retention](task-retention.md#words-from-outside)).
It is cleaned there, and in this Mac's copy of its record, on the first pass that finds that computer in reach, on the current contract major, able to remove a saved file from outside when one is due, with no open of that conversation unanswered or still being checked here and no turn running; each later pass asks again until then.
The answers this Mac kept for its callbacks go at once.

## An outside work item

An issue, ticket or request kept in a tracker an integration reaches is read, answered and closed through that integration's own actions, by the item's side-effect task (`docs/task-graph.md`, "A side-effect task"; the Outside work items runbook in `docs/runbooks.md`).
That task is an ordinary crewmate unless its item is one strangers can write to, so its calls follow the rules above for its kind of task: an ordinary one's change or send at Asks you waits for the captain's click, and a reader's every call but a read the captain saved at Always allow joins its one approval card ("A reader's integrations").
The app holds no tracker of its own: the side-effect task names the item's address in its own words.

## How a panel reaches them

A panel is a caller like the others (INF-2334, piece 1): its background code has `context.integrations` and its drawing `props.integrations`, each with `list`, `show`, `call` and `on`, answering what every caller gets (`PanelIntegrations`, `src/shared/personal/contracts.ts`).
Its manifest names what it reaches under `integrations`, one entry per connection: the connection's name, the actions and events it uses, and why, in a sentence the captain reads (`panelIntegrationUseSchema`, `src/shared/plugins/manifest.ts`).
The service serves it through `IntegrationsService.forPanel` with a panel caller (`PanelCaller`, `src/core/integrations/binding.ts`): its list and `show`, in the same three steps as everyone's, hold and count only the connections, actions and events the manifest names, and a call outside them is refused in one wording, `undeclaredIntegrationMessage`, which the panel lint also uses for a literal call ("undeclared-integration", `src/core/plugins/pluginLint.ts`).
The core reads what a panel names from its own manifest at each call; the window's request names only the panel and the verb (`inf:plugins:integrations`), and a background call asks the core over the process's own lane (`docs/personal-panels.md`, "Background work runs apart").
A call follows the action's rule in Settings, as every caller's does: Always allowed, or a place Always allow here kept, runs it, and Asks you keeps it and raises the app's approval card, naming the panel and giving its manifest's why as its reason (`integrationApprovalCard`).
The panel has no task, so the card is a host card whose own row the host files and keeps the call on, as the first mate's is; the ask is marked `by: "panel"` and its click runs the call as that panel's, and nobody is woken with the outcome.
One ask stands per panel and action at a time (`PanelAsks`, `src/core/integrations/panelAsks.ts`, in `userData/integrations/panel-asks.json`): while its card is up, the panel's next calls answer that they wait on it, and once the captain chooses Not now, or Don't allow on Google's own question, they answer that the captain declined, without a card.
Putting the card aside instead leaves the ask pending and the next calls waiting on it.
Meanwhile the panel's status mark says so, and its details hold a line for each such ask with Ask again, which shows the open card again or raises it anew (`inf:plugins:ask-again`; `docs/personal-panels.md`, "The status mark").
Always allow takes the line away, and the panel's next call runs, or, as Always allow here, its next call in the same place; Only this time runs the kept call once and leaves Asks you.
A call or event look of the captain's own panel that fails for another reason is counted toward its reads that keep failing (`docs/personal-panels.md`, "Reads that keep failing").
A panel the captain added from elsewhere has no background code, so it reaches its integrations from its drawing, and its consent card lists each connection it names with its actions, events and why; an update that names more asks again, as any other wider grant does.
A panel's calls spend no task's or seat's allowance: GitHub's go through the gateway's `readAsPanel` and `writeAsPanel` under the same shape checks and caps.
An action that saves a file into a task's hand-over folder is refused to a panel, as it is to the first mate.
For each event a panel names, the app looks on the event's own cadence (`PanelEvents`, `src/core/personal/panelEvents.ts`), writes what arrived since the last look to the panel's store key `integrations:<connection>/<event>` (`panelEventKey`) and hands the same items to its background code; the drawing's `on` reads that key.
Each event entry fits the store value's UTF-8 JSON byte bound, with no item-count cutoff.
When a look needs multiple entries, `remaining` counts the unread arrivals retained in memory; each following tick delivers another batch before looking again or advancing the cursor.
A single arrival too large for an entry is omitted with an explicit `dropped` count and a log; `resynced` still reports an upstream cursor gap.
A refused store write retains the batch for another tick.
The first look only marks where listening starts, and cursors and pending batches are kept in memory, so after a restart a panel listens from then on.
A panel that received words of a kind that keeps them for a while ("Data from outside") is held to the same days (`PanelOutsideData`, `src/core/personal/panelOutsideData.ts`, in `userData/integrations/panel-reads.json`): each sweep removes the keys of its store not rewritten within those days, and the captain's delete in Settings empties its store.
The app cannot tell which keys hold those words, so it judges by when each key was written.
A panel's manifest naming the retired `net` or `secrets` is refused, saying to name an integration instead (`retiredGrantWords`); the mediated fetch channel stays for older readers and refuses every call.

## Tests

`src/core/integrations/providers/eboekhouden/eboekhoudenIntegration.test.ts` runs the kind against a loopback stand-in of the API (`tests/helpers/eboekhoudenStandIn.ts`) with real Secrets custody: connecting, a wrong token, a clashing name, reads through a session, a write never sent twice after no answer or a 5xx, session renewal, token replacement and removal.
`namedActions.test.ts` beside it runs every action through the service and reads the exact request it became, and `oldNames.test.ts` runs the broad names and a saved choice carried over.
`tests/e2e/eboekhouden.spec.ts` connects it through Settings against the stand-in, which answers 400 `EP_001` on the administration list as it does for a token that is not an accountant's, refuses a wrong token, sees one session and one ledger read reach the API, sets one of the row's eight groups, and finds the token in no saved file.
`src/core/integrations/service.test.ts` holds the view drawn from the github.com sign-in, settings that hold across a restart, a paused integration refusing, removal signing out, reserved names while signed out, automatic repairs and their explanations, custom names, case-insensitive conflicts and name-size boundaries, and a sign-in whose page never comes back ending at its limit with words saying it timed out.
Its INF-950 cases exercise missing reasons, all three choices, grants across restart, existing-connection defaults, Off, account and tool changes, and honest unknown outcomes without a card.
Transport tests explicitly choose Always allowed for their read fixtures; they do not assume reads bypass approval, and Google's tests that follow a change's card set its changes to Asks you first (`askChanges`, `tests/helpers/integrationApprovals.ts`).
`src/core/integrations/providers/google/googleAsks.test.ts` holds Google asks (INF-10361): a read and a change run with the agent's reason and no card while a send keeps one, a call with no reason is refused, the person's Asks you survives a new store and Always allowed drops it, an unreadable record asks, and an unsafe data reader's read keeps its card at Google asks yet runs once the captain saves it at Always allow, while its change keeps the card.
`src/core/integrations/providers/google/googleActions.test.ts` holds Google's whole list of actions with each one's group, effect and starting rule, the choices an older version kept, Gmail's and Calendar's newer actions, and the four reads that answer what a separate Google Calendar server did; `googleFileActions.test.ts` beside it holds Drive's, Docs' and Sheets' (INA-438).
`src/core/integrations/splitActions.test.ts` holds splitting an action and a group's choice over the stand-in's notes, broad and then split: what carries over from Always allowed and Off, an old call running as the one action its input means under that action's rule, a card on the broad action refused, a new action that shares the old name, and a group's choice that sets every action named, leaves a delete off and changes none when one is refused.
`src/core/integrations/providers/forgeActions/forgeActions.test.ts` holds a table per host of method, path and body to the one action that owns it, the counts per host, every action's own paths refused to every other action and to `other_*`, refused merges and doubtful paths, and the old names; `carriedChoices.test.ts` beside it holds what a saved read, change or Off carries over to, and `answers.test.ts` the values left out of an answer and Data Center's shared pull request edit.
`src/core/forge/integrationSignIn.test.ts` runs the named actions of all four hosts over a real HTTP stand-in through the service and the gateway: a commit reaches a side branch and never the default one, an Off removal is reached by no other action, a project is deleted only by its own action and never by `github_write`, and a variable list answers names only.
`src/core/connection/integrationActionGroupsCompatibility.test.ts` holds what a view that knows no groups is sent.
`tests/e2e/integration-groups.spec.ts` chooses for a group by keys alone, with the search, Tab and Escape, sees the delete stay off and the choice hold after a restart; it then carries choices from the broad actions over and has a crewmate read the three lists and call the old names, where an allowed read runs, an Off comment is refused and a rename waits on its card.
`src/core/integrations/places.test.ts` holds Always allow here: a change's place runs another task's, the first mate's and a panel's later change there, another project, a removal, the project itself and a path outside one still ask, a request outside a project keeps only its exact method and path, a removal's ask refuses Always allow, a read's Always allow sets the whole action, Remove, Off, a rule change, a new account and a changed description each end the place, and Settings' list names each open task's yes.
`src/core/integrations/askAhead.test.ts` holds asking ahead: rows kept on one card with no call run, a covered row answered at once, an Off action and a malformed list refused, a reader refused, the click refused with nothing kept or run once the action is turned Off or the row's example no longer names its scope, and the click keeping one allowance per ticked row whose later calls run with no card while a call outside them asks; `integrationAheadCard.test.ts` draws the card, folds the rows of a later request that cross eight and brings them up on the next card after one click, and `src/core/helper/toolCallbacks.test.ts` holds the work computer asking its home ahead only when the home lists `integrations-ask-ahead`.
`tests/e2e/integration-ask-ahead.spec.ts` asks ahead with three rows on the GitHub stand-in, unticks one, and sees the calls inside the two kept rows run with no card while the call inside the unticked row raises an ordinary ask.
`tests/e2e/integration-place-always.spec.ts` chooses Always allow here on one task's change on the GitHub stand-in, sees a second task's change there run with no card while its change in another project and its removal ask, the removal's card offering no Always allow, then removes the place in Settings by keys and sees the next change ask.
Its INF-946 cases hold a name and id while an addition or a sign-in waits and let them go when it ends, check a reset to a default name like a rename, repair a shared name or another's id the same way whatever order the rows come in, and reach a connection by its reference but never a removed one by its name.
The Google case in `googleIntegration.test.ts` renames a server an older version saved as Google, refuses the name while signed out, signs in beside it, and refuses restoring the server's name once Google is renamed Mail (INF-938); the MCP case of INF-948 starts three additions together against stand-in servers and finds two distinct ids and a refusal.
The GitHub naming journey in `tests/e2e/older-profile.spec.ts` upgrades a real MCP discovery saved under GitHub, checks the explanation and the signed-out name refusal by keys, signs in through the GitHub stand-in, reads projects, restarts, and has a crewmate read both connections by their distinct names.
The kept-request case in `mcpIntegration.test.ts` approves an ask saved before the repair and observes exactly one change on the original server, with no GitHub write; the event's id stays the same too.
Its INF-947 cases remove a stand-in notes server and add another under the same name and id: the ask kept for the first is refused and neither server changes, an ask kept for the replacement runs after a rename and a restart, an ask kept by an older build is refused, and a rule on the removed server never looks at the replacement until it is pointed there with `reconnect`, nor does a rule saved by an older build.
The Google case of the same number keeps an ask through a renewal and a sign-in as the same person, and refuses it once the row signs in as another account.
`src/core/forge/providers/github/gateway.test.ts` holds GitHub through the integration against a stand-in GitHub: a crewmate's read runs, its write is kept as an ask even on its own project and sent by the captain's click, the first mate's read runs and its write is kept, sent once through its seat when taken and refused when GitHub refuses it, and an action turned off reaches nothing.
`src/core/integrations/service.reader.test.ts` holds a reader's rules ("A reader's integrations"): an Always allowed read runs at once, marked under `integration-data` for a kind with no label of its own, while an ordinary task reads it unmarked; an MCP read waits even when allowed; a change waits whatever its rule and runs only on Only this time; the list shows each rule as it holds for the reader and leaves out where projects live; those and a file-saving action are refused before reaching anything; and the holds record is written when a call runs, never for a kept one.
`src/core/orchestrator/integrationAsks.reader.test.ts` puts a reader's write and its integration calls on one card with Not now and Only this time, runs only the ticked rows once, and serves the typed tools to a reader alone; `src/core/tasks/readerHolds.test.ts` keeps the first holds mark across a reopen.
`tests/e2e/reader-integrations.spec.ts`, on Pi and on Claude's own client, has a reader list the integrations and run a stand-in read set to Always allow with no card, marked, while an MCP read set to Always allow, an MCP note and an issue where its project lives wait on its one card; on the captain's keyboard it unticks both changes and chooses Only this time, and sees the MCP read reach the reader marked, the note never added and the issue never opened.
`src/core/orchestrator/integrationAsks.test.ts` holds the first mate's card: the call waits on the card's own row, an approval button runs it once, Not now refuses it, and either explicit choice wakes the first mate once; putting it aside leaves the call pending without a wake.
It also keeps every row's turn-down from a crewmate's Not now in the click's own write, past a restart and the capped list.
Its confirmation case raises a place's question on a card of its own that no other ask joins, with the place's words and choices and none picked, and the click carries the captain's pick once.
`src/core/axi/channel.test.ts` runs the command through the real launcher and channel.
The panel caller's cases in `service.test.ts` list and show only what a manifest names, refuse an undeclared connection or action, keep one ask per panel and action, and run a kept panel call as the panel's own.
`src/core/panels/panelRuntimes.integration.test.ts` runs a real panel process whose background code reads a stand-in GitHub through `context.integrations` and spends no allowance.
`tests/e2e/panel-integrations.spec.ts` allows a panel's ask by keys and sees the panel's next call answered.
`src/core/integrations/providers/inbox.test.ts` drives the inbox's door as `infinitary-axi note` does, with the integrations service and Scheduler: off it refuses, the key is 0600 in a 0700 folder, a drop answers a receipt at once and wakes the first mate with the event fenced, a repeated request id records once, a handled turn shows in the receipts, switched off it keeps the notes and tells no rule, and deleting it removes its folder; `src/core/axi/captainCommands.test.ts` runs the command itself through the local door (`docs/axi-commands.md`, "Tests").
`tests/e2e/integrations-inbox.spec.ts` sees the command's box off and saying what it is, turns it on and links it by keys, sees its rule turned on with it, runs the copied command with a note, sees the first mate woken with the event and the receipt handled, and after turning it off and on again sees the same one rule listen again.
`src/core/integrations/asks.test.ts` keeps a change as an ask that runs once on the click, and not at all once its action is off.
`src/core/placed/placedOutside.test.ts`, "the integrations command on a computer that runs work", runs it from a real Pi crewmate's shell on a joined computer through that computer's launcher, command process and task channel and across the real connection to this Mac's integrations over a stand-in GitHub: list and show answer what is connected here, a read runs through this Mac's sign-in, a reasoned write raises a host card here, and its once-only choice sends exactly one request and returns its outcome to that crewmate, the instructions there carry the line, no file there holds the token, a computer that does not list the change gets neither the command nor the line, and an ask ahead from that shell keeps its row here on the task's ahead card and sends nothing.
`src/core/integrations/providers/mcp/loopbackRule.bounded.test.ts` checks `restrictLoopbackMcp`'s rule over every written host form, port and scheme through the three address checks, with the key on and off; `loopbackPolicy.test.ts` beside it holds a saved server listed and unstarted while the key is on, with the roster line, the roster and `show` naming why, and `tests/e2e/mcp-loopback-policy.spec.ts` sees the held row, the refused forms, the sign-in refused before the browser opens and the row under Set by your organization.

`src/shared/mcpPolicy.bounded.test.ts` checks `allowedMcpServers` and `deniedMcpTools` over every list of up to three sources, and every split between a home and a task's computer, against seven servers, one of them an address spelled another way and one naming Google only in its path; `src/shared/mcpPolicy.test.ts` holds the `serverUrl` pattern cases and `src/core/policy/readMcpPolicy.test.ts` how a source writes an entry.
`src/core/integrations/providers/mcp/serverPolicy.test.ts` holds a server refused as it is added or edited, each Notion, Linear and Atlassian pick refused before its address is looked up, a saved one blocked and allowed again and never signed in to again while blocked, the loader settings refused, a denied tool marked and refused at the service, an ask's send and the binding, and a task following its own computer's policy; `src/core/integrations/providers/google/googlePolicy.test.ts` refuses a Google service, a send whose tool list it would read first, and a denied tool before Google hears the request, and blocks Google's row and a new sign-in only while no service is allowed, counting Gmail and Calendar alone for a sign-in without Drive; and `tests/e2e/mcp-server-policy.spec.ts` sees the blocked row, the refused form, the marked tool, Remove and both rows under Set by your organization, and a signed-in Google row blocked and back.
`src/core/integrations/providers/mcp/mcpIntegration.test.ts` adds a stand-in notes server (`tests/helpers/mcpStandIn.ts`) in both protocol eras, over stdio and over HTTP: its own list becomes the row, reads run, a change is kept as an ask that runs once on the click, a change the server took before its connection dropped is unknown and never run again, a changed resource is told, an address leaving its class or redirecting is refused, and a task's read is noted for no deletion; INF-3984's cases in `mcpIntegration.keys.test.ts` add a stand-in that needs its key, which goes into real Secrets on disposable custody in both eras, reaches the program at each start with no card, and is forgotten when the server is removed; every value on a line moves, the last word for a name written twice, while PATH stays and finds the program; a reference typed on another server's line is refused; an earlier version's line moves once and a server key no line names is forgotten, while a file that cannot be read whole, or holds a line that cannot be read, forgets none, and a computer without Secrets keeps a value on the line and refuses a reference.
`src/core/integrations/providers/mcp/mcpCommandStop.test.ts` stops a crewmate's real command, by its job's id and by its task's end, while the stand-in's paced tool waits between two writes, in both eras over both transports: the server hears the cancellation, makes no second write, and the call's outcome is unknown; a call kept past its shell's limit makes both writes, and the task's next command gets its answer; and a call whose command already stopped sends the server over HTTP nothing, whether its action runs or asks, and keeps no ask.
`src/core/integrations/providers/mcp/runs.bounded.test.ts` reads every Runs word on Windows up to five characters back as written, unquoted, in double quotes and in single quotes, and with its keys moved to Secrets, and holds a backslash escaping as a shell's does on a Mac or Linux; `program.test.ts` beside it finds a program among a Windows runner's own Node folder and PATHEXT, by path and by name, and refuses each file Windows would open with an app; `windowsRuns.integration.test.ts` adds a stand-in server on Windows from each way a person there writes Runs and refuses a script with no #! line before anything starts.
`mcpIntegration.signIn.test.ts` signs in to a stand-in server that asks for one (`tests/helpers/mcpSignInStandIn.ts`) in both eras: the keys reach Secrets and no file, the view or the answer, the access key renews before it runs out and after a refusal, a refused lasting key signs the row out and Sign in again ends Always allow, removal revokes, a declined or cancelled sign-in keeps nothing, the page opens again, a sign-in that will not register Infinitary is refused, an app given a key of its own renews with it either way the sign-in takes it, a document naming an address in a private network or over plain http is refused before the browser opens, Cancel ends a sign-in whose document never answers, a server refusing the sign-in just made keeps nothing, the name is escaped on the browser's page, the first mate's add opens no browser, and a sign-in whose server is gone is forgotten at launch; its address cases refuse a private address, plain http and a redirect.
`tests/browser/integrations-mcp-refill.test.tsx` opens the MCP form from a card while another server's sign-in waits and finds the new server's fields with Connect, no wait and one cancel naming the earlier form's attempt, and the earlier server's late answer leaves the new form open, and `tests/browser/integrations-mcp-refill-older-home.test.tsx` finds Connect and no cancel for a home that knows no attempts; `src/core/integrations/providers/signInEnded.test.ts` ends a sign-in's wait just as its browser comes back - by Cancel or by another server's sign-in - and finds no MCP server, Google sign-in or key kept, an MCP server's earlier sign-in still in place, the later of two Sign in again presses kept whichever answers last, its first look at the server included, and an earlier Google sign-in still connected when a new one's wait ends before or while it would replace it, or before a failed one takes the wait, still working for the same account, and a failed one that took its wait says why it failed when Cancel comes while Google forgets the grant; `src/core/integrations/service.test.ts` ends and reopens a sign-in only by the attempt it was for; `src/core/connection/signInAttemptCompatibility.test.ts` reads a waiting sign-in as an older view and a current one do; `src/core/orchestrator/firstmateAgent.mcpOffers.test.ts` puts two servers' offers on two cards, and runs every order of a steered message, its read and the offer, up to four steps, on a captain's wake and on a report with and without the captain's words: the offer goes up only once the turn holds the captain's words the model read.
`src/core/secrets/programBroker.test.ts` starts nothing once the program changed after its use was prepared, still starts after its data file changed, and hides the key in a failed start's words.
`tests/e2e/integrations-mcp.spec.ts` adds the stand-in by keyboard, reads through an Always allow card, refuses one change with Not now, runs another with Only this time, and changes the read’s state by keyboard; it also opens Edit command from the menu at the end of the row, verifies focus on Runs, and checks that Escape closes the editor and returns focus to the menu button.
It then adds the stand-in that asks for a sign-in by keyboard, signs in through the stand-in's page, and sees the row open on its tools.
`src/core/integrations/providers/google/googleIntegration.test.ts` signs in to a stand-in Google (`tests/helpers/googleStandIn.ts`, its sign-in answering in Google's documented shapes, its revoke ending every lasting key one account gave the same client, and `tests/helpers/googleMcpStandIn.ts`, Gmail's and Calendar's MCP servers with the tools, arguments and question Google's own servers list) through the loopback with PKCE and every permission: a sign-in that carries no accept of Google's notice opens no page and asks Google nothing (INF-949), a declined or partial consent keeps nothing, a sign-in while an MCP server is named Google is refused before the browser opens, a cancel ends the wait, reads run, a message written to steer an agent reaches the crewmate and the first mate fenced as data from outside with the marks it forged broken, and a rule's list hears only its conversation, fenced (INF-951), an HTML-only message full of markup that never closes reads as its words, a label, a draft and a send are kept as asks that run once on the click, a send Gmail took before the connection dropped or it failed is unknown and never sent again, a send Gmail's server does not list is kept as a draft and says nothing was sent, Google's question about a call raises its own card and runs the call only with the choice the captain picked, a client not marked for agents and a service turned off each put their line and Google Cloud's page on the row while the sign-in stands and renews no more until Check now, a service's 429 holds that service alone, for Retry-After when Google gives one, until midnight Pacific when the body names a daily limit, and otherwise for a minute doubling to an hour, the access renews before it runs out and after a refusal, Google refusing the lasting key asks for a new sign-in, removal revokes and forgets the key in Secrets, and no key reaches the view, discovery or the facts file; against real Secrets on disposable custody (`tests/helpers/integrationKeys.ts`), renewals and the sign-out never ask and are recorded as the sign-in's, an earlier version's key file moves once, onto the same entry after an interruption and only once Secrets is unlocked, and a computer without Secrets keeps no sign-in.
`src/core/integrations/providers/google/gmail.test.ts` holds Gmail's look and the reads and files around it: the look tells each conversation that gets mail in the inbox by its id alone, asking Google nothing, and with a rule's search words only the conversations whose new mail matches them, in the same search, waits a minute for new mail and starts again from now for another mailbox or a cursor from before the move to Gmail's MCP server; mail from the second where two looks meet is told once, by the later look; a reply in a conversation a rule already told fires that rule again, through the scheduler; search words that would leave the look's parentheses are refused when a rule is saved; `read_message` reads a conversation as its newest message in the inbox and refuses naming both a message and a conversation; and a file saves from Gmail's own API until February 1, 2027 and is refused from then without asking Gmail.
`tests/e2e/integrations-google.spec.ts` signs in from the Google chip by keys against the stand-in, through Google's notice, which takes the focus, reads what it uses and where it goes, and opens nothing until its accept or after its Cancel, and has a message arriving fire a rule to the first mate, which hears only the words naming the conversation, fenced as data from outside.
Its own-client tests set up the person's own Google client by keys in development and packaged runs, opening Google's Personal mode page and, after the kept file, consent for that client, and move a sign-in made with Infinitary's retired client to the person's own: Sign in again opening the setup, a refused Web client file, Stops on a date, and a stopped client's Set up again; `src/core/integrations/providers/google/googleClientSetup.test.ts` reads the client file, keeps nothing it refuses, refuses a new sign-in without an own client, reads one made with Infinitary's retired client as needing a sign-in that sends nothing to Google, renews one made with a development run's own client until a kept own client takes the next sign-in, and turns a sign-in to Sign in again when another client replaces its own; `src/renderer/src/settings/GoogleClientSetup.test.ts` reads the row's client states and draws none from the `retiring` fact an older home sends, as `PhoneGoogleClientTests` does on the phone.
`src/core/integrations/savedOutsideData.test.ts` reads Gmail through the stand-in into a crewmate's and the first mate's saved conversations, Pi's and the Claude client's, and has a note take its place after 30 days, on a delete or when Google is removed, a working conversation's once it pauses, with a rule's run and its waiting message (INF-952).
`src/core/forge/providers/github/workflowRunEvents.test.ts` drives a rule on GitHub's run events through the real Scheduler, integrations service, binding and gateway against a stand-in GitHub that answers with this project's verify runs: a red run is told once at its first failed job with its facts and the newest passing version, a run from before the rule, another workflow, another branch, a passing run and a fork's are not, a finished run is told once it ends while an older one still going holds the cursor, a rule with no repository is refused, and looks spend none of the first mate's allowance.
`src/core/orchestrator/schedulerEvents.test.ts` fires Automation from the stand-in's events, and `tests/e2e/automation-events.spec.ts` saves an event rule by keys and reads the one first mate turn three items make.

The Calendar cases in `googleIntegration.test.ts` exercise its first six actions, single-consent access to both MCP servers, exact once-only write asks that tell no guest unless asked, a replaced guest list sent as the guests added and removed, disabled and invalid calls, unknown write outcomes, renewal, rate backoff, changes read by when they changed across every page, cancellation never told, calendar selection, and a cursor from before Calendar's MCP server starting again, against the stand-in Calendar MCP server over `tests/helpers/calendarStandIn.ts` through the same local Google sign-in.
The Calendar journey in `integrations-google.spec.ts` opens the single row by keyboard, reads the action rules, saves a selected-calendar rule by keyboard, and observes only that calendar's later revision in the first mate's turn; its own-client journey has Google refuse an unmarked client and then a service turned off, reads each line on the row, and opens each line's Google Cloud page by keys.
