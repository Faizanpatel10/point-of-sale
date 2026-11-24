#!/usr/bin/env python3
"""Install Spaza POS, write deployment config with a person present, and push to a private repo.

Python 3 standard library only. The script installs Node dependencies, asks for
the port, database path, and backup passphrase when they are not on the command
line, and can push the git branch to a private GitHub repository. Tracked docs
go with that push. .env, data/, and backups/ stay gitignored.

It does not choose the shop name, owner, or PIN. Those stay on the first-run
setup page in the browser.

  python3 scripts/deploy_setup.py
  python3 scripts/deploy_setup.py --non-interactive --passphrase "fresh bread at dawn 2026" --push --dry-run
"""

from __future__ import annotations

import argparse
import getpass
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
MIN_PASSPHRASE = 12


def quote_env(value: str) -> str:
    # Same quoting rules as src/lib/env-file.js: dotenv keeps a single- or
    # backtick-quoted value as written, including spaces.
    if "\n" in value or "\r" in value or value.endswith("\\"):
        raise ValueError("BACKUP_PASSPHRASE cannot contain a newline or end in a backslash.")
    if "'" not in value:
        return f"'{value}'"
    if "`" not in value:
        return f"`{value}`"
    raise ValueError("BACKUP_PASSPHRASE cannot contain both ' and `.")


def fail(message: str) -> None:
    print(message, file=sys.stderr)
    raise SystemExit(2)


def ask(label: str, default: str | None = None, secret: bool = False) -> str:
    if secret:
        return getpass.getpass(label if label.endswith(" ") else f"{label}: ")
    suffix = f" [{default}]" if default else ""
    entered = input(f"{label}{suffix}: ").strip()
    if entered == "" and default is not None:
        return default
    return entered


def github_defaults() -> tuple[str, str]:
    fallback = ("Faizanpatel10", "point-of-sale")
    try:
        url = subprocess.run(
            ["git", "remote", "get-url", "origin"],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            check=True,
        ).stdout.strip()
    except (subprocess.CalledProcessError, FileNotFoundError):
        return fallback
    match = re.search(r"github\.com[:/]([^/]+)/([^/]+?)(?:\.git)?$", url)
    if not match:
        return fallback
    return match.group(1), match.group(2)


def collect(args: argparse.Namespace) -> tuple[str, str, str]:
    interactive = not args.non_interactive and sys.stdin.isatty()
    port = args.port
    db_path = args.db_path
    passphrase = args.passphrase

    if interactive:
        print("Spaza POS deployment. You answer the settings; the script does not invent them.")
        if port is None:
            port = ask("PORT", "3000")
        if db_path is None:
            db_path = ask("DB_PATH", "./data/pos.db")
        if passphrase is None:
            first = ask("BACKUP_PASSPHRASE (at least 12 characters, not shown)", secret=True)
            second = ask("BACKUP_PASSPHRASE again", secret=True)
            if first != second:
                fail("The two passphrases did not match.")
            passphrase = first
    else:
        if port is None:
            port = "3000"
        if db_path is None:
            db_path = "./data/pos.db"
        if passphrase is None:
            fail(
                "BACKUP_PASSPHRASE was not provided. Re-run in a terminal to be asked, or pass --passphrase."
            )

    if not str(port).isdigit() or not (1 <= int(port) <= 65535):
        fail("PORT must be a number from 1 to 65535.")
    if not db_path or db_path.strip() == "":
        fail("DB_PATH was not provided.")
    if len(passphrase) < MIN_PASSPHRASE:
        fail(f"BACKUP_PASSPHRASE must be at least {MIN_PASSPHRASE} characters, so backups can be sealed.")
    try:
        quote_env(passphrase)
    except ValueError as err:
        fail(str(err))
    return str(port), db_path, passphrase


def write_deployment(target: Path, port: str, db_path: str, passphrase: str, overwrite: bool) -> None:
    target.mkdir(parents=True, exist_ok=True)
    (target / "data").mkdir(exist_ok=True)
    (target / "backups").mkdir(exist_ok=True)
    env_file = target / ".env"
    if env_file.exists() and not overwrite:
        print("KEPT EXISTING .env")
        return
    body = f"PORT={port}\nDB_PATH={db_path}\nBACKUP_PASSPHRASE={quote_env(passphrase)}\n"
    fd = os.open(env_file, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        handle.write(body)
    os.chmod(env_file, 0o600)


def install_deps(skip: bool, dry_run: bool) -> None:
    if skip:
        print("Skipped npm install.")
        return
    if shutil.which("npm") is None:
        fail("npm was not found. Install Node.js LTS, then run this script again.")
    if dry_run:
        print("[dry-run] npm install")
        return
    print("Installing Node.js dependencies (npm install)...")
    subprocess.run(["npm", "install"], cwd=REPO_ROOT, check=True)


def push_private(owner: str, repo: str, dry_run: bool) -> None:
    create = f"gh repo create {repo} --private --source . --remote origin --push"
    view = f"gh repo view {owner}/{repo} --json visibility --jq .visibility"
    if dry_run:
        print("[dry-run] gh auth status")
        print(f"[dry-run] {view}")
        print(f"[dry-run] if the repo does not exist: {create}")
        print("[dry-run] if the repo exists and is private: git push -u origin HEAD")
        print("docs/ is included. .env, data/, and backups/ are not pushed.")
        return

    if shutil.which("gh") is None or shutil.which("git") is None:
        fail("git and gh are required to push. Install GitHub CLI, then run: gh auth login -h github.com -s repo")
    if subprocess.run(["gh", "auth", "status"], cwd=REPO_ROOT).returncode != 0:
        fail("GitHub is not logged in. Run this yourself, then rerun with --push:\n  gh auth login -h github.com -s repo")

    dirty = subprocess.run(
        ["git", "status", "--porcelain"],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    if dirty.stdout.strip():
        fail("Refusing to push: commit your changes first. This script does not commit for you.")

    viewed = subprocess.run(
        ["gh", "repo", "view", f"{owner}/{repo}", "--json", "visibility", "--jq", ".visibility"],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
    )
    if viewed.returncode != 0:
        remotes = subprocess.run(
            ["git", "remote"],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            check=True,
        ).stdout.split()
        if "origin" in remotes:
            fail(
                "origin already exists but that GitHub repo was not found. Fix it yourself, then rerun --push:\n"
                f"  gh repo create {owner}/{repo} --private\n"
                "  git push -u origin HEAD"
            )
        print(f"Creating private repository {owner}/{repo}...")
        subprocess.run(
            ["gh", "repo", "create", repo, "--private", "--source", ".", "--remote", "origin", "--push"],
            cwd=REPO_ROOT,
            check=True,
        )
    else:
        visibility = viewed.stdout.strip()
        if visibility != "PRIVATE":
            fail(
                f"Refusing to push: {owner}/{repo} is {visibility or 'not private'}.\n"
                f"Make it private yourself: gh repo edit {owner}/{repo} --visibility private"
            )
        print(f"Pushing to private repository {owner}/{repo}...")
        subprocess.run(["git", "push", "-u", "origin", "HEAD"], cwd=REPO_ROOT, check=True)
    print("docs/ is included. .env, data/, and backups/ are not pushed.")


def want_push(args: argparse.Namespace) -> bool:
    if args.push:
        return True
    if args.non_interactive or not sys.stdin.isatty():
        return False
    answer = ask("Push this branch to a private GitHub repo, including docs", "n").lower()
    return answer in ("y", "yes")


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Install Spaza POS, write deployment config with a person present, and push to a private repo."
    )
    parser.add_argument("--dir", type=Path, default=None, help="Folder that receives .env, data/, and backups/ (default: repo root)")
    parser.add_argument("--port", default=None, help="PORT written to .env (default: 3000, or asked on a terminal)")
    parser.add_argument("--db-path", default=None, help="DB_PATH written to .env (default: ./data/pos.db)")
    parser.add_argument("--passphrase", default=None, help="BACKUP_PASSPHRASE (min 12 characters). Asked on a terminal when omitted.")
    parser.add_argument("--non-interactive", action="store_true", help="Fail instead of prompting when a setting is missing")
    parser.add_argument("--overwrite-env", action="store_true", help="Replace an existing .env")
    parser.add_argument("--skip-install", action="store_true", help="Do not run npm install")
    parser.add_argument("--push", action="store_true", help="Push the current branch to a private GitHub repo")
    parser.add_argument("--dry-run", action="store_true", help="Print install and push commands without running them")
    parser.add_argument("--repo", default=None, help="GitHub repository name (default: origin, else point-of-sale)")
    parser.add_argument("--github-owner", default=None, help="GitHub owner (default: origin, else Faizanpatel10)")
    args = parser.parse_args()

    target = REPO_ROOT if args.dir is None else args.dir.resolve()
    port, db_path, passphrase = collect(args)
    install_deps(args.skip_install, args.dry_run)
    write_deployment(target, port, db_path, passphrase, args.overwrite_env)
    print("DEPLOY CONFIG WRITTEN")
    print(
        "Next: finish first-run setup yourself in the browser. This script does not choose the shop name, owner, or PIN.\n"
        "  npm start\n"
        f"  open http://127.0.0.1:{port}"
    )

    if want_push(args):
        owner = args.github_owner
        repo = args.repo
        if owner is None or repo is None:
            default_owner, default_repo = github_defaults()
            owner = owner or default_owner
            repo = repo or default_repo
        push_private(owner, repo, args.dry_run)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
