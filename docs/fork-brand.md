# The fork's name

The fork shows the name in `packaging/brand.json` (`name`, `repository`) wherever a person reads one, and the source keeps upstream's word "Infinitary", so an upstream sync never conflicts on a name.
The swap happens as the app is built and packed, only in a fork release build, so upstream's tests, journeys and local builds read the source's own words.

## What runs

- `INFINITARY_BRAND=apply` turns the swap on.
  `fork-release.yml` passes `brand: true` to `linux-packages.yml` and `windows.yml`, which set it for `pnpm build` and run the pack step; nothing else sets it.
- `scripts/brand-vite.ts` is a Vite plugin for main, preload and renderer.
  It swaps the shown word in each module of `src/` after the other transforms, except `src/shared/plugins/frameScript.ts`: a fixed CSP hash pins that script's bytes, so any swap there, even in a comment, keeps the frame realm's bridge from running.
- `scripts/brand-words.ts` holds the swap: `swapBrand` and the matching `leftovers`.
- `scripts/brand.ts pack` swaps the text outside the bundles in the build's checkout: `resources/runbooks`, `resources/axi-bin` (messages only, never a comment), `packaging/alpha-notice.txt`, the Linux launcher (`packaging/linux/launcher/infinitary`, which answers `--version` itself), the secrets policy's prompt words (`packaging/linux/polkit`), the release notes catalog and the Android strings and label.
- The `android` job of `fork-release.yml` runs the pack step before building the release app, so the launcher label and strings read the setting's name; `scripts/android-update-check.ts` accepts the join screen under either name.
- `scripts/brand.ts builder-args win|linux` prints the electron-builder options that name the Windows installer and Start menu entry and the Linux desktop entry.
- `scripts/brand.ts check --app <resources folder>` reads the packed app's `app.asar` and loose resources and exits 1 naming each shown "Infinitary" the swap skipped.
  It skips the "before the Infinitary rename" comments of the pinned frame script, which no swap touches.
  It finds only text the swap would still change: a bare name in a file outside `BARE_SHOWN` passes both, so a new bare shown name belongs in `BARE_SHOWN`.
  The Windows and Linux build jobs (x64 and ARM64) run it, so a fork release that leaves one fails.
  The Linux package check (`scripts/check-linux-package.sh`) reads the name from `packaging/brand.json` when `BRAND` is true, and expects it in the `--version` line, the sandbox and running words and the window title.

## Two kinds of text

- A catalog's compiled modules (`*.generated.ts`) are words from end to end: every occurrence is swapped except the ones below.
- Any other module holds the word as an identity too (a service name, a keychain label, a user agent, a policy folder).
  Only an occurrence inside a sentence is swapped: a lowercase word beside it, an apostrophe s, the sentence's own punctuation or a template value after it.
  A bare "Infinitary", one before a capitalized word and the version line `work version` prints stay.
  A file that shows a bare name is listed in `BARE_SHOWN`, and a phrase that stands alone in `SHOWN_PHRASES`.

## What keeps the old name

The app id `com.getinfinitary.infinitary`, the data folders, the Linux package name, `Infinitary.exe` and `.app`, the `infinitary-*` commands, code names, "Infinitary Labs", `LICENSE`, the Android application id, and any file name, folder or path (`Infinitary.exe`, `Infinitary-LICENSE.txt`, `%APPDATA%\Infinitary`).
`isIdentity` is the one rule for the file-like ones.

## Grammar

The swap writes "a" for "an" before the name, drops a French elision the name does not take (`d’Infinitary` becomes `de Miko Crew`, `l’Infinitary` `le Miko Crew`), joins the name into a German compound (`Infinitary-Version` becomes `Miko-Crew-Version`) and gives it the German plural `Miko Crews`.
Korean and Japanese particles stay as written.

## Downloads

A fork release names its downloads from the setting (`src/shared/brand.ts`): `Miko-Crew-<v>-windows-x64-setup.exe` and `Miko-Crew-<v>-windows-x64.zip`.
The Linux download keeps `infinitary-<v>-linux-amd64.deb`: the password-free updater every installed copy carries builds that name itself, so a renamed package would stop Linux updates.
The AppImage keeps `infinitary-<v>-linux-x86_64.AppImage` for the same reason: an installed home asks for that name to update a paired computer (`src/core/devices/publishedBuilds.ts`).
The build jobs still produce the files under their electron-builder names, and `scripts/fork-release.ts assemble` renames them when it assembles the bundle.
A release made before the rename carries the old names.
`scripts/fork-release.ts` verifies and `infra/home-feed/sync.sh` mirrors either set, never a mix.

## The logo

The app's icon is Miko Crew's own, a command prompt in Miko's speech bubble, drawn once in the design skill's `assets/app-icon.svg` ("Iconography" in its `readme.md`).
Unlike the name, it replaces upstream's drawing in the source, so every build shows it and an upstream change to the icon arrives as a conflict that keeps this one.

- **Follows it:** the Windows, Linux and Mac icons and the Linux top bar mark (`docs/architecture.md`, "App icon"), the Android launcher and alert icons (`docs/android.md`, "The app icon"), the docs site's tab icon, and the top of `README.md`, which shows the skill's `miko-crew-lockup-light.svg` and `-dark.svg`.
- **Keeps Infinitary's hexagons:** the iPhone app's icon, the store listings, the Mac installer's background, and the docs site's header and share pictures, none of which this repository publishes.
- **Never takes the logo:** the first mate and crew, the marks and colors inside the window, and every app id.

## The release page

`parseBuilds` and the update targets accept the old release page (`https://github.com/doitdigital0495/infinitary-apps/releases`) and the one the setting's `repository` names, so a build made after the move reads a feed that still carries the old address.
The feed keeps writing the old address until every computer runs a build that reads the new one.

## Proof on the packed app

The leftover check runs in the fork release's Linux and Windows build jobs and fails the build when a shown Infinitary is left in the packed app.
The installer keeps the app id, the data folders and the `Infinitary.exe` name, so a build with the new name installs over one with the old name and keeps tasks, sign-ins and pairing.

## After a merge that changes the names

The home computer runs an installed copy of `infra/home-feed/sync.sh`, which `install.sh` copies; run `infra/home-feed/install.sh` there before the first release under new names, or it refuses every such release.

## Links

A fork build sends feedback, help and project links to its own repository, never to the project it was made from.
`BRAND_REPOSITORY` in `src/shared/brand.ts` (read from `packaging/brand.json`) is the one address they come from.

- `/feedback` addresses `BRAND_REPOSITORY`'s issues (`src/core/feedback/feedbackHost.ts`).
  The build swap writes "the Miko Crew project" where English words say "Infinitary's maker" (`OWN_PROJECT` in `scripts/brand-words.ts`); the other languages keep their word for the creator beside the name.
- `src/shared/sitePages.ts` points the privacy page at `PRIVACY.md` in the repository, the downloads page at its releases, and the allowance reader's help at the repository's `docs/quota.md` (`repositoryDocsPage`).
  The phone's generated contract carries the same two addresses.
- `BRAND_DETACHED` switches off the release note's star ask and its closing link to the project's X account, and has Settings, General, Sharing say which copies read the home's own feed and send the update check's mark, and which send none (`settingsSharingUpdateCheckOwnFeed`).
- The first mate's prompt names `BRAND_REPOSITORY_PAGE` as where its source is public.
- `scripts/brand.ts pack` rewrites the install notice's repository and privacy addresses, drops its Discord line, says the update check's mark goes to the server the copy reads, only from an installed Mac or Linux copy, and says diagnostics are sent only when the running app has a destination, built in or set in its environment at launch, and that a site ID set without a host falls back to Infinitary Labs' diagnostics host (`ownNotice`, `resolveTelemetryConfig`).
  The mark leaves only from an installed Mac or Linux copy; a Windows copy reads the feed without it, and a source or Homebrew copy sends none (`docs/sharing.md`, "The update check's active mark"), so the Settings line and `PRIVACY.md` say that and promise no more.
- The repository's own pages (`README.md`, `NOTICE`, `CONTRIBUTING.md`, `PRIVACY.md`, `.github/ISSUE_TEMPLATE`) say the project is based on Infinitary, is MIT-licensed and is not made by Infinitary Labs; a security report goes to GitHub's private vulnerability reporting, and there is no contributor license agreement: `contributor-agreement.yml` runs only in the project it belongs to, and the fork's branch rule requires no such status; the intake scripts ask for the status only in `AGREEMENT_PROJECT` (`docs/public-ci.md`, "The contributor agreement check").

Two services stay with Infinitary for now: the phone alert relay (`PHONE_PUSH_RELAY`) and the GitHub sign-in app (`src/core/forge/providers/github/oauth.ts`).
The App Store link stays.
