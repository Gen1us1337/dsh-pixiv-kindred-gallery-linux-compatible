/**
 * 视觉调度枢纽（VisionHub）—— 1.9.1 重写版
 * ============================================================================
 * 1.9.0 及以前把三条渠道（自定义 → 本机网关 8326 → DSH 宿主）都写进了枢纽，
 * 但 8326 要另装 dsh-providers-hub，用户不装就只是一条死路；而且画风分析还
 * 把 `only:'host'` 钉死，导致选了自定义端点也照样只调宿主模型。
 *
 * 1.9.1 起视觉后端只认两类来源，**不依赖任何额外插件**：
 *   1) custom —— 已在设置里选定的 / 自己填的 OpenAI 兼容端点（DSH profile 的
 *      provider 也走这一条：它的 baseURL、密钥、模型由设置页写入 config）；
 *   2) host   —— DSH 宿主 llm 服务里声明支持图片输入的模型（不需要另装任何东西）。
 *
 * 选谁先：
 *   · visionSource = 'host:<provider>' → 宿主模型在前（同 provider 下选中的模型排第一），
 *     之后才是自定义端点（若还留着）；
 *   · 'custom' / 'prov:*' / 'auto' → 自定义端点在前，然后 DSH 宿主各视觉模型；
 *   · visionCall / visionSource 都不再探测 8326，也不用读 ~/.dsh/openai-gateway。
 *
 * 失败时的顺序：plan.channels 里一条一条试（宿主每个模型都是一条独立渠道），
 * 前一条失败才试下一条；4xx 不进冷却（坏图/参数错不是渠道坏），其它错误冷却 3 分钟。
 */
const COOLDOWN = 3 * 60 * 1000
const MAX_CONCURRENCY = 6
const MAX_HOST_CHANNELS = 8
const EFFORT = { fast: 0.6, normal: 1, deep: 1.7 }

/* ── 并发闸：pick 插队，profile 让路 ───────────────────────────── */
class SlotGate {
  constructor(limit) {
    this.limit = limit
    this.active = 0
    this.queue = []
  }
  run(lane, fn) {
    return new Promise((resolve, reject) => {
      this.queue.push({ lane: lane === 'pick' ? 'pick' : 'profile', resolve, reject, fn })
      this._pump()
    })
  }
  _pump() {
    while (this.active < this.limit && this.queue.length) {
      let idx = this.queue.findIndex((x) => x.lane === 'pick')
      if (idx < 0) idx = 0
      const [item] = this.queue.splice(idx, 1)
      this.active += 1
      Promise.resolve()
        .then(item.fn)
        .then(item.resolve, item.reject)
        .finally(() => { this.active -= 1; this._pump() })
    }
  }
}
const gate = new SlotGate(MAX_CONCURRENCY)

/* ── 健康状态 ─────────────────────────────────────────────────── */
const health = new Map() // key -> { until, error }
let lastUsed = null
/** 最近一次真正成功的视觉调用用到的渠道与模型：给精挑 / 画风日志交代「这一批是谁看的」 */
export function takeLastUsed() {
  const v = lastUsed
  lastUsed = null
  return v
}
export function visionHealth() {
  const out = []
  for (const [key, v] of health) out.push({ key, cooling: v.until > Date.now(), error: v.error })
  return out
}
function markBad(key, err) {
  health.set(key, { until: Date.now() + COOLDOWN, error: String(err?.message ?? err).slice(0, 200) })
}
function cooling(key) {
  const v = health.get(key)
  return Boolean(v && v.until > Date.now())
}
const chanKey = (ch) => `${ch.kind}:${ch.provider ? ch.provider + '/' : ''}${ch.model || ''}`

function effortOf(config) {
  return EFFORT[String(config?.visionEffort || 'normal')] || 1
}
function budgetOf(config, maxTokens) {
  return Math.max(300, Math.round((Number(maxTokens) || 1600) * effortOf(config)))
}

/** 端点归一化：没写协议补 http://，没写版本段补 /v1（已有 /v2 /v4 /v3 等不重复补） */
export function normalizeBase(raw) {
  let base = String(raw || '').trim().replace(/\/+$/, '')
  if (!base) return ''
  if (!/^https?:\/\//i.test(base)) base = 'http://' + base
  if (!/\/v\d+$/.test(base)) base += '/v1'
  return base
}

async function fetchJson(url, { headers = {}, timeoutMs = 2500, method = 'GET', body } = {}) {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      method,
      headers: body ? { 'content-type': 'application/json', ...headers } : headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: ac.signal,
    })
    const raw = await res.text()
    let json = null
    try { json = raw ? JSON.parse(raw) : null } catch { /* 非 JSON */ }
    return { ok: res.ok, status: res.status, raw, json }
  } finally { clearTimeout(timer) }
}

function modelIds(json) {
  const list = Array.isArray(json?.data) ? json.data : Array.isArray(json?.models) ? json.models : []
  return list.map((m) => String(m?.id || m?.model || m?.name || '')).filter(Boolean)
}

/** 拉一次某个 OpenAI 兼容端点的模型清单（15 秒超时；settings 的「重新检索」用） */
export async function listVisionModels({ base = '', key = '', config = {}, timeoutMs = 15000 } = {}) {
  const raw = String(base || config.visionBaseUrl || '').trim()
  const useKey = String(key || config.visionApiKey || '').trim()
  if (!raw) return { ok: false, base: '', models: [], error: '还没填端点地址' }
  const b = normalizeBase(raw)
  try {
    const r = await fetchJson(`${b}/models`, {
      headers: useKey ? { authorization: `Bearer ${useKey}` } : {},
      timeoutMs,
    })
    const models = modelIds(r.json).sort()
    if (r.status === 401 || r.status === 403) {
      return { ok: false, base: b, models: [], error: '密钥无效，或者这家不给列模型' }
    }
    if (!models.length) {
      return { ok: false, base: b, models: [], error: `没拿到模型清单（HTTP ${r.status}）；有些服务商不开放 /models，手填也行` }
    }
    return { ok: true, base: b, models, count: models.length }
  } catch (e) {
    return { ok: false, base: b, models: [], error: `连不上：${String(e?.message ?? e).slice(0, 120)}` }
  }
}

/** 挑模型：先认主人指定的，再按「视觉模型 → 通用」排；不会挑名字带 pro 的兜底 */
export function pickModel(models, prefer = '') {
  const ids = (models || []).filter(Boolean)
  if (prefer) return prefer
  const rank = (m) => {
    if (/vision|nemotron.*vl|-vl[-_]|\bvl\b|omni|4\.6v|\b5v\b|glm-.*v[-_]/i.test(m)) return 0
    if (/gemini|claude|gpt-4o|gpt-5/i.test(m)) return 1
    if (/deepseek.*flash/i.test(m)) return 2
    if (/flash|turbo|mini/i.test(m)) return 3
    if (/pro/i.test(m)) return 5
    return 4
  }
  return ids.slice().sort((a, b) => rank(a) - rank(b))[0] || ''
}

/* ── 协议适配：OpenAI 兼容端点（Responses / Chat Completions） ───── */
function toResponsesInput(messages) {
  return (messages || []).map((m) => ({
    role: m.role === 'assistant' ? 'assistant' : 'user',
    content: Array.isArray(m.content)
      ? m.content.map((part) => {
        if (part.type === 'image') {
          return { type: 'input_image', image_url: `data:${part.source?.media_type || 'image/jpeg'};base64,${part.source?.data || ''}` }
        }
        if (part.type === 'image_url') return { type: 'input_image', image_url: part.image_url?.url || String(part.image_url || '') }
        return { type: 'input_text', text: String(part.text || '') }
      })
      : [{ type: 'input_text', text: String(m.content || '') }],
  }))
}

function toChatMessages(system, messages) {
  const out = []
  if (system) out.push({ role: 'system', content: String(system) })
  for (const m of messages || []) {
    if (!Array.isArray(m.content)) { out.push({ role: m.role || 'user', content: String(m.content || '') }); continue }
    out.push({
      role: m.role || 'user',
      content: m.content.map((part) => {
        if (part.type === 'image') {
          return { type: 'image_url', image_url: { url: `data:${part.source?.media_type || 'image/jpeg'};base64,${part.source?.data || ''}` } }
        }
        if (part.type === 'image_url') return { type: 'image_url', image_url: typeof part.image_url === 'string' ? { url: part.image_url } : part.image_url }
        return { type: 'text', text: String(part.text || '') }
      }),
    })
  }
  return out
}

function parseResponses(json) {
  const out = []
  for (const item of json?.output || []) for (const c of item?.content || []) if (c?.type === 'output_text' && c.text) out.push(c.text)
  if (!out.length && json?.output_text) out.push(json.output_text)
  return out.join('').trim()
}

function parseChat(json) {
  const msg = json?.choices?.[0]?.message
  if (!msg) return ''
  if (typeof msg.content === 'string') return msg.content.trim()
  if (Array.isArray(msg.content)) return msg.content.map((c) => String(c?.text || '')).join('').trim()
  return ''
}

/** 先 Responses（部分端点支持），不行再 Chat Completions（第三方更普适） */
async function callEndpoint({ base, key, model, system, messages, maxTokens, timeoutMs }) {
  if (!String(model || '').trim()) throw new Error('还没有指定模型名（在设置 → 视觉后端里选或手填一个）')
  const headers = key ? { authorization: `Bearer ${key}` } : {}
  const errs = []
  try {
    const body = { model, input: toResponsesInput(messages), max_output_tokens: maxTokens || 1600 }
    if (system) body.instructions = String(system)
    const r = await fetchJson(`${base}/responses`, { method: 'POST', headers, body, timeoutMs })
    if (r.ok) {
      const text = parseResponses(r.json || {})
      if (text) return text
      errs.push('Responses 返回空文本')
    } else {
      errs.push(`Responses HTTP ${r.status}：${String(r.raw || '').slice(0, 120)}`)
    }
  } catch (e) { errs.push('Responses ' + String(e?.message ?? e).slice(0, 100)) }
  try {
    const body = {
      model,
      messages: toChatMessages(system, messages),
      max_tokens: maxTokens || 1600,
      temperature: 0.2,
    }
    const r = await fetchJson(`${base}/chat/completions`, { method: 'POST', headers, body, timeoutMs })
    if (r.ok) {
      const text = parseChat(r.json || {})
      if (text) return text
      errs.push('Chat 返回空文本')
    } else {
      errs.push(`Chat HTTP ${r.status}：${String(r.raw || '').slice(0, 120)}`)
    }
  } catch (e) { errs.push('Chat ' + String(e?.message ?? e).slice(0, 100)) }
  throw new Error(errs.join('；'))
}

/** 宿主 llm 只认附件引用（{type:'image', attachment:{attachmentId,…}}），不认 base64 source。
 *  这里先把图登记成附件，再交给 stream——否则整条宿主通路一调就是 finish.reason.kind='error'。 */
async function toHostMessages(messages, attachments) {
  const need = (messages || []).some((m) => Array.isArray(m?.content) && m.content.some((p) => p?.type === 'image'))
  if (!need) return messages
  if (!attachments?.saveImages) {
    throw new Error('宿主通道要把图片登记成附件，但当前拿不到 ctx.attachments（DSH 版本不带附件服务，或调用方没把 host 传全）')
  }
  return Promise.all((messages || []).map(async (m) => {
    if (!Array.isArray(m?.content)) return m
    const content = await Promise.all(m.content.map(async (p) => {
      if (p?.type !== 'image') return p
      const src = p.source?.type === 'base64' ? p.source : null
      if (!src?.data) return p
      const mediaType = String(src.media_type || src.mediaType || 'image/jpeg')
      const ref = (await attachments.saveImages([{ data: Buffer.from(src.data, 'base64'), mediaType }]))[0]
      if (!ref) throw new Error('图片登记失败（附件服务没有返回 id）')
      return { type: 'image', attachment: ref }
    }))
    return { ...m, content }
  }))
}

/** 宿主 llm 流式调用：不需要任何网关 */
async function callHost({ llm, provider, model, system, messages, maxTokens, timeoutMs, attachments = null }) {
  const brief = (x) => {
    if (!x) return ''
    if (typeof x === 'string') return x.slice(0, 200)
    const f = x.failure || x.reason?.failure
    if (f && typeof f === 'object') {
      const bits = [String(f.message || '').trim()]
      if (f.code) bits.push(`[${f.code}]`)
      if (f.status) bits.push(`HTTP ${f.status}`)
      const t = bits.filter(Boolean).join(' ').trim()
      if (t) return t.slice(0, 240)
    }
    const t = String(x.message || x.error || x.kind || '')
    if (t) return t.slice(0, 200)
    try { return JSON.stringify(x).slice(0, 240) } catch { return String(x).slice(0, 200) }
  }
  const runOnce = async (budget, slim = false) => {
    const ac = new AbortController()
    const t = setTimeout(() => ac.abort(), timeoutMs)
    let text = ''
    let finish = ''
    try {
      /* slim：有些宿主的 stream 不接受 temperature / maxTokens / signal，带上就整个报 error。 */
      const req = slim
        ? { provider, model, system, messages: msgs }
        : { provider, model, system, messages: msgs, temperature: 0.2, maxTokens: budget, signal: ac.signal }
      const stream = llm.stream(req)
      for await (const ch of stream) {
        if (!ch) continue
        if (ch.type === 'text-delta' && ch.text) text += ch.text
        else if (ch.type === 'block-end' && ch.block?.type === 'text' && ch.block.text) text += ch.block.text
        else if (ch.type === 'error') throw new Error('宿主模型报错：' + (brief(ch.error) || brief(ch.message) || '无说明'))
        else if (ch.type === 'finish') {
          finish = String(ch.reason?.kind || '')
          if (ch.reason?.kind === 'error') throw new Error('宿主模型结束于错误：' + (brief(ch.reason) || '无说明'))
        }
      }
    } finally { clearTimeout(t) }
    return { text: text.trim(), finish }
  }
  const msgs = await toHostMessages(messages, attachments)
  let first
  try {
    first = await runOnce(maxTokens)
  } catch (e) {
    const msg = String(e?.message ?? e)
    const slim = await runOnce(maxTokens, true)
    if (slim.text) return slim.text
    throw new Error(`${msg}（精简参数重试后仍是空：${slim.finish || '未知'}）`)
  }
  if (first.text) return first.text
  /* 空手：多半是思考把预算吃光了，加倍再来一次 */
  const bigger = Math.max(Math.round(maxTokens * 2), 4096)
  const second = await runOnce(bigger)
  if (second.text) return second.text
  throw new Error(`宿主模型空手返回（结束原因 ${first.finish || '未知'}；预算 ${maxTokens}→${bigger} token，正文仍是空的）`)
}

/* ── 宿主模型清单 ─────────────────────────────────────────────── */
/** 宿主清单的排序：先 DeepSeek 的 flash，再明确是视觉模型的，再其它，pro 垫底 */
const hostRank = (x) => {
  const m = String(x?.model || '')
  const deep = /^(deepseek-official|deepseek-account|deepseek-api-key)$/.test(String(x?.provider || ''))
  if (deep && /deepseek-flash/i.test(m)) return 0
  if (/vision|nemotron.*vl|-vl[-_]|\bvl\b|omni|4\.6v|\b5v\b|glm-.*v[-_]/i.test(m)) return 1
  if (deep) return 2
  if (/flash|turbo|mini/i.test(m)) return 3
  if (/pro/i.test(m)) return 5
  return 4
}

/**
 * 把宿主那一个「排名第一的模型」摊成整张订阅清单。
 * host.all 已经是 pickVisionModel 筛出的「支持图片输入」的模型；这里不截断，由 resolveVision 按选择优先后再限量。
 */
export function hostModels(host) {
  if (!host?.llm) return []
  const out = []
  const seen = new Set()
  const push = (provider, model, label) => {
    const p = String(provider || '')
    const m = String(model || '')
    if (!p || !m) return
    const key = `${p}/${m}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({ provider: p, model: m, label })
  }
  push(host.provider, host.model, 'DSH 宿主（当前模型）')
  const all = Array.isArray(host.all) ? [...host.all] : []
  all.sort((a, b) => hostRank(a) - hostRank(b))
  for (const x of all) push(x.provider, x.model, 'DSH 宿主')
  return out
}

/**
 * 按优先级排出这次可用的视觉渠道（不探测 8326、不依赖 dsh-providers-hub）。
 * host 传 { llm, provider, model, all?, attachments? } 或 null。
 * 返回 { ok, channels:[{kind,label,model,base?,key?,llm?,provider?,attachments?}], error? }
 */
export async function resolveVision({ config = {}, host = null, only = '' } = {}) {
  const customRaw = String(config.visionBaseUrl || '').trim()
  let customCh = null
  if (customRaw) {
    const base = normalizeBase(customRaw)
    const key = String(config.visionApiKey || '').trim()
    let model = String(config.visionModel || '').trim()
    if (!model) {
      /* 留空＝自动挑：只在没指定模型时问一次 /models；不依赖它是否实现 */
      try {
        const r = await listVisionModels({ base, key, timeoutMs: 4000 })
        if (r.ok && r.models.length) model = pickModel(r.models, '')
      } catch { /* 端点不一定实现 /models，照试 */ }
    }
    customCh = { kind: 'custom', label: '自定义端点', base, key, model, source: String(config.visionSource || 'custom') }
  }

  const source = String(config.visionSource || 'auto').trim()
  const wantHost = /^host:(.+)$/.exec(source)?.[1] || ''
  const wantModel = String(config.visionModel || '').trim()
  const hs = hostModels(host)
  const rankHost = (h, i) => {
    let r = i * 0.01
    if (wantHost) {
      if (h.provider === wantHost) r -= 1000
      if (wantModel && h.model === wantModel) r -= 900
      else if (wantHost && h.provider === wantHost && wantModel) r += 50 // 同 provider 里把非选中的模型靠后
    } else if (wantModel && h.model === wantModel) {
      r -= 50
    }
    if (host && h.provider === host.provider && h.model === host.model) r -= 5
    return r
  }
  const ranked = hs
    .map((h, i) => ({ h, r: rankHost(h, i) }))
    .sort((a, b) => a.r - b.r)
    .slice(0, MAX_HOST_CHANNELS)
    .map((x) => x.h)
  const hostChs = ranked.map((h) => ({
    kind: 'host', label: h.label || 'DSH 宿主', llm: host.llm, provider: h.provider, model: h.model,
    attachments: host.attachments || null, source,
  }))

  /* 选定宿主来源 → 宿主在前；其它（自定义 / prov:* / auto）→ 自定义前端点在前、宿主兜底 */
  let all = source.startsWith('host:')
    ? [...hostChs, ...(customCh ? [customCh] : [])]
    : [...(customCh ? [customCh] : []), ...hostChs]

  if (only) all = all.filter((c) => c.kind === only)
  /* 同一个渠道只留一份（同 provider/model 或同 base/model） */
  const dedup = []
  const seenKey = new Set()
  for (const c of all) {
    const k = chanKey(c) + (c.kind === 'custom' ? '|' + (c.base || '') : '')
    if (seenKey.has(k)) continue
    seenKey.add(k)
    dedup.push(c)
  }
  all = dedup

  if (!all.length) {
    let error = '没有任何可用的视觉模型：在 DSH 里配置一个支持图片输入的 provider，或在 设置 → 视觉后端 选一个来源 / 填自定义端点'
    if (only === 'custom') error = '还没有配置可用的自定义端点：在 设置 → 视觉后端 选一个 provider 或填端点地址'
    if (only === 'host') error = 'DSH 宿主里没有可用的视觉模型：确认 profile 里的 provider 已启用且模型声明支持图片输入'
    return { ok: false, channels: [], error }
  }
  /* 冷却中的渠道排到后面，而不是丢掉 —— 全冷却时仍会按顺序试一次 */
  const fresh = all.filter((c) => !cooling(chanKey(c)))
  const coolingOnes = all.filter((c) => cooling(chanKey(c)))
  return { ok: true, channels: [...fresh, ...coolingOnes] }
}

function callChannel(ch, { system, messages, maxTokens, timeoutMs }) {
  return ch.kind === 'host'
    ? callHost({ ...ch, system, messages, maxTokens, timeoutMs })
    : callEndpoint({ ...ch, system, messages, maxTokens, timeoutMs })
}

/**
 * 真正干活：按渠道顺序试，成功即返回。
 * 返回 { text, channel:'custom'|'host', kind, model, label, provider, source }；全失败抛错（错误里列出每条渠道的原因）。
 */
export async function visionCall({ config = {}, host = null, lane = 'pick', system, messages, maxTokens = 1600, timeoutMs = 100000, log = () => {}, force = false, only = '' } = {}) {
  const plan = await resolveVision({ config, host, only })
  if (!plan.ok) throw new Error(plan.error)
  const budget = budgetOf(config, maxTokens)
  const errs = []
  for (const ch of plan.channels) {
    try {
      const text = await gate.run(lane, () => callChannel(ch, { system, messages, maxTokens: budget, timeoutMs }))
      if (!text) throw new Error('返回空文本')
      const used = {
        channel: ch.kind, kind: ch.kind, model: String(ch.model || ''), provider: String(ch.provider || ''),
        label: ch.label, source: ch.source || '', at: Date.now(),
      }
      lastUsed = used
      return { text, ...used }
    } catch (e) {
      const msg = String(e?.message ?? e)
      /* 4xx 多半是这张图或这条请求本身不合规，不该把整条渠道打进冷却 */
      if (!/HTTP 4\d\d/.test(msg)) markBad(chanKey(ch), e)
      const who = ch.kind === 'host'
        ? `DSH 宿主 ${ch.provider}/${ch.model}`
        : `${ch.label}${ch.model ? '（' + ch.model + '）' : ''}`
      errs.push(`${who}：${msg.slice(0, 180)}`)
      log(`画廊视觉：${who} 不可用（${msg.slice(0, 120)}），换下一条`)
    }
  }
  throw new Error('所有视觉通路都失败：' + errs.join(' / '))
}

/** 给设置页看的自检信息（不再有 gateway/hub） */
export async function visionStatus({ config = {}, host = null } = {}) {
  const plan = await resolveVision({ config, host })
  const customRaw = String(config.visionBaseUrl || '').trim()
  return {
    source: String(config.visionSource || 'auto'),
    custom: customRaw ? { base: normalizeBase(customRaw), model: String(config.visionModel || ''), source: String(config.visionSource || '') } : null,
    host: host?.provider && host?.model ? `${host.provider}/${host.model}` : '',
    channels: (plan.channels || []).map((c) => ({
      kind: c.kind, label: c.label, provider: c.provider || '', model: c.model || '', source: c.source || '',
      cooling: cooling(chanKey(c)),
    })),
    error: plan.ok ? '' : plan.error,
    health: visionHealth(),
  }
}

/* 一张 64×64 纯红 PNG：只问「什么颜色」，用来验一个模型到底看不看得见图。 */
const PROBE_IMG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAnklEQVRoge2SUQkAQBSDFsL+yRbmQtyHPBgYwMlSOE10g24AesXuQtwlukE3AL1idyHuEt2gG4BesbsQd4lu0A1Ar9hdiLtEN+gGoFfsLsRdoht0A9ArdhfiLtENugHoFbsLcZfoBt0A9IrdhbhLdINuAHrF7kLcJbpBNwC9Ynch7hLdoBuAXrG7EHeJbtANQK/YXYi7RDfoBqBX/OEBqsVA8fklJaUAAAAASUVORK5CYII='
const CAP_TTL = 5 * 60 * 1000
const capCache = new Map()

async function askProbeColor(ch, { config = {}, timeoutMs = 30000 } = {}) {
  const t0 = Date.now()
  const text = await gate.run('profile', () => callChannel(ch, {
    system: '你只需要看图片的颜色，回答要短，不要解释。',
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PROBE_IMG_B64 } },
        { type: 'text', text: '这张图整体是什么颜色？只回一个颜色名，不要解释。' },
      ],
    }],
    maxTokens: Math.max(300, Math.round(600 * effortOf(config))),
    timeoutMs,
  }))
  const answer = String(text || '').trim()
  const sees = /红|red|crimson|scarlet/i.test(answer) && !/未知|unknown|无法|不能|看不清|不确定/.test(answer)
  return { kind: ch.kind, provider: ch.provider || '', model: ch.model || '', ok: sees, ms: Date.now() - t0, answer: answer.slice(0, 40) }
}

/**
 * 跑轮前 / 设置页的能力体检：对每条候选渠道（含宿主各视觉模型）发一张纯色图问颜色，答对才算「真能看图」。
 * 结果缓存 5 分钟，force 破缓存；only 用来只测 custom 或 host 一类。
 */
export async function probeVision({ config = {}, host = null, force = false, only = '' } = {}) {
  const key = [
    String(config.visionBaseUrl || ''), String(config.visionModel || ''), String(config.visionSource || ''),
    String(config.visionEffort || ''), String(host?.provider || ''), String(host?.model || ''), String((host?.all || []).length),
    only, String(config.visionApiKey || '').slice(-6),
  ].join('|')
  const hit = capCache.get(key)
  if (!force && hit && Date.now() - hit.at < CAP_TTL) return hit.value
  const plan = await resolveVision({ config, host, only })
  if (!plan.ok) {
    const value = { ready: false, reason: plan.error || '没有可用的视觉模型', checks: [] }
    capCache.set(key, { at: Date.now(), value })
    return value
  }
  const checks = []
  let lastErr = ''
  for (const ch of plan.channels) {
    try {
      const r = await askProbeColor(ch, { config })
      checks.push(r)
      if (r.ok) {
        const value = { ready: true, via: r.kind, provider: r.provider, model: r.model, checks }
        capCache.set(key, { at: Date.now(), value })
        return value
      }
    } catch (e) {
      const msg = String(e?.message ?? e).slice(0, 180)
      lastErr = msg
      checks.push({ kind: ch.kind, provider: ch.provider || '', model: ch.model || '', ok: false, error: msg })
    }
  }
  const value = {
    ready: false,
    reason: `试了 ${plan.channels.length} 条视觉通路，没有一个正确认出纯色图的颜色` + (lastErr ? `；最后错误：${lastErr}` : ''),
    checks,
  }
  capCache.set(key, { at: Date.now(), value })
  return value
}
