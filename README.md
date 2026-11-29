# 同人图鉴（Fanwork Atlas）

这是同人图鉴的公开云端词库，为酒馆助手插件提供角色和作品数据。同人图鉴支持在 SillyTavern 与 TT 酒馆中按角色或作品检索，也可以把匹配到的条目同步到「同人图鉴_动态绿灯」世界书，供绿灯联动使用。

仓库也提供脚本本体的备份 ZIP，包内有 JS 和酒馆助手一键导入文件。

## 在插件中下载或更新词库

1. 在酒馆助手中打开已启用的「同人图鉴」脚本。
2. 打开「图鉴绿灯」面板 →「⚙️ 词库设置」→「云端在线下载资料库」，填入下方的清单地址。
3. 点击「下载/更新」。插件会下载并解压词库，再保存到本地；已有词库时会先备份旧版本。

```text
https://raw.githubusercontent.com/oju706/fanwork-atlas/refs/heads/main/manifest.json
```

插件会优先尝试 jsDelivr，无法访问时会回退到 GitHub Raw。遇到下载错误时，可以先在浏览器打开上面的清单地址，并检查下方的压缩包链接能否下载。

## 数据版本和文件

当前词库为 `2026.11.29-v2.22`。清单记录了 **107,127 条角色记录**、**6,366 部作品**和 **1,475 件服装**。版本以 [manifest.json](manifest.json) 为准。

| 文件 | 用途 | 直链 |
| --- | --- | --- |
| `manifest.json` | 版本清单，记录版本、日期、条目数和全量包位置。 | [查看清单](https://raw.githubusercontent.com/oju706/fanwork-atlas/refs/heads/main/manifest.json) |
| `fanwork_v2_v22.json.gz` | v2.22 的完整词库，约 8.59 MiB。 | [下载词库](https://raw.githubusercontent.com/oju706/fanwork-atlas/refs/heads/main/fanwork_v2_v22.json.gz) |
| 脚本 v2.3.0 备份 | 含脚本本体和一键导入文件。 | [下载 ZIP](https://raw.githubusercontent.com/oju706/fanwork-atlas/refs/heads/main/%E5%90%8C%E4%BA%BA%E5%9B%BE%E9%89%B4_v2.3.0%E8%84%9A%E6%9C%AC%E6%9C%AC%E4%BD%93_DIY%E8%AF%8D%E5%BA%93%E7%BC%96%E8%BE%91%E4%B8%8E%E5%86%B7%E7%83%ADWorker%E9%9A%94%E7%A6%BB%E7%89%88.zip) |

## 旧版本

旧版词库、脚本和教程可从 [备份分支 backup-v2.17](https://github.com/oju706/fanwork-atlas/tree/backup-v2.17) 下载。

## 维护与反馈

- 发布全量更新时，在同一次提交中更新压缩包和清单，核对 `version`、`updatedAt`、`count`、`works`、`packFile` 与 `packSizeBytes`。
- 如发现作品译名、角色归类或下载问题，请在 [Issues](https://github.com/oju706/fanwork-atlas/issues) 中提供数据版本和相关条目或报错。
- 仓库的许可文件见 [LICENSE](LICENSE)。
