#!/usr/bin/env python3
"""Run one explicitly approved fork revision in a disposable local job box."""

import argparse
import fcntl
import json
import os
import pwd
import re
import secrets
import selectors
import signal
import stat
import subprocess
import tempfile
import time
from pathlib import Path

import intake

MAX_LOG_BYTES = 16 * 1024 * 1024
MAX_SECONDS = 3 * 60 * 60
PODMAN = "/usr/bin/podman"


def private_directory(path):
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError(f"{path} must be an owner-only directory")


def private_text(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, encoding="utf-8") as source:
        info = os.fstat(source.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise ValueError(f"{path} must be an owner-only regular file")
        return source.read(256).strip()


def check_remote(request, cwd):
    output = intake.git(["ls-remote", "--refs", intake.FORK_URL, request["ref"], "refs/heads/main"], cwd)
    refs = {}
    for line in output.splitlines():
        sha, ref = line.split("\t", 1)
        if ref in refs:
            raise ValueError("Remote returned a duplicate ref")
        refs[ref] = sha
    if refs != {request["ref"]: request["commit"], "refs/heads/main": request["base"]}:
        raise ValueError("The approved fork ref or base moved before execution")


def make_public_bare(store):
    for root, dirs, files in os.walk(store, followlinks=False):
        os.chmod(root, 0o755)
        for name in dirs + files:
            item = Path(root) / name
            if item.is_symlink():
                raise ValueError("Unexpected symlink in the fetched repository")
            os.chmod(item, 0o755 if item.is_dir() else 0o644)


def podman_env(home, runtime):
    return {"HOME": str(home), "USER": "fork-ci", "LOGNAME": "fork-ci", "PATH": "/usr/bin:/bin",
            "XDG_RUNTIME_DIR": str(runtime), "DBUS_SESSION_BUS_ADDRESS": f"unix:path={runtime}/bus", "LANG": "C.UTF-8"}


def run_job(approval, state, runtime):
    private_directory(state)
    private_directory(runtime)
    if private_text(state / ".fork-ci-state") != "fork-ci-state-v1":
        raise ValueError("The dedicated worker state is not initialized")
    request = intake.approved_request(approval)
    image = private_text(state / "image.id")
    if not re.fullmatch(r"sha256:[0-9a-f]{64}", image):
        raise ValueError("The locally built image ID is invalid")
    env = podman_env(Path.home(), runtime)
    command = [PODMAN, "--root", str(state / "storage"), "--runroot", str(runtime / "fork-ci"),
               "--storage-driver", "overlay"]
    lock_fd = os.open(state / "worker.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(lock_fd, "r+") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        with tempfile.TemporaryDirectory(prefix="job-", dir=state) as directory:
            work = Path(directory)
            store = intake._fetch_approved(request, work / "fetch", intake.FORK_URL)
            check_remote(request, work)
            make_public_bare(store)
            name = "infinitary-fork-" + secrets.token_hex(12)
            args = [*command, "run", "--rm", "--name", name, "--read-only", "--read-only-tmpfs=false",
                    "--cpus=4", "--memory=12g", "--pids-limit=1024", "--shm-size=2g", "--timeout=10800",
                    "--cgroup-conf=cpu.weight=50",
                    "--network=slirp4netns:allow_host_loopback=false",
                    "--tmpfs", "/work:rw,mode=1777,size=8g", "--tmpfs", "/tmp:rw,mode=1777,size=1g",
                    "--tmpfs", "/home/job:rw,mode=1777,size=1g", "--tmpfs", "/run:rw,mode=755,size=64m",
                    "--volume", f"{store}:/source:ro", image, "bash", "/opt/fork-ci/job-entry.sh",
                    request["commit"], request["base"]]
            log = state / (name + ".log")
            output_fd = os.open(log, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
            proc = None
            old_handlers = {}

            def interrupted(signum, _frame):
                raise InterruptedError(f"Interrupted by signal {signum}")

            try:
                for sig in (signal.SIGINT, signal.SIGTERM):
                    old_handlers[sig] = signal.signal(sig, interrupted)
                with os.fdopen(output_fd, "wb") as target:
                    proc = subprocess.Popen(args, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                            stderr=subprocess.STDOUT, close_fds=True)
                    reader = selectors.DefaultSelector()
                    reader.register(proc.stdout, selectors.EVENT_READ)
                    deadline = time.monotonic() + MAX_SECONDS
                    written = 0
                    while reader.get_map():
                        remaining = deadline - time.monotonic()
                        if remaining <= 0:
                            raise TimeoutError("The worker exceeded its time limit")
                        events = reader.select(min(remaining, 1))
                        for key, _ in events:
                            data = os.read(key.fd, 65536)
                            if not data:
                                reader.unregister(key.fileobj)
                                break
                            written += len(data)
                            if written > MAX_LOG_BYTES:
                                raise ValueError("The worker exceeded its private log limit")
                            target.write(data)
                    status = proc.wait(timeout=max(1, deadline - time.monotonic()))
                if status != 0:
                    raise RuntimeError(f"The job exited with status {status}; no success was recorded")
                return {"repository": request["repository"], "ref": request["ref"], "commit": request["commit"],
                        "base": request["base"], "checks": request["checks"], "log": str(log), "result": "passed"}
            finally:
                if proc is not None and proc.poll() is None:
                    subprocess.run([*command, "rm", "--force", name], env=env, stdin=subprocess.DEVNULL,
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False, timeout=30)
                    proc.wait(timeout=30)
                for sig, previous in old_handlers.items():
                    signal.signal(sig, previous)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("approval", type=Path)
    args = parser.parse_args()
    if os.getuid() == 0 or pwd.getpwuid(os.getuid()).pw_name != "fork-ci":
        raise SystemExit("The worker requires the dedicated unprivileged fork-ci account")
    state = Path.home() / ".local/share/infinitary-fork-ci"
    runtime = Path(os.environ["XDG_RUNTIME_DIR"])
    print(json.dumps(run_job(args.approval, state, runtime), sort_keys=True))


if __name__ == "__main__":
    main()
