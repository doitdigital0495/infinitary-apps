# External fork CI worker

This bundle is for the fork's dedicated Linux worker. It does not configure GitHub Actions, register a runner, publish checks or change branch protection. It grants no access to a machine by itself; the optional crew-key step in the Crew key section is a separate privileged handoff, run only from the verified bundle, never from the copy under the worker's own state.

## Boundary

The controller accepts an owner-only approval file naming the fork, an allowlisted `inf/` or `fm/` branch ref, its full commit, the full `main` commit, and the `linux-branch` check set. It fetches the two refs read-only, verifies both commits and their ancestry, and checks that neither ref moved immediately before starting. The job starts from a detached copy in a fresh rootless Podman container. Only the fetched public Git repository enters the container; the publisher's credentials and host runner directories do not.

The job runs the repository's existing Linux selectors and selected checks, not workflow YAML. It stops if the selection requires Mac, phone, unsupported workflow or sweep coverage. A successful Linux run is not proof of those checks. It does not replace the author's bare `pnpm check:changed` before a push.

The worker uses a private Podman storage root, serializes jobs, and caps each container at four CPUs, 12 GiB of memory, 1,024 processes and three hours. A dedicated top-level slice has CPUWeight 50 beside the default-weight system slice. Its work and home directories use disposable volumes in the dedicated storage. The private log is limited to 16 MiB. The setup checks rootless mappings and container limits and stops if they cannot be enforced. Electron's sandbox is not weakened when it fails.

## Setup

After separate approval, the privileged `provision.sh` prepares the locked account, its separately mounted 100 GiB home, subordinate IDs, user runtime, dedicated slice and missing Podman packages. Its `--dry-run` describes the changes; `--remove` checks its records before removing the worker's resources. Shared packages remain installed, and removal prints an optional uninstall command for an administrator to assess. The setup refuses to continue when it cannot identify all six Fleet services, prove their directories inaccessible and on another filesystem (a runner folder behind a closed parent folder, such as a drwxr-x--- home, is accepted because `verify-sudo.sh` inspects it as root, below), prove the account has no sudo rights, or find enough capacity.

The no-sudo policy cannot be established by `sudo -n -l` as the account: a password prompt also occurs for an account with no rights. After separate approval, a privileged `verify-sudo.sh --dry-run` or `--install` reads the policy for `fork-ci`, creates a temporary root-owned verification marker, inspects each Fleet runner folder as root, and runs the corresponding setup as that unprivileged user. The inspection resolves the folder, requires that `fork-ci` can neither read nor enter it, that no subordinate ID of `fork-ci` can pass every folder on its path (owner, group, other and ACL entries are all read), and that it sits on another filesystem than the worker's home; it records the verified folders in the marker, and `setup.sh` accepts only a Fleet folder recorded there. The marker is removed when the command ends. The privileged verification must be repeated if sudo policy changes.

Build the handoff from the independently reviewed commit with `bash infra/fork-runner/make-bundle.sh FULL_COMMIT NEW_OUTPUT.tar.gz`. The script reads only that committed tree, writes a per-file manifest, and prints the archive's SHA-256. Verify that checksum through the approved private handoff before running the bundle. The dry run checks prerequisites and the per-file manifest without installing. Installation builds the pinned image in private storage and exercises its runtime limits. As `fork-ci`, `bash setup.sh --remove` takes the worker lock, refuses to remove state while a container remains, and removes only the dedicated state and private runtime storage. It does not remove the account, filesystem, services, keys, or Fleet resources.

The trusted controller invokes the installed `worker.py` with the path to the owner-only JSON approval file. The result identifies the exact fork, ref, commit, base, check set and private log. No publisher is included; a later independently approved publisher must compare the complete selected and completed coverage before reporting a required check.

## Crew key

The controller reaches the worker over SSH as `fork-ci` with one crew key. This step is separate from provisioning. It uses the account's own SSH setup: no sshd setting is changed and no service is reloaded.

- `add-crew-key.sh --dry-run "ssh-ed25519 KEY COMMENT" CREW_ADDRESS` checks the account, disk and the sshd policy that serves the crew's login from `CREW_ADDRESS`: the running sshd when one is up, or the unit definition it will start with when none is. A running sshd must have started after its config files last changed, or the check refuses; it also refuses when the socket starts another service, when an `Include` names a file outside `sshd_config.d`, or when the process cannot be read. On a host where sshd has not started since boot, the check makes one unauthenticated connection to the crew's endpoint, which starts sshd through its socket, and then reads the policy from that running sshd. The connection changes no account, key or config. If sshd still cannot report its policy, the check refuses with sshd's reason. It changes nothing when it refuses. A real login by the crew is the proof that access works. The crew supplies its address in the one prepared command; it is required and must be an IPv4 address.
- `add-crew-key.sh --install "ssh-ed25519 KEY COMMENT" CREW_ADDRESS` sets fork-ci's shell to `/bin/bash` and creates `~fork-ci/.ssh/authorized_keys` as fork-ci, holding one `restrict` line. It refuses an existing `.ssh`, an existing key file, a key that is not one ed25519 line, or a policy that does not read `.ssh/authorized_keys`. A failure during install rolls back what it can; if a cleanup step fails, its record is kept and `--remove` retries it. A local install is not proof of access: only the crew's login as fork-ci proves it.
- `add-crew-key.sh --remove` restores the login shell first, so new command sessions are refused. The shell does not stop key authentication, so the key still logs in until its key file is removed. A later cleanup step can fail after that file is already gone; then the record is kept and a retry finishes the rest. It does not end SSH connections that are already open; those keep working until they close. It refuses a key file someone replaced, and keeps its record when a step fails, so a retry finishes the job. It removes `.ssh` only when the install's own worker reported creating it, so a `.ssh` that appeared before that write is never touched.
- `provision.sh --remove` refuses to run while the crew key record exists: remove the key first.
- The worker's home is writable by fork-ci, so root never reads or writes inside it: fork-ci creates and removes its own key file and `.ssh`.

Procedure: the crew checks the key step before any privileged run, in an isolated system with real SSH: once with sshd started directly and once with sshd started by the socket. A config file changed after sshd started must make the dry run refuse, with account state unchanged. Before the install, the dry run reads the sshd policy on the crew's endpoint, and the install refuses when that read fails. The captain runs `--install` once on the worker, with the crew's public key. The crew then logs in as fork-ci with its key and reads back that the login works. Run counts and results belong in the task record, not here.

## Why

- Why a key: the controller runs the worker's commands over SSH, and it needs a key the worker accepts without a password.
- Why `fork-ci` writes its own key file: the home is writable by the worker, so root never writes into it.
- Why the shell changes: sshd runs the account's login shell, and the account is provisioned with `nologin`. The controller needs a shell to run commands.
- Why `restrict`: the key gets no port forwarding, agent forwarding or terminal.
- Why no sshd change: the account's existing SSH setup already reads `.ssh/authorized_keys`, so no service reload is needed.
- Why refuse rather than merge: an existing key file or policy could grant access the reviewed setup did not expect, so the install stops and asks.

