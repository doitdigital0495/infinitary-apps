<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".claude/skills/infinitary-design/assets/miko-crew-lockup-dark.svg" />
    <img alt="Miko Crew" src=".claude/skills/infinitary-design/assets/miko-crew-lockup-light.svg" width="412" />
  </picture>
</h1>

<p align="center">
  <a href="https://github.com/doitdigital0495/miko-crew/releases/latest"
    ><img
      alt="Release"
      src="https://img.shields.io/github/v/release/doitdigital0495/miko-crew?style=flat-square&label=release"
  /></a>
  <img
    alt="Platform"
    src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-blue?style=flat-square"
  />
  <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-green?style=flat-square" />
</p>

<h3 align="center">Your own AI studio.</h3>

Miko Crew is a free, open source desktop app for macOS, Linux and Windows. You tell one first mate what you want, by typing or by holding a key and speaking. It plans the work and hands each task to a crewmate, an AI agent that does that one task in its own working copy. The work comes back to you as cards: a decision to make, or a result to see.

**Miko Crew is based on [Infinitary](https://github.com/infinitary-labs/infinitary-apps) and is not made, endorsed or supported by Infinitary Labs, Inc.** It is released under the MIT License, which keeps Infinitary Labs' copyright line (see [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE)). This repository keeps up with its source, and every issue, release and pull request for Miko Crew belongs here.

## Install

Download Miko Crew from the [releases page](https://github.com/doitdigital0495/miko-crew/releases):

- **Windows** (experimental): the `Miko-Crew-<version>-windows-x64-setup.exe` installer, or the `.zip`. The installer is not signed with a certificate Microsoft verifies, so Windows warns before installing it.
- **Linux**: the `infinitary-<version>-linux-amd64.deb` package. The package keeps the name it had before the rename, because installed copies look for that name when they update. On another x64 Linux system, use `infinitary-<version>-linux-x86_64.AppImage`.
- **macOS**: build from source below.

What you need:

- A Mac with Apple silicon or Intel, a Linux computer with an x64 or ARM64 chip, or a Windows 11 PC with an x64 chip (experimental).
- At least one AI subscription or API key. For Claude, install Claude Code first; the app uses your copy.
- Ideally a computer that stays on. The first mate works while that computer is awake, and your other devices reach it there.

The iPhone and iPad app on the [App Store](https://apps.apple.com/app/infinitary/id6838484382) is Infinitary's, made by Infinitary Labs.

## What leaves your computer

Your work goes to the model provider you chose, and to GitHub or GitLab for a project that lives there. Your work does not pass through this project; only a feedback report you review and publish reaches it. The [privacy statement](PRIVACY.md) has the rest, including what still runs on Infinitary's side: phone notifications, the GitHub sign-in and a daily read of the starter model list.

## Feedback and help

- Type `/feedback` in the message box to write a problem or an idea for [this repository's issues](https://github.com/doitdigital0495/miko-crew/issues), with the app's diagnostics and no personal details.
- The [`docs/`](docs/README.md) folder is the project's own account of how it works.
- A security problem goes through GitHub's private vulnerability reporting, as [CONTRIBUTING.md](CONTRIBUTING.md) says.

## Build from source

```sh
git clone https://github.com/doitdigital0495/miko-crew.git
cd miko-crew
pnpm install
pnpm dev
```

A run from source opens [your own saved data](docs/saved-data-compatibility.md#a-run-from-source), as the installed app does, so quit the installed app first. To run on throwaway data instead, set `INFINITARY_USER_DATA_DIR` to an empty folder. The pages under [`docs/`](docs/README.md) cover [updates from source](docs/alpha.md#updates-from-source) and [local code signing](docs/local-code-signing.md).

On an Ubuntu 24.04 x64 development machine without `make` or a C/C++ toolchain, run the dependency install as a regular user:

```sh
node_root=$(node -p 'require("node:path").dirname(require("node:path").dirname(process.execPath))')
NPM_PACKAGE_CONFIG_NODE_GYP_NODEDIR="$node_root" \
  bash scripts/with-ubuntu-build-tools.sh pnpm install --frozen-lockfile
```

This requires Python 3, Node 24 with its matching headers under `include/node`, and the pnpm version pinned in `package.json`. Staging the tools also requires an installed `libc6-dev` and current Ubuntu package indexes. The helper uses the host's configured APT sources, exposes the tools only to the command it runs, and removes its temporary packages afterward. It does not install system packages or change your shell profile.

## Contributing

Pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers how a change is checked and how to report a security issue. There is no contributor license agreement.
