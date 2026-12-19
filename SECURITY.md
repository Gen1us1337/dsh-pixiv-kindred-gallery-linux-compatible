# 安全与隐私

## 插件会读写什么

- `~/.dsh/dsh-pixiv-Kindred-Gallery/`（可用 `DSH_HOME` 覆盖）——画廊配置、预设、评分、口味画像、缩略图与下载目录。
- `~/.dsh/pixiv-duty/` ——刷 Pixiv 的登录凭据（refresh token/web cookie）、配置、下载与缓存。
- `~/.dsh/profiles/headless/` 与 `~/.dsh/sessions/` ——报告会话使用的 headless profile 与会话；只写入当前 `DSH_HOME`。
- 你主动指定的下载目录、输出目录与临时目录。

插件读取你配置的 DSH provider / `cordis.patch.yml` 与 `.credentials.yaml` 来获得模型端点与密钥（仅在本机使用）。

## 不会做什么

- 没有遥测、统计埋点或云端同步。
- 不读取浏览器密码库、系统凭据或无关文件。
- 不会把 API 密钥、cookie 或偏好数据发到所配置的模型端点 / Pixiv 以外的地方（GitHub 更新是用户手动触发的操作）。
- release 包内不含任何个人账号数据、`gallery.json`、`.npmrc`、日志或个性化预设。

## 报告安全问题

请不要在公开 issue 中粘贴 API 密钥、cookie、`refresh_token`、`gallery.json` 或其它个人数据。优先通过 GitHub 仓库的私信/安全渠道联系维护者；提供最小复现时请使用脱敏后的日志（把 key、cookie、用户名、路径都替换成占位符）。

## 已知限制

- 插件与 DSH 运行在同一进程内，文件系统访问遵循 DSH 的权限模型，没有独立沙箱。
- `gallery.json` 在本机保存视觉端点密钥（以文件权限保护）。多人共用同一系统账号时请自行保护 `$DSH_HOME`。
- 下载目录/作品的版权与内容合规由使用者自行负责；请遵守所在地区法律与 Pixiv 服务条款。
- headless Linux 下系统剪贴板文件列表与自动重启 DSH 不可用（对应路由返回 501，属明确降级）。
