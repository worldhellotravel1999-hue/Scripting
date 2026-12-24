# Scripting 脚本合集

在 [Scripting app](https://scripting.fun/) 中运行的脚本集合。每个目录都是一个可直接导入的脚本工程，仓库根部的 [`scripting-repo.json`](./scripting-repo.json) 登记了每个脚本的稳定 slug，用于自动发现（GitHub topic `scripting-script`）与 `.scripting` 安装包发布。

## 脚本列表

| 脚本 | 目录 | slug | 说明 | 导入 |
| --- | --- | --- | --- | --- |
| Report ip | [检测](./检测) | `report-ip` | IP 查询、风险评分、流媒体解锁检测与网络诊断融合在同一页面，检测结果保存为共享快照供主屏幕小组件读取。 | [Import](https://scripting.fun/import_scripts?urls=%5B%22https%3A%2F%2Fgithub.com%2Fworldhellotravel1999-hue%2FScripting%2Freleases%2Fdownload%2Flatest%2Freport-ip.scripting%22%5D) |
| Overall | [测试](./测试) | `overall` | 检测当前已配置的 AI 渠道与模型是否可用：逐个发送真实请求，以绿点/红点标记结果，并给出失败原因、响应时间与稳定性评分。 | [Import](https://scripting.fun/import_scripts?urls=%5B%22https%3A%2F%2Fgithub.com%2Fworldhellotravel1999-hue%2FScripting%2Freleases%2Fdownload%2Flatest%2Foverall.scripting%22%5D) |
| TG Client | [消息](./消息) | `tg-client` | 基于 tg-hub（Telethon + SQLite）的 Telegram 管理面板：会话、同步、搜索、排行与统计。 | [Import](https://scripting.fun/import_scripts?urls=%5B%22https%3A%2F%2Fgithub.com%2Fworldhellotravel1999-hue%2FScripting%2Freleases%2Fdownload%2Flatest%2Ftg-client.scripting%22%5D) |
| 翻译 Translate | [翻译](./翻译) | `translate` | 翻译 App Store 说明，以及 GitHub 仓库 README 和 Release。 | [Import](https://scripting.fun/import_scripts?urls=%5B%22https%3A%2F%2Fgithub.com%2Fworldhellotravel1999-hue%2FScripting%2Freleases%2Fdownload%2Flatest%2Ftranslate.scripting%22%5D) |
| WorkFree | [记录](./记录) | `workfree` | 用量与余额、每日签到；提供 OpenAI 兼容 API（Chat Completions）、本机/局域网访问与 iCloud 凭据同步。 | [Import](https://scripting.fun/import_scripts?urls=%5B%22https%3A%2F%2Fgithub.com%2Fworldhellotravel1999-hue%2FScripting%2Freleases%2Fdownload%2Flatest%2Fworkfree.scripting%22%5D) |

## 目录约定

```text
scripting-repo.json      # 多脚本清单（schemaVersion 1，slug ↔ 目录）
检测/ 测试/ 消息/ 翻译/ 记录/   # 每个目录含 script.json、入口 index.tsx 与能力文件
.github/workflows/release.yml   # 推送 main 时校验并发布 .scripting 安装包
.github/scripts/release.py      # 校验 / 打包 / 发布实现
```

## 发布

- 推送 `main` 会触发 **Publish Scripting packages** 工作流：校验 `scripting-repo.json` 与每个 `script.json`（`name` / `icon` / `color` / SemVer `version` / `description` / 入口文件），按目录生成确定性的 `<slug>.scripting`（zip），上传到滚动发布 `latest` 并逐个校验下载的 SHA-256。
- 稳定下载地址：`https://github.com/worldhellotravel1999-hue/Scripting/releases/download/latest/<slug>.scripting`。
- 更新脚本时请同步提升 `script.json` 的 `version`；`remoteResource` 的 `url` 指向本仓库对应目录，`hash` 由 App 维护，不要手工改写。

## 许可

各脚本内的第三方代码与资源保留其原始许可（例如 `测试/assets/logos/LICENSE`、`消息/tg-hub/vendor/` 下的第三方 Python 包）。使用前请自行阅读对应脚本的 README 与许可说明。
