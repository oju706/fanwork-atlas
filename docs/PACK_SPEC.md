# 数据包与元数据规范 (`v2.5` Schema)

## 1. `manifest.json` 结构

```json
{
  "version": "2026.11.30-v3.1.1",
  "packFile": "fanwork_v2_v311.json.gz",
  "packSizeBytes": 10362121,
  "updatedAt": "2026-11-30T02:51:50Z",
  "count": 117393,
  "works": 6772,
  "outfitsCount": 6521,
  "taxonomyWorks": 83,
  "patches": []
}
```

- 采用原子全量替换：`patches` 固定为 `[]`，每次发版更新 `version` 与 `packFile` 文件名以避免 CDN 缓存撕裂。
- 脚本内置多镜像回退（`fetchAndDecodeJsonCandidates`），会将 `manifest.json` 与对应的 `packFile` 配对校验，自动跳过返回 HTML 错误页或旧清单的镜像。

## 2. 角色记录 `records` 格式

每条角色记录为 6 元数组 `[name, keys, secKeys, content, flags, volIdx]`：
- `name`: 简体中文显示名
- `keys`: 主触发关键词数组（绿灯）
- `secKeys`: 次级作品关键词数组（防止常见人名误触）
- `content`: 标准 5 行 NovelAI V5 Prompt：
  ```text
  角色名，角色的tag是<ctag>，作品名是<wtag>。
  角色的外貌tag是<appearance_tags>。
  角色的身材tag是<body_tags>。
  原作的服装tag是<outfit_tags>。
  角色性别：<女|男|未知>。
  ```
- `flags`: 位掩码（`bit 0`: `case_sensitive`, `bit 1`: `match_whole_words`）
- `volIdx`: 所属分卷索引

> 唯一标识（Canonical ID）规则：`ctag.toLowerCase() + "::" + normName(name)`，全库必须满足 `len(records) === len(uniqueCanonicalIds)`（零碰撞）。

## 3. 作品元数据 `workMeta` 六元组标准

键为完整 `wtag`（保留英文点号 `.` 与逗号 `,`，如 `d.gray-man`、`ssss.gridman`、`wake_up,_girls!`），值为 6 元数组：

`[cat, sub, year, cn, region, franchise]`

| 索引 | 字段 | 规范 |
|---|---|---|
| `0` | `cat` | `"game"` / `"acg"` / `"other"` |
| `1` | `sub` | 17 个统一子类白名单（见下） |
| `2` | `year` | 首发年份整数（`1920–2026`），确实无年份填 `0` |
| `3` | `cn` | 中国大陆官方或二次元社区常用简体中文译名 |
| `4` | `region` | `"jp"` / `"cn"` / `"west"` / `"kr"` / `"other"` |
| `5` | `franchise` | 空串 `""`、已有系列 ID，或 `"id::系列中文名"` |

### 统一子类白名单（17 类）
- **`game`**：`二游 / 手游抽卡`、`主机 / PC 单机`、`视觉小说 / Galgame`、`东方 Project`
- **`acg`**：`热血 / 战斗 / 少年`、`奇幻 / 异世界 / 轻改`、`日常 / 校园 / 恋爱`、`机甲 / 科幻 / 赛博`、`悬疑 / 推理 / 黑暗`、`魔法少女 / 偶像音乐`、`运动 / 竞技`、`经典 / 综合漫改`
- **`other`**：`欧美动画与影视`、`特摄与怪兽`、`虚拟主播 / VTuber`、`虚拟歌手 / 声库`、`原创 / 画师企划 / 其他`

## 4. 服装记录 `outfits` 格式

8 元数组 `[name, keys, secKeys, content, flags, wtag, cat, workCn]`，唯一标识基于 `otag::normName`。

## 5. 发布前质检门禁（Release Gate）

1. `node -c` 语法通过，且独立 `.js` 与一键导入 `.json` 的 `content` 字段逐字节一致。
2. `records` 零 Canonical ID 碰撞，`outfits` 零重复 `otag`，外貌/身材/服装行零违禁词（`1girl`/`1boy`/`no_humans`/`loli`/`shota`/`child`/`toddler`/`teen`/`aged_down`/`underage`），零 `指定作品` 占位符。
3. 全部 `workMeta` 满足 6 元组类型与 17 个子类白名单校验，点号/逗号 `wtag` 无截断。
4. 通过无头浏览器端到端回归测试与故障注入校验（空包拦截、配额溢出回滚、跨对话切楼防串台、DIY 与底包隔离）。


## 作品内细分分类与皮肤折叠 (`workTaxonomy`，`v2.6+` / `v3.1+`)

云端数据包顶层可选字段 `workTaxonomy` 用于在不修改脚本代码的情况下，为热门大作按需下发作品内细分筛选与同角色变体折叠规则（引擎按需懒编译并维护最多 5 部作品的 LRU 缓存，零全局内存负担）：

```json
{
  "workTaxonomy": {
    "honkai:_star_rail": {
      "facets": [
        {
          "id": "faction",
          "name": "阵营 / 星球",
          "groups": {
            "星穹列车": ["stelle", "caelus", "march_7th", "dan_heng"],
            "星核猎手": ["kafka", "silver_wolf", "blade", "firefly"]
          }
        }
      ],
      "personas": [
        { "name": "丹恒", "match": ["dan_heng", "imbibitor_lunae"] }
      ]
    }
  }
}
```

- 匹配模式支持普通 `ctag` 前缀（自动匹配同名及其 `_(皮肤)` 变体）或以 `re:` 开头的 JS 正则表达式（同时匹配 `ctag` 与中文名）。
- `v3.1` 云端包已内置 **83 部热门大作、343 个专属细分分组与 48 组变体折叠规则**。
