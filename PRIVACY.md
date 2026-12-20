# Privacy

Miko Crew runs on your own computers and your own AI subscriptions. It needs no account with this project, and nothing you write is sent to it.
This statement covers Miko Crew's release builds from this repository. Miko Crew is based on Infinitary and is not made by Infinitary Labs, Inc.

## Where your work goes

- **Your model provider.** The prompts and files a task needs go straight from your computer to the provider you signed in with.
- **GitHub or GitLab**, for a project that lives there, through your own sign-in.
- **Your other computers**, which you add yourself and which reach each other over your own private network.

## What this project receives

- **Feedback.** `/feedback` writes a problem or an idea, with the app's diagnostics and no personal details, and shows it to you whole. It reaches this repository's issues only when you publish it.
- **Updates.** The update check reads the release feed of the computer where your first mate lives. It tells that feed, with no ID, whether the copy already checked today and this month.
- **Diagnostics.** The app has a Diagnostics switch for anonymous usage events. Miko Crew's release builds are made with no destination for them, so nothing leaves while that holds.

## Two services still run on Infinitary's side

For now, Miko Crew keeps using two services of Infinitary Labs, Inc.:

- **Phone notifications.** If you turn them on for a paired phone, each notification is sealed under that phone's key, so the relay that forwards it cannot read it.
- **GitHub sign-in.** The app's GitHub sign-in uses Infinitary Labs' GitHub app. Your sign-in goes between your computer and GitHub; the app's maker never receives it.

Their privacy terms are Infinitary Labs' own, at https://getinfinitary.com/privacy/. This project plans to move both to its own accounts, and this statement will change when it does.

## Questions

Open an issue in this repository. For a security problem, use GitHub's private vulnerability reporting, as [CONTRIBUTING.md](CONTRIBUTING.md) says.
