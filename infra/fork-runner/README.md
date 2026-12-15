# External fork CI worker

This bundle is for the fork's dedicated Linux worker. It does not configure GitHub Actions, register a runner, publish checks, change branch protection, or grant access to a machine. Those operations are separate from preparing this bundle.

## Boundary

The controller accepts an owner-only approval file naming the fork, an allowlisted `inf/` or `fm/` branch ref, its full commit, the full `main` commit, and the `linux-branch` check set. It fetches the two refs read-only, verifies both commits and their ancestry, and checks that neither ref moved immediately before starting. The job starts from a detached copy in a fresh rootless Podman container. Only the fetched public Git repository enters the container; the publisher's credentials and host runner directories do not.

The job runs the repository's existing Linux selectors and selected checks, not workflow YAML. It stops if the selection requires Mac, phone, unsupported workflow or sweep coverage. A successful Linux run is not proof of those checks. It does not replace the author's bare `pnpm check:changed` before a push.

The worker uses a private Podman storage root, serializes jobs, and caps each container at four CPUs, 12 GiB of memory, 1,024 processes and three hours. A dedicated top-level slice has CPUWeight 50 beside the default-weight system slice. Its work and home directories use disposable volumes in the dedicated storage. The private log is limited to 16 MiB. The setup checks rootless mappings and container limits and stops if they cannot be enforced. Electron's sandbox is not weakened when it fails.

## Setup

After separate approval, the privileged `provision.sh` prepares the locked account, its separately mounted 100 GiB home, subordinate IDs, user runtime, dedicated slice and missing Podman packages. Its `--dry-run` describes the changes; `--remove` checks its records before removing the worker's resources. Shared packages remain installed, and removal prints an optional uninstall command for an administrator to assess. The setup refuses to continue when it cannot identify all six Fleet services, prove their directories inaccessible and on another filesystem, prove the account has no sudo rights, or find enough capacity.

The no-sudo policy cannot be established by `sudo -n -l` as the account: a password prompt also occurs for an account with no rights. After separate approval, a privileged `verify-sudo.sh --dry-run` or `--install` reads the policy for `fork-ci`, creates a temporary root-owned verification marker, and runs the corresponding setup as that unprivileged user. The marker is removed when the command ends. The privileged verification must be repeated if sudo policy changes.

Build the handoff from the independently reviewed commit with `bash infra/fork-runner/make-bundle.sh FULL_COMMIT NEW_OUTPUT.tar.gz`. The script reads only that committed tree, writes a per-file manifest, and prints the archive's SHA-256. Verify that checksum through the approved private handoff before running the bundle. The dry run checks prerequisites and the per-file manifest without installing. Installation builds the pinned image in private storage and exercises its runtime limits. As `fork-ci`, `bash setup.sh --remove` takes the worker lock, refuses to remove state while a container remains, and removes only the dedicated state and private runtime storage. It does not remove the account, filesystem, services, keys, or Fleet resources.

The trusted controller invokes the installed `worker.py` with the path to the owner-only JSON approval file. The result identifies the exact fork, ref, commit, base, check set and private log. No publisher is included; a later independently approved publisher must compare the complete selected and completed coverage before reporting a required check.
