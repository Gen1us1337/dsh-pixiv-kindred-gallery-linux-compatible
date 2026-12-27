/**
 * ShadowRelay v0.3.0 服务器 Control API 客户端（Node，仅画廊设置里的可选管理面板使用）。
 *
 * 协议来源（ShadowRelay v0.3.0 / main 1811613）：
 *   - 同一 TLS 1.3 端口按首帧类型分流；API 帧为 version=1, type=10/11/12, u16 length, JSON payload
 *   - 请求信封 {id,op,token,args,clientId}；响应 {id,ok,data,error}；事件 {event,data}
 *   - 支持 ops：hello / ping / rules.list / rules.add / rules.remove / config.get / channels.list
 *   - 规则与网络配置以服务器为唯一真源；rules.add/remove 只改域名（端口/IP CIDR 仍由服务器控制台管理）
 *   - 证书为自签，按 DER SHA-256 指纹固定；令牌只经 TLS 发送，不写日志
 *
 * 这里刻意不读取 ShadowRelay 的 client.json / secrets / server.json；连接信息由画廊设置写入自己的
 * `$DSH_HOME/pixiv-duty/shadowrelay-control.json`（0600）。画廊不会改 ShadowRelay 的配置文件。
 */
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import tls from 'node:tls'
import { join } from 'node:path'
import { SHADOWRELAY_REQUIRED_DOMAINS, SHADOWRELAY_REQUIRED_PORTS, isDomainCovered } from '../duty/lib/shadowrelay.mjs'

export const CONTROL_DEFAULT_CLIENT_ID = 'pixiv-gallery'
export const CONTROL_PROTOCOL_VERSION = 1
export const CONTROL_TYPE_API_REQUEST = 10
export const CONTROL_TYPE_API_RESPONSE = 11
export const CONTROL_TYPE_API_EVENT = 12
export const CONTROL_MAX_API_PAYLOAD = 32768
const CONTROL_FILE = 'shadowrelay-control.json'

function controlCoverage(rules) {
  const checked = Boolean(rules && Array.isArray(rules.domains) && Array.isArray(rules.ports))
  const domains = checked ? rules.domains : []
  const ports = checked ? rules.ports.map(Number).filter(Number.isFinite) : []
  const missingDomains = SHADOWRELAY_REQUIRED_DOMAINS.filter((d) => !isDomainCovered(domains, d))
  const missingPorts = SHADOWRELAY_REQUIRED_PORTS.filter((p) => !ports.includes(p))
  const warnings = checked ? [] : ['服务器没有返回 rules.list 快照']
  if (missingDomains.length) warnings.push('服务器规则未覆盖这些 Pixiv 域名：' + missingDomains.join('、'))
  if (missingPorts.length) warnings.push('服务器规则缺少这些端口：' + missingPorts.join('、') + '（控制 API 不能改端口，请在服务器控制台处理）')
  return {
    requiredDomains: [...SHADOWRELAY_REQUIRED_DOMAINS], requiredPorts: [...SHADOWRELAY_REQUIRED_PORTS],
    checked, ok: checked ? missingDomains.length === 0 && missingPorts.length === 0 : null,
    missingDomains, missingPorts, warnings,
    note: '来自服务器 rules.list 的实时快照；端口 / IP CIDR / 默认模式 / allowGlobal 由服务器控制台或服务端配置管理。',
  }
}

export class ShadowRelayControlError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'ShadowRelayControlError'
    this.code = String(code || 'CONTROL_ERROR')
  }
}

/** 与 ShadowRelay Hashes.normalizeFingerprint 一致：去空格/冒号/短横线、转小写、必须 64 hex。 */
export function normalizeControlFingerprint(raw) {
  const hex = String(raw ?? '').replace(/[:\s-]/g, '').toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new ShadowRelayControlError('BAD_FINGERPRINT', '证书指纹应为 SHA-256 的 64 位十六进制字符')
  return hex
}

export function validateControlConnection(raw) {
  const host = String(raw?.host || '').trim()
  if (!host) throw new ShadowRelayControlError('BAD_HOST', 'ShadowRelay 服务器地址不能为空')
  if (/[\s/\\]/.test(host) || /^[a-z]+:\/\//i.test(host) || host.includes('?')) {
    throw new ShadowRelayControlError('BAD_HOST', 'ShadowRelay 服务器地址只填主机名或 IP（不要带 http://、路径或端口）')
  }
  const port = Number(raw?.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ShadowRelayControlError('BAD_PORT', 'ShadowRelay 服务器端口应为 1–65535 的整数')
  const tlsCertSha256 = normalizeControlFingerprint(raw?.tlsCertSha256)
  const token = String(raw?.token || '').trim()
  if (token.length < 16 || token.length > 512) throw new ShadowRelayControlError('BAD_TOKEN', '客户端令牌长度应为 16–512 个字符')
  let clientId = String(raw?.clientId || CONTROL_DEFAULT_CLIENT_ID).trim() || CONTROL_DEFAULT_CLIENT_ID
  if (clientId.length > 64 || /[\s\x00-\x1f\x7f]/.test(clientId)) throw new ShadowRelayControlError('BAD_CLIENT_ID', 'clientId 不能含空白/控制字符，且不超过 64 个字符')
  return { host, port, tlsCertSha256, token, clientId }
}

/** Node 帧：version(1) type(1) length(u16 be) payload；API 帧上限固定 32 KiB。 */
export function encodeControlFrame(type, payload) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload ?? ''), 'utf8')
  if (![CONTROL_TYPE_API_REQUEST, CONTROL_TYPE_API_RESPONSE, CONTROL_TYPE_API_EVENT].includes(type)) {
    throw new ShadowRelayControlError('BAD_FRAME', '只支持 API 请求/响应/事件帧（10/11/12）')
  }
  if (body.length > CONTROL_MAX_API_PAYLOAD) throw new ShadowRelayControlError('FRAME_TOO_LARGE', 'API 帧超过 32 KiB 上限')
  const head = Buffer.allocUnsafe(4)
  head[0] = CONTROL_PROTOCOL_VERSION; head[1] = type; head.writeUInt16BE(body.length, 2)
  return Buffer.concat([head, body])
}

/** 解析一条或多条 API 帧；返回 {frames:[{type,payload}], rest}，不完整帧留在 rest。 */
export function decodeControlFrames(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input)
  const frames = []
  let off = 0
  while (buf.length - off >= 4) {
    if (buf[off] !== CONTROL_PROTOCOL_VERSION) throw new ShadowRelayControlError('BAD_FRAME', 'ShadowRelay 控制帧版本不匹配')
    const type = buf[off + 1]
    if (![CONTROL_TYPE_API_RESPONSE, CONTROL_TYPE_API_EVENT, CONTROL_TYPE_API_REQUEST].includes(type)) {
      throw new ShadowRelayControlError('BAD_FRAME', '收到非 API 帧（type=' + type + '）')
    }
    const len = buf.readUInt16BE(off + 2)
    if (len > CONTROL_MAX_API_PAYLOAD) throw new ShadowRelayControlError('BAD_FRAME', 'ShadowRelay 控制帧超过 32 KiB 上限')
    if (buf.length - off < 4 + len) break
    frames.push({ type, payload: buf.subarray(off + 4, off + 4 + len) })
    off += 4 + len
  }
  return { frames, rest: buf.subarray(off) }
}

/**
 * 一条持久 TLS 1.3 控制连接。可并发 call（按 id 匹配），响应前的广播事件被收集在 events 中。
 * 调用方须调用 close()；本模块不会打印或保存 token。
 */
export class ShadowRelayControlClient {
  constructor(config, { connectTimeoutMs = 8000, requestTimeoutMs = 12000 } = {}) {
    this.cfg = validateControlConnection(config)
    this.connectTimeoutMs = connectTimeoutMs
    this.requestTimeoutMs = requestTimeoutMs
    this.socket = null
    this.connected = false
    this.closed = false
    this.nextId = 1
    this.buffer = Buffer.alloc(0)
    this.pending = new Map()
    this.events = []
  }

  _rejectPending(err) {
    for (const p of this.pending.values()) {
      try { clearTimeout(p.timer) } catch { /* ignore */ }
      try { p.reject(err) } catch { /* ignore */ }
    }
    this.pending.clear()
  }

  _onClosed(err) {
    this.connected = false
    const e = err instanceof ShadowRelayControlError ? err : new ShadowRelayControlError('CONNECTION_CLOSED', err?.message || 'ShadowRelay 控制连接已关闭')
    this._rejectPending(e)
  }

  async connect() {
    if (this.socket && this.connected) return this
    if (this.closed) throw new ShadowRelayControlError('CLOSED', 'ShadowRelay 控制连接已关闭')
    const { host, port, tlsCertSha256 } = this.cfg
    await new Promise((resolve, reject) => {
      let settled = false
      const finish = (err) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (err) { try { socket.destroy() } catch { /* ignore */ } reject(err) } else resolve()
      }
      const socket = tls.connect({
        host, port,
        rejectUnauthorized: false,
        minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3',
        ...(net.isIP(host) ? {} : { servername: host }),
      })
      const timer = setTimeout(() => finish(new ShadowRelayControlError('CONNECT_TIMEOUT', `连接 ShadowRelay 服务器超时（${host}:${port}）`)), this.connectTimeoutMs)
      const onError = (e) => finish(new ShadowRelayControlError('CONNECT_FAILED', `无法连接 ShadowRelay 控制端口 ${host}:${port}：${String(e?.message ?? e).slice(0, 160)}`))
      socket.once('error', onError)
      socket.once('close', () => { if (!settled) finish(new ShadowRelayControlError('CONNECTION_CLOSED', 'ShadowRelay 控制连接在握手前关闭')) })
      socket.once('secureConnect', () => {
        try {
          const cert = socket.getPeerCertificate(true)
          const raw = cert && cert.raw
          if (!raw) throw new ShadowRelayControlError('CERT_MISSING', 'ShadowRelay 服务器未提供证书')
          const actual = createHash('sha256').update(raw).digest('hex')
          if (actual !== tlsCertSha256) {
            throw new ShadowRelayControlError('CERT_MISMATCH', `服务器证书指纹不匹配：期望 ${tlsCertSha256.slice(0, 12)}…，实际 ${actual.slice(0, 12)}…`)
          }
          socket.removeListener('error', onError)
          socket.setTimeout(0)
          socket.setNoDelay?.(true)
          this.socket = socket
          this.connected = true
          this.buffer = Buffer.alloc(0)
          socket.on('data', (chunk) => this._onData(chunk))
          socket.on('error', (e) => { this._onClosed(e); try { socket.destroy() } catch { /* ignore */ } })
          socket.on('close', () => { this._onClosed(new ShadowRelayControlError('CONNECTION_CLOSED', 'ShadowRelay 控制连接已关闭')) })
          finish()
        } catch (e) { finish(e) }
      })
    })
    return this
  }

  _onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk])
    let decoded
    try { decoded = decodeControlFrames(this.buffer) } catch (e) { this._onClosed(e); this.close(); return }
    this.buffer = decoded.rest
    for (const frame of decoded.frames) {
      let msg
      try { msg = JSON.parse(frame.payload.toString('utf8')) } catch { continue }
      if (frame.type === CONTROL_TYPE_API_EVENT) {
        this.events.push(msg)
        continue
      }
      if (frame.type !== CONTROL_TYPE_API_RESPONSE) continue
      const id = Number(msg?.id)
      const p = this.pending.get(id)
      if (!p) continue
      this.pending.delete(id); clearTimeout(p.timer)
      if (msg.ok) p.resolve(msg.data ?? {})
      else p.reject(new ShadowRelayControlError(msg.error?.code || 'API_ERROR', msg.error?.message || msg.error?.code || 'ShadowRelay 控制 API 返回错误'))
    }
  }

  async call(op, args = {}) {
    if (this.closed) throw new ShadowRelayControlError('CLOSED', 'ShadowRelay 控制连接已关闭')
    if (!this.connected) await this.connect()
    const id = this.nextId++
    const payload = Buffer.from(JSON.stringify({
      id, op: String(op || ''), token: this.cfg.token,
      args: args && typeof args === 'object' ? args : {},
      clientId: this.cfg.clientId,
    }), 'utf8')
    if (payload.length > CONTROL_MAX_API_PAYLOAD) throw new ShadowRelayControlError('FRAME_TOO_LARGE', 'API 请求超过 32 KiB 上限')
    const frame = encodeControlFrame(CONTROL_TYPE_API_REQUEST, payload)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new ShadowRelayControlError('REQUEST_TIMEOUT', `ShadowRelay 控制 API ${op} 超时`))
      }, this.requestTimeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.socket.write(frame, (e) => {
          if (!e) return
          const p = this.pending.get(id)
          if (!p) return
          this.pending.delete(id); clearTimeout(timer)
          reject(new ShadowRelayControlError('WRITE_FAILED', '发送 ShadowRelay 控制请求失败：' + String(e?.message ?? e).slice(0, 120)))
        })
      } catch (e) {
        this.pending.delete(id); clearTimeout(timer)
        reject(new ShadowRelayControlError('WRITE_FAILED', '发送 ShadowRelay 控制请求失败：' + String(e?.message ?? e).slice(0, 120)))
      }
    })
  }

  close() {
    this.closed = true
    this.connected = false
    try { this.socket?.destroy() } catch { /* ignore */ }
    this._rejectPending(new ShadowRelayControlError('CLOSED', 'ShadowRelay 控制连接已关闭'))
  }
}

/** 读取服务器 hello / config.get / rules.list / channels.list；只读，不修改服务器。 */
export async function shadowRelayControlStatus(config, { timeoutMs = 12000 } = {}) {
  const c = new ShadowRelayControlClient(config, { requestTimeoutMs: timeoutMs })
  try {
    await c.connect()
    const t0 = Date.now()
    const hello = await c.call('hello', {})
    const latencyMs = Date.now() - t0
    const cfg = await c.call('config.get', {})
    const rules = await c.call('rules.list', {})
    const ch = await c.call('channels.list', {})
    return {
      ok: true, latencyMs, hello, config: cfg, rules,
      channels: Array.isArray(ch?.channels) ? ch.channels : [],
      coverage: controlCoverage(rules),
      at: Date.now(),
    }
  } finally { c.close() }
}

/** 只通过 rules.add(domain) 补齐缺失的 Pixiv 后缀；端口/CIDR/模式等只读，不改。 */
export async function ensureShadowRelayPixivRules(config, { timeoutMs = 12000 } = {}) {
  const c = new ShadowRelayControlClient(config, { requestTimeoutMs: timeoutMs })
  try {
    await c.connect()
    let rules = await c.call('rules.list', {})
    const added = []
    for (const domain of SHADOWRELAY_REQUIRED_DOMAINS) {
      if (isDomainCovered(rules?.domains, domain)) continue
      const res = await c.call('rules.add', { domain })
      rules = { rulesVersion: res.rulesVersion, domains: res.domains, ports: res.ports, ipCidrs: res.ipCidrs }
      if (res.added) added.push(domain)
    }
    const cfg = await c.call('config.get', {})
    const ch = await c.call('channels.list', {})
    return {
      ok: true, added, rules, config: cfg,
      channels: Array.isArray(ch?.channels) ? ch.channels : [],
      coverage: controlCoverage(rules), at: Date.now(),
    }
  } finally { c.close() }
}

/* ── 画廊本地控制连接配置（不含任何 ShadowRelay 的配置文件） ── */

export function shadowRelayControlPath(home) {
  return join(home, CONTROL_FILE)
}

export function readShadowRelayControlConfig(home) {
  try {
    const raw = JSON.parse(readFileSync(shadowRelayControlPath(home), 'utf8'))
    return validateControlConnection(raw)
  } catch { return null }
}

export function publicShadowRelayControlConfig(home) {
  const c = readShadowRelayControlConfig(home)
  if (!c) {
    return { configured: false, host: '', port: '', tlsCertSha256: '', clientId: CONTROL_DEFAULT_CLIENT_ID, tokenSaved: false, savedAt: '' }
  }
  let savedAt = ''
  try { savedAt = String(JSON.parse(readFileSync(shadowRelayControlPath(home), 'utf8')).savedAt || '') } catch { /* ignore */ }
  return {
    configured: true, host: c.host, port: c.port, tlsCertSha256: c.tlsCertSha256,
    clientId: c.clientId, tokenSaved: Boolean(c.token), savedAt,
  }
}

/** patch 里 token 为空时保留已保存的令牌；所有字段保存前校验，写入 0600 原子替换。 */
export function saveShadowRelayControlConfig(home, patch = {}) {
  const old = readShadowRelayControlConfig(home) || {}
  const raw = {
    host: patch.host !== undefined ? patch.host : old.host,
    port: patch.port !== undefined ? patch.port : old.port,
    tlsCertSha256: patch.tlsCertSha256 !== undefined ? patch.tlsCertSha256 : old.tlsCertSha256,
    token: String(patch.token || '').trim() || old.token || '',
    clientId: patch.clientId !== undefined ? patch.clientId : old.clientId,
  }
  const cfg = validateControlConnection(raw)
  const savedAt = new Date().toISOString()
  mkdirSync(home, { recursive: true })
  const file = shadowRelayControlPath(home)
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now()
  writeFileSync(tmp, JSON.stringify({ schemaVersion: 1, savedAt, ...cfg }, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
  renameSync(tmp, file)
  try { chmodSync(file, 0o600) } catch { /* Windows 忽略 */ }
  return publicShadowRelayControlConfig(home)
}

export function clearShadowRelayControlConfig(home) {
  try { if (existsSync(shadowRelayControlPath(home))) unlinkSync(shadowRelayControlPath(home)) } catch { /* ignore */ }
  return publicShadowRelayControlConfig(home)
}
