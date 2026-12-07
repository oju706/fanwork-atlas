#!/usr/bin/env python3
"""Zero-tolerance CI gate for oju706/fanwork-atlas (sharded-v1).
Mirrors client validateShardedManifest() + core red-team integrity checks."""
import gzip
import hashlib
import json
import os
import re
import sys

CHUNK_SIZE = 500
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
BNHA_WTAGS = {"boku_no_hero_academia", "my_hero_academia", "vigilante:_boku_no_hero_academia_illegals"}


def fail(msg: str):
    print(f"[FAIL] {msg}", file=sys.stderr)
    sys.exit(1)


def main():
    repo_dir = sys.argv[1] if len(sys.argv) > 1 else "."
    mf_path = os.path.join(repo_dir, "manifest.json")
    if not os.path.exists(mf_path):
        fail(f"manifest.json not found at {mf_path}")

    with open(mf_path, "r", encoding="utf-8") as f:
        mf = json.load(f)

    if mf.get("format") != "sharded-v1":
        fail(f"format != sharded-v1: {mf.get('format')}")

    ver = str(mf.get("version") or "").strip()
    if not ver:
        fail("manifest.version is empty")

    # 1. Verify meta shard
    meta_info = mf.get("meta") or {}
    meta_file = os.path.join(repo_dir, meta_info.get("file", ""))
    if not os.path.exists(meta_file):
        fail(f"meta shard missing: {meta_file}")
    meta_raw = open(meta_file, "rb").read()
    meta_sha = hashlib.sha256(meta_raw).hexdigest()
    if meta_sha != str(meta_info.get("sha256", "")).lower():
        fail(f"meta sha256 mismatch: expected {meta_info.get('sha256')}, got {meta_sha}")
    if len(meta_raw) != int(meta_info.get("bytes", -1)):
        fail(f"meta bytes mismatch: expected {meta_info.get('bytes')}, got {len(meta_raw)}")
    meta = json.loads(gzip.decompress(meta_raw))
    if str(meta.get("version", "")) != ver:
        fail(f"meta.version ({meta.get('version')}) != manifest.version ({ver})")

    wm = meta.get("workMeta") or {}
    if int(meta_info.get("workCount", -1)) != len(wm):
        fail(f"manifest.meta.workCount ({meta_info.get('workCount')}) != len(workMeta) ({len(wm)})")

    # Check dupWorkMetaCn, 23 (cat, sub), bare franchise
    cns = [v[3] for v in wm.values()]
    if len(cns) != len(set(cns)):
        fail(f"dupWorkMetaCn detected: {len(cns) - len(set(cns))}")
    catsubs = set((v[0], v[1]) for v in wm.values())
    if len(catsubs) != 23:
        fail(f"uniqueCatSubCount != 23 (got {len(catsubs)})")
    bare_fr = [k for k, v in wm.items() if v[5] and "::" not in v[5]]
    if bare_fr:
        fail(f"bare franchise without '::' found: {bare_fr[:5]}")

    # 2. Verify charShards (mirrors client validateShardedManifest strictly!)
    char_shards = mf.get("charShards") or []
    if not char_shards:
        fail("charShards is empty")
    seen_ids = set()
    exp_start = 0
    seen_ctags = set()
    seen_cn_w = set()
    for i, s in enumerate(char_shards):
        sid = s.get("id")
        sfile = s.get("file")
        ssha = str(s.get("sha256") or "").strip().lower()
        if not sid or not sfile or not SHA256_RE.match(ssha):
            fail(f"charShard #{i} missing valid id/file/sha256: {s}")
        if sid in seen_ids:
            fail(f"duplicate charShard id: {sid}")
        seen_ids.add(sid)
        st = s.get("start")
        cnt = s.get("count")
        if not isinstance(st, int) or st != exp_start or st % CHUNK_SIZE != 0 or not isinstance(cnt, int) or cnt <= 0:
            fail(f"charShard {sid} invalid start/count: start={st}, count={cnt}, expectedStart={exp_start}")
        fp = os.path.join(repo_dir, sfile)
        if not os.path.exists(fp):
            fail(f"charShard file missing: {fp}")
        raw = open(fp, "rb").read()
        if len(raw) >= 18 * 1024 * 1024:
            fail(f"charShard {sid} exceeds 18MB: {len(raw)}")
        if len(raw) != int(s.get("bytes", -1)):
            fail(f"charShard {sid} bytes mismatch")
        if hashlib.sha256(raw).hexdigest() != ssha:
            fail(f"charShard {sid} sha256 mismatch")
        recs = json.loads(gzip.decompress(raw)).get("records") or []
        if len(recs) != cnt:
            fail(f"charShard {sid} actual records ({len(recs)}) != count ({cnt})")
        for r in recs:
            ct, wt = r[6], r[7]
            if wt in BNHA_WTAGS:
                fail(f"BNHA entry detected: {ct} ({wt})")
            if wt not in wm:
                fail(f"missingWtagInWorkMeta: {wt} (char {ct})")
            if ct in seen_ctags:
                fail(f"dupCtag: {ct}")
            seen_ctags.add(ct)
            key_cw = (r[0], wt)
            if key_cw in seen_cn_w:
                fail(f"dupCnWorkCn: {key_cw}")
            seen_cn_w.add(key_cw)
        exp_start += cnt

    if exp_start != int(mf.get("count", -1)):
        fail(f"charShards sum ({exp_start}) != manifest.count ({mf.get('count')})")

    # 3. Verify outfitShards
    outfit_shards = mf.get("outfitShards") or []
    seen_oids = set()
    exp_ostart = 0
    for i, s in enumerate(outfit_shards):
        sid = s.get("id")
        sfile = s.get("file")
        ssha = str(s.get("sha256") or "").strip().lower()
        if not sid or not sfile or not SHA256_RE.match(ssha):
            fail(f"outfitShard #{i} missing valid id/file/sha256: {s}")
        if sid in seen_oids:
            fail(f"duplicate outfitShard id: {sid}")
        seen_oids.add(sid)
        st = s.get("start")
        cnt = s.get("count")
        if not isinstance(st, int) or st != exp_ostart or st % CHUNK_SIZE != 0 or not isinstance(cnt, int) or cnt <= 0:
            fail(f"outfitShard {sid} invalid start/count")
        fp = os.path.join(repo_dir, sfile)
        raw = open(fp, "rb").read()
        if len(raw) != int(s.get("bytes", -1)) or hashlib.sha256(raw).hexdigest() != ssha:
            fail(f"outfitShard {sid} bytes/sha256 mismatch")
        exp_ostart += cnt

    if exp_ostart != int(mf.get("outfitsCount", -1)):
        fail(f"outfitShards sum ({exp_ostart}) != manifest.outfitsCount ({mf.get('outfitsCount')})")

    # 4. Verify postsStats
    ps_info = mf.get("postsStats") or {}
    if ps_info:
        ps_file = os.path.join(repo_dir, ps_info.get("file", ""))
        ps_raw = open(ps_file, "rb").read()
        if len(ps_raw) != int(ps_info.get("bytes", -1)) or hashlib.sha256(ps_raw).hexdigest() != str(ps_info.get("sha256", "")).lower():
            fail("postsStats bytes/sha256 mismatch")
        ps = json.loads(gzip.decompress(ps_raw))
        if len(ps.get("posts") or []) != exp_start:
            fail(f"posts_stats length ({len(ps.get('posts') or [])}) != char count ({exp_start})")

    print(f"[PASS] {ver} | chars={exp_start:,} | works={len(wm):,} | outfits={exp_ostart:,} | 0 errors")


if __name__ == "__main__":
    main()
