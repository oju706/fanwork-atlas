import datetime
import gzip
import hashlib
from http.client import IncompleteRead
import json
from pathlib import Path
import re
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen


MANIFEST_PATH = Path("manifest.json")
POSTS_PATH = Path("shards/posts_stats.json.gz")
TAGS_URL = "https://danbooru.donmai.us/tags.json"
USER_AGENT = "FanworkAtlas-PostCountSync/1.0 (https://github.com/oju706/fanwork-atlas)"
CHARACTER_TAG = re.compile(r"角色的tag是([^\s，。]+)")
CHARACTER_CATEGORY = 4
PAGE_SIZE = 1000


def read_character_tags(manifest):
    tags = []
    for shard in sorted(manifest["charShards"], key=lambda entry: entry["start"]):
        path = Path(shard["file"])
        contents = path.read_bytes()
        if len(contents) != shard["bytes"] or hashlib.sha256(contents).hexdigest() != shard["sha256"]:
            raise ValueError(f"Character shard does not match its checksum or size: {path}")

        records = json.loads(gzip.decompress(contents))["records"]
        if shard["start"] != len(tags) or not isinstance(records, list) or len(records) != shard["count"]:
            raise ValueError(f"Character shard does not match its manifest range: {path}")

        for record in records:
            match = CHARACTER_TAG.search(record[3])
            tags.append(match.group(1) if match else "")

    if len(tags) != manifest["count"] or not any(tags):
        raise ValueError("Character shards do not match the catalog or contain no tags")
    return tags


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


def main():
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    tags = read_character_tags(manifest)
    counts, pages = fetch_live_counts(set(tags) - {""})
    posts = [counts.get(tag, 0) for tag in tags]
    updated_at = datetime.datetime.now(datetime.timezone.utc).date().isoformat()
    metadata = {
        "updatedAt": updated_at,
        "updateCadenceDays": 14,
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
    print(f"Fetched {pages} pages, matched {metadata['matchedCount']}/{len(posts)} records, updatedAt={updated_at}")


if __name__ == "__main__":
    main()
