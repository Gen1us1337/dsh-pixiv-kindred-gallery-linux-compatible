# 安全与隐私

## 插件会读写什么

- `~/.dsh/dsh-pixiv-Kindred-Gallery/`（可用 `DSH_HOME` 覆盖）——画廊配置、预设、评分、口味画像、缩略图与下载目录。
- `gallery.json` 里的 `privateFavoriteTags` 是旧喜爱标签的本地隔离名单；这些标签不会写进导出的偏好预设（`另存为当前预设`）。
- `~/.dsh/pixiv-duty/` ——刷 Pixiv 的登录凭据（refresh token/web cookie）、配置、下载与缓存。
- `~/.dsh/profiles/headless/` 与 `~/.dsh/sessions/` ——报告会话使用的 headless profile 与会话；只写入当前 `DSH_HOME`。
- 你主动指定的下载目录、输出目录与临时目录。
- 用户手动粘贴的 ShadowRelay 规则快照（可选）：只把规范化后的 `{schemaVersion, savedAt, domains, ports, ipCidrs}` 写到插件自己的 `~/.dsh/pixiv-duty/shadowrelay-rules.json`（0600）。不会写 ShadowRelay 的 `~/.config/shadowrelay` / `%APPDATA%\\ShadowRelay`，不读取其 `client.json` / `secrets`。
- ShadowRelay v0.3.0 控制连接（可选）：只把 `{host, port, tlsCertSha256, token, clientId, savedAt}` 写入插件自己的 `~/.dsh/pixiv-duty/shadowrelay-control.json`（0600，原子写）。不读取/不写入 ShadowRelay 的 `client.json` / `secrets/client.token` / `server.json`；令牌只经 TLS 1.3（自签证书按 DER SHA-256 指纹固定）发往用户填写的服务器，不回显、不写日志。

插件读取你配置的 DSH provider / `cordis.patch.yml` 与 `.credentials.yaml` 来获得模型端点与密钥（仅在本机使用）。

## 不会做什么

- 没有遥测、统计埋点或云端同步。
- 不读取浏览器密码库、系统凭据或无关文件。
- 不会把 API 密钥、cookie 或偏好数据发到所配置的模型端点 / Pixiv 以外的地方（GitHub 更新是用户手动触发的操作）。
- release 包内不含任何个人账号数据、`gallery.json`、`.npmrc`、日志或个性化预设。
- 代理助手只对 `proxyUrl` 的**本机回环 HTTP** 端口做 TCP 监听探活；headless Linux 不使用 PAC/浏览器，不访问任意主机，不访问 Pixiv（真正的连通测试是用户显式点击「测试经代理访问 Pixiv」或跑一轮前预检）。只有用户显式点击「保存并读取服务器 / 读取服务器状态 / 把缺失的 Pixiv 域名加到服务器」时，才用保存的连接信息调用 ShadowRelay v0.3.0 Control API（hello / config.get / rules.list / channels.list / rules.add）；不后台轮询、不订阅 rules.changed、不改端口 / IP CIDR / 模式等服务器配置。
- 规则 JSON 采用顶层白名单，拒绝 `client-bootstrap.json` / `client.json` 等含 token 或服务器信息的文件；拒绝时不回显原 JSON、不写盘、不写日志。若 token 已暴露，请在 ShadowRelay 服务端轮换。
- 控制 API 只接受自签证书 DER SHA-256 指纹完全匹配的服务器；指纹不匹配、令牌错误或连接失败会在设置页显示错误，且错误信息不包含令牌。

## 报告安全问题

本分支的唯一反馈入口：[GitHub Issues](https://github.com/Gen1us1337/dsh-pixiv-kindred-gallery-linux-compatible/issues)。请不要在公开 issue 中粘贴 API 密钥、cookie、`refresh_token`、`gallery.json`、个人喜爱标签 / XP 或其它个人数据；提供最小复现时请使用脱敏后的日志（把 key、cookie、用户名、路径都替换成占位符）。

本分支是**未经原作者许可的二改插件，不是原插件的附属 / 官方分支**；AI 生成与修改的代码可靠程度和稳定程度无法保证，请三思后使用。若原作者或权利人认为本仓库 / 发布包侵权，请邮件联系 **514276803@qq.com**。

## 已知限制

- 插件与 DSH 运行在同一进程内，文件系统访问遵循 DSH 的权限模型，没有独立沙箱。
- `gallery.json` 在本机保存视觉端点密钥（以文件权限保护）。多人共用同一系统账号时请自行保护 `$DSH_HOME`。
- 下载目录/作品的版权与内容合规由使用者自行负责；请遵守所在地区法律与 Pixiv 服务条款。
- headless Linux 下系统剪贴板文件列表与自动重启 DSH 不可用（对应路由返回 501，属明确降级）。
