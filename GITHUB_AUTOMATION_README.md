# 同人图鉴 GitHub 自动化工作流套件（v2.2 · 全透明日志版）

解压到 `oju706/fanwork-atlas` 仓库根目录并推送到 `main` 分支即可启用。

## 工作流权限
作品回填工作流使用 GitHub Actions 的 `GITHUB_TOKEN` 和工作流内声明的 `contents: write` 权限。数据校验工作流使用只读权限。

## 套件内容
1. **数据校验（`.github/workflows/verify-atlas.yml`）**检查数据提交及 PR，报告缺失 `id/file/sha256`、SHA 错配、重名与分类异常。每日 Danbooru 热度通过独立的工作流直接推送。
2. **Wiki 锚定 + 双源共识全自动补年份（`.github/workflows/backfill-work-meta.yml`）**：
   - **绿灯直推 `main`（免人工点 PR）**：先查 Danbooru Wiki 拿官方日文原名或直链 VNDB ID，再匹配 Bangumi / VNDB；凡满足「Wiki 直链 VNDB ID」「Wiki 日文原名精确命中」或「VNDB 与 Bangumi 双源年份一致」，过完 `verify_atlas.py` 门禁直接自动提交到 `main`。
   - **黄灯留痕不污染主库**：单源英文模糊匹配或双源年份冲突的极少数条目不改主库，自动写入 `pending_meta_review.md` 留给你有空再看。
3. **人工锁定表（`manual_lock.json`）**：任何你手工定稿、不想被脚本改动的 `wtag` 填进 `locked_wtags` 即可永久豁免。

回填每周日北京时间 12:00 运行，默认每批最多 80 部作品，也可以从 Actions 手动触发。每日热度在北京时间 11:00 运行，两项任务在同一个队列里写入仓库根目录的 `manifest.json`。

## 手动批量回填

在回填工作流的 **Run workflow** 中填写 `batches`，可用一次运行处理最多 20 批。同一次运行里每部符合条件的作品只查一次，默认每隔 10 分钟扫描一批。勾选 `continuous` 后，每批完成即开始下一批，查询按数据源限速。多批运行按小时汇总，校验通过后发布。连续模式的最后一组在扫描完成后立即校验并发布。Actions Summary 显示每次发布的批次数和扫描量。

把 `min_chars` 和 `max_chars` 都设为 1，可以单独扫描只关联 1 个角色的作品。

## 运行摘要和历史

- 每日 Danbooru 同步的 Actions Summary 和 `posts_history.md` 记录匹配数变化、变动条数、耗时，以及从 0 补齐和涨幅最高的各 15 个角色。
- 作品回填的 Actions Summary 记录绿灯与黄灯数量。有绿灯更新时，`backfill_history.md` 记录展示名、年份、命中方式和来源。待核对的黄灯候选记入 `pending_meta_review.md`。
