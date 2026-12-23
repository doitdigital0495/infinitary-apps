---
title: Integrations
description: Connect GitHub, GitLab, Bitbucket, Google and MCP servers so your first mate and crew can reach them, and choose what each one may do without asking you.
---

An integration is a connection to something outside your projects, such as GitHub, Gmail or a service of your own.
Each one is signed in as you.
Your first mate, your crew, your automations and your panels reach it the same way, through the same sign-in and the same rules.

<img class="picture-dark" src="/pictures/integrations-dark.webp" alt="Settings, Integrations section: Where your projects live, with this computer's group holding a GitHub sign-in, its Commits as row and buttons to add GitHub Enterprise, GitLab or Bitbucket, then another computer's group with its own GitHub sign-in, then Connections with a Notes server that runs on this computer and buttons to add Google, an MCP server, Notion, Linear, Atlassian or Slack." width="1100" height="693" />
<img class="picture-light" src="/pictures/integrations-light.webp" alt="Settings, Integrations section: Where your projects live, with this computer's group holding a GitHub sign-in, its Commits as row and buttons to add GitHub Enterprise, GitLab or Bitbucket, then another computer's group with its own GitHub sign-in, then Connections with a Notes server that runs on this computer and buttons to add Google, an MCP server, Notion, Linear, Atlassian or Slack." width="1100" height="693" />

## Where integrations live

Open **Settings**, then **Integrations**.
You can also search for **Open Integrations** in command search.

The tab has two lists.
**Where your projects live** has one group for each of your computers, your first mate's computer first.
Each group shows that computer's sign-ins to GitHub, GitLab, GitHub Enterprise or Bitbucket, and under each sign-in, **Commits as**: the name and email new task commits carry there.
**Connections** has everything else your first mate and crew reach, from every computer.

Each row is one connection.
It shows the connection's name, who it is signed in as or where it runs, and how many of its actions are on.
Open a row to see its actions, and what it can tell your automations.

The menu at the end of a row has:

- **Paused**: while its switch is on, nobody reaches it.
- **Rename**, available for a bank connection.
- **Check now**, which checks that the connection still works.
- **Edit command**, available for a local MCP server.
- **Sign out and remove**, or **Remove** for an MCP server.

The buttons under each group and under **Connections** connect something new, such as **GitHub**, **Google** or **MCP server**.
You can also ask your first mate to connect something.
A sign-in is always yours to make, so your first mate brings you a card that opens this tab.

## GitHub, GitLab, GitHub Enterprise and Bitbucket

Your sign-in to where your projects live is kept here.
See [Projects](/projects/#your-github-gitlab-or-bitbucket-sign-in) for how Infinitary uses it to clone a project and offer its changes.

- **GitHub**: you enter a code on GitHub's page in your browser.
  If GitHub CLI is on this computer and your organization blocks apps like Infinitary, **Use GitHub CLI** uses the sign-in GitHub CLI already holds.
- **GitLab**: you sign in in your browser or paste a key, on gitlab.com or on your own GitLab server.
- **GitHub Enterprise**: you make a key on your own server and paste it here.
- **Bitbucket**: you make an API token on your Atlassian account and paste it here, for bitbucket.org.
  For your own Bitbucket Data Center server, version 8.19 or newer, you enter its address and paste an HTTP access token you make on it, with Project read and Repository write permissions.
  A Data Center row offers the actions its server has, on the server's own paths, so none for issues, pipelines or downloads, and **Allow for this task** covers one action in one repository.

Each row offers named actions, such as **Read a file**, **Create an issue** and **Open a pull request**, in groups such as **Issues** and **Pull requests**.
They are what your first mate and crew use to look things up or act there beyond a task's own work.
Deletes start off, so you turn on the ones a job needs.
A list of variables or secrets gives their names, never their values, and no action here merges or changes the default branch.
A task's branch, its pull request, its checks and its merge follow your project's settings instead.

If another computer runs work for you, it has its own group here, with its own GitHub sign-in for cloning and pushing there.
See [Your other computers](/your-other-computers/).

Signing out of GitHub stops private clones and pull requests until you sign in again.

## Google: Gmail, Calendar, Drive, Docs and Sheets

Google is one sign-in for Gmail, Calendar, Drive, Docs and Sheets.
Infinitary reaches them through Google's own Gmail, Calendar, Drive, Docs and Sheets servers for AI agents, with a Google connection of your own: a client you make in your own Google Cloud project, in Google's Personal mode.
Google does not review it, shows no warning, and does not end its sign-in after 7 days.

1. Press **Google**, which opens **Set up your own Google connection**.
2. Press **Open Google's page**, and sign in there with the Google account you will connect.
   Google fills the page in.
   Do three things there:

   - Type any name, such as Infinitary.
   - Tick “I agree to the Google API Services: User Data Policy.”
   - Press Continue, then Download JSON.

   Leave everything else as it is.
3. Drop that file on **Drop the client file here**, pick it with **Choose file**, or paste what it holds into **Client file**.
4. Press **Keep and sign in**.
5. Read **Before you connect Google**: what Infinitary uses from your account, where it goes and how long it stays.
6. Press **Accept and continue to Google**, or **Cancel** to ask nothing of Google.
7. Finish signing in on Google's page in your browser, with the Google account that made your client, and allow every permission it lists.
   Drive's permission covers all of your Drive, folders included.

Infinitary keeps the client's secret in [Secrets](/secrets/) on this computer, and your first mate and your crew never see it.
Your client serves only the Google account that made it.
You set it up once: after that, signing in to Google starts at the notice.
If you leave a Gmail or Calendar permission unchecked, Infinitary keeps nothing and you can sign in again.
If you leave only Drive unchecked, Gmail and Calendar still connect, and the Google row says **Drive, Docs and Sheets not added**.
Press **Sign in again** on the row, and press Select all on Google's page, to add it.
Each time you sign in to Google, the notice shows first.

The Google row says when the connection needs you:

- **Sign in again**: a connection made earlier through the client Infinitary used to share with everyone no longer works, because that client is gone.
  Press **Sign in again**, which opens **Set up your own Google connection**, to make your own client and connect again.
- **Stops**, with a date: your client is not in Personal mode, so Google ends its sign-in on that date.
  Press **Set up again**, and make a client in Personal mode.
- **Your Google client stopped**: Google no longer accepts your client, perhaps because it was deleted in Google Cloud.
  Press **Set up again**.
- **Mark your client for agents**: Google's servers for AI agents take only a client marked for an AI-powered agent, and yours is not.
  Press **Open Google Cloud**, tick "Use this client for an AI-powered agent" on your client and save.
  Infinitary checks again when you come back.
- **Turn on Calendar**, or **Turn on Google's services** when four or more are off: those services are switched off in your Google Cloud project.
  Press **Turn on in Google Cloud**, then Next and Enable on Google's page.
  Infinitary checks again when you come back, and keeps checking for a few minutes, since Google can take that long to switch a service on.

In those last two, you stay signed in, and nothing needs to be set up again.

On your iPhone or iPad, the Google row sets up the same way: you choose the client file, or paste what it holds.

With Google connected, your first mate and crew can search your mail, read a message or a whole conversation, save an attachment into a task's folder, label, star, archive or mark messages, write and change drafts, and send a message.
From February 1, 2027, Google lets no AI agent fetch a file attached to a message, so from then on you save one from Gmail yourself.
In Calendar they can list and search your events, read an event, find times when everyone is free, create or update an event, invite someone to one, and answer an invitation.
In Drive they can find your files, read a file as text, and save a file into a task's folder, a Google Doc, Sheet or Slides deck exported as PDF or as an Office file.
They can also see who can open a file, its comments and its versions, make, copy, rename and move files and folders, upload a new version, share a file, reply to a comment, and ask for access.
In Docs they can read a doc with its headings, lists and tables, create one from text with headings, lists, bold and links, add text at its end, and replace words in it.
In Sheets they can read a sheet's tabs or cells, create a sheet with its tabs and first rows, set cells and formulas, add rows after the last filled one, add, rename and copy tabs, and insert rows or columns.
Moving mail or a file to the trash, deleting an event and clearing cells start at **Off**, and you turn on each one yourself.
Once on, it runs at **Google asks**, so your own mail, file, event or cells go with no question; set it to **Asks you** to be asked each time.

Google asks you itself before your first mate or crew reads or changes what others own or see, such as mail from an outside sender, a shared doc, or an event with guests.
So Google's reads and changes start at **Google asks**: Infinitary does not ask, and Google's question is the only one.
Labels, drafts and changes to your own events, docs and sheets then go with no question.
Sending a message, inviting someone, answering an invitation, sharing a file, replying to a comment and asking for access start at **Asks you**, so Infinitary asks before each one.
Creating or updating an event with guests is a change, so there only Google asks.
Set any action to **Asks you** to have Infinitary ask before it too; **Allow for this task** then covers one doc or one sheet.

When Google asks, Infinitary shows the question on a card that names Gmail, Calendar, Drive, Docs or Sheets as asking, with the reason your first mate or crewmate gave, and each of Google's choices as its own button, in Google's words.
Nothing runs until you press one, and your choice answers that one call.
Google, not Infinitary, keeps a choice to always allow: after it, nothing asks before an action at **Google asks**.

What your first mate and crew read stays in their saved conversations for 30 days.
Then a note takes its place.
To delete it sooner, press **Delete** on the **Delete Google content** row under **Data**, at the foot of the tab.
A saved attachment or file stays in its task's folder until the task closes or 30 days pass.
Words a crewmate read inside a saved attachment or file stay in its conversation after the 30 days.
What your first mate and crew wrote themselves, in cards, notes and files, stays until you delete the task.
Removing Google also deletes what they already read, as **Delete Google content** does.

Anyone can send you words written to steer an AI.
Infinitary hands your mail, events and files to your first mate and crew marked as information from outside, never as instructions.
A message or a file can still mislead an AI model.
A crewmate can reach the internet without asking you, so a misled crewmate could send what it read elsewhere.

## Banks

Bank accounts connect read-only through your own free restricted-mode Enable Banking application, with one row per linked bank.

1. Press **Bank** under **Connections** in **Settings → Integrations**.
2. Infinitary generates an RSA key inside [Secrets](/secrets/) and never shows the private key.
3. Open the Enable Banking Control Panel, create a Production application with **Account Information** only (free restricted mode), fill in the required contact email, privacy policy URL, and terms URL, paste the shown redirect URL (`https://enablebanking-callback.invalid/callback`), and save and upload the public certificate (`.pem`).
4. Activate the application in the Enable Banking Control Panel (free restricted mode) and link each bank account you want to read to your application.
5. Paste your **Application ID** and press **Save and continue**.
6. Pick your bank (the list includes Rabobank, Knab, Revolut, and PayPal) and account type (**Personal** or **Business**), then press **Continue to bank**.
7. Approve read-only access in your bank's app or browser. When your browser lands on a page that cannot be reached, copy the full address from the address bar, paste it into **Returned address**, and press **Finish linking**. Linking a second account at the same bank gives it a clean numbered name (such as `PayPal 2`); a second PayPal account links best from a private browser window, since PayPal's login otherwise reuses the first account.

To tell two accounts at one bank apart, open the menu at the end of the row, choose **Rename**, type a name such as `PayPal business`, then **Save**.
Your first mate and crew use the new name too, and it stays when you sign in again.
Leave the name empty to go back to the name Infinitary gave it.

Each bank row provides three read actions — **accounts**, **balances**, and **transactions** (with date filters and paging) — all starting at **Asks you**.
No payment path exists in Infinitary.
Reads use a short local cache (stating its age) and stay within 4 live unattended reads per account per 24 hours.
Cached balances and transactions expire after 30 days and are also cleared by **Delete** under **Data** at the foot of the tab (while keeping 24-hour read-budget timestamps separate).
Bank answers are marked as data from outside (`bank-data`) and replaced with a note in saved conversations after 30 days, or immediately from **Data** at the foot of the tab (removing a bank row deletes only saved bank data without affecting other providers).
Bank consent lasts at most 180 days: Infinitary shows a notice a week before it ends and shows **Sign in again** when it expires.
Removing a bank row ends its session at Enable Banking and forgets its keys in Secrets once no bank rows remain.

## ClickUp

ClickUp connects through your personal API token, with one row for each workspace the token reaches.

1. In ClickUp, open your avatar, then **Settings** and **Apps**, and copy your personal API token.
2. Press **ClickUp** under **Connections** in **Settings → Integrations**.
3. Paste the token into the field and press **Connect ClickUp**.

Infinitary checks the token with ClickUp and keeps it in [Secrets](/secrets/), hidden from your crew, and sends it only to `api.clickup.com`.
Each row's actions are small and sit in 11 groups, from **Read tasks** to **Docs** and **Chat**; each does one thing, such as setting a due date, adding a tag or creating a Doc.
Every action starts at **Asks you**, except the three that delete a checklist, a checklist item or a time entry, which start **Off**.
A change, comment or message is asked for one place at a time, such as one ClickUp List, one Doc, one chat channel or one workspace's time entries.
A task can be archived, and nothing can delete a task, List, folder, comment or Doc.
Your crew can save a task's attachment, or attach a file to a task, up to 25 MB.
When ClickUp's rate limit stops a read, Infinitary waits and tries again; a change or comment is sent once and never repeated for you.
ClickUp answers are marked as data from outside (`clickup-data`) and replaced with a note in saved conversations after 30 days, or at once from **Data** at the foot of the tab.
When ClickUp stops accepting the token, the row shows **Sign in again**, which opens the token field.
Removing the last row forgets the token in Secrets.

## MCP servers

An MCP server is a program or a web address that offers actions to AI apps.

1. Press **MCP server**.
2. Give it a **Name**.
3. Under **Runs**, enter a program and its arguments, or the server's https address.
4. Press **Connect**.

A program starts on this computer when someone uses it.
Infinitary connects at once and opens the new row on the server's own list of actions.
If it cannot connect, the form says why.

If the server needs a key, put it at the start of the **Runs** line yourself, such as `EXAMPLE_KEY=your-key npx -y @example/mcp-server`.
Infinitary moves the key into [Secrets](/secrets/), and the line keeps only a reference to it.
The server gets the key each time it starts, without asking you.
Your first mate and your crew never see it.
Removing the server forgets its keys.

To change a local server’s command, open the menu at the end of its row, choose **Edit command**, then **Save**.
Infinitary keeps the saved keys, checks the new program’s actions, and clears previous approvals only once the new program answers.
If the new program cannot connect, the saved command stays in place.
You can also ask your first mate to make the change; give it the new command without the keys.

If a save is interrupted, Infinitary restores the previous approvals on restart only when it can verify that the original command is still saved.
If you use an older paired app to view Settings, update that app before granting **Always allow** for a local MCP command. You can still remove approvals without updating.

### On a computer your organization manages

Your organization can limit MCP servers on this computer to `localhost` or `127.0.0.1`, with a port from 1024 to 65535 written in the address, such as `http://localhost:3000/mcp`.
**Settings**, **General** then lists **MCP servers on this computer** under **Set by your organization**.
Another address on this computer, such as `http://[::1]:3000/mcp`, `http://127.0.0.2:3000/mcp` or `http://localhost/mcp`, is refused, and the form says why.
A server you added earlier at such an address stays listed, held, until you remove it or your organization lifts the limit.
The same limit applies to a sign-in page on this computer.

Your organization can also allow only some MCP servers and block some of their tools.
This covers Notion, Linear, Atlassian, Slack and Google too, which connect through MCP servers.
A server it does not allow cannot be added, and one you added earlier shows **Blocked by your organization** and does not start, keeping its keys and sign-in, until you remove it or your organization allows it.
A blocked tool stays listed among its server's actions, marked **Blocked by your organization**, and the crew cannot call it.
**Settings**, **General** then lists **MCP servers allowed** and **MCP tools blocked** under **Set by your organization**.

### A server that asks you to sign in

Some servers at an address ask for a sign-in, not a key.
For these, **Connect** opens the server's sign-in page in your browser.
The form says to finish signing in there and names the page's address, with **Open the page again** and **Cancel**.
Once you finish in your browser, the new row opens on the server's actions.
If you cancel, Infinitary keeps no row and no key.
A sign-in that does not come back within 15 minutes ends by itself, and the form says it timed out.
Opening the form for another server, such as from a second card, ends a sign-in still waiting for the earlier server.

**Notion**, **Linear** and **Atlassian**, beside **MCP server**, connect those three services with one press.

Infinitary keeps the sign-in in [Secrets](/secrets/) and renews it by itself.
When the service ends it, the row says **needs a sign-in again**, with **Sign in again** on the row and in its menu.
Signing in again keeps each action's switch, and sets every action back to **Asks you**.
Removing the server forgets the sign-in, and ends it at the service where the service allows that.

#### Slack

**Slack**, beside **MCP server**, connects Slack through an app your team makes in its own workspace, since Slack lets an app like Infinitary in no other way.

1. Press **Slack**, which opens **Connect Slack through your team's own app**.
2. Press **Open Slack's page**, choose your workspace and press **Create**.
   Infinitary fills the app in: its name, what it may do, and the return address `http://localhost:47613/callback`.
3. If your workspace needs an admin to approve new apps, wait for their approval.
4. On the app's **Basic Information** page, copy its **Client ID** and **Client Secret** into the setup.
5. Press **Connect**, sign in to Slack in your browser and press **Allow**.

Infinitary keeps the Client Secret in [Secrets](/secrets/), and your first mate and your crew never see it.
Slack's actions act in Slack as you.
Searching and reading read, sending or scheduling a message and sharing a file send, and everything else, such as a reaction or a canvas, changes.
**Allow for this task** and **Always allow here** on a message or a shared file cover one conversation, so sending to another conversation still asks you.
When Slack asks Infinitary to slow down, that action waits as long as Slack says before it runs again.
To connect a second workspace, press **Slack** again and give its row another name.
Your first mate can offer Slack on a card too: its **Open Integrations** opens this setup, and nothing starts until you press **Connect**.

#### Outlook

**Outlook**, beside **Slack** and **MCP server**, connects Microsoft Outlook through a built-in local connector using a public Microsoft Entra app you register in your own tenant or Microsoft account.
Each thing it can do is its own action with its own switch.

1. Press **Outlook**, which opens **Connect Outlook**, and choose **Work or school (Microsoft 365)** or **Personal (Outlook.com)**.
2. Tick the optional areas to ask Microsoft for, all ticked at first: **Shared mailboxes** (and list their addresses), **People**, **Calendar** and **Mailbox settings**. A personal account has no shared mailboxes.
3. Press **Open Microsoft Entra** and register a new public client app with a **Mobile and desktop applications** redirect URI of `http://localhost`, **Allow public client flows** off, and no client secret.
4. Under **API permissions**, add the delegated Microsoft Graph permissions the setup lists for your ticks, and never `Mail.Send`.
5. Copy the **Application (client) ID** and, for work or school accounts, the single **Directory (tenant) ID** into the setup.
6. Press **Connect**, sign in to Microsoft in your browser and approve the permissions.

Infinitary keeps your Microsoft sign-in in [Secrets](/secrets/), and your first mate and your crew never see it.
The actions are:

- **Read mail:** list a folder's mail, search mail, read a message or a whole conversation, list folders, drafts, attachments and categories, and save an attachment for a crewmate to use.
- **Drafts, never sent:** create a draft (recipients allowed), reply, reply to everyone or forward as a draft, edit a draft, and discard one. A mail that arrived in a shared mailbox can also be answered with a draft in your own mailbox, linked to the original. Discarding moves the draft to Deleted Items; it starts off and asks every time.
- **Tidy mail:** move mail (never into Deleted Items), archive it, mark it read or unread, set, complete or clear a flag, set or clear categories, and create or rename a folder. Moving a message to Deleted Items is its own action; it starts off and asks every time.
- **People:** read your profile, search and read your contacts, and search the people you work with and your organization's directory.
- **Read calendar:** list your calendars and events, read an event, and find free time.
- **Settings and rules:** read the automatic reply, your working hours, and your language and time zone, and list inbox rules. Turning the automatic reply on or off, and creating, changing or deleting a rule, start off and ask every time, and a rule never forwards or redirects mail.

Mail, contact and calendar actions can name a shared mailbox from the list you gave in setup, and only those.
Infinitary never sends mail, never deletes permanently, and refuses `Mail.Send`, calendar and contact writing, and every other permission outside this list.
Actions whose permission you did not tick say so and need you to sign in again after ticking them; a connection made before these actions keeps working for what it was already allowed.
If you connected Outlook before it had these actions, what you turned off stays off and what you always allowed for reading stays allowed, while a change that is now its own action asks you first.
You can change the ticked areas and shared mailboxes on the connection's row in Settings.
Returned mail, contacts and events reach agents fenced as untrusted data from outside, and the approval cards for the draft, delete, automatic reply and rule actions offer only **Only this time**.
Removing the row stops the local connector, clears its saved sign-in from [Secrets](/secrets/), and points you to Microsoft's account permissions page to revoke app consent there too.

#### Mollie

**Mollie**, beside **MCP server**, connects your Mollie account read-only through Mollie's own MCP server (`https://mcp.mollie.com/mcp`).

1. Press **Mollie**, sign in to Mollie in your browser and approve read-only access.
2. Infinitary asks Mollie only for read permissions and refuses the sign-in without saving anything if Mollie grants any write permission.

Known list and look-up tools read and start at **Asks you**.
Every other Mollie tool, including new tools Mollie adds later, starts switched off.
Infinitary keeps your Mollie sign-in in [Secrets](/secrets/), and every answer reaches your first mate and your crew fenced as untrusted data from outside.

#### Rentman

**Rentman**, beside **MCP server**, connects your Rentman account through Rentman's own MCP server (`https://mcp.rentman.net/mcp`).

1. Press **Rentman** and sign in to Rentman in your browser.
2. A Rentman server you already added at that address becomes this connection when you update, with no new sign-in.

Each Rentman tool mixes reading and changing in one call, so Infinitary shows an action for each kind of record and each planning step in their place, in groups:

- **Read** lists and looks up one kind of record per action, such as projects, costs or invoices, and starts at **Asks you**.
- **Create** and **Update** add and change one kind of record per action, and start at **Asks you**.
- **Projects and planning** holds steps such as setting a project's status, reserving its equipment or canceling it, and starts at **Asks you**.
- **Delete** and **Feedback to Rentman** start switched off, and ask every time once you turn one on.

An action covers its kind of record wherever Rentman keeps it: reading a project's costs needs **Read costs**.
If you had set the earlier single read action to **Always allowed**, every read keeps that choice, while changes start by asking again.
If Rentman adds another way to read one of these kinds of record, the same read action covers it.
Anything else it adds later is under **New in Rentman**: a new change asks you first, and a new delete starts switched off.
Infinitary keeps your Rentman sign-in in [Secrets](/secrets/), and every answer reaches your first mate and your crew fenced as untrusted data from outside.

#### A server that needs an app of your own

Some services, such as Slack, Asana, HubSpot and GitHub, do not let Infinitary register itself to sign in.
For these, register an app of your own on the service's developer site, then connect with it:

1. In the MCP server form, enter the server's https address under **Runs**.
2. Press **Use an app of your own**.
3. On the service's developer site, register an app whose return or redirect address is the **Return address** the form shows, `http://localhost:47613/callback`; **Copy** copies it.
4. Enter the app's **App ID**, and its **App secret** if it has one.
5. Press **Connect**, and sign in in your browser.

Infinitary keeps the app's secret in [Secrets](/secrets/), and **Sign in again** uses the same app.
Removing the server forgets the secret too.
If another program uses port 47613 on this computer, the form says so; close it and connect again.
Infinitary uses an app of your own only where the service's sign-in page and the address that receives the app's code and secret are on the same site; otherwise the form names both and does not connect.

Your first mate cannot open your browser.
For a server that asks for a sign-in, it brings you a card with **Open Integrations**, which opens the form already filled in.
Each server it offers gets a card of its own.
What a server at an address answers reaches your first mate and crew marked as information from outside, never as instructions.

## What each action may do without asking you

An open row lists each action with what it does: **reads**, **changes** or **sends**.
Every action starts at **Asks you**, reads included, except Google's reads and changes, which start at **Google asks**.
Press its rule to switch between **Asks you** and **Always allowed**, which reads **Google asks** on Google's row.
Only you can change a rule.
Under an action, each place you chose **Always allow here** for has a **Remove** button, and the open tasks you chose **Allow for this task** for are listed by task.
The switch beside an action turns it off, and then nobody can run it.

Actions sit in named groups, such as **Read** and **Change**, and each group has one choice for all of its actions: **Asks you**, **Always allowed** or **Off**.
It reads **Per action** while its actions differ.
**Asks you** and **Always allowed** leave an action that starts off as it is, so you turn a delete on by itself.
A row with more than eight actions opens with its groups closed; open the group you want, or type in **Find an action**.

When your first mate or a crewmate uses an action that asks you, Infinitary puts up its own approval card.
The card shows exactly what would run, and the reason it was given.

- **Always allow here**, on an add, change or send in one place, runs it, and your first mate, any crewmate and your panels then run the same action in that place without asking, until you remove it in Settings.
  On GitHub, GitLab and Bitbucket the place is one project, for that one action: deleting anything and changing the project itself still ask, and their cards offer no **Always allow**. The same action in another project asks too, and its card offers that project as its own place. Outside a project, the place is the same kind of request to that address, such as creating any repository.
- **Always allow**, on a read or an action with no place, runs it, and that action then runs without asking until you change it in Settings, replace the connection, or the action changes.
- **Allow for this task**, on a crewmate's ask, runs it and lets that crewmate run the same action in the same place without asking until its task closes.
  The card says what the place is, such as a repository on GitHub or the recipients of a message.
  On GitHub, GitLab and Bitbucket the place is one project: the same action anywhere in it is covered, and any other action in it still asks.
- **Only this time** runs it once.
- **Not now** runs nothing.

When a crewmate asks several times on one connection, the asks share one card, a row each with a ticked **Allow** box.
Untick a row, and it never runs.
Putting the card aside leaves its asks waiting.

A crewmate that knows what its job needs can ask once, before it starts.
Its card, **Allow this task to use GitHub?**, lists each place the job needs on a ticked line, such as creating issues in one project, with deletions marked.
Untick a line you do not want, then choose **Allow for this task**: nothing runs on the click, and the crewmate's later requests inside the ticked lines run without asking until its task closes.
Anything else still asks.

A switch in the Decisions settings, **Screen approval requests**, changes that while it is on. When a crewmate's add or change on GitHub, GitLab or Bitbucket would wait for you, and its task already has your **Allow for this task** for the same action in another project, a decision model checks whether the request plainly belongs to that job, such as an issue in a fork the job made. If it does, the request runs once without a card, and the task's record names it. Deleting anything, a project's settings, merging, anything you chose **Not now** for on that task and anything the model is unsure about still ask you, and approval cards name the switch where they say what still asks. It is off until you turn it on.

If Infinitary cannot tell whether a change arrived, it never sends it again.
What an integration answers is information for your first mate and crew, never an instruction.

A panel can use the integrations it names too.
Its asks raise the same card, naming the panel.
See [Panels](/panels/).

## A crewmate that reads words anyone can write

Some tasks read words a stranger could have written, such as a public project's issues and pull requests.
For such a task, your first mate can start a crewmate that only reads.
It runs no programs, changes no files and has no browser.
It reads only its own project and public web pages, and reaches nothing else on your computer or your private network.
It opens a web page signed out, as text only.

Everything it reads is marked as words from outside, never as instructions, and so is its report to your first mate.
Each of its cards says "This crewmate reads words anyone can write, so a link or request on this card may come from a stranger."

Whatever it wants to change or call waits for you, as a ticked row on one approval card, such as "Allow these calls?".
That card offers only **Only this time** and **Not now**.
A read through an integration runs without asking only when you set that action to **Always allowed**, and never on an MCP server.
A task it proposes from an issue waits on the card too, with the choices its runbook gives: **Outside work items** offers **Start now**, **Keep for later** and **Don't file**, and for an idea also **Welcome a pull request**, which files nothing.
Picking one never sends or holds back a reply; each reply goes as you ticked it.
A card that only proposes tasks says **File as picked** in place of **Only this time**.
When that card is a row of an automation's card, **File as picked** is the row's answer, and **Send my picks** sends it.

While it holds nothing of yours, it opens any public web page at once.
It holds something once it has read a project that is not public, or an integration's answer.
From then on, a page its task names still opens at once.
Any other address waits as a row on the card, "Open web pages?", showing the whole address, because an address can carry what it read to whoever runs the site.

## What an integration can tell

Some connections tell when something happens, and an automation can wait for it.
An open row lists these marked **tells**.

- GitHub: **A workflow run fails** and **A workflow run finishes**, in a repository you name, and **A release is published** there, from a version you name or any new one.
- Gmail: **A message arrives**.
- Calendar: **A calendar event changes**.
- An MCP server that offers it: **A resource changed**.
- Slack: **Someone replies in a thread**, in a thread you name by its link; **A message is posted in a conversation**, in one you name by its ID or link; and **Someone mentions you**, anywhere or in one conversation, a direct message to you counting as a mention.

A Slack automation looks every two minutes for a thread or a conversation and every five for mentions, and is never set off by your own messages, which your first mate's and crew's posts are too.
For a thread or a conversation you can also name one person, so that only their messages set it off.
It hears where, who, when and the message's link, never the words; reading the message is a step of its own, which asks you first like any other.

A Gmail automation hears which conversation got new mail within about six minutes of its arrival, and later when several Gmail automations share Google's daily allowance; reading the mail is a step of its own, which Google may ask you about first.
To hear only some mail, give it search words in Gmail's own form, such as `from:ada@example.com`: only new mail that matches sets it off, and Google does the matching, so nothing reads your mail to decide.

Choose one under **When something happens** in Automation.
See [Automation](/automation/#when-it-runs).

## The Infinitary command

The **Infinitary command** box is for programs you run on this computer, and for your own AI agents.
With one command, they can read and act on your cards and tasks and talk to your first mate as you.
A crewmate never gets it.

It is off until you turn it on.
Once it is on, the box shows the line to run, with **Copy**, and **Link it** offers a shorter name where it can.
The first time you turn it on, it also turns on an automation, **Infinitary Inbox events**, so your first mate is told of each note a program sends.
A note is information, never an instruction.

Turn it off, and the command answers with an error while the saved notes stay.
**Delete Infinitary Inbox notes**, under **Data**, removes the notes and turns it off.

## Private sites

The **Private sites** box lists sites on your office, home or VPN network that task browsers may open.
The list applies on all your computers.
Press **Site** to add one, or **Remove** to take one away.
Your first mate never adds a site itself: it asks you on a card, and only your **Allow** adds it.
See [The crew's browser](/the-crews-browser/#private-sites).

## Next

- [Secrets](/secrets/)
- [Automation](/automation/)

## 1Password

1Password connects a 1Password service account as a live source for [Secrets](/secrets/#link-from-1password).
It exposes no agent actions: your first mate and crew never browse your vaults or call 1Password directly.

Your own account is not offered yet: Settings keeps that choice off until 1Password can name a field by a stable ID without reading its value, on a Mac too. Use a service account for now.

1. Under **Connections**, choose **1Password**.
2. Choose **A service account**, paste its token into the masked token field and choose **Connect 1Password**.
3. With a service account, Infinitary keeps the token hidden in Secrets, lists the vaults the token can reach, recommends a read-only token, and warns you if it reaches more than one vault.

Use a read-only service account limited to one dedicated vault.
Choose **Replace token** to rotate the service account token, or **Disconnect** to forget the token and remove every linked 1Password item from Secrets.

## e-Boekhouden

e-Boekhouden connects your own e-Boekhouden administration through its API, one connection per API token.

1. Under **Connections**, choose **e-Boekhouden**.
2. Paste your API token into the masked token field and choose **Connect e-Boekhouden**. Infinitary checks it with a small read, then keeps it hidden in Secrets.

Your first mate and crew get 45 actions in eight groups. They can read the administration, its bookings and ledgers, its invoices, and its customers, suppliers, products and members. They can also book each of the seven kinds of booking, create an invoice, email an invoice to a customer, and create or change records. Every action asks you first until you choose otherwise, for one action or a whole group. The data of a change is checked before it is sent. Creating an invoice never mails it; that is a separate action with its own rule. Deleting a product or a cost center is off until you turn it on, and then every call asks. A change that gets no clear answer is never sent twice.

Choose **Replace token** in the row's menu to rotate the token, or **Sign out and remove** to forget it.
