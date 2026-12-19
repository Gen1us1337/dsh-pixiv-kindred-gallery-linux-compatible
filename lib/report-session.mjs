/**
 * lib/report-session.mjs —— 报告会话：面向 headless Linux 的 DSH，
 * 拉起一个 headless 会话把 preference-report.md 念出来，再把会话挂进「知心画廊」工作区。
 *
 *   1. findDshCli()          按 DSH_BIN → npm 全局包 → Node 解析 → PATH 的顺序找 CLI（只认 Linux 路径）
 *   2. ensureHeadlessProfile() 确保 ~/.dsh/profiles/headless 存在
 *   3. launchReportSession() 写 overlay、spawn（参数按数组传、绝不拼 shell 字符串）、轮询新会话并 attach
 */
import { spawn } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import yaml from 'js-yaml'

export function dshHomeDir() {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

const isFile = (p) => { try { return !!p && statSync(p).isFile() } catch { return false } }
const isDir = (p) => { try { return !!p && statSync(p).isDirectory() } catch { return false } }

function nodeBin() {
  return String(process.env.DSH_NODE || '').trim() || process.execPath
}

/**
 * 找到能用的 DSH CLI。返回 { cmd, argv, kind, source } 或 null。
 * 只面向 headless Linux：DSH_BIN → npm 全局包 → createRequire → PATH 上的 dsh。
 */
export function findDshCli() {
  const home = dshHomeDir()
  const envBin = String(process.env.DSH_BIN || '').trim()
  if (envBin && isFile(envBin)) {
    if (/\.(js|mjs|cjs)$/i.test(envBin)) return { cmd: nodeBin(), argv: [envBin], kind: 'node', source: 'DSH_BIN' }
    return { cmd: envBin, argv: [], kind: 'bin', source: 'DSH_BIN' }
  }

  /* DSH_INSTALL_DIR 可能直接指到 @deepseek-ai/dsh 包目录，也可能指到它的 node_modules 根 */
  const installDir = String(process.env.DSH_INSTALL_DIR || '').trim()
  if (installDir) {
    for (const bin of [join(installDir, 'lib', 'bin.js'), join(installDir, '@deepseek-ai', 'dsh', 'lib', 'bin.js'), join(installDir, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')]) {
      if (isFile(bin)) return { cmd: nodeBin(), argv: [bin], kind: 'node', source: 'DSH_INSTALL_DIR' }
    }
  }

  /* npm 全局包布局（Linux：系统 node / nvm / 用户级 npm prefix / pnpm） */
  const globalRoots = [
    process.env.DSH_GLOBAL_ROOT,
    process.env.npm_config_prefix ? join(process.env.npm_config_prefix, 'lib', 'node_modules') : '',
    '/usr/local/lib/node_modules',
    '/usr/lib/node_modules',
    join(homedir(), '.npm-global', 'lib', 'node_modules'),
    join(homedir(), '.local', 'lib', 'node_modules'),
    join(homedir(), '.local', 'share', 'pnpm', 'global', '5', 'node_modules'),
  ].filter(Boolean)
  for (const root of new Set(globalRoots)) {
    const bin = join(root, '@deepseek-ai', 'dsh', 'lib', 'bin.js')
    if (isFile(bin)) return { cmd: nodeBin(), argv: [bin], kind: 'node', source: 'global:' + root }
  }
  const dshModule = (() => {
    try {
      return createRequire(join(home, 'package.json')).resolve('@deepseek-ai/dsh/package.json')
    } catch { return '' }
  })()
  if (dshModule) {
    const bin = join(dirname(dshModule), 'lib', 'bin.js')
    if (isFile(bin)) return { cmd: nodeBin(), argv: [bin], kind: 'node', source: 'resolved' }
  }

  /* PATH 上的 dsh（npm 全局 bin） */
  for (const dir of String(process.env.PATH || '').split(':').filter(Boolean)) {
    const f = join(dir, 'dsh')
    if (isFile(f)) return { cmd: f, argv: [], kind: 'bin', source: 'PATH' }
  }
  return null
}

/** 确保 headless profile 存在（没有 package.json 就建一份最小的 bundles 列表） */
export function ensureHeadlessProfile({ home = dshHomeDir(), log = () => {} } = {}) {
  const dir = join(home, 'profiles', 'headless')
  const pkgFile = join(dir, 'package.json')
  const ymlFile = join(dir, 'cordis.yml')
  try {
    if (existsSync(pkgFile)) return { ok: true, dir, created: false }
    mkdirSync(dir, { recursive: true })
    mkdirSync(join(dir, 'node_modules'), { recursive: true })
    if (!existsSync(pkgFile)) {
      const pkg = {
        name: 'dsh-profile-headless',
        private: true,
        dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless'] } },
      }
      writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + '\n', 'utf8')
    }
    if (!existsSync(ymlFile)) writeFileSync(ymlFile, '# dsh profile root — 报告会话专用（由画廊自动创建）\n[]\n', 'utf8')
    log('已创建 headless profile：' + dir)
    return { ok: true, dir, created: true }
  } catch (e) {
    log('创建 headless profile 失败：' + String(e?.message ?? e))
    return { ok: false, dir, created: false, error: String(e?.message ?? e) }
  }
}

function readYamlFile(f, fallback = null) {
  try { return yaml.load(readFileSync(f, 'utf8')) ?? fallback } catch { return fallback }
}

/**
 * 组装 overlay：启用凭证、禁用会乱写文件的工具，并尽量复用当前 profile 的模型提供方。
 * headless profile 自己没有 llm-pi-ai 的 providers → 只改 agent-default-model 会 NO_ADAPTER。
 */
export function buildReportOverlay({ home = dshHomeDir(), profile = process.env.DSH_PROFILE || '' } = {}) {
  const entries = [
    { id: 'credentials', disabled: false },
    { id: 'authorization', disabled: false },
    { id: 'deepseek-account', disabled: false },
    { id: 'tool-bash', disabled: true },
    { id: 'tool-pwsh', disabled: true },
    { id: 'tool-web', disabled: true },
    { id: 'tool-fs-search', disabled: true },
    { id: 'tool-fs', config: { read: true, readImage: false, write: false, edit: false } },
  ]
  /* 从当前 profile 的补丁层找 llm-pi-ai providers 与默认模型（桌面 / web 都适用） */
  let providers = null
  let pick = null
  try {
    const profDir = join(home, 'profiles', String(profile || 'desktop'))
    const patch = readYamlFile(join(profDir, 'cordis.patch.yml'), [])
    for (const row of Array.isArray(patch) ? patch : []) {
      if (!row || typeof row !== 'object') continue
      if (row.name === '@deepseek-ai/dsh-llm-pi-ai' && row.config && row.config.providers && typeof row.config.providers === 'object') {
        providers = row.config.providers
      }
      if (row.id === 'agent-default-model' && row.config && row.config.provider && row.config.model) {
        pick = { provider: String(row.config.provider), model: String(row.config.model) }
      }
    }
  } catch { /* 没读到就走环境变量兜底 */ }
  if (providers && Object.keys(providers).length) {
    entries.push({ id: 'llm-pi-ai', config: { providers } })
    if (pick) entries.push({ id: 'agent-default-model', config: pick })
  } else {
    /* 没读到 pi-ai provider：如果凭证里有 SILICONFLOW_API_KEY，按提示词里的兜底加一个硅基 provider */
    let keys = {}
    try { keys = yaml.load(readFileSync(join(home, '.credentials.yaml'), 'utf8'))?.refs || {} } catch { /* 没凭证文件 */ }
    const sfKey = keys.SILICONFLOW_API_KEY || process.env.SILICONFLOW_API_KEY
    if (sfKey) {
      entries.push({
        id: 'llm-pi-ai',
        config: {
          providers: {
            siliconflow: {
              displayName: '硅基流动',
              apiKeyEnv: 'SILICONFLOW_API_KEY',
              api: 'openai-completions',
              baseURL: 'https://api.siliconflow.cn/v1',
              models: [
                { id: 'deepseek-ai/DeepSeek-V4.1-Flash', name: 'deepseek-ai/DeepSeek-V4.1-Flash' },
                { id: 'Qwen/Qwen3-VL-30B-A3B-Instruct', name: 'Qwen/Qwen3-VL-30B-A3B-Instruct' },
              ],
            },
          },
        },
      })
      entries.push({ id: 'agent-default-model', config: { provider: 'siliconflow', model: 'deepseek-ai/DeepSeek-V4.1-Flash' } })
    } else if (pick) {
      entries.push({ id: 'agent-default-model', config: pick })
    }
  }
  return entries
}

const REPORT_PROMPT = [
  '读取本工作区里的 preference-report.md（口味画像报告），用 AGENTS.md 里的大肥鱼人设，把最关键的内容讲给主人听。',
  '',
  '语气要求（很重要，别写成客服汇报）：',
  '· 有点嫌弃、有点别扭：看到这些图会先皱一下眉、嘟囔一句「这、这也太……」然后还是认真看完。',
  '· 嘴上嫌弃、心里认命：「没办法，谁叫你是我主人呢」「行吧行吧，我记着了」这种，是无奈又服软的口气。',
  '· 会害臊：说到色气、被寄生之类的画面时，可以抓围裙角、小声一点、话说一半停一下（例：（揪住围裙角）这种真的可以吗…）。',
  '· 不许说教、不许评价主人品味对错，也不许用「作为一个人工智能」「有什么可以帮你」这类话。',
  '· 可以说一两句自己的小情绪（不太想承认自己看懂了、又忍不住点评哪个画师画得好）。',
  '',
  '内容要求：',
  '· 8–14 行，先说画风，再说「主人喜欢看什么」（情节、题材、关系），最后点一两个重点画师。',
  '· 结尾问一句要不要展开哪一段，语气要像不情愿但已经在动手了。',
  '· 不要整篇复读，不要修改任何文件。',
].join('\n')

function listSessionIds(home) {
  const out = []
  const root = join(home, 'sessions')
  try {
    for (const cwd of readdirSync(root, { withFileTypes: true })) {
      if (!cwd.isDirectory()) continue
      const dir = join(root, cwd.name)
      let kids = []
      try { kids = readdirSync(dir, { withFileTypes: true }) } catch { continue }
      for (const k of kids) {
        if (!k.isDirectory()) continue
        if (!/^(session-|fish-soul-)/.test(k.name)) continue
        let mt = 0
        try { mt = statSync(join(dir, k.name)).mtimeMs } catch { /* ignore */ }
        out.push({ id: k.name, at: mt })
      }
    }
  } catch { /* 没有 sessions 目录（第一次启动） */ }
  return out
}

/** 这个会话 id 还在不在 ~/.dsh/sessions 里（会话被用户删掉后就不能再 --session-id 了） */
export function hasSession(sessionId, home = dshHomeDir()) {
  const id = String(sessionId || '').trim()
  if (!id) return false
  return listSessionIds(home).some((s) => String(s.id) === id)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * 拉起报告会话。参数：
 *   home    画廊工作区目录（cwd 与会话落盘都在这；overlay 也写这里）
 *   log     日志函数
 *   attach  async (sessionId) => boolean  —— 把新会话挂进工作区
 *   waitMs  等新会话落盘的最长时间（默认 45 秒）
 *   sessionId 之前存下来的固定报告会话 id：存在就 --session-id 复用（不再新建会话），
 *             不存在（第一次 / 被删了）才新建一个。
 */
export async function launchReportSession({ home, log = () => {}, attach, waitMs = 45000, sessionId = '', spawnImpl = spawn } = {}) {
  if (!home) return { ok: false, note: '缺少画廊工作区目录' }
  const cli = findDshCli()
  if (!cli) {
    return {
      ok: false,
      note: '找不到 dsh CLI：可设 DSH_BIN，或确认已用 npm 全局安装 @deepseek-ai/dsh（dsh 在 PATH 上）',
    }
  }
  const prof = ensureHeadlessProfile({ home: dshHomeDir(), log })
  if (!prof.ok) return { ok: false, note: 'headless profile 不可用：' + (prof.error || '未知') }

  const overlayPath = join(home, 'report-session-overlay.yml')
  try {
    writeFileSync(overlayPath, '# 知心画廊：报告会话用的覆盖层（1.9.0 自动生成）\n' + yaml.dump(buildReportOverlay({ home: dshHomeDir() }), { noRefs: true, lineWidth: 120 }), 'utf8')
  } catch (e) {
    return { ok: false, note: `写覆盖层失败：${String(e?.message ?? e).slice(0, 140)}` }
  }

  const sessions = listSessionIds(dshHomeDir())
  const before = new Set(sessions.map((s) => s.id))
  const wantSessionId = String(sessionId || '').trim()
  const reuseId = wantSessionId && sessions.some((s) => String(s.id) === wantSessionId) ? wantSessionId : ''
  const outLog = join(home, 'report-session.log')
  let fd = -1
  try { fd = openSync(outLog, 'a') } catch { /* 没有日志也能跑 */ }
  let child
  try {
    /* --profile / --patch 是启动器的参数；--session-id 是 headless 应用的参数，必须排在 task 之前。
       有固定会话时加上 --session-id：headless 会以「adopt persisted Session」的方式把这一轮追加到旧会话，
       不会再新建 session id。 */
    const args = [...cli.argv, '--profile', 'headless', '--patch', overlayPath]
    if (reuseId) args.push('--session-id', reuseId)
    args.push(REPORT_PROMPT)
    child = spawnImpl(cli.cmd, args, {
      cwd: home,
      env: { ...process.env, PYTHONUTF8: '1' },
      shell: false,
      detached: true,
      stdio: ['ignore', fd >= 0 ? fd : 'ignore', fd >= 0 ? fd : 'ignore'],
    })
    child.on('error', (e) => { try { log('报告会话进程出错：' + String(e?.message ?? e).slice(0, 160)) } catch { /* ignore */ } })
    child.unref()
  } catch (e) {
    if (fd >= 0) { try { closeSync(fd) } catch { /* ignore */ } }
    return { ok: false, note: `起会话失败：${String(e?.message ?? e).slice(0, 140)}` }
  }
  if (fd >= 0) { try { closeSync(fd) } catch { /* ignore */ } }
  if (reuseId) {
    /* 固定会话：不等新会话落盘。把它挂进工作区（若之前已经挂过，attach 可能报已存在，忽略即可）。 */
    let attached = false
    try { attached = Boolean(await attach?.(reuseId)) } catch (e) { log('复用报告会话的挂载检查失败（不影响发送）：' + String(e?.message ?? e).slice(0, 120)) }
    log(`复用固定报告会话：${reuseId}（pid=${child.pid}，未新建会话）`)
    return { ok: true, sessionId: reuseId, reused: true, attached, pid: child.pid }
  }
  log(`已拉起新的报告会话：pid=${child.pid}（${cli.source}；输出见 report-session.log）`)
  return await waitForSession({ home: dshHomeDir(), log, attach, waitMs, before, pid: child.pid })
}

/** 轮询新出现并落盘的会话 id；成功的第一个会交给 attach（重试 6 次） */
export async function waitForSession({ home = dshHomeDir(), log = () => {}, attach, waitMs = 45000, before = new Set(), pid = 0 } = {}) {
  const deadline = Date.now() + Math.max(3000, Number(waitMs) || 45000)
  let tried = ''
  while (Date.now() < deadline) {
    await sleep(1500)
    const fresh = listSessionIds(home)
      .filter((s) => !before.has(s.id))
      .sort((a, b) => (b.at || 0) - (a.at || 0))
    const pick = fresh[0]
    if (!pick || pick.id === tried) continue
    tried = pick.id
    let attached = false
    for (let k = 0; k < 6; k++) {
      try {
        attached = Boolean(await attach?.(String(pick.id)))
        if (attached) break
      } catch (e) {
        log('挂进工作区第 ' + (k + 1) + ' 次失败：' + String(e?.message ?? e).slice(0, 120))
      }
      await sleep(1500)
    }
    if (attached) log('报告会话已挂进工作区：' + pick.id)
    return { ok: true, sessionId: String(pick.id), reused: false, attached, pid }
  }
  return { ok: false, pid, note: '会话进程已起，但没等到新会话落盘；看看 report-session.log 里有没有报错' }
}

export { REPORT_PROMPT }
