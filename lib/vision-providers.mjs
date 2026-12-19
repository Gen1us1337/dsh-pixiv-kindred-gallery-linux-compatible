/**
 * lib/vision-providers.mjs —— 看图模型的「来源」发现与清单缓存
 * ============================================================================
 * 1.9.1 起不再探测 8326/8327 任何本机网关，不依赖 dsh-providers-hub。来源只有：
 *   · DSH provider：扫 profiles/<p>/cordis.patch.yml 的 llm-pi-ai.providers，
 *     密钥从 $DSH_HOME/.credentials.yaml 的 refs[apiKeyEnv] 取
 *   · DSH 宿主：ctx.llm.listProviders() / listModels() 里能看图的模型
 *   · 自定义端点：留一个 "custom" 入口，给设置页下面的三格使用
 * 结果缓存到 <galleryHome>/vision-providers-cache.json（不写密钥，密钥每次从本地配置补）。
 * refresh=true 时真的去各家 /models 拉清单（8~15 秒超时），失败退回已知模型清单。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import yaml from 'js-yaml'
import { listVisionModels } from './visionhub.mjs'

const CACHE_TTL = 24 * 3600 * 1000
/* 缓存格式版本：1.9.0 的缓存里含 local:gateway / 8327 代理条目，升级后不再复用 */
const CACHE_VERSION = 2

function dshHome() {
  return String(process.env.DSH_HOME || '').trim() || join(homedir(), '.dsh')
}

function svcOf(ctx, name) {
  if (!ctx) return undefined
  try {
    const direct = ctx[name]
    if (direct !== undefined && direct !== null) return direct
  } catch { /* 未 inject 时 cordis 会抛 */ }
  try { return ctx.get?.(name) ?? undefined } catch { return undefined }
}

function timeout(p, ms, fallback = null) {
  return Promise.race([
    Promise.resolve(p).catch(() => fallback),
    new Promise((resolve) => setTimeout(() => resolve(fallback), ms)),
  ])
}

export function readCredentialRefs(home = dshHome()) {
  try {
    const j = yaml.load(readFileSync(join(home, '.credentials.yaml'), 'utf8'))
    const refs = j && typeof j.refs === 'object' ? j.refs : {}
    const out = {}
    for (const [k, v] of Object.entries(refs || {})) {
      if (typeof v === 'string') out[k] = v
      else if (v && typeof v === 'object' && typeof v.value === 'string') out[k] = v.value
    }
    return out
  } catch { return {} }
}

function isVisionName(id) {
  return /vision|nemotron.*vl|-vl[-_]|\bvl\b|omni|4\.6v|\b5v\b|glm-.*v[-_]/i.test(String(id))
}

function pickDefaultModel(models = []) {
  const list = models.filter((m) => m && m.id)
  if (!list.length) return ''
  const score = (m) => {
    if (m.vision === true && isVisionName(m.id)) return 0
    if (m.vision === true && /deepseek.*flash/i.test(m.id)) return 1
    if (m.vision === true) return 2
    if (isVisionName(m.id)) return 3
    if (/deepseek.*flash/i.test(m.id)) return 4
    if (/flash|turbo|mini/i.test(m.id)) return 5
    if (/pro/i.test(m.id)) return 7
    return 6
  }
  return list.slice().sort((a, b) => score(a) - score(b))[0]?.id || ''
}

/** 从各 profile 的 cordis.patch.yml / cordis.yml 读 llm-pi-ai providers（含密钥，内部用，不外发） */
export function readProfileProviders(home = dshHome()) {
  const out = []
  const seen = new Set()
  const refs = readCredentialRefs(home)
  let dirs = []
  try {
    const active = String(process.env.DSH_PROFILE || '').trim()
    dirs = readdirSync(join(home, 'profiles'), { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .sort((a, b) => (a.name === active ? -1 : 0) - (b.name === active ? -1 : 0))
      .map((d) => join(home, 'profiles', d.name))
  } catch { /* 没有 profiles 目录 */ }
  for (const dir of dirs) {
    const rows = []
    for (const f of ['cordis.patch.yml', 'cordis.yml']) {
      try {
        const v = yaml.load(readFileSync(join(dir, f), 'utf8'))
        if (Array.isArray(v)) rows.push(...v)
      } catch { /* 没这个文件或格式不对 */ }
    }
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue
      const nm = String(row.name || '')
      const isPiAi = nm === '@deepseek-ai/dsh-llm-pi-ai' || nm.includes('dsh-llm-pi-ai') || row.id === 'llm-pi-ai'
      if (!isPiAi || !row.config || typeof row.config.providers !== 'object' || !row.config.providers) continue
      for (const [name, p] of Object.entries(row.config.providers)) {
        if (!p || typeof p !== 'object') continue
        const id = 'prov:' + name
        if (seen.has(id)) continue
        seen.add(id)
        const models = Array.isArray(p.models) ? p.models.map((m) => {
          if (typeof m === 'string') return { id: m, vision: isVisionName(m) ? true : undefined }
          const id2 = String(m?.id || m?.name || '').trim()
          const inp = Array.isArray(m?.input) ? m.input : null
          return { id: id2, name: String(m?.name || id2), vision: inp ? inp.includes('image') : undefined }
        }).filter((m) => m.id) : []
        out.push({
          id, kind: 'profile', group: 'provider · ' + name, label: String(p.displayName || name),
          base: String(p.baseURL || '').trim(), key: String(p.apiKeyEnv ? (refs[p.apiKeyEnv] || '') : '').trim(),
          models, model: pickDefaultModel(models),
          note: '来自 DSH profile 的 llm-pi-ai providers（' + String(p.api || 'OpenAI 兼容') + '）',
        })
      }
    }
  }
  return out
}

function publicProvider(p) {
  const { key, ...rest } = p
  return { ...rest, hasKey: Boolean(key) }
}

async function refreshProviderModels(p) {
  if (!p.base || p.kind !== 'profile') return p
  const r = await listVisionModels({ base: p.base, key: p.key || '' })
  if (!r?.ok || !Array.isArray(r.models) || !r.models.length) {
    return { ...p, note: (p.note || '') + (r?.error ? '；刷新模型清单失败：' + r.error : '') }
  }
  const known = new Map((p.models || []).map((m) => [m.id, m]))
  const merged = r.models.map((id) => {
    const old = known.get(id)
    return { id, name: old?.name || id, vision: old?.vision ?? (isVisionName(id) ? true : undefined) }
  })
  return { ...p, models: merged, model: merged.some((m) => m.id === p.model) ? p.model : pickDefaultModel(merged), refreshedAt: Date.now() }
}

/**
 * 发现全部视觉来源。返回 { at, cached, providers: [...公开字段 + hasKey], full: [...含 key 的内部列表] }
 */
export async function discoverVisionProviders({ ctx = null, galleryHome = '', refresh = false, log = () => {} } = {}) {
  const home = dshHome()
  const cacheFile = galleryHome ? join(galleryHome, 'vision-providers-cache.json') : ''
  let cached = null
  if (cacheFile && existsSync(cacheFile)) {
    try { cached = JSON.parse(readFileSync(cacheFile, 'utf8')) } catch { cached = null }
  }
  if (!refresh && cached && cached.v === CACHE_VERSION && Array.isArray(cached.providers) && cached.providers.length && Date.now() - Number(cached.at || 0) < CACHE_TTL) {
    const freshProfile = readProfileProviders(home)
    const profileById = new Map(freshProfile.map((p) => [p.id, p]))
    /* 密钥不落缓存：每次从当前 profile 配置补回来 */
    const full = cached.providers.map((p) => p.kind === 'profile'
      ? { ...p, key: profileById.get(p.id)?.key || '', base: profileById.get(p.id)?.base || p.base }
      : { ...p, key: '' })
    return { at: cached.at, cached: true, providers: full.map(publicProvider), full }
  }

  const full = []
  /* 1) DSH profile 里配置的 llm-pi-ai providers */
  for (const p of readProfileProviders(home)) {
    full.push(refresh ? await refreshProviderModels(p) : {
      ...p,
      models: p.models.map((m) => ({ ...m, vision: m.vision === undefined && /vision|-vl|omni|deepseek.*flash/i.test(m.id) ? true : m.vision })),
    })
  }

  /* 2) DSH 宿主 llm 服务里已注册、支持图片输入的模型（直接走宿主通道） */
  try {
    const llm = svcOf(ctx, 'llm')
    let list = []
    try { list = (await timeout(llm?.listProviders?.(), 4000, [])) || [] } catch { list = [] }
    for (const prov of list) {
      const pid = String(prov?.id || prov?.provider || '')
      if (!pid) continue
      let models = []
      try { models = (await timeout(llm.listModels(pid), 6000, [])) || [] } catch { models = [] }
      const ms = models.map((m) => {
        const mods = Array.isArray(m?.inputModalities) ? m.inputModalities : []
        return { id: String(m?.id || ''), name: String(m?.name || m?.id || ''), vision: mods.includes('image') }
      }).filter((m) => m.id)
      if (!ms.length) continue
      full.push({
        id: 'host:' + pid, kind: 'host', group: 'DSH 宿主 · ' + pid, label: String(prov.name || pid),
        base: '', key: '', models: ms, model: pickDefaultModel(ms.filter((m) => m.vision)) || pickDefaultModel(ms),
        note: '直接走 DSH 宿主 llm 服务（自动用这个 provider 的登录态/密钥）', hostProvider: pid,
      })
    }
  } catch { /* 老宿主没有 llm.listProviders */ }

  /* 3) 自定义端点入口：设置页下方的三格（端点 / 密钥 / 模型）自己填 */
  full.push({
    id: 'custom', kind: 'custom', group: '自定义', label: '自定义 OpenAI 兼容端点',
    base: '', key: '', models: [], model: '',
    note: '在设置下方的自定义三格填 端点 / 密钥 / 模型；选它后精挑、画风分析与内容判定都走这个端点',
  })

  const at = Date.now()
  const providers = full.map(publicProvider)
  if (cacheFile) {
    try { writeFileSync(cacheFile, JSON.stringify({ v: CACHE_VERSION, at, providers }, null, 2), { encoding: 'utf8', mode: 0o600 }) } catch { /* 缓存写不下不算错 */ }
  }
  log(`视觉来源：发现 ${full.length} 个（${full.map((p) => p.id).join(', ')}）`)
  return { at, cached: false, providers, full }
}

export { pickDefaultModel }
