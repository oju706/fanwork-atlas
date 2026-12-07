import datetime
import gzip
import hashlib
from html import escape
from http.client import IncompleteRead
import json
import os
from pathlib import Path
import re
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from zlib import error as ZlibError


MANIFEST_PATH = Path("manifest.json")
POSTS_PATH = Path("shards/posts_stats.json.gz")
HISTORY_PATH = Path("posts_history.md")
HISTORY_HEADER = "# 每日热度刷新透明日志\n\n"
TAGS_URL = "https://danbooru.donmai.us/tags.json"
USER_AGENT = "FanworkAtlas-PostCountSync/1.0 (https://github.com/oju706/fanwork-atlas)"
CHARACTER_TAG = re.compile(r"角色的tag是([^\s，。]+)")
CHARACTER_CATEGORY = 4
PAGE_SIZE = 1000


def read_characters(manifest):
    characters = []
    for shard in sorted(manifest["charShards"], key=lambda entry: entry["start"]):
        path = Path(shard["file"])
        contents = path.read_bytes()
        if len(contents) != shard["bytes"] or hashlib.sha256(contents).hexdigest() != shard["sha256"]:
            raise ValueError(f"Character shard does not match its checksum or size: {path}")

        records = json.loads(gzip.decompress(contents))["records"]
        if shard["start"] != len(characters) or not isinstance(records, list) or len(records) != shard["count"]:
            raise ValueError(f"Character shard does not match its manifest range: {path}")

        for record in records:
            match = CHARACTER_TAG.search(record[3])
            tag = match.group(1) if match else ""
            characters.append((record[0], tag))

    if len(characters) != manifest["count"] or not any(tag for _, tag in characters):
        raise ValueError("Character shards do not match the catalog or contain no tags")
    return characters


def read_previous_posts(manifest):
    entry = manifest.get("postsStats")
    if not isinstance(entry, dict) or entry.get("file") != POSTS_PATH.as_posix():
        return None
    try:
        contents = POSTS_PATH.read_bytes()
        if len(contents) != entry.get("bytes") or hashlib.sha256(contents).hexdigest() != entry.get("sha256"):
            return None
        data = json.loads(gzip.decompress(contents))
    except (OSError, EOFError, ValueError, ZlibError):
        return None
    if not isinstance(data, dict) or data.get("version") != manifest["version"]:
        return None
    posts = data.get("posts")
    if not isinstance(posts, list) or len(posts) != manifest["count"] or any(type(n) is not int or n < 0 for n in posts):
        return None
    return posts


def fetch_page(page):
    query = urlencode({
        "search[category]": CHARACTER_CATEGORY,
        "search[post_count]": ">0",
        "search[order]": "date",
        "only": "id,name,category,post_count",
        "limit": PAGE_SIZE,
        "page": page,
    })
    request = Request(f"{TAGS_URL}?{query}", headers={
        "Accept": "application/json",
        "User-Agent": USER_AGENT,
    })
    for attempt in range(1, 6):
        try:
            with urlopen(request, timeout=25) as response:
                return json.load(response)
        except (URLError, TimeoutError, ConnectionError, IncompleteRead, json.JSONDecodeError) as error:
            retry_delay = 2 * attempt
            if isinstance(error, HTTPError):
                if error.code not in (408, 429) and error.code < 500:
                    raise
                retry_after = error.headers.get("Retry-After", "")
                if retry_after.isdecimal():
                    retry_delay = max(retry_delay, int(retry_after))
            if attempt == 5:
                raise RuntimeError(f"Danbooru page {page} failed after {attempt} attempts") from error
            print(f"Retrying Danbooru page {page} after {retry_delay}s: {error}")
            time.sleep(retry_delay)


def fetch_live_counts(target_tags):
    counts = {}
    page = "1"
    previous_id = None
    pages = 0

    while True:
        rows = fetch_page(page)
        if not isinstance(rows, list) or len(rows) > PAGE_SIZE:
            raise ValueError(f"Unexpected Danbooru response for page {page}")
        if not rows:
            break

        for row in rows:
            tag_id, name, post_count = row["id"], row["name"], row["post_count"]
            if type(tag_id) is not int or tag_id < 1 or (previous_id is not None and tag_id >= previous_id):
                raise ValueError(f"Danbooru tag IDs are not decreasing on page {page}")
            if row["category"] != CHARACTER_CATEGORY or not isinstance(name, str) or type(post_count) is not int or post_count < 0:
                raise ValueError(f"Unexpected Danbooru character tag data for ID {tag_id}")
            if name in target_tags:
                counts[name] = post_count
            previous_id = tag_id

        pages += 1
        if pages % 40 == 0:
            print(f"Fetched {pages} pages, matched {len(counts)}/{len(target_tags)} unique tags")
        if len(counts) == len(target_tags):
            break

        page = f"b{previous_id}"
        time.sleep(1)

    if not counts:
        raise RuntimeError("The Danbooru scan matched no catalog tags")
    return counts, pages


def markdown_cell(value):
    text = escape(" ".join(str(value).splitlines()), quote=False)
    return text.replace("|", "&#124;").replace("`", "&#96;").replace("[", "&#91;").replace("]", "&#93;")


def write_summary(characters, previous, posts, matched, finished_at, elapsed):
    lines = [f"### {finished_at:%Y-%m-%d %H:%M UTC} 每日 Danbooru 热度同步", ""]
    if previous is None:
        lines.extend([f"匹配 **{matched:,}** / {len(posts):,}，耗时 {elapsed:.1f} 秒。", "本轮建立热度对照基准。", ""])
    else:
        previous_matched = sum(value > 0 for value in previous)
        changed = 0
        newly_filled = []
        risers = []
        for (name, tag), old, new in zip(characters, previous, posts):
            changed += old != new
            if old == 0 and new > 0:
                newly_filled.append((new, name, tag))
            elif new > old:
                risers.append((new - old, old, new, name, tag))
        lines.extend([
            f"匹配 {previous_matched:,} → **{matched:,}** / {len(posts):,}，变动 {changed:,} 条，耗时 {elapsed:.1f} 秒。",
            "",
        ])
        if newly_filled:
            lines.extend([
                f"**从 0 补齐热度（共 {len(newly_filled):,} 条，展示前 15）**",
                "",
                "| 角色名 | Danbooru Tag | 最新帖数 |",
                "| :--- | :--- | ---: |",
            ])
            for new, name, tag in sorted(newly_filled, key=lambda row: row[0], reverse=True)[:15]:
                lines.append(f"| {markdown_cell(name)} | {markdown_cell(tag)} | {new:,} |")
            lines.append("")
        if risers:
            lines.extend([
                "**本轮热度增长 Top 15**",
                "",
                "| 角色名 | Danbooru Tag | 旧帖数 → 新帖数 | 增量 |",
                "| :--- | :--- | ---: | ---: |",
            ])
            for delta, old, new, name, tag in sorted(risers, key=lambda row: row[0], reverse=True)[:15]:
                lines.append(f"| {markdown_cell(name)} | {markdown_cell(tag)} | {old:,} → {new:,} | +{delta:,} |")
            lines.append("")

    summary = "\n".join(lines) + "\n"
    if summary_path := os.environ.get("GITHUB_STEP_SUMMARY"):
        try:
            with Path(summary_path).open("a", encoding="utf-8") as summary_file:
                summary_file.write(summary)
        except OSError as error:
            print(f"Could not write the Actions summary: {error}")

    history = HISTORY_PATH.read_text(encoding="utf-8") if HISTORY_PATH.exists() else ""
    recent = history.removeprefix(HISTORY_HEADER).splitlines()[:1500]
    previous_sections = "\n".join(recent).rstrip()
    if previous_sections:
        previous_sections += "\n"
    HISTORY_PATH.write_text(HISTORY_HEADER + summary + previous_sections, encoding="utf-8")


def main():
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    characters = read_characters(manifest)
    previous = read_previous_posts(manifest)
    started_at = time.monotonic()
    counts, pages = fetch_live_counts({tag for _, tag in characters if tag})
    posts = [counts.get(tag, 0) for _, tag in characters]
    finished_at = datetime.datetime.now(datetime.timezone.utc)
    updated_at = finished_at.date().isoformat()
    metadata = {
        "updatedAt": updated_at,
        "updateCadenceDays": 1,
        "source": f"Danbooru Live API ({updated_at})",
        "count": len(posts),
        "matchedCount": sum(count > 0 for count in posts),
    }
    payload = json.dumps({"version": manifest["version"], **metadata, "posts": posts}, separators=(",", ":"))
    compressed = gzip.compress(payload.encode("utf-8"), compresslevel=9, mtime=0)

    manifest["postsStats"] = {
        **manifest.get("postsStats", {}),
        "file": POSTS_PATH.as_posix(),
        "sha256": hashlib.sha256(compressed).hexdigest(),
        "bytes": len(compressed),
        **metadata,
    }
    manifest_text = json.dumps(manifest, ensure_ascii=False, indent=2) + "\n"
    POSTS_PATH.write_bytes(compressed)
    MANIFEST_PATH.write_text(manifest_text, encoding="utf-8")
    write_summary(characters, previous, posts, metadata["matchedCount"], finished_at, time.monotonic() - started_at)
    print(f"Fetched {pages} pages, matched {metadata['matchedCount']}/{len(posts)} records, updatedAt={updated_at}")


if __name__ == "__main__":
    main()
