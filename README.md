# Pixiv 知心画廊（DSH · headless Linux 兼容分支）

> **⚠️ 请先看：这是 AI 生成的、未经原作者许可的二改插件；不是原作者发布，也不是原插件的附属 / 官方分支。**
>
> - **原作者 / 推荐优先使用**：[春灯笼 / splanternQAQ 的 dsh-pixiv-Kindred-Gallery](https://github.com/splanternQAQ/dsh-pixiv-Kindred-Gallery)。原作者的原版**在 Linux 上也能使用，并非 Windows 专用**；只是个别依赖桌面环境、图形界面或特定宿主环境的功能在纯 headless Linux 下不兼容。
> - **未经许可的二改 / AI 性质**：本项目**没有获得原作者的许可、认可或背书**，不是原插件的附属分支或官方分支；Linux 适配、合并与重构大量由 AI（LLM 编程助手）生成或修改。**代码的可靠程度和稳定程度无法保证，可能出错、损坏数据或无法运行，请三思后下载 / 使用**；不代表原作者，请不要把本分支的问题归到原作者。
> - **侵权联系**：若原作者或权利人认为本仓库、代码或发布包侵犯了您的权益，请邮件联系 **514276803@qq.com**。
> - **建议**：如果你没有遇到那些 headless Linux 兼容问题，**请直接使用原作者原版并支持原作者**。只有当你确实需要这些 Linux 适配、且愿意接受 AI 生成代码的风险时，再使用本分支。

给 [DeepSeek Harness（DSH）](https://github.com/deepseek-ai/deepseek-harness) 用的本地 Pixiv 画廊插件：**跑一轮 → 看图精挑 → 打分 → 收进作品库 → 学你的口味**。刷 Pixiv 的搜索、登录、预览与保存能力（原 `dsh-pixiv-scroll` / `dafayu-pixiv-duty`）已经内嵌在 `duty/`，不需要再单独安装插件。

- npm：`dsh-pixiv-kindred-gallery-linux-compatible`
- GitHub（本分支）：<https://github.com/Gen1us1337/dsh-pixiv-kindred-gallery-linux-compatible>
- 原作者仓库（推荐优先）：<https://github.com/splanternQAQ/dsh-pixiv-Kindred-Gallery>
- 当前版本：**1.13.5**
- 目标环境：**headless Linux 上的 DSH 0.3（CLI / web profile）**。运行时代码不含 Windows 专属分支或脚本。
- 许可：**MIT**（免费使用、修改、再分发；详见 [LICENSE](LICENSE) 与 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)）

> 非官方项目，与 Pixiv Inc. 没有隶属、授权或背书关系；“Pixiv”只用于说明兼容的站点。
>
> 本项目用于整理用户自己的 Pixiv 收藏与评分。R-18 / R-18G 内容仅在用户自行打开并通过 Pixiv 账号限制时可用；请遵守所在地区法律和 Pixiv 的服务条款。仓库**不附带任何个人口味数据或个性化预设**，预设由用户自行创建。

---

## 功能

- **跑一轮**：按预设（目标标签、喜爱标签、分级与门槛）从 Pixiv 取候选，可选用视觉模型精挑卡片；支持多轮整批额度。
- **作品库**：已下载作品按 `作者/标题_id` 落盘；支持筛选、排序、标签分类、评分、回收站与一键打包（系统 `7z` / `zip`）。
- **评分与画像**：0–10 分评分；基于评分、标签、作者与近期作品计算推荐度，并用多模态模型归纳画风、内容偏好与作者画风。
- **视觉后端**：支持 DSH profile 的 OpenAI 兼容 provider、DSH 宿主的视觉模型、自定义端点；逐条尝试、失败自动换路，不需要 `dsh-providers-hub` 或本地网关。
- **内容筛选**：预设里的「我想看到的内容」会交给看图模型逐张判断，不符合就淘汰且不补位；数量优先的快跑模式不看图。
- **口味报告**：不再生成 PDF。读取账号偏好后，报告会发到「知心画廊」工作区的固定对话；第一次新建，之后通过 `--session-id` 复用同一个会话，只有会话被删除才重建。
- **一键复制 / 打包**：图片可走浏览器剪贴板；作品可用系统 7z / zip 打包（详见「headless 限制」）。
- **ShadowRelay 本地代理**：兼容 ShadowRelay v0.2.2 的本机 HTTP 代理端口与规则快照检查（见下文「ShadowRelay 本地代理」）。

## 环境要求

- **headless Linux**（不需要桌面环境；无显示器也能运行）。
- DeepSeek Harness **0.3.x**（CLI 版，profile 通常叫 `web`；需要 DSH 已带 `@deepseek-ai/dsh-llm-pi-ai` 或其它可用的模型 provider）。
- Node.js ≥ 22.19（由 DSH 自带/所在环境提供即可）。
- 建议的**可选系统工具**：
  - `python3`（duty 的 MCP 工具；若建好 `.venv` 则用它，缺 `uv` 时插件可下载）
  - `7z` / `7za` / `7zz` 或 `zip`（打包；`rar` 仅在需要时安装）
  - `unzip` 或 `python3`（应用更新时解压 GitHub zip）
  - `curl`（网络诊断/测速）
- 首次分析画风需要配置一个**能读图的模型**：在「设置 → 视觉后端」里绑定 DSH provider、宿主模型或自定义 OpenAI 兼容端点。

## 安装（推荐：npm）

```bash
dsh plugin --profile web add dsh-pixiv-kindred-gallery-linux-compatible@1.13.5
```

然后重启 DSH（有 systemd 就 `systemctl restart <你的 dsh 服务>`，或在终端重新运行 `dsh web`）。重启后：设置里只有一个「Pixiv 知心画廊」；刷 Pixiv 的登录 / 下载 / 定时等设置已并入画廊设置的一处（在设置页里展开「刷 Pixiv（已并入知心画廊）」），不再有独立的「刷 Pixiv」设置页，也不再创建第二个「刷 Pixiv」工作区。侧栏只有「知心画廊」工作区与入口。

也可以从源码安装（开发/本地修改）：

```bash
git clone https://github.com/Gen1us1337/dsh-pixiv-kindred-gallery-linux-compatible.git
dsh plugin --profile web add link:/path/to/dsh-pixiv-kindred-gallery-linux-compatible
```

升级：`dsh plugin --profile web add dsh-pixiv-kindred-gallery-linux-compatible@latest`，然后重启 DSH，并刷新页面以加载新的 `client.js`。

## 快速开始

1. **登录 Pixiv**：设置 → 知心画廊 → 连接 Pixiv（刷 Pixiv 已并入同一设置页）。headless 服务器建议手贴 `refresh_token`；浏览器登录需要本机 Chrome/Chromium 与可用的显示（`PIXIV_LOGIN_HEADLESS=1` 可配合已登录的 CDP 浏览器）。
2. **配置看图模型**：设置 → 视觉后端，选择来源与模型，点「测试这个模型能不能看图」。
3. **读取当前账号偏好**：读取后生成 `preference-report.md` 与个人偏好预设，并把口味报告发到「知心画廊」工作区的固定对话（首次新建，之后复用）。
4. **跑一轮 / 多轮**：选择自己创建的预设与严格度，开始跑；结束后在卡片里给作品打分。
5. **看画像**：设置 → 用户的口味画像分析，或到工作区的固定对话里看报告。

> 插件不内置任何个人口味预设。第一次使用时请在「跑一轮预设」里新建自己的预设（必中标签、任选标签、排除标签、内容要求都支持）。预设与评分只存放在你的本机数据目录。

## 配置项与数据位置

| 位置 | 内容 |
| --- | --- |
| `~/.dsh/dsh-pixiv-Kindred-Gallery/` | 画廊数据：`gallery.json`、`preferences.json`、`preference-report.md`、缩略图、作品下载目录等 |
| `~/.dsh/pixiv-duty/` | 刷 Pixiv 数据：登录凭据、`config.json`、下载目录、缓存与日志 |
| `~/.dsh/sessions/` | DSH 会话（报告固定对话就在「知心画廊」工作区） |
| `~/.dsh/profiles/<profile>/cordis.patch.yml` | DSH 的 provider 与默认模型配置 |

`DSH_HOME` 可以覆盖默认的 `~/.dsh`。**不要把 `~/.dsh`、`.npmrc`、cookie、API 密钥或私人偏好数据提交到任何仓库/issue。**

- 图片下载目录可在设置里指定（默认在画廊/刷 Pixiv 数据目录的 `Download` 下）；确认时若目录不存在会自动递归创建。
- 视觉 API 密钥保存在本机 `gallery.json`（或从 `~/.dsh/.credentials.yaml` 的 refs 读取）；不会发送给除你选择的端点以外的服务。
- 本插件没有遥测、统计埋点或云端同步。

## headless Linux 注意事项

- 无桌面环境时，文件夹选择框、系统剪贴板**文件列表**、自动重启 DSH 不可用或**明确降级**：
  - `/restart-dsh` 返回 501，并提示你在终端 / systemd 重启（不会尝试 WMI / taskkill / PowerShell）。
  - `/clipboard/file`、`/clipboard/works` 返回 501；浏览器内图片复制（Clipboard API）仍可用，也可以直接下载文件。
  - 下载目录可以在 Web 的目录浏览器（`/dirs`，初始位置 `/`、`~`、`~/Downloads`、`~/.dsh`）或直接手填绝对路径。
  - 打开目录优先用 `xdg-open`；没有它只记日志、不影响主流程。
- **报告会话的 CLI 探测**：`DSH_BIN` → npm 全局安装目录 → Node 解析 `@deepseek-ai/dsh` → `PATH` 上的 `dsh`。可用 `DSH_BIN=/path/to/bin.js` 或 `DSH_NODE=/path/to/node` 显式指定。
- 报告会话会创建一个 headless profile（`~/.dsh/profiles/headless`，不存在时自动创建），只在 `$DSH_HOME` 内读写。
- 依赖 Python 的功能（duty 的搜索/详情/保存工具）需要 `python3` 或 `uv`；首次点「安装依赖」会创建 `~/.dsh/pixiv-duty/.venv`。
- 纯 headless 环境没有图形弹窗；失败原因写在 `gallery.log`、`pixiv-duty/duty.log` 或 `report-session.log`。

## ShadowRelay 本地代理（可选）

[ShadowRelay](https://github.com/Gen1us1337/ShadowRelay) v0.2.2 是「单台自建服务器 + 域名/端口白名单」的**本机 HTTP 代理**，默认监听 `http://127.0.0.1:17890`；它不是节点池/订阅，也没有切换节点、查询出口 IP、轮换 IP、刷新订阅或测节点延迟的控制 API。本插件只通过它公开的本机 HTTP 代理端口发请求（Node 端显式走 `proxyUrl`），**不会启动、停止或修改 ShadowRelay**。PAC 是浏览器用的自动配置脚本，headless Linux 没有浏览器，**不需要也不使用 PAC**。

**用法**

1. 先在终端运行 `shadowrelay-client`（headless Linux 用交互菜单；`--ui` 需要桌面，不适用），在菜单里选择开始代理。只有客户端连上你的服务器后，本地 `17890` 才会监听。
2. 打开「设置 → 知心画廊 → 网络代理（ShadowRelay 兼容）」：
   - 代理填 `http://127.0.0.1:17890`（也可直接点 ShadowRelay 助手里的「填入 ShadowRelay 默认地址」）；
   - 把「代理使用方式」设为 **`仅用配置代理（only）`**（要强制走 ShadowRelay 时；失败会明确报错，不会回退直连）；`prefer` 会回退到 env 代理/直连，`auto` 保持旧的直连优先行为；
   - 保持 `vpnAuto=false`；**不要把 `shadowrelay-client` 填进 `vpnPath`**（它启动后停在交互菜单，没有非交互启动参数；插件也不会去拉起它）。
3. 点「检测本地代理端口」：只做本机回环 TCP 连接；可连即显示「本地 HTTP 代理端口已监听」（不代表上游服务器/白名单一定可用）。真正的验证用「测试经代理访问 Pixiv」（显式真实请求，走插件同一代理栈）；跑一轮前的预检/`ensureProxy` 也会验证。403 通常是 ShadowRelay 规则未覆盖该域名/端口，请到 ShadowRelay 自己的客户端规则页添加；502/504 通常是上游/目标问题。

- **登录也走同一代理**（1.13.3 起）：手贴 `refresh_token` 的校验与换取 token 走 `lib/net.mjs` 的 `proxyUrl` / `proxyMode`；账号密码登录的 Playwright/Chromium OAuth 也显式设置 `proxy` 指向同一个 `proxyUrl`。只有 `PIXIV_LOGIN_CDP` 复用你外部已开的 CDP 浏览器时，那个浏览器自己的代理由你的启动环境决定。
- **登录态判定**（1.13.4 起）：预检先看网页 cookie 的 `/ajax/user/self`；没有网页 cookie 时，只要 `credential.json` 里有 `refresh_token` 就视为已登录（手贴 `refresh_token` 是正式登录方式，App API 主流程靠它，不应被网页游客态误判为「账号未登录」）。作者主页、收藏夹、关注列表等网页 AJAX 功能仍需要浏览器登录导出的 `PHPSESSID` / `device_token`。
- **所有 Pixiv 业务请求**：API / 搜索 / 详情 / 下载 / 小说正文分别经 `lib/net.mjs` 或 Python MCP（注入同一 `proxyUrl` 环境变量）；`proxyMode=only` 下连「图片直连兜底」也会被禁用，不会绕过代理。视觉模型端点仍按其自身配置直连，不属于 Pixiv 请求。
- **图片直连兜底**（画廊设置里的开关，默认开）按设计就是**不走代理**：它只在代理与其它路由都失败后，用 Pixiv 图片站固定 IP 直接 TLS 补图（无 SNI、不校验证书），因此不能用于隐藏出口 IP。需要全程只走 ShadowRelay 时请选 `proxyMode=only`（已自动禁用这条旁路），并可在画廊设置里再手动关闭「图片直连兜底」作双保险。

**可选的规则 JSON（只能手动粘贴，不能文件导入）**

- headless Linux 没有桌面文件选择框，所以规则 JSON 要**自己复制内容、贴进插件设置里的文本框** → 点「验证并保存规则快照」。
- 只接受 ShadowRelay 的 `rules.json` / 导出的 `shadowrelay-rules.json`：`{ "schemaVersion": 1, "kind": "shadowrelay-rules", "domains": ["pixiv.net", "pximg.net", "pixiv.org"], "ports": [443, 80], "ipCidrs": [] }`（`schemaVersion` / `kind` / `ipCidrs` 可省略；只做白名单字段校验）。
- **不要粘贴 `client-bootstrap.json`、`client.json`、`server.json` 或任何含 token / 服务器信息的 JSON**；插件会拒绝未知字段，不会回显或保存 token，也不会写日志。若已把令牌粘到别处，请在 ShadowRelay 服务端按其流程轮换。
- 规范化后的快照只写到插件自己的 `~/.dsh/pixiv-duty/shadowrelay-rules.json`，**不会**写入 `~/.config/shadowrelay` 或 ShadowRelay 的任何配置目录。它只代表你复制那一刻的规则；插件据此提示 `pixiv.net` / `pximg.net` / `pixiv.org` 与端口 `443` 是否覆盖，**不保证** ShadowRelay 当前生效规则或服务端白名单已允许。
- 不粘贴规则 JSON 也能正常用 ShadowRelay（默认规则通常已包含 `pixiv.net` / `pximg.net` / `pixiv.org` 与 443）；插件只是不会提示域名覆盖情况。ShadowRelay v0.2.2 可从客户端「分流规则 → 导出当前规则…」拿到 `shadowrelay-rules.json`，或直接复制 `~/.config/shadowrelay/rules.json`（Linux）。

**边界**：视觉端点默认继续直连，不经 ShadowRelay（除非该域名/端口也在 ShadowRelay 客户端与服务端白名单里自行配置）；本插件不需要、不会读取 ShadowRelay 的 `client.json` / `secret` / 服务端配置。

## 常见问题

**「找不到 dsh CLI」/ 报告没有发到对话**
- 先确认 `dsh --version` 在运行插件的同一环境可用；否则设置 `DSH_BIN` 指向 `@deepseek-ai/dsh/lib/bin.js`。
- 查看 `~/.dsh/dsh-pixiv-Kindred-Gallery/report-session.log` 与 `gallery.log`；报告用会话已存在时会走 `--session-id` 复用。
- DSH 重启或刷新页面后，旧的 `client.js` 缓存才会更新。

**画风分析/精挑失败**
- 在「设置 → 视觉后端」点「测试这个模型能不能看图」；纯文本模型无法读图。
- 若使用 profile provider，请确认 `cordis.patch.yml` 里的 `llm-pi-ai.providers` 有效；若使用自定义端点，确认 Base URL 带 `/v1` 与模型名。

**没有 7z / zip 打包失败**
- 安装系统工具：`sudo apt-get install p7zip-full zip`（或发行版对应包）。RAR 需要系统 `rar`。
- 解压更新包需要 `unzip` 或 `python3`。

**代理 / 网络**
- 支持 `PIXIV_GALLERY_PROXY`、`HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY`（含小写）以及刷 Pixiv 的 `proxyUrl` 设置；不再读取 Windows 注册表或调用 PowerShell。
- 用 ShadowRelay 时填 `http://127.0.0.1:17890`，建议把「代理使用方式」设为「仅用配置代理」；它没有节点/出口 IP/轮换接口，详见上文「ShadowRelay 本地代理」。
- 直连失败时先看 `gallery.log` 的「路由」记录。

**数据/备份**
- 备份 `~/.dsh/dsh-pixiv-Kindred-Gallery` 与 `~/.dsh/pixiv-duty` 即可保留评分、预设、收藏与登录；删除数据目录会清空这些数据。

## 架构概览

```
dsh-pixiv-kindred-gallery/
├─ index.js            宿主半端：apply / 路由 / 跑一轮与报告投递
├─ client.js           浏览器半端（单文件 bundle，内嵌 duty client）
├─ cordis.patch.yml    DSH bundle 声明（id: pixiv-gallery）
├─ lib/                画廊逻辑：presets / gallery / taste / vision / fastrun / report-session …
├─ duty/               内嵌的刷 Pixiv（upstream，自带 index/client/agent/lib 与 vendor/pixiv-mcp）
├─ tests/              无 DSH 依赖的自测（合并、路由、视觉、报告、Linux-only）
├─ tools/              merge-duty-client、migrate-workspace
└─ assets/             图标、背景与音效
```

- `index.js` 的 `apply(ctx)` 用 `ctx.inject(['tools'], ...)` 启动内嵌 duty，并同时向 `connection.fetch`（`/api/pixiv-gallery/*`）与 `webServer`（`/pixiv-gallery/api`）注册路由。
- `client.js` 通过 `window.__ModuleLoader__.load({ id: '<package name>', ... })` 自注册；修改 `duty/client.js` 后必须运行 `node tools/merge-duty-client.mjs` 重新合并内嵌副本。
- 报告会话在 `lib/report-session.mjs`：写 overlay、spawn headless DSH、轮询新会话并 `attachSession`；固定会话 id 存在 `gallery.json` 的 `config.reportSessionId`。
- 更多维护说明见仓库的 `SECURITY.md` 与 `docs/ARCHITECTURE.md`。

## 开发与测试

```bash
npm install            # 安装开发依赖（playwright-core、js-yaml、@deepseek-ai/schemastery）
npm test               # 7 套自测全部通过
node --check index.js
node --check client.js
node tools/merge-duty-client.mjs   # 改过 duty/client.js 后重新合并
```

当前测试：`selftest.mjs`、`tests/merged.test.mjs`、`tests/routes.test.mjs`、`tests/vision-backend.test.mjs`、`tests/report-delivery.test.mjs`、`tests/linux-only.test.mjs`、`tests/shadowrelay.test.mjs`。另可运行 `node duty/selfcheck.mjs`（152 项）。

## 反馈与问题（本分支）

- **唯一反馈入口**：[GitHub Issues](https://github.com/Gen1us1337/dsh-pixiv-kindred-gallery-linux-compatible/issues)。npm 包的 `bugs` 字段也指向这里。
- 反馈请写清楚：哪一步、看到什么、期望什么；有截图更好。**不要**粘贴 API key、cookie、refresh_token、`gallery.json`、个人喜爱标签 / XP 或其他个人数据。
- 本分支**不提供**原作者的 QQ 群、QQ 群二维码、B 站视频 / 社区或原版 issue 作为反馈渠道；这些旧的反馈消息已从设置、帮助和新手教程中删除。原作者原版的问题请去原版仓库。
- 若原作者或权利人认为本仓库、代码或发布包侵犯了权益，请邮件联系 **514276803@qq.com**。

## 私密标签与预设导出

- 本机 `gallery.json` 的 `config.privateFavoriteTags` 是旧喜爱标签的隔离名单；这些标签只在本机参与使用，**不会写进「另存为当前预设」导出的偏好 JSON**。
- 导出时会排除：`favoriteTags` 中命中的旧标签、`tagStats` 中对应标签、口味画像里对应的标签条目 / 含旧标签的文本；跑轮预设导出的内容也会防御性删除 `favoriteTags` / `privateFavoriteTags` / `tagStats` 字段。
- 从旧迁移归档导入的旧预设只保存在你自己的本机 `gallery.json`；npm 包与 GitHub 源码**不包含**个人 `gallery.json`、旧预设或旧喜爱标签清单。
- 注意：跑轮预设的「导出」仍会包含该预设自己的 `mustTags` / `anyTags` / `contentNote` 等内容；隔离名单只排除“旧喜爱标签”这个额外字段，不会自动删改预设本身。分享跑轮预设前请自行审阅。
- 如要分享其它截图 / 日志 / 预设，请同样先脱敏；本机备份文件（如果保留）不要上传。

## 更新日志

### 1.13.5

- **反馈 / 帮助**：反馈入口只保留本分支 GitHub Issues（npm 包的 `bugs` 链接指向这里）；删除原作者的 QQ 群、QQ 群二维码图片与路由、B 站视频 / 原版 issue 反馈入口；设置页「关于」、首页反馈按钮、新手教程同步更新。
- **隐私隔离**：新增 `privateFavoriteTags`；旧喜爱标签不进入偏好预设导出（`favoriteTags` / `tagStats` / 口味画像过滤）；清理公共代码 / 帮助中的用户个性化 XP 示例；测试不再包含个性化预设名称。
- **性质声明**：本插件是**未经原作者许可的二改插件，不是原插件的附属 / 官方分支**，未获得原作者认可或背书；AI 生成与修改的代码**可靠程度和稳定程度无法保证**，可能出错或损坏数据，**请三思后下载 / 使用**。若有侵权，请邮件联系 **514276803@qq.com**。
- 说明：`1.13.4` 的 refresh_token 登录态修复、`1.13.3` 的登录走代理 / only 图片兜底禁用均已包含在本版。

### 1.13.4

- `/preflight` 登录态：只有存在网页 cookie 时才查 `/ajax/user/self`；没有网页 cookie 但有 refresh_token 时视为已登录（`loginVia=refresh_token`），修复「已登录却提示账号未登录」。
- 前端「账号未登录」提示改到「设置 → 知心画廊 → 连接 Pixiv」。

### 1.13.3

- 登录换 token 改走统一 `lib/net.mjs` 代理（`proxyUrl` / `proxyMode`）；Playwright 浏览器登录显式带 `proxy`。
- `only` 模式禁用「图片直连兜底」，防止图片绕过代理。

### 1.13.2

- 修复「测试经代理访问 Pixiv」把「Pixiv 可连通但未登录」误报为 `HTTP 200`。
- 清理 npm 的 author / repository 元数据。

### 1.13.1

- GitHub 仓库改名为 `dsh-pixiv-kindred-gallery-linux-compatible`；README / 前端加入原作者、AI 性质、未经许可二改与推荐优先使用原版的声明。

### 1.13.0

- 把内嵌刷 Pixiv 的设置面板并入知心画廊设置，移除独立设置页与第二个「刷Pixiv」工作区；代理 / ShadowRelay 设置移到画廊侧。
- 去掉 PAC 依赖：状态只做 TCP 探活；真实连通由「测试经代理访问 Pixiv」或预检验证。

## 致谢与许可

- **原作**：[`dsh-pixiv-Kindred-Gallery`](https://github.com/splanternQAQ/dsh-pixiv-Kindred-Gallery)（MIT，作者 **春灯笼 / splanternQAQ**）。**再次推荐：能使用原版时请优先使用原作者的原版**——原版在 Linux 上也能使用，只是个别桌面/图形界面相关功能在纯 headless Linux 下不兼容。
- 另整合了 [`dafayu-pixiv-duty` / `dsh-pixiv-scroll`](https://github.com/kuroshio4396/dafayu-pixiv-duty)（MIT，原作者 **kuroshio4396** 等）。原始版权与署名归各原作者所有。
- **本分支是未经原作者许可的二改插件，不是原插件的附属分支或官方分支，也未获得原作者的认可或背书**；Linux 适配、整合、重构与维护大量由 AI（LLM 编程助手）生成或修改，**可靠程度与稳定程度无法保证**，请三思后下载 / 使用并自行承担风险。
- 若原作者或权利人认为本仓库、代码或发布包侵权，请邮件联系 **514276803@qq.com**。
- 内嵌的 gifenc 等第三方组件许可见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。
- 本项目以 [MIT License](LICENSE) 发布：允许免费使用、复制、修改、合并、发布、分发与再许可，只需保留版权与许可声明。

安全问题请不要公开贴出密钥/cookie/个人数据；可通过 GitHub 私下联系维护者，或在清理敏感信息后提 issue。
