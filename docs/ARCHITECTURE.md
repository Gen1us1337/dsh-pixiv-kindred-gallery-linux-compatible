# 架构说明

面向维护者。插件用于 headless Linux 上的 DeepSeek Harness（DSH 0.3）。宿主半端是 ESM，浏览器半端是单文件 ModuleLoader bundle。

## 目录

| 路径 | 作用 |
| --- | --- |
| `index.js` | 宿主插件入口：`name='pixiv-gallery'`、`inject=['webServer','llm']`、`apply(ctx)`，以及 `makeApi()` 的全部路由 |
| `client.js` | 浏览器半端：设置页、侧栏、主页、卡片视图、作品库、视觉后端、口味报告界面；开头内联了 `duty/client.js` 的 factory |
| `cordis.patch.yml` | 让 DSH bundle 插入 id 为 `pixiv-gallery` 的宿主插件 |
| `lib/` | 画廊逻辑（见下表） |
| `duty/` | 内嵌的刷 Pixiv 插件（原 `dafayu-pixiv-duty` / `dsh-pixiv-scroll`）：index/client/agent、lib、vendor/pixiv-mcp、prompts、selfcheck |
| `tests/` | 无 DSH 依赖的集成/行为测试（临时 `DSH_HOME`、假 ctx、假端点） |
| `tools/` | `merge-duty-client.mjs`、`migrate-workspace.mjs` |
| `assets/` | 图标、背景、音效 |

## 宿主（index.js）

- `apply(ctx)` 数据家目录：`$DSH_HOME/dsh-pixiv-Kindred-Gallery`（画廊）、`$DSH_HOME/pixiv-duty`（duty）。
- 路由**双通道**注册：
  - `ctx.connection.fetch.register({ path:'/api/pixiv-gallery/...' })`
  - `ctx.webServer.register({ kind:'prefix', path:'/pixiv-gallery/api', ... })`
- duty 通过 `ctx.inject(['tools'], ...)` 拿到带工具服务的 ctx 后动态 `import('./duty/index.js')` 并调用它的 `apply`；于是 `pixiv_*` 工具、`/api/pixiv-duty/*`、预览服务与设置页「刷Pixiv」一起加载。
- 主要路由组：`/status`、`/config`、`/presets`、`/run`、`/library*`、`/rounds*`、`/scores`、`/vision/*`、`/preferences/*`、`/update*`、`/restart-dsh`、`/pack/*`、`/clipboard/*`、`/dirs`、`/dlroot/check` 等。

## 数据与预设

- `gallery.json` 保存所有画廊配置、预设、偏好画像、下载目录、视觉端点与 `reportSessionId`。
- `lib/presets.mjs` 提供 `PRESET_DEFAULT`、内置通用模板（探索、溺爱、壁纸横/竖）与 `normalizePreset`；**不包含任何个人口味预设**，用户自己的预设保存在 `gallery.json`。
- 内容字段 `contentNote`：由看图模型逐张判断 `match/reject`；`lib/fastrun.mjs` 的 `contentRejectReason` 是硬淘汰入口，命中内容模式时**不补位**。
- `lib/vision.mjs` 负责提示词与画风/内容画像；`lib/visionhub.mjs` 负责渠道解析与逐条回退；`lib/vision-providers.mjs` 负责 profile provider / 宿主模型 / 自定义端点的发现与缓存。

## 视觉渠道（1.9.1 起）

- 只有 `custom`（OpenAI 兼容端点）与 `host`（DSH `llm` 服务）两类。不再依赖 `dsh-providers-hub` 或任何本地 8326/8327 网关。
- `resolveVision` 按 `visionSource`、显式模型与健康状态排序；`visionCall` 逐渠道尝试，失败换下一条，全部失败才抛出并列出尝试过的渠道。
- host 调用会用 `ctx.attachments.saveImages` 把 base64 图片登记为附件引用后再 `llm.stream`。

## 报告会话

- `lib/report-session.mjs`：`findDshCli`（`DSH_BIN` → npm 全局 → Node 解析 → PATH 的 `dsh`）、`ensureHeadlessProfile`、`buildReportOverlay`、`launchReportSession`。
- 没有 `reportSessionId`：spawn `dsh --profile headless --patch <overlay>`，轮询 `~/.dsh/sessions/*/session-*` 新目录，`attach` 到「知心画廊」工作区，最后把 id 存进 `config.reportSessionId`。
- 已有 id 且会话仍在：spawn 时带 `--session-id <id>` 追加到同一会话，不新建；会话被删才重建。
- 报告是工作区对话消息，不再生成 PDF；`/preferences/report` 仍返回原始 Markdown。

## 客户端（client.js）

- `window.__ModuleLoader__.load({ id: '<package name>', factory(require) { ... } })`。
- `tools/merge-duty-client.mjs` 把 `duty/client.js` 的 `factory` 包成 `__dutyClientFactory` 插到 `const h = React.createElement` 之后，并在 `apply` 末尾调用 `__dutyClient.apply(ctx)`。**改过 `duty/client.js` 必须重跑该脚本。**
- 注册的槽位包括 `settings.section`（知心画廊与刷 Pixiv）、`sidebar.panellist`、`sidebar.panellist.actions`、`main`、`conversation.view`、`conversation.session.header.views.actions`。
- `api(path, body)` 自动探测 `/api/pixiv-gallery` 与 `/pixiv-gallery/api` 两种基址。

## headless Linux 约束（1.11.x）

- 运行代码不含 `process.platform === 'win32'`、PowerShell / cmd.exe / WMI / `taskkill`、`windowsHide`、`process.resourcesPath`、`APPDATA` 等 Windows 专属逻辑；`tests/linux-only.test.mjs` 做静态回归。
- 打包使用系统 `7z/7za/7zz`、`zip`、`rar`；解压使用 `unzip` 或 `python3 -m zipfile`；`which` 扫 `PATH`。
- 无桌面降级：`/restart-dsh` 返回 501 提示终端/systemd 重启；`/clipboard/file`、`/clipboard/works` 返回 501；文件夹选择框提示手填；`xdg-open` 有则用、无则忽略。`/dirs` 返回 `/`、`~`、`~/Downloads`、`~/.dsh` 等位置。
- CLI 探测与 duty 的 `resolveDsh` 都只按 Linux 处理；`DSH_BIN` 可显式指向 Node 脚本或可执行文件。

## 测试

`npm test` 依次运行：`selftest.mjs`、`tests/merged.test.mjs`、`tests/routes.test.mjs`、`tests/vision-backend.test.mjs`、`tests/report-delivery.test.mjs`、`tests/linux-only.test.mjs`。另有 `node duty/selfcheck.mjs`。

新增功能时请：改代码 → `node --check` → `npm test` → 同步版本号（`package.json`、`index.js` 的 `GALLERY_VERSION`、`client.js` 的 `CLIENT_BUILD`、`tests/routes.test.mjs`）→ `npm pack` / `npm publish`。
