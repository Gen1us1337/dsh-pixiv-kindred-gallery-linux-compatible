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
- duty 通过 `ctx.inject(['tools'], ...)` 拿到带工具服务的 ctx 后动态 `import('./duty/index.js')` 并调用它的 `apply`；于是 `pixiv_*` 工具、`/api/pixiv-duty/*`、预览服务与内嵌的刷 Pixiv 设置面板一起加载；但**不再单独注册** `settings.section id='pixiv-duty'` 或第二个「刷Pixiv」工作区。全部设置渲染在「知心画廊」设置页里（`DutyEmbeddedSection` 展开后嵌入 `__dutyClient.Panel`），全部会话（报告 + 刷 Pixiv）都在「知心画廊」工作区。
- 主要路由组：`/status`、`/config`、`/proxy/*`、`/presets`、`/run`、`/library*`、`/rounds*`、`/scores`、`/vision/*`、`/preferences/*`、`/update*`、`/restart-dsh`、`/pack/*`、`/clipboard/*`、`/dirs`、`/dlroot/check` 等。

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
- 注册的槽位包括 `settings.section`（只有知心画廊；刷 Pixiv 面板嵌入其设置页）、`sidebar.panellist`、`sidebar.panellist.actions`、`main`、`conversation.view`、`conversation.session.header.views.actions`。
- `api(path, body)` 自动探测 `/api/pixiv-gallery` 与 `/pixiv-gallery/api` 两种基址。

## headless Linux 约束（1.11.x）

- 运行代码不含 `process.platform === 'win32'`、PowerShell / cmd.exe / WMI / `taskkill`、`windowsHide`、`process.resourcesPath`、`APPDATA` 等 Windows 专属逻辑；`tests/linux-only.test.mjs` 做静态回归。
- 打包使用系统 `7z/7za/7zz`、`zip`、`rar`；解压使用 `unzip` 或 `python3 -m zipfile`；`which` 扫 `PATH`。
- 无桌面降级：`/restart-dsh` 返回 501 提示终端/systemd 重启；`/clipboard/file`、`/clipboard/works` 返回 501；文件夹选择框提示手填；`xdg-open` 有则用、无则忽略。`/dirs` 返回 `/`、`~`、`~/Downloads`、`~/.dsh` 等位置。
- CLI 探测与 duty 的 `resolveDsh` 都只按 Linux 处理；`DSH_BIN` 可显式指向 Node 脚本或可执行文件。

## ShadowRelay 集成（1.12.0 起；v0.3.0 Control API 1.14.0 起）

- `duty/lib/shadowrelay.mjs`：本地代理只读助手。`probeShadowRelay` 仅接受 `http://`、无 userinfo、无路径/查询的**回环地址**（127.0.0.0/8、localhost→127.0.0.1、::1），**只做 TCP 端口监听探活**（headless 无浏览器；v0.3.0 Relay Air 仍保留本地 HTTP 代理但与 `/proxy.pac` 无关）。真实连通由 `/preflight`（`测试经代理访问 Pixiv`）或跑一轮前的 `ensureProxy` 验证。
- `duty/lib/config.mjs` 的 `proxyMode`：`auto`（旧默认：直连→配置 proxyUrl→env）、`prefer`（配置 proxyUrl→env→直连）、`only`（只走配置 proxyUrl，失败不回退）。`lib/net.mjs` 的 `proxyCandidates` 支持三种顺序，并把模式/URL/env 放进缓存 key；`only` 无 URL 时返回空候选并在 `routeRequest` 报配置错误，`only` 不进入直连重试分支；`auto` 保留 deadProxy 冷却，`prefer/only` 不跳过配置代理。`index.js` 的 `setProxyProvider` 返回 `{url, mode}`。
- `duty/lib/runner.mjs` 的 `ensureProxy`：`only` 且端口不通/没配置时返回 `ok:false` 中止；`shadowrelay-client` / `shadowrelay(.exe)` 路径（含 realpath basename）即使 `vpnAuto=true` 也不 spawn，提示用户手动开启 Relay Air（v0.3.0）或本地代理。gallery 的 `/vpn/start` 同样有该 guard；`startVpn` 不会自动拉起 ShadowRelay。
- 登录（1.13.3）：`duty/lib/login-pixiv.mjs` 的 `postToken` 改走 `lib/net.mjs` 的 `proxiedRequest`（同一 `proxyUrl` / `proxyMode`，不再裸 `fetch(TOKEN_URL)`）；Playwright 的 `launch` / `launchPersistentContext` 显式传 `proxy` 指向同一 `proxyUrl`。`only` 模式下 `lastResortImage` 也会直接抛错，禁用「图片直连兜底」，避免图片绕过代理。
- 旧版规则 JSON 粘贴（仅 v0.2.x / Android 旧客户端兼容）：`POST /api/pixiv-duty/proxy/shadowrelay/rules`（`{text}` 或 `{clear:true}`）；只接受顶层白名单 `schemaVersion` / `kind` / `domains` / `ports` / `ipCidrs`；`client-bootstrap` / `client.json` 等含 token/服务器字段会因未知字段被拒，不回显/不落日志。规范化快照写插件自己的 `$DSH_HOME/pixiv-duty/shadowrelay-rules.json`（0600，原子写），不写 ShadowRelay 的 `~/.config/shadowrelay`。`GET /api/pixiv-duty/proxy/shadowrelay/status` 返回探活 + 旧快照摘要/覆盖警告（`pixiv.net` / `pximg.net` / `pixiv.org` 后缀覆盖 + 443；无快照时 `checked:false`，不误报缺失）。v0.3.0 新客户端没有本地 rules.json，服务器规则以 Control API 的 `rules.list` 为准。
- **v0.3.0 Control API**（`lib/shadowrelay-control.mjs`，1.14.0）：Node `tls` 仅 TLS 1.3 + 自签证书 DER SHA-256 指纹固定；API 帧 `version=1,type=10/11/12,u16 len` 上限 32 KiB；请求 `{id,op,token,args,clientId}`、响应 `{id,ok,data,error}`、事件 `rules.changed`；`clientId=pixiv-gallery`。实现 `hello` / `config.get` / `rules.list` / `channels.list` 与 `rules.add/remove`（画廊 UI 只用 `rules.add` 补齐缺失 Pixiv 域名；不实现 `ping` 长心跳/事件订阅）。连接信息（host/port/tlsCertSha256/token）由用户填写，只存画廊自己的 `$DSH_HOME/pixiv-duty/shadowrelay-control.json`（0600，原子写），不读 ShadowRelay 的 client/secrets/server 文件。路由：`GET/POST /proxy/shadowrelay/control`（保存/清除，GET 不回显令牌）、`GET /proxy/shadowrelay/control/status`、`POST /proxy/shadowrelay/control/ensure-pixiv`（只调用 `rules.list` + 缺失域名的 `rules.add`，不做端口/IP CIDR/模式修改）。
- UI：`GalleryProxySection`（`代理Url` / `代理使用方式` / `vpn*` 字段走 `/proxy/settings`，附旧版 rules.json textarea 标注为 legacy）；`ShadowRelayControlPanel`（v0.3.0 控制连接表单、只读状态、`rules.add` 补齐按钮）。不提供节点/IP 切换、轮换、订阅、延迟、出口 IP 查询按钮。
- 平台边界：ShadowRelay v0.3.0 Linux 仅 server-only（无 Linux 本地代理客户端）；Windows Relay Air 的本地代理 17890 被占用时会回退随机端口，Control API 不返回该端口；画廊只按用户填写的 `proxyUrl` 探测，不能自动发现。

## 测试

`npm test` 依次运行：`selftest.mjs`、`tests/merged.test.mjs`、`tests/routes.test.mjs`、`tests/vision-backend.test.mjs`、`tests/report-delivery.test.mjs`、`tests/linux-only.test.mjs`、`tests/shadowrelay.test.mjs`。另有 `node duty/selfcheck.mjs`。

新增功能时请：改代码 → `node --check` → `npm test` → 同步版本号（`package.json`、`index.js` 的 `GALLERY_VERSION`、`client.js` 的 `CLIENT_BUILD`、`tests/routes.test.mjs`）→ `npm pack` / `npm publish`。
