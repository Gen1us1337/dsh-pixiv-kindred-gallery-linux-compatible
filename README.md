# Pixiv 知心画廊（DSH · headless Linux）

给 [DeepSeek Harness（DSH）](https://github.com/deepseek-ai/deepseek-harness) 用的本地 Pixiv 画廊插件：**跑一轮 → 看图精挑 → 打分 → 收进作品库 → 学你的口味**。刷 Pixiv 的搜索、登录、预览与保存能力（原 `dsh-pixiv-scroll` / `dafayu-pixiv-duty`）已经内嵌在 `duty/`，不需要再单独安装插件。

- npm：`dsh-pixiv-kindred-gallery-linux-compatible`
- GitHub：<https://github.com/Gen1us1337/dsh-pixiv-kindred-gallery>
- 当前版本：**1.11.1**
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
dsh plugin --profile web add dsh-pixiv-kindred-gallery-linux-compatible@1.11.1
```

然后重启 DSH（有 systemd 就 `systemctl restart <你的 dsh 服务>`，或在终端重新运行 `dsh web`）。重启后：设置里出现「Pixiv 知心画廊」与「刷 Pixiv」，侧栏出现「知心画廊」工作区与入口。

也可以从源码安装（开发/本地修改）：

```bash
git clone https://github.com/Gen1us1337/dsh-pixiv-kindred-gallery.git
dsh plugin --profile web add link:/path/to/dsh-pixiv-kindred-gallery
```

升级：`dsh plugin --profile web add dsh-pixiv-kindred-gallery-linux-compatible@latest`，然后重启 DSH，并刷新页面以加载新的 `client.js`。

## 快速开始

1. **登录 Pixiv**：设置 → 刷Pixiv / 连接 Pixiv。headless 服务器建议手贴 `refresh_token`；浏览器登录需要本机 Chrome/Chromium 与可用的显示（`PIXIV_LOGIN_HEADLESS=1` 可配合已登录的 CDP 浏览器）。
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
npm test               # 6 套自测全部通过
node --check index.js
node --check client.js
node tools/merge-duty-client.mjs   # 改过 duty/client.js 后重新合并
```

当前测试：`selftest.mjs`、`tests/merged.test.mjs`、`tests/routes.test.mjs`、`tests/vision-backend.test.mjs`、`tests/report-delivery.test.mjs`、`tests/linux-only.test.mjs`。另可运行 `node duty/selfcheck.mjs`（153 项）。

## 致谢与许可

- 基于原 `dsh-pixiv-Kindred-Gallery`（MIT，作者春灯笼）与 `dafayu-pixiv-duty` / `dsh-pixiv-scroll`（MIT）整合，并做了 headless Linux 适配与大量重构。原始版权归原作者所有。
- 内嵌的 gifenc 等第三方组件许可见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。
- 本项目以 [MIT License](LICENSE) 发布：允许免费使用、复制、修改、合并、发布、分发与再许可，只需保留版权与许可声明。

安全问题请不要公开贴出密钥/cookie/个人数据；可通过 GitHub 私下联系维护者，或在清理敏感信息后提 issue。
