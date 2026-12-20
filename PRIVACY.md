# Privacy

Miko Crew runs on your own computers and your own AI subscriptions. It needs no account with this project, and your work does not pass through it.
This statement covers Miko Crew's release builds from this repository. Miko Crew is based on Infinitary and is not made by Infinitary Labs, Inc.

## Where your work goes

- **Your model provider.** The prompts and files a task needs go straight from your computer to the provider you signed in with.
- **GitHub or GitLab**, for a project that lives there, through your own sign-in.
- **Your other computers**, which you add yourself and which reach each other over your own private network.

## What this project receives

- **Feedback you publish.** `/feedback` writes a problem or an idea, with the app's diagnostics and no personal details, and shows it to you whole. Your words reach this repository's public issues only when you publish it: through your GitHub sign-in, or by opening the filled-in issue form yourself and submitting it there. Opening the form sends nothing to this project; GitHub receives the text when you submit it.
- **Searching for similar issues.** Before you approve a draft, the crewmate searches this repository's public issues for a few words describing the problem. They go to GitHub, through your sign-in when you have one, and the app first refuses words that name your accounts, computers or projects.
- **Updates.** A Mac or Linux copy installed from a release asks the release feed of the computer where your first mate lives, and tells it, with no ID, whether the copy already checked today and this month. A Windows copy reads that feed without the mark. A copy run from source or installed through Homebrew sends no mark and checks the update source its way of installing uses.
- **Diagnostics.** The app has a Diagnostics switch for anonymous usage events. A build sends them only when it was made with a destination for them; Miko Crew's own release builds are meant to have none, and with none nothing leaves.

## Services that still run on Infinitary's side

For now, Miko Crew keeps using these services of Infinitary Labs, Inc.:

- **Phone notifications.** If you turn them on for a paired phone, each notification is sealed under that phone's key, so the relay that forwards it cannot read it.
- **GitHub sign-in.** The app's GitHub sign-in uses Infinitary Labs' GitHub app. Your sign-in goes between your computer and GitHub; the app's maker never receives it.
- **The starter model list.** About once a day the app reads a public file of default model levels from Infinitary's public repository on GitHub. It sends no information about you beyond what any request to GitHub carries.

Infinitary Labs' own privacy terms are at https://getinfinitary.com/privacy/. This project plans to move the phone relay and the sign-in to its own accounts, and this statement will change when it does.

## Questions

Open an issue in this repository. For a security problem, use GitHub's private vulnerability reporting, as [CONTRIBUTING.md](CONTRIBUTING.md) says.
