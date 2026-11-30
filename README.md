# 同人图鉴 · 绿灯动态联动世界书系统 (Fanwork Atlas v2.6.2 / 数据包 v3.1.1)

面向 **SillyTavern / TauriTavern (TT酒馆)** + **酒馆助手 (JS-Slash-Runner)** + **智绘姬 (`st-chatu8`)** 的十万级同人角色 & 服装动态绿灯联动世界书脚本与云端数据包方案。

当前云端主库为 `v3.1.1`，含 **117,393 条角色记录**、**6,772 部作品**、**6,521 套独立服装**。**83 部作品**有专属作品内分类，共 **344 个分组**。

[云端清单](https://raw.githubusercontent.com/oju706/fanwork-atlas/refs/heads/main/manifest.json) · [下载 v3.1.1 数据包](https://raw.githubusercontent.com/oju706/fanwork-atlas/main/fanwork_v2_v311.json.gz)

## 为什么做这个架构？

传统方式把几万条角色词条直接做成几十本静态世界书（World Info）塞进酒馆，会带来三个痛点：
1. 酒馆和生图插件每次扫描全量世界书极慢、手机端直接卡顿甚至爆内存；
2. 用户手动管理几十本世界书、开关条目极其繁琐；
3. 想要严格保持「绿灯关键词触发（仅提到角色名才注入立绘外貌 Prompt）」而不污染全局上下文。

**本项目的核心解法：本地 IndexedDB 冷热分层 + Web Worker 异步扫描 + 单本动态绿灯中继世界书**

- **IndexedDB 冷热分层存储**：导入近 12 万条角色数据包时，只把高频检索字段（角色名、触发词、次级词、作品 tag、32 位外貌特征位掩码）常驻内存；完整 5 行外貌/服装 Prompt 切块存入 IndexedDB 冷块，手机端低内存流畅运行。
- **Web Worker 后台扫描**：监听聊天楼层变化，清洗 `<think>` 思维链后在 Worker 中做关键词 & 作品次级词匹配（自动规避中文词边界失效问题），仅将当前楼层真正出场的角色/服装动态写入唯一中继世界书 **`【同人图鉴_动态绿灯】`**。
- **严格绿灯触发**：中继世界书内每条记录保持 `constant: false`（绿灯）+ 原始主/次关键词，智绘姬只需勾选这一本中继世界书即可零负担联动。
- **作品内多维细分筛选 + 同角色皮肤折叠 (`v2.6+`)**：采用外挂式 `workTaxonomy` 懒编译引擎（LRU 最多缓存 5 部作品，手机端切换中位耗时 <10ms），支持按每部作品的专属逻辑筛选（如乐队、势力、阵营、学院、职阶、国度/神之眼、部队、组合等），并支持一键折叠/展开同角色多形态变体。
- **多维作品广场 & 5 标签手机导航 (`v2.5`–`v2.6.2`)**：顶部 5 标签等宽适配手机屏幕（`状态 | 作品 | 服装 | 设置 | 说明`），支持大类 / 17 统一子类 / 地区 / 精确年份 / 大系列 / 32 位发色瞳色筛选、独立服装区、本地 DIY 覆写与自建 OC，以及 Raw 优先防 CDN 缓存的云端一键同步。

## 快速上手

### 1. 安装脚本（二选一）
- **一键导入（推荐）**：在酒馆助手（JS-Slash-Runner）脚本管理中直接导入 `scripts/同人图鉴_绿灯动态联动_酒馆助手一键导入.json`。
- **源码导入**：新建脚本并粘贴 `scripts/同人图鉴_绿灯动态联动_酒馆助手脚本.js`。

### 2. 配置智绘姬 (`st-chatu8`)
1. 刷新页面，点击悬浮球打开「同人图鉴」面板。
2. 切到「设置」，填入上面的云端清单地址，再点击「☁️ 检查并下载云端最新词库」（或导入本地 `.json.gz` 数据包）。
3. 在智绘姬「发送数据」页刷新世界书，**仅勾选 `【同人图鉴_动态绿灯】`** 即可完成联动。

## 自建与托管你自己的数据包

本项目采用「原子全量替换（`manifest.json` + 版本化 `.json.gz`）」模式，托管在任意 GitHub 仓库的 `main` 分支即可配合 Raw 优先 + jsDelivr 多镜像自动回退：

```text
your-repo/
├── manifest.json             # 索引清单（版本号、gz 文件名、大小、统计数）
└── fanwork_v2_v311.json.gz    # gzip 压缩的完整 JSON 数据包（含 workMeta 与 workTaxonomy）
```

详细字段规范、6 元组 `workMeta` 分类标准、`workTaxonomy` 细分规则格式与发布前门禁校验清单，见 [`docs/PACK_SPEC.md`](docs/PACK_SPEC.md)。

## APP 对接资料

[对接规范](docs/integrations/v3.1/02_fanwork_atlas_v31_%E5%AF%B9%E6%8E%A5%E8%A7%84%E8%8C%83%E4%B8%8E%E6%A0%B7%E4%BE%8B.md) · [最小 JSON 样例](docs/integrations/v3.1/03_v31_mini_sample.json)

## 旧版备份

v2.5 的完整词库与对应清单见 [backup-v2.5](https://github.com/oju706/fanwork-atlas/tree/backup-v2.5)。

## 开源协议

本项目脚本与文档基于 [MIT License](LICENSE) 开源，欢迎 Fork、二次开发或自建同人词库。
