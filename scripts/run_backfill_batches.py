#!/usr/bin/env python3
"""Run work backfill batches and publish one verified commit per group."""
import argparse
from pathlib import Path
import subprocess
import sys
import time

from backfill_work_meta import backfill_batch, write_pending_review, write_summary


BATCH_INTERVAL_SECONDS = 600
PUBLISH_INTERVAL_SECONDS = 3600
MAX_BATCHES = 20
VERIFIER = Path(__file__).with_name("verify_atlas.py").resolve()


def git(repo_dir, *args, capture=False):
    return subprocess.run(["git", *args], cwd=repo_dir, text=True, capture_output=capture, check=True)


def wait_until(timestamp):
    remaining = timestamp - time.monotonic()
    if remaining > 0:
        time.sleep(remaining)


def publish_group(repo_dir, pending, green, yellow, batches, scanned):
    subprocess.run([sys.executable, str(VERIFIER), "."], cwd=repo_dir, check=True)
    write_pending_review(repo_dir, pending)
    write_summary(repo_dir, green, yellow, batches=batches, scanned=scanned)

    files = ["manifest.json", "shards/meta.json.gz"]
    files.extend(name for name in ("backfill_history.md", "pending_meta_review.md") if (repo_dir / name).is_file())
    git(repo_dir, "add", "--", *files)
    staged = git(repo_dir, "diff", "--cached", "--name-only", "-z", capture=True).stdout
    if not staged:
        print("No changes to commit.", flush=True)
        return
    if set(staged.rstrip("\0").split("\0")) - set(files):
        raise RuntimeError("Only the verified metadata and report files may be committed")
    git(repo_dir, "commit", "-m", "chore(meta): publish verified work metadata backfill")
    git(repo_dir, "push", "origin", "HEAD:refs/heads/main")


def run_batches(repo_dir, batch_limit, min_chars, only_year, batches, *, continuous=False, max_chars=None):
    if git(repo_dir, "symbolic-ref", "--short", "HEAD", capture=True).stdout.strip() != "main":
        raise RuntimeError("Run the backfill on the main branch")
    if git(repo_dir, "diff", "--cached", "--name-only", capture=True).stdout:
        raise RuntimeError("Start the backfill with an empty Git staging area")
    git(repo_dir, "config", "user.name", "github-actions[bot]")
    git(repo_dir, "config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com")
    attempted = set()
    pending_review = []
    batch_interval = 0 if continuous else BATCH_INTERVAL_SECONDS
    next_start = time.monotonic()
    total_green = 0
    completed = 0
    locked = 0

    while completed < batches:
        publish_at = max(time.monotonic(), next_start) + PUBLISH_INTERVAL_SECONDS
        group_green = []
        group_yellow = []
        group_scanned = 0
        group_batches = 0
        exhausted = False
        for batch in range(completed, batches):
            wait_until(min(next_start, publish_at))
            if group_batches and time.monotonic() >= publish_at:
                break
            next_start = time.monotonic() + batch_interval
            scanned, green, yellow, locked = backfill_batch(
                repo_dir, batch_limit, min_chars, only_year, attempted, max_chars=max_chars
            )
            print(f"Batch {batch + 1}/{batches}: scanned={scanned}, green={len(green)}, yellow={len(yellow)}", flush=True)
            exhausted = scanned < batch_limit
            if scanned:
                group_batches += 1
                group_scanned += scanned
                group_green.extend(green)
                group_yellow.extend(yellow)
            if exhausted:
                break

        finished = exhausted or completed + group_batches == batches
        if batches > 1 and group_batches and (not continuous or not finished):
            wait_until(publish_at)
        pending_review.extend(group_yellow)
        if group_batches or completed == 0:
            publish_group(repo_dir, pending_review, group_green, group_yellow, group_batches, group_scanned)
            print(f"Group verified: batches={group_batches}, scanned={group_scanned}, green={len(group_green)}, yellow={len(group_yellow)}", flush=True)
        completed += group_batches
        total_green += len(group_green)
        if exhausted:
            print("All eligible works have been scanned in this run.", flush=True)
            break

    print(f"DONE: green_applied={total_green}, yellow_logged={len(pending_review)}, locked_skipped={locked}, batches_completed={completed}", flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo-dir", type=Path, default=Path("."))
    parser.add_argument("--limit", type=int, default=80)
    parser.add_argument("--min-chars", type=int, default=2)
    parser.add_argument("--max-chars", type=int, default=0, help="Upper character-count limit. Zero has no upper limit.")
    parser.add_argument("--only-year", type=str.lower, choices=("false", "true"), default="false")
    parser.add_argument("--batches", type=int, default=1)
    parser.add_argument("--continuous", type=str.lower, choices=("false", "true"), default="false")
    args = parser.parse_args()
    if args.limit <= 0:
        parser.error("--limit must be positive")
    if args.min_chars < 0:
        parser.error("--min-chars must be non-negative")
    if args.max_chars and args.max_chars < args.min_chars:
        parser.error("--max-chars must be zero or at least --min-chars")
    if not 1 <= args.batches <= MAX_BATCHES:
        parser.error(f"--batches must be between 1 and {MAX_BATCHES}")
    run_batches(
        args.repo_dir.resolve(), args.limit, args.min_chars, args.only_year == "true", args.batches,
        continuous=args.continuous == "true", max_chars=args.max_chars or None,
    )


if __name__ == "__main__":
    main()
