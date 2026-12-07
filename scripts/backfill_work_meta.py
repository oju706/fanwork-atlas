#!/usr/bin/env python3
"""v2 Wiki-Anchored Dual-Source Work Metadata Backfill (Pure Python 3 stdlib).
- Green Lane (auto-applied to shards/meta.json.gz + manifest.json):
  1) Exact VNDB ID linked in Danbooru Wiki page
  2) Exact Japanese title from Danbooru Wiki matched in Bangumi or VNDB
  3) Dual-source consensus: VNDB and Bangumi agree on the exact release year
- Yellow Lane (never mutates meta.json.gz; logged to pending_meta_review.md):
  Single-source English-only match or conflicting years between sources.
- Respects manual_lock.json (locked_wtags are never modified)."""
import argparse
from email.utils import parsedate_to_datetime
import gzip
import hashlib
from html import escape
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from datetime import datetime, timezone

UA = "oju706-fanwork-atlas-bot/2.0 (https://github.com/oju706/fanwork-atlas)"
CJK_RE = re.compile(r"[\u4e00-\u9fff]")
KANA_RE = re.compile(r"[\u3040-\u30ff]")
JP_RE = re.compile(r"[\u3040-\u30ff\u4e00-\u9fff]")
NORM_RE = re.compile(r"[^a-z0-9\u3040-\u30ff\u4e00-\u9fff]+")
VNDB_ID_RE = re.compile(r"vndb\.org/(v\d+)", re.I)
VNDB_REQUEST_INTERVAL = 1.6  # At most 200 requests per 5 minutes.
vndb_next_request = 0.0

SKIP_WTAGS = {
    "original", "indie_virtual_youtuber", "indie_utaite", "greek_mythology",
    "egyptian_mythology", "cthulhu_mythos", "japanese_mythology",
    "chinese_mythology", "world_historical_legends", "creepypasta",
}


def norm_title(s: str) -> str:
    return NORM_RE.sub("", (s or "").lower())


def wtag_to_query(wtag: str) -> str:
    q = re.sub(r"_\([^)]*\)$", "", wtag)
    return q.replace("_", " ").strip()


class SourceThrottled(RuntimeError):
    pass


def retry_after_seconds(value):
    if value is not None:
        if value.isdecimal():
            return max(1, int(value))
        try:
            retry_at = parsedate_to_datetime(value)
            return max(1, (retry_at - datetime.now(timezone.utc)).total_seconds())
        except (ValueError, TypeError, OverflowError):
            pass
    return 60


def http_json(url: str, payload=None, timeout=15):
    global vndb_next_request

    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {"User-Agent": UA, "Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers)
    host = urllib.parse.urlsplit(url).hostname
    for attempt in range(3):
        if host == "api.vndb.org":
            remaining = vndb_next_request - time.monotonic()
            if remaining > 0:
                time.sleep(remaining)
            vndb_next_request = time.monotonic() + VNDB_REQUEST_INTERVAL
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as error:
            if error.code != 429:
                raise
            delay = retry_after_seconds(error.headers.get("Retry-After") if error.headers else None)
            error.close()
            if attempt == 2:
                raise SourceThrottled(f"{host} repeatedly returned HTTP 429 after waiting to retry") from error
            print(f"{host} rate limited the request. Retrying after {delay:.0f}s.", flush=True)
            time.sleep(delay)


def fetch_danbooru_wiki_anchor(wtag: str):
    """Fetch Danbooru wiki page for wtag to get official JP titles & direct VNDB ID."""
    url = "https://danbooru.donmai.us/wiki_pages/" + urllib.parse.quote(wtag, safe="") + ".json"
    try:
        d = http_json(url, timeout=12)
    except SourceThrottled:
        raise
    except Exception:
        return {"vndb_id": "", "jp_names": []}
    if not isinstance(d, dict):
        return {"vndb_id": "", "jp_names": []}
    body = str(d.get("body") or "")
    m = VNDB_ID_RE.search(body)
    vndb_id = m.group(1).lower() if m else ""
    jp_names = []
    for nm in d.get("other_names") or []:
        s = str(nm or "").strip()
        if s and JP_RE.search(s):
            jp_names.append(s)
    return {"vndb_id": vndb_id, "jp_names": jp_names[:5]}


def parse_vndb_item(item):
    rel = str(item.get("released") or "")
    m = re.match(r"^(19\d{2}|20\d{2})", rel)
    if not m:
        return None
    year = int(m.group(1))
    zh_cn = ""
    for t in item.get("titles") or []:
        if t.get("lang") == "zh-Hans" and CJK_RE.search(t.get("title") or "") and not KANA_RE.search(t.get("title") or ""):
            zh_cn = t["title"].strip()
            break
    return {
        "year": year,
        "cn": zh_cn,
        "cat": "game",
        "sub": "视觉小说 / Galgame",
        "region": "jp",
        "source": f"https://vndb.org/{item['id']}",
    }


def query_vndb_by_id(vid: str):
    try:
        res = http_json(
            "https://api.vndb.org/kana/vn",
            {"filters": ["id", "=", vid], "fields": "id,title,alttitle,released,titles.lang,titles.title", "results": 1},
        )
        items = res.get("results") or []
        return parse_vndb_item(items[0]) if items else None
    except SourceThrottled:
        raise
    except Exception:
        return None


def query_vndb_search(q: str, exact_targets: set):
    try:
        res = http_json(
            "https://api.vndb.org/kana/vn",
            {"filters": ["search", "=", q], "fields": "id,title,alttitle,released,titles.lang,titles.title", "results": 5},
        )
    except SourceThrottled:
        raise
    except Exception:
        return None
    for item in res.get("results") or []:
        cands = [item.get("title") or "", item.get("alttitle") or ""]
        for t in item.get("titles") or []:
            cands.append(t.get("title") or "")
        if any(norm_title(c) in exact_targets for c in cands if c):
            parsed = parse_vndb_item(item)
            if parsed:
                return parsed
    return None


def query_bangumi_search(q: str, exact_targets: set):
    try:
        res = http_json("https://api.bgm.tv/v0/search/subjects?limit=5", {"keyword": q, "sort": "match"})
    except SourceThrottled:
        raise
    except Exception:
        return None
    for item in res.get("data") or []:
        name = item.get("name") or ""
        name_cn = (item.get("name_cn") or "").strip()
        if norm_title(name) in exact_targets or (name_cn and norm_title(name_cn) in exact_targets):
            dt = str(item.get("date") or "")
            m = re.match(r"^(19\d{2}|20\d{2})", dt)
            if not m:
                continue
            year = int(m.group(1))
            cn = name_cn if (CJK_RE.search(name_cn) and not KANA_RE.search(name_cn)) else ""
            stype = item.get("type")
            cat_sub = None
            if stype == 4:
                cat_sub = ("game", "主机 / PC 单机")
            elif stype == 2:
                cat_sub = ("acg", "经典 / 综合漫改")
            elif stype == 1:
                cat_sub = ("acg", "漫画 / 轻小说 / 网漫")
            return {
                "year": year,
                "cn": cn,
                "cat": cat_sub[0] if cat_sub else "",
                "sub": cat_sub[1] if cat_sub else "",
                "region": "jp",
                "source": f"https://bgm.tv/subject/{item['id']}",
            }
    return None


def resolve_work(wtag: str):
    q_en = wtag_to_query(wtag)
    if len(q_en) < 3:
        return None, None
    anchor = fetch_danbooru_wiki_anchor(wtag)
    time.sleep(0.2)

    # Tier 1 GREEN: Exact VNDB ID directly linked in Danbooru Wiki
    if anchor["vndb_id"]:
        v_hit = query_vndb_by_id(anchor["vndb_id"])
        time.sleep(0.25)
        if v_hit:
            return "green_wiki_vndb_id", v_hit

    jp_targets = {norm_title(x) for x in anchor["jp_names"] if norm_title(x)}
    en_targets = {norm_title(q_en)}

    # Tier 2 GREEN: Exact Japanese title from Danbooru Wiki matched in Bangumi or VNDB
    if anchor["jp_names"]:
        q_jp = anchor["jp_names"][0]
        b_jp = query_bangumi_search(q_jp, jp_targets)
        time.sleep(0.25)
        if b_jp:
            return "green_wiki_jp_bangumi", b_jp
        v_jp = query_vndb_search(q_jp, jp_targets)
        time.sleep(0.25)
        if v_jp:
            return "green_wiki_jp_vndb", v_jp

    # Tier 3: English search across both VNDB & Bangumi -> dual consensus = GREEN, single/conflict = YELLOW
    v_en = query_vndb_search(q_en, en_targets)
    time.sleep(0.25)
    b_en = query_bangumi_search(q_en, en_targets)
    time.sleep(0.25)

    if v_en and b_en:
        if v_en["year"] == b_en["year"]:
            merged = dict(b_en if b_en["cn"] else v_en)
            merged["source"] = f"{v_en['source']} + {b_en['source']}"
            return "green_dual_consensus", merged
        return "yellow_conflict", {
            "year": f"VNDB:{v_en['year']} vs BGM:{b_en['year']}",
            "cn": b_en["cn"] or v_en["cn"],
            "source": f"{v_en['source']} / {b_en['source']}",
        }
    if v_en:
        return "yellow_single_vndb", v_en
    if b_en:
        return "yellow_single_bangumi", b_en
    return None, None


def markdown_cell(value):
    text = escape(" ".join(str(value).splitlines()), quote=False)
    return text.replace("|", "&#124;").replace("`", "&#96;").replace("[", "&#91;").replace("]", "&#93;")


def write_summary(repo_dir, green_changes, yellow_items, *, batches=None, scanned=None):
    finished_at = datetime.now(timezone.utc)
    lines = [
        f"### {finished_at:%Y-%m-%d %H:%M UTC} 作品元数据回填（绿灯 {len(green_changes)} 部，黄灯 {len(yellow_items)} 部）",
        "",
    ]
    if batches is not None:
        lines.extend([f"本次汇总 {batches} 批，共扫描 {scanned:,} 部作品。", ""])
    if green_changes:
        lines.extend([
            "| 角色数 | wtag | 原展示名 → 新展示名 | 年份 | 命中方式 | 来源 |",
            "| ---: | :--- | :--- | ---: | :--- | :--- |",
        ])
        for count, tag, old_name, new_name, year, tier, source in green_changes:
            name = markdown_cell(old_name)
            if old_name != new_name:
                name += f" → **{markdown_cell(new_name)}**"
            lines.append(f"| {count} | {markdown_cell(tag)} | {name} | {year} | {tier} | {markdown_cell(source)} |")
        lines.append("")
    if yellow_items:
        lines.extend(["黄灯候选记录在 `pending_meta_review.md`。", ""])
    summary = "\n".join(lines) + "\n"

    if summary_path := os.environ.get("GITHUB_STEP_SUMMARY"):
        try:
            with open(summary_path, "a", encoding="utf-8") as summary_file:
                summary_file.write(summary)
        except OSError as error:
            print(f"Could not write the Actions summary: {error}")

    if green_changes:
        history_path = os.path.join(repo_dir, "backfill_history.md")
        header = "# 自动回填透明日志\n\n"
        previous = ""
        if os.path.exists(history_path):
            with open(history_path, encoding="utf-8") as history_file:
                previous = history_file.read().removeprefix(header)
        with open(history_path, "w", encoding="utf-8") as history_file:
            history_file.write(header + summary + previous)


def backfill_batch(repo_dir, limit, min_chars, only_year, attempted, *, max_chars=None):
    # Load manual_lock.json
    lock_path = os.path.join(repo_dir, "manual_lock.json")
    locked = set()
    if os.path.exists(lock_path):
        with open(lock_path, "r", encoding="utf-8") as lock_file:
            lock_data = json.load(lock_file)
        locked_wtags = lock_data.get("locked_wtags") if isinstance(lock_data, dict) else None
        if not isinstance(locked_wtags, list) or any(
            not isinstance(wtag, str) or not wtag.strip() for wtag in locked_wtags
        ):
            raise ValueError("manual_lock.json must provide a locked_wtags list of work tags")
        locked = set(locked_wtags)

    mf_path = os.path.join(repo_dir, "manifest.json")
    with open(mf_path, encoding="utf-8") as manifest_file:
        mf = json.load(manifest_file)
    meta_path = os.path.join(repo_dir, mf["meta"]["file"])
    with gzip.open(meta_path, "rt", encoding="utf-8") as meta_file:
        meta = json.load(meta_file)
    wm = meta["workMeta"]

    wcnt = Counter()
    for cs in mf["charShards"]:
        with gzip.open(os.path.join(repo_dir, cs["file"]), "rt", encoding="utf-8") as char_file:
            recs = json.load(char_file)["records"]
        for r in recs:
            wcnt[r[7]] += 1

    targets = [
        k for k, v in wm.items()
        if not v[2] and wcnt[k] >= min_chars and (max_chars is None or wcnt[k] <= max_chars)
        and k not in SKIP_WTAGS and k not in locked and k not in attempted
    ]
    targets.sort(key=lambda x: -wcnt[x])
    targets = targets[:limit]
    attempted.update(targets)

    existing_cns = {v[3]: k for k, v in wm.items()}
    green_changes = []
    yellow_items = []

    for wt in targets:
        tier, hit = resolve_work(wt)
        if not tier or not hit:
            continue
        if tier.startswith("green_"):
            row = wm[wt]
            old_cn = row[3]
            new_cn = old_cn
            if not only_year and hit.get("cn") and not CJK_RE.search(old_cn):
                cand_cn = hit["cn"]
                if cand_cn not in existing_cns or existing_cns[cand_cn] == wt:
                    if old_cn in existing_cns and existing_cns[old_cn] == wt:
                        del existing_cns[old_cn]
                    new_cn = cand_cn
                    existing_cns[new_cn] = wt
            row[2] = int(hit["year"])
            row[3] = new_cn
            if not only_year and row[0] == "other" and row[1] == "原创 / 画师企划 / 其他" and hit.get("cat"):
                row[0], row[1] = hit["cat"], hit["sub"]
            if row[4] == "other" and hit.get("region"):
                row[4] = hit["region"]
            green_changes.append((wcnt[wt], wt, old_cn, new_cn, hit["year"], tier, hit["source"]))
        else:
            yellow_items.append((wcnt[wt], wt, wm[wt][3], hit.get("cn", ""), hit.get("year", ""), tier, hit.get("source", "")))

    if green_changes:
        meta_gz = gzip.compress(json.dumps(meta, ensure_ascii=False, separators=(",", ":")).encode("utf-8"), compresslevel=9, mtime=0)
        with open(meta_path, "wb") as f:
            f.write(meta_gz)
        mf["meta"]["sha256"] = hashlib.sha256(meta_gz).hexdigest()
        mf["meta"]["bytes"] = len(meta_gz)
        with open(mf_path, "w", encoding="utf-8") as f:
            json.dump(mf, f, ensure_ascii=False, indent=2)

    return len(targets), green_changes, yellow_items, len(locked)


def write_pending_review(repo_dir, yellow_items):
    if not yellow_items:
        return
    lines = [
        "# 待人工确认作品清单（黄灯单源/冲突候选）",
        "",
        "黄灯条目供人工核对，也可以把对应作品加入 `manual_lock.json`。",
        "",
        "| 角色数 | wtag | 当前展示名 | 候选译名 | 候选年份 | 原因 | 来源 |",
        "| ---: | :--- | :--- | :--- | :--- | :--- | :--- |",
    ]
    for row in yellow_items:
        lines.append("| " + " | ".join(markdown_cell(value) for value in row) + " |")
    with open(os.path.join(repo_dir, "pending_meta_review.md"), "w", encoding="utf-8") as review_file:
        review_file.write("\n".join(lines) + "\n")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo-dir", default=".")
    ap.add_argument("--limit", type=int, default=80)
    ap.add_argument("--min-chars", type=int, default=2)
    ap.add_argument("--only-year", type=str.lower, choices=("false", "true"), default="false")
    args = ap.parse_args()
    if args.limit <= 0:
        ap.error("--limit must be positive")
    if args.min_chars < 0:
        ap.error("--min-chars must be non-negative")
    _, green_changes, yellow_items, locked_count = backfill_batch(
        args.repo_dir, args.limit, args.min_chars, args.only_year == "true", set()
    )
    write_pending_review(args.repo_dir, yellow_items)
    write_summary(args.repo_dir, green_changes, yellow_items)
    print(f"DONE: green_applied={len(green_changes)}, yellow_logged={len(yellow_items)}, locked_skipped={locked_count}")


if __name__ == "__main__":
    main()
