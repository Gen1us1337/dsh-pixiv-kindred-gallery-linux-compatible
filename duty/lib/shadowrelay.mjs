/**
 * ShadowRelay 本地代理助手（headless Linux 适配）。
 *
 * 事实（依据 ShadowRelay v0.2.2 源码/文档核对）：
 *   · 它是「自建单台服务器 + 域名/端口白名单」的本机 HTTP 代理（无 SOCKS、无节点池、无订阅）；
 *   · 本地代理默认 127.0.0.1:17890，仅在客户端已启动并连接服务器后才监听；
 *   · 没有切换节点 / 查询出口 IP / 轮换 IP / 刷新订阅 的控制 API；
 *   · 本地唯一的只读探活入口是 `GET/HEAD /proxy.pac`（200 = 代理已就绪）。
 *
 * 因此这里只做三件事，且**绝不启动、停止或修改 ShadowRelay**：
 *   1. 对 proxyUrl 做本机回环 TCP 探活 + 直连 HEAD /proxy.pac；
 *   2. 校验用户手动粘贴的规则 JSON（只接受 ShadowRelay 规则文件的 5 个白名单字段）；
 *   3. 把规范化后的规则快照保存在插件自己的目录（不写 ShadowRelay 的配置目录）。
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import { basename, join } from 'node:path'

export const SHADOWRELAY_DEFAULT_PROXY = 'http://127.0.0.1:17890'
export const SHADOWRELAY_RULES_FILE = 'shadowrelay-rules.json'
export const SHADOWRELAY_REQUIRED_DOMAINS = ['pixiv.net', 'pximg.net', 'pixiv.org']
export const SHADOWRELAY_REQUIRED_PORTS = [443]
const MAX_TEXT = 64 * 1024
const MAX_DOMAINS = 256
const MAX_PORTS = 64
const MAX_CIDRS = 256
const RULE_KEYS = new Set(['schemaVersion', 'kind', 'domains', 'ports', 'ipCidrs'])

const sleepFree = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** 只接受回环地址（127.0.0.0/8、::1、localhost）；不把该探针变成任意 host:port 的 SSRF 工具。 */
export function isLoopbackHost(hostname) {
  const h = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (h === 'localhost' || h === '::1') return true
  return /^127(?:\.\d{1,3}){3}$/.test(h)
}

function normalizeDomain(value) {
  return String(value || '').trim().toLowerCase()
    .replace(/^\*\./, '')
    .replace(/^\.+/, '')
    .replace(/\.+$/, '')
}

function uniquePorts(list) {
  return [...new Set(list)].sort((a, b) => a - b)
}

/**
 * 解析并校验粘贴的 ShadowRelay 规则 JSON。
 * 只接受白名单字段（schemaVersion/kind/domains/ports/ipCidrs）——client-bootstrap / client.json /
 * server.json 等含 token 或服务器信息的对象会因未知字段被拒绝。
 * 返回的错误不含原始 JSON 内容，调用方不要回显原文或写日志。
 */
export function parseShadowRelayRulesJson(text) {
  if (typeof text !== 'string' || !text.trim()) {
    return { ok: false, error: '请粘贴 ShadowRelay 的 rules.json 或导出的 shadowrelay-rules.json 内容' }
  }
  if (Buffer.byteLength(text, 'utf8') > MAX_TEXT) return { ok: false, error: '规则 JSON 过大（上限 64 KiB）' }
  let obj
  try { obj = JSON.parse(text) } catch { return { ok: false, error: '粘贴内容不是合法 JSON' } }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, error: '规则 JSON 的顶层必须是一个对象' }
  }
  const keys = Object.keys(obj)
  const unknown = keys.filter((k) => !RULE_KEYS.has(k))
  if (unknown.length) {
    const looksLikeCredentials = keys.some((k) => /token|secret|password|server|tls|auth|credential/i.test(k)) ||
      keys.includes('proxy') || keys.includes('rules')
    return {
      ok: false,
      error: looksLikeCredentials
        ? '这看起来是 ShadowRelay 的连接配置（client-bootstrap.json / client.json 之类，可能含 token 或服务器信息），不是规则文件。请不要粘贴到插件里；若令牌已暴露，请在 ShadowRelay 服务端按其流程轮换令牌并重新导入客户端。'
        : '这不像 ShadowRelay 的规则文件：只接受 domains / ports / ipCidrs（可选 schemaVersion / kind），不接受其它字段。',
    }
  }
  if (obj.schemaVersion !== undefined && obj.schemaVersion !== 1) {
    return { ok: false, error: '不支持的 schemaVersion（只接受 1）' }
  }
  if (obj.kind !== undefined && obj.kind !== 'shadowrelay-rules') {
    return { ok: false, error: '这不是 shadowrelay-rules 规则文件' }
  }
  if (!Array.isArray(obj.domains) || !Array.isArray(obj.ports)) {
    return { ok: false, error: '规则需要 domains（字符串数组）与 ports（整数数组）' }
  }
  if (obj.domains.length > MAX_DOMAINS) return { ok: false, error: `domains 太多（上限 ${MAX_DOMAINS}）` }
  if (obj.ports.length > MAX_PORTS) return { ok: false, error: `ports 太多（上限 ${MAX_PORTS}）` }
  if (obj.domains.some((x) => typeof x !== 'string')) return { ok: false, error: 'domains 必须是字符串数组' }
  const domains = [...new Set(obj.domains.map(normalizeDomain).filter(Boolean))]
  if (!domains.length) return { ok: false, error: 'domains 至少需要包含 1 个域名后缀' }
  if (!obj.ports.every((x) => Number.isInteger(x) && x >= 1 && x <= 65535)) {
    return { ok: false, error: 'ports 必须是 1–65535 的整数数组' }
  }
  const ports = uniquePorts(obj.ports)
  if (!ports.length) return { ok: false, error: 'ports 至少需要包含 1 个端口' }
  let ipCidrs = []
  if (obj.ipCidrs !== undefined) {
    if (!Array.isArray(obj.ipCidrs) || obj.ipCidrs.some((x) => typeof x !== 'string')) {
      return { ok: false, error: 'ipCidrs 必须是字符串数组（可省略）' }
    }
    if (obj.ipCidrs.length > MAX_CIDRS) return { ok: false, error: `ipCidrs 太多（上限 ${MAX_CIDRS}）` }
    ipCidrs = [...new Set(obj.ipCidrs.map((x) => x.trim()).filter(Boolean))]
  }
  return {
    ok: true,
    rules: { schemaVersion: 1, domains, ports, ipCidrs },
    summary: { domains: domains.length, ports: ports.length, ipCidrs: ipCidrs.length },
  }
}

/** 规则 r 覆盖主机 h 当且仅当 h === r 或 h 以 '.' + r 结尾；反向不成立。 */
export function isDomainCovered(domains, host) {
  const h = normalizeDomain(host)
  if (!h) return false
  return (Array.isArray(domains) ? domains : []).map(normalizeDomain).some((r) => r && (h === r || h.endsWith('.' + r)))
}

/** 规则快照覆盖检查；没有快照时 checked=false 且不产生「缺失」警告。 */
export function shadowrelayCoverage(rules) {
  const base = {
    requiredDomains: [...SHADOWRELAY_REQUIRED_DOMAINS],
    requiredPorts: [...SHADOWRELAY_REQUIRED_PORTS],
  }
  if (!rules || !Array.isArray(rules.domains) || !Array.isArray(rules.ports)) {
    return {
      ...base, checked: false, ok: null, missingDomains: [], missingPorts: [],
      warnings: ['尚未粘贴规则快照，无法核对 Pixiv 域名/端口；这不影响实际使用代理。规则只代表复制时的快照，不代表 ShadowRelay 当前生效的规则。'],
    }
  }
  const domains = rules.domains.map(normalizeDomain).filter(Boolean)
  const ports = Array.isArray(rules.ports) ? rules.ports.map(Number).filter(Number.isFinite) : []
  const missingDomains = SHADOWRELAY_REQUIRED_DOMAINS.filter((d) => !isDomainCovered(domains, d))
  const missingPorts = SHADOWRELAY_REQUIRED_PORTS.filter((p) => !ports.includes(p))
  const warnings = []
  if (missingDomains.length) warnings.push('规则快照可能未覆盖这些 Pixiv 域名：' + missingDomains.join('、'))
  if (missingPorts.length) warnings.push('规则快照缺少这些端口：' + missingPorts.join('、'))
  return {
    ...base, checked: true, ok: missingDomains.length === 0 && missingPorts.length === 0,
    missingDomains, missingPorts, warnings,
    note: '只核对用户粘贴的规则快照；不代表 ShadowRelay 当前生效规则，也不保证服务端白名单已放行。',
  }
}

export function shadowrelayRulesPath(home) {
  return join(home, SHADOWRELAY_RULES_FILE)
}

/** 读取插件自己保存的规则快照（不是 ShadowRelay 的规则文件）。 */
export function readShadowRelayRules(home) {
  try {
    const j = JSON.parse(readFileSync(shadowrelayRulesPath(home), 'utf8'))
    if (!j || typeof j !== 'object' || !Array.isArray(j.domains) || !Array.isArray(j.ports)) return null
    return {
      savedAt: String(j.savedAt || ''),
      rules: {
        schemaVersion: 1,
        domains: [...new Set(j.domains.map(normalizeDomain).filter(Boolean))],
        ports: uniquePorts(j.ports.map(Number).filter((x) => Number.isInteger(x) && x >= 1 && x <= 65535)),
        ipCidrs: Array.isArray(j.ipCidrs) ? j.ipCidrs.map(String).filter(Boolean) : [],
      },
    }
  } catch { return null }
}

/** 校验并原子保存用户粘贴的规则快照（0600）；失败时不覆盖已有文件，也不写日志。 */
export function saveShadowRelayRules(home, text) {
  const p = parseShadowRelayRulesJson(text)
  if (!p.ok) return p
  const file = shadowrelayRulesPath(home)
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now()
  try {
    mkdirSync(home, { recursive: true })
    const savedAt = new Date().toISOString()
    writeFileSync(tmp, JSON.stringify({ schemaVersion: 1, savedAt, ...p.rules }, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
    renameSync(tmp, file)
    try { chmodSync(file, 0o600) } catch { /* Windows 忽略 */ }
    return {
      ok: true, savedAt, rules: p.rules, summary: p.summary,
      coverage: shadowrelayCoverage(p.rules),
    }
  } catch (e) {
    try { if (existsSync(tmp)) unlinkSync(tmp) } catch { /* ignore */ }
    return { ok: false, error: '保存规则快照失败：' + String(e?.message ?? e).slice(0, 160) }
  }
}

/** 只清空插件自己保存的规则快照，不动 ShadowRelay。 */
export function clearShadowRelayRules(home) {
  try {
    if (existsSync(shadowrelayRulesPath(home))) unlinkSync(shadowrelayRulesPath(home))
    try { if (existsSync(shadowrelayRulesPath(home) + '.tmp')) rmSync(shadowrelayRulesPath(home) + '.tmp', { force: true }) } catch { /* ignore */ }
    return { ok: true, cleared: true }
  } catch (e) {
    return { ok: false, error: '清除规则快照失败：' + String(e?.message ?? e).slice(0, 160) }
  }
}

/** 把 proxyUrl 规整为只用于本地探活的 host/port；不接受凭据、HTTP 以外协议、非回环地址。 */
export function normalizeLocalProxyUrl(proxyUrl) {
  const raw = String(proxyUrl || '').trim()
  if (!raw) return { ok: false, error: '还没有配置 proxyUrl；请先填入 http://127.0.0.1:17890（ShadowRelay 默认地址）' }
  let u
  try { u = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `http://${raw}`) } catch {
    return { ok: false, error: 'proxyUrl 写法不对（示例：http://127.0.0.1:17890）' }
  }
  if (u.protocol !== 'http:') return { ok: false, error: 'ShadowRelay 助手只探测本地 HTTP 代理；不探测 HTTPS / SOCKS 地址' }
  if (u.username || u.password) return { ok: false, error: 'proxyUrl 不应包含用户名/密码（ShadowRelay 本地代理不需要认证）' }
  if ((u.pathname && u.pathname !== '/') || u.search || u.hash) return { ok: false, error: 'proxyUrl 只应包含协议、主机和端口，不要带路径或查询参数' }
  if (!isLoopbackHost(u.hostname)) return { ok: false, error: '只探测本机回环地址（127.0.0.1 / localhost / ::1）；当前 proxyUrl 不是本地回环' }
  const host = (String(u.hostname).toLowerCase() === 'localhost' || String(u.hostname).replace(/^\[|\]$/g, '') === '::1') ? '127.0.0.1' : u.hostname
  const port = u.port ? Number(u.port) : 80
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, error: 'proxyUrl 的端口不合法' }
  return { ok: true, host, port, proxyUrl: `http://${host}:${port}` }
}

function tcpProbe(host, port, timeoutMs) {
  return new Promise((resolve) => {
    let done = false
    const finish = (value) => { if (done) return; done = true; try { sock.destroy() } catch { /* ignore */ } resolve(value) }
    const sock = net.connect({ host, port })
    sock.setTimeout(timeoutMs, () => finish(false))
    sock.once('connect', () => finish(true))
    sock.once('error', () => finish(false))
  })
}

function httpHead(host, port, path, timeoutMs) {
  return new Promise((resolve, reject) => {
    let done = false
    const finish = (fn, value) => { if (done) return; done = true; fn(value) }
    const req = http.request({ host, port, path, method: 'HEAD', timeout: timeoutMs, headers: { accept: '*/*' } }, (res) => {
      res.resume()
      finish(resolve, Number(res.statusCode) || 0)
    })
    req.on('timeout', () => { req.destroy(new Error('timeout')) })
    req.on('error', (e) => finish(reject, e))
    req.end()
  })
}

/** 本机探活：TCP + 直连 HEAD /proxy.pac；ready 必须两者都通过。不访问 Pixiv。 */
export async function probeShadowRelay(proxyUrl, { timeoutMs = 800 } = {}) {
  const norm = normalizeLocalProxyUrl(proxyUrl)
  if (!norm.ok) {
    return { configured: Boolean(String(proxyUrl || '').trim()), proxyUrl: '', listening: false, pacOk: false, ready: false, error: norm.error }
  }
  const listening = await tcpProbe(norm.host, norm.port, timeoutMs)
  if (!listening) {
    return {
      configured: true, proxyUrl: norm.proxyUrl, listening: false, pacOk: false, ready: false,
      error: '未检测到本机代理端口在监听；请先在终端启动 shadowrelay-client 并选择开始代理（本插件不会自动启动 ShadowRelay）',
    }
  }
  try {
    const status = await httpHead(norm.host, norm.port, '/proxy.pac', timeoutMs)
    const pacOk = status === 200
    return {
      configured: true, proxyUrl: norm.proxyUrl, listening: true, pacOk, ready: pacOk,
      error: pacOk ? '' : `端口在监听，但 /proxy.pac 返回 ${status}（可能不是 ShadowRelay，或客户端尚未就绪）`,
    }
  } catch (e) {
    return {
      configured: true, proxyUrl: norm.proxyUrl, listening: true, pacOk: false, ready: false,
      error: '端口在监听，但读取 /proxy.pac 失败：' + String(e?.message ?? e).slice(0, 120),
    }
  }
}

/** 供 duty 设置路由返回的状态对象：探活 + 规则快照摘要/覆盖提示。 */
export async function shadowrelayStatus({ home, proxyUrl } = {}) {
  const probe = await probeShadowRelay(proxyUrl)
  const saved = home ? readShadowRelayRules(home) : null
  const rules = saved
    ? {
        present: true, savedAt: saved.savedAt,
        domains: saved.rules.domains, ports: saved.rules.ports, ipCidrs: saved.rules.ipCidrs,
        summary: { domains: saved.rules.domains.length, ports: saved.rules.ports.length, ipCidrs: saved.rules.ipCidrs.length },
        coverage: shadowrelayCoverage(saved.rules),
      }
    : {
        present: false, savedAt: '', domains: [], ports: [], ipCidrs: [],
        summary: { domains: 0, ports: 0, ipCidrs: 0 }, coverage: shadowrelayCoverage(null),
      }
  return {
    ok: true,
    defaultProxyUrl: SHADOWRELAY_DEFAULT_PROXY,
    ...probe,
    rules,
    at: Date.now(),
  }
}

/** 判断某路径是不是 ShadowRelay 客户端（含 realpath；仅 UX 防线，不是安全边界）。 */
export function isShadowRelayClientPath(p) {
  const raw = String(p || '').trim()
  if (!raw) return false
  const names = [raw]
  try { names.push(realpathSync(raw)) } catch { /* 文件不存在时仍按原路径名判断 */ }
  return names.some((x) => /^(shadowrelay-client|shadowrelay)(\.exe)?$/i.test(basename(x)))
}

export { sleepFree }
