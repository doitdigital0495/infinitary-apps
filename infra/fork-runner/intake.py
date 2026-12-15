#!/usr/bin/env python3
"""Validate an explicit local approval and fetch its exact fork revision."""

import json
import os
import re
import stat
import subprocess
from pathlib import Path

FORK = "doitdigital0495/infinitary-apps"
FORK_URL = "https://github.com/doitdigital0495/infinitary-apps.git"
SHA = re.compile(r"[0-9a-f]{40}\Z")
REF = re.compile(r"refs/heads/(?:inf|fm)/[a-zA-Z0-9][a-zA-Z0-9._/-]*\Z")


def approved_request(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, "r", encoding="utf-8") as source:
        info = os.fstat(source.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise ValueError("approval must be an owner-only regular file")
        data = json.load(source)
    if not isinstance(data, dict) or set(data) != {"repository", "ref", "commit", "base", "checks"}:
        raise ValueError("approval fields do not match the required request")
    if data["repository"] != FORK:
        raise ValueError("approval names another repository")
    if not isinstance(data["ref"], str) or not REF.fullmatch(data["ref"]):
        raise ValueError("approval must name an allowlisted branch ref")
    if any(not isinstance(data[key], str) or not SHA.fullmatch(data[key]) for key in ("commit", "base")):
        raise ValueError("approval requires full lowercase commit and base IDs")
    if data["checks"] != ["linux-branch"]:
        raise ValueError("unsupported or incomplete check set")
    return data


def git(args, cwd):
    env = {
        "PATH": "/usr/bin:/bin",
        "HOME": str(cwd),
        "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_CONFIG_GLOBAL": "/dev/null",
        "GIT_TERMINAL_PROMPT": "0",
        "LC_ALL": "C",
    }
    return subprocess.run(["git", *args], cwd=cwd, env=env, check=True, text=True, capture_output=True).stdout.strip()


def fetch_approved(approval_path, destination):
    return _fetch_approved(approved_request(approval_path), destination, FORK_URL)


def _fetch_approved(request, destination, source):
    destination = Path(destination)
    destination.mkdir(mode=0o700)
    git(["init", "--quiet", "--bare", "objects.git"], destination)
    store = destination / "objects.git"
    git(["fetch", "--no-tags", "--no-recurse-submodules", source,
         f"+{request['ref']}:refs/heads/approved", "+refs/heads/main:refs/heads/approved-base"], store)
    head = git(["rev-parse", "refs/heads/approved^{commit}"], store)
    base = git(["rev-parse", "refs/heads/approved-base^{commit}"], store)
    if head != request["commit"] or base != request["base"]:
        raise ValueError("the approved ref or base moved")
    git(["merge-base", "--is-ancestor", base, head], store)
    return store
