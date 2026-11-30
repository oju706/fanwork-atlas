# Fanwork Atlas v3.1 云端数据包对接规范（搓画风 APP 专用）

> 本页的规范与最小样例对应 v3.1。正式词库的版本和包名以 [仓库云端清单](https://raw.githubusercontent.com/oju706/fanwork-atlas/refs/heads/main/manifest.json) 为准。

本规范用于将 GitHub 托管的 **同人图鉴 `v3.1`**（117,393 角色 / 6,772 作品 / 6,521 独立服装 / 83 部热门大作细分分类）安全、流畅地接入前端/桌面端「搓画风 / Prompt 组合 APP」。

## 1. 云端地址与抗缓存拉取策略

* **Raw 清单地址（拉 `manifest.json` 必须首选，加时间戳破缓存）**：
  `https://raw.githubusercontent.com/oju706/fanwork-atlas/refs/heads/main/manifest.json`
* **jsDelivr 镜像地址（下载 `.json.gz` 压缩包首选，失败自动回退 Raw）**：
  `https://cdn.jsdelivr.net/gh/oju706/fanwork-atlas@main/`

> 为什么不能直接全走 jsDelivr？因为 `@main/manifest.json` 在 CDN 会缓存 12～24 小时；而 `fanwork_v2_v31.json.gz` 文件名带版本号，走 jsDelivr 既快又不会读到旧包。

### 标准拉取与解压流程（浏览器原生，零第三方依赖）
1. 请求 `https://raw.githubusercontent.com/oju706/fanwork-atlas/refs/heads/main/manifest.json?t=${Date.now()}`（8s 超时，失败回退 jsDelivr）。
2. 读取 `manifest.version` 和 `manifest.packFile`（例如 `fanwork_v2_v31.json.gz`）。若与本地 IndexedDB 已存版本一致，直接跳过下载。
3. 优先请求 `https://cdn.jsdelivr.net/gh/oju706/fanwork-atlas@main/${manifest.packFile}`（30s 超时，失败回退 Raw 同路径）。
4. 使用浏览器原生 `DecompressionStream('gzip')` 解压 `ArrayBuffer` → UTF-8 文本 → `JSON.parse()`。
5. **严禁存入 `localStorage`**（解压后约 60 MB，会触发 5 MB 配额崩溃），必须写入 **IndexedDB**。

## 2. 数据包顶层字段结构（实测字段，切勿臆造）

详见同目录 `03_v31_mini_sample.json` 真实样本：

* `version`: string（如 `"2026.11.30-v3.1"`）
* `count`: number（`117393`）
* `records`: Array<RecordTuple>（全量角色数组）
* `workMeta`: Record<wtag, WorkMetaTuple>（6,772 部作品元数据字典）
* `outfits`: Array<OutfitTuple>（6,521 套独立服装数组）
* `outfitsCount`: number（`6521`）
* `workTaxonomy`: Record<wtag, WorkTaxonomySpec>（83 部热门大作作品内细分规则与变体折叠）

## 3. 核心数组结构与解析正则（必用）

### 3.1 角色记录 `records[i]`（6 元数组）
```js
// [0] cn:      string   中文名，如 "企业"
// [1] keys:    string[] 主触发词数组，如 ["企业", "企业号"]
// [2] secWork: string[] 作品中文别名数组，如 ["碧蓝航线", "碧蓝"]
// [3] content: string   标准 5 行画图设定正文
// [4] flag:    number   保留位（0）
// [5] volIdx:  number   分卷索引
```

### 3.2 从 `content` 拆出独立 Prompt 槽位（必须保留点号！）
```js
const RE_CTAG   = /角色的tag是([^，。\n]+)/;
const RE_WORK   = /作品名是([^，。\n]+)/; // 严禁按英文句点 . 截断，否则 d.gray-man / dr._stone 会损坏
const RE_APPEAR = /角色的外貌tag是([^。\n]+)/;
const RE_BODY   = /角色的身材tag是([^。\n]+)/;
const RE_OUTFIT = /原作的服装tag是([^。\n]+)/;
const RE_GENDER = /角色性别[：:]([^。\n]+)/;

export function parseCharacterRecord(rec) {
  const txt = String(rec[3] || '');
  const pick = (re) => {
    const m = txt.match(re);
    const v = m ? m[1].trim() : '';
    return (v === '无' || v === 'none') ? '' : v;
  };
  return {
    cn: rec[0] || '',
    keys: Array.isArray(rec[1]) ? rec[1] : [],
    secWork: Array.isArray(rec[2]) ? rec[2] : [],
    ctag: pick(RE_CTAG),
    wtag: pick(RE_WORK),
    appearance: pick(RE_APPEAR),
    body: pick(RE_BODY),
    outfit: pick(RE_OUTFIT),
    gender: pick(RE_GENDER) || '未知',
  };
}
```

### 3.3 独立服装记录 `outfits[i]`（8 元数组）
```js
// [0] cn:      string   服装中文名，如 "花咲川女子学园校服（冬装）"
// [1] keys:    string[] 触发词
// [2] sec:     string[] 次级词
// [3] content: string   服装设定正文
// [4] flag:    number   0
// [5] wtag:    string   出处作品 tag，如 "bang_dream!"
// [6] cat:     string   7 大服装分类之一（校服与学园制服 / 二游专属与礼装 等）
// [7] workCn:  string   出处作品中文名

const RE_OTAG = /服装的tag是([^，。\n]+)/;
const RE_ODETAIL = /服装细节tag是([^。\n]+)/;

export function parseOutfitRecord(o) {
  const txt = String(o[3] || '');
  const m1 = txt.match(RE_OTAG);
  const m2 = txt.match(RE_ODETAIL);
  return {
    cn: o[0] || '',
    wtag: o[5] || '',
    cat: o[6] || '',
    workCn: o[7] || '',
    otag: m1 ? m1[1].trim() : '',
    tags: m2 ? m2[1].trim() : '',
  };
}
```

### 3.4 作品元数据 `workMeta[wtag]`（6 元组）
```js
// [0] cat:       "game" | "acg" | "other"
// [1] sub:       17 个统一子类之一（如 "二游 / 手游抽卡", "热血 / 战斗 / 少年"）
// [2] year:      number（精确首播/发售年份 1920-2026，极少数神话/个人势为 0）
// [3] cn:        string（大陆主流简中译名）
// [4] region:    "jp" | "cn" | "west" | "kr" | "other"
// [5] franchise: string（系列聚合 ID，如 "lovelive" / "honkai::崩坏系列" / ""）
```

### 3.5 作品内细分规则 `workTaxonomy[wtag]`（按需懒编译）
```js
// {
//   facets: [{ id: string, name: string, groups: { [groupName]: string[] } }],
//   personas?: [{ name: string, match: string[] }]
// }
export function matchTaxonomyPattern(pat, ctagLower, cnLower) {
  if (!pat) return false;
  if (pat.startsWith('re:')) {
    try {
      const re = new RegExp(pat.slice(3), 'i');
      return re.test(ctagLower) || re.test(cnLower);
    } catch { return false; }
  }
  const p = pat.toLowerCase();
  return ctagLower === p || ctagLower.startsWith(p + '_(') || ctagLower.startsWith(p + '_');
}
```

## 4. 搓画风 APP 拼串与去重建议

词库内所有外貌/身材/服装 tag 均为干净的 SFW Danbooru 下划线 tag（已剔除 `1girl`/`1boy` 等计数词）。拼接进画风测试 Prompt 时，建议按以下开关组合并做逗号级去重：

* `[x]` 角色身份：`ctag, wtag`（或仅 `ctag`）
* `[x]` 外貌特征：`appearance`
* `[ ]` 身材特征：`body`
* `[x]` 服装来源：三选一 →「保留原作服装 (`outfit`)」 / 「替换为独立服装区 (`outfitRec.tags`)」 / 「不带服装（交给画风/场景自由发挥）」
* **去重**：按 `,` 分割、去首尾空格、小写去重后用 `, ` 拼回，再插入 APP 的角色槽位。
