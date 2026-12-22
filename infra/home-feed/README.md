# Home feed

Fork infrastructure for the home computer: a systemd user timer that mirrors the fork's published GitHub releases into the folder the home serves as its update source (`docs/alpha.md`, "Fork releases"). It changes nothing in the app and nothing for other Infinitary users.

## What it does

Every 15 minutes `sync.sh`:

1. Lists the fork's releases and keeps the published ones (never a draft) whose tag is a fork version, `vX.Y.Z-alpha.N` with `N >= 9001`. The newest three are the ones it mirrors.
2. For each one not already on disk, downloads `SHA256SUMS`, `fork-release-manifest.json` and `infinitary-<version>-downloads.tar.gz` into `~/infinitary-fork/staging`, outside the served folder.
3. Checks the archive and manifest against `SHA256SUMS`, the manifest against the version, the archive's paths against exactly the ones it may hold (the feed, each package and its `.sha256` sidecar), and every unpacked package, sidecar and the feed's digests against `SHA256SUMS`. The packages are the Ubuntu package and the Windows installer and zip, and the Linux x64 AppImage when `SHA256SUMS` lists it: then the manifest, the archive and the feed must carry it too. A release built before the AppImage joined the releases lists none, and is refused if its archive or feed holds one.
4. When `SHA256SUMS` lists `infinitary-<version>-android.apk`, requires the manifest to list it too, downloads it and checks it against `SHA256SUMS`. A release built before the app joined the releases lists none, and the step is skipped.
5. Renames the checked Android file, then its `.sha256` sidecar, over `~/infinitary-fork/downloads/android/infinitary.apk` and `.sha256` (one rename each), only when the release is newer than every version already on disk. This takes over from the hand-placed first file, and an older release retried later never replaces a newer one. The release's `SHA256SUMS` is kept in `state/android-sums`, and `state/android-version` names the release.
6. Renames the checked `releases/v<version>/` folder into `~/infinitary-fork/downloads/releases/` (one atomic rename), then replaces `feeds/infinitary-builds.json` by rename so it names the newest version on disk, then removes the versions beyond the newest three.

The Android file is not in the archive, which holds only the paths above.

A release that fails any check, the Android file's included, is refused with the reason in the journal; the served folder stays exactly as it was and the run exits 1. A killed or failed run leaves only staging, which the next run clears. The asset URLs come from the tag and file names, never from the API answer.

`~/infinitary-fork/downloads` is the folder `tailscale serve` serves; `state/` and `staging/` beside it are not served.

## Run it

From a checkout of this folder, as the account that serves it (no sudo):

```
bash infra/home-feed/install.sh      # installs and starts the timer, then runs one sync
bash infra/home-feed/check.sh        # timer, last sync, feed, release folders and the Android file
bash infra/home-feed/check.sh --url https://<home's tailnet name>/   # also reads the feed and the Android file through the served address
bash infra/home-feed/remove.sh       # stops and removes the units; the served folder stays
```

The timer runs the copies `install.sh` made, so a change to these scripts reaches the home only when `install.sh` runs there again. Do that before publishing a release whose files changed: an older copy refuses an archive that holds a file it does not know, and the home then stays on the release before it.

`install.sh` copies the scripts to `~/.local/share/infinitary-fork-home-feed/bin`, writes `infinitary-fork-home-feed.service` and `.timer` under `~/.config/systemd/user`, and is safe to run again. Setting `HOME_FEED_REPO`, `HOME_FEED_BASE`, `HOME_FEED_API`, `HOME_FEED_DOWNLOAD_PREFIX`, `HOME_FEED_PROTO`, `HOME_FEED_UNIT` or `HOME_FEED_BIN` when installing changes the names it uses (tests and drills use scratch ones). `install.sh` and `sync.sh` refuse a base folder inside the app's data folder (`~/.config/infinitary`, or under `XDG_CONFIG_HOME` when set).

`GH_TOKEN`, when set in the service environment, raises GitHub's anonymous read limit; the fork is public and 15-minute polling stays far below it.
