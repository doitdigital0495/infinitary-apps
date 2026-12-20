# Contributing

Miko Crew is based on [Infinitary](https://github.com/infinitary-labs/infinitary-apps) and is not made by Infinitary Labs, Inc.
The source and documentation are under the MIT License (see `LICENSE`, which keeps Infinitary Labs' copyright line, and `NOTICE`). Third-party material retains its own terms and notices.
This repository is the home for Miko Crew's source, issues, pull requests and releases. Problems with Miko Crew go here, never to Infinitary Labs.
For a large change, open an issue to discuss it before sending a pull request.

There is no contributor license agreement: by sending a pull request you agree that your contribution is licensed under the same MIT License as the rest of the project.
Material that is not your own work keeps the copyright and license information it came with; say in the pull request's description where it comes from.

## Reporting a problem or an idea

Open an issue from one of its forms: a problem, an idea or a question.
Inside the app, `/feedback` in the message box writes a problem or an idea for you, with the app's diagnostics and no personal details, and shows it to you whole. With a GitHub sign-in, one click on its card publishes it as an issue under your own account; without one, the app gives a filled-in link to this repository's "Feedback from the app" issue form, and you publish it yourself. Nothing is published before you choose.
The maintainer reads each issue and answers with a label, such as `accepted`, `pr-welcome`, `waiting on author`, `duplicate` or `released`.

A pull request adds a release note under `release-notes/changes/` when people using the app will notice the change, or an exclusion with a reason when they will not; a note for a feature, improvement or removal also names the docs site pages the pull request updated in `docsSite`, or says why none needs to in `noDocsSite`. The release-note check fails until it has them (`docs/release-notes.md`).

## How the code is worked on

`AGENTS.md` and the pages under `docs/` it points to (`docs/README.md`) are the project's own account of how it is built, tested and released, and they apply to people as much as to agents. The short version:

- Before merge, finish the smallest relevant proof for the current version; `docs/testing.md` says what each change runs and where.
- Weakening, skipping or deleting a test that was there before the change requires the captain's approval.
- Passing checks never grants merge permission.
- All UI work follows the design skill under `.claude/skills/infinitary-design/`.
- Commit subjects and pull request titles use `type(scope): summary` or `type: summary`, optionally with `!` and a `BREAKING CHANGE` footer. Types are `feat`, `fix`, `chore`, `test`, `refactor`, `docs`, and `perf`; scopes are open-ended. `feat`, `fix` and breaking changes drive release versions, so do not call a fix a feature to force a release.
- A pull request says why it is needed, what changed, what stood before and after, how it was verified, its risks, required actions and unfinished work.
  Infinitary-authored new pull and merge requests share the completion card's saved story (`docs/forge.md`, "Saved change stories"): public GitHub and GitLab carry native attachments, while other description hosts carry text and keep media on the card.
  Plain branches and local-only changes keep the same story on their completion card; existing PRs that predate stories keep the five-heading format.
  Evidence files are never committed; release-note hero pictures remain part of the change.

## Translations

The maintainers' crew writes every catalog language for each change that adds or rewords English, in the app catalog and on the docs site (`docs/i18n.md`, "Translating").
Native speakers are welcome to send corrections as pull requests touching only their language's lines (under `src/shared/i18n/messages/<tag>/` or `docs-site/src/content/docs/<tag>/`) and its glossary (`.claude/skills/infinitary-design/copy/glossary/<tag>.md`).
When a correction changes a term in the glossary, update every place that uses that term in the same pull request so the wording stays consistent.
A new language is welcome as one pull request once its issue is accepted: its catalog folder, its docs site pages and words, its phone strings and its glossary (`docs/i18n.md`, "Adding a language").
The maintainers' crew keeps that pull request up to date with `main`, writing your language for whatever `main` added meanwhile, and writes it in every later change once it merges (`docs/outside-intake.md`, "Carrying it to the merge").

## Reporting a security issue

Use GitHub's private vulnerability reporting: open this repository's Security tab and choose Report a vulnerability, or go to `https://github.com/doitdigital0495/miko-crew/security/advisories/new`.
Please do not open a public issue for a security problem.
A weakness in the Infinitary project this one is based on goes to that project, not here.
