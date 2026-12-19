import { readFileSync as __rf, writeFileSync as __wf, renameSync as __rename, rmSync as __rm } from 'node:fs'
import { PLUGIN_DIR as __PD } from './paths.mjs'
import { normScore } from './gallery.mjs'

/**
 * 「跑一轮」预设：只影响画廊里的这一轮，不碰刷Pixiv 的全局设置。
 * 一轮开始时把这些值映射进刷Pixiv config（perRound/maxImages/ratingMode…），
 * 轮次结束后原样恢复。
 */

export const PRESET_DEFAULT = {
  name: '',
  strictness: '',         // '' = 跟随全局；strict = AI 精挑；balance = 快跑放宽一档；quantity = 快跑凑满
  newCheck: true,        // 新的卡片检查：已评分/已收藏/已入库的作品不再推送
  source: 'all',          // followed | all | mix
  followedRatio: 100,     // mix 时已关注作者至少占多少 %
  cards: 16,              // 每轮预选（perRound）
  images: 6,              // 每轮实际抓取（maxImages）
  ratingMode: 'all',      // all | r18 | r18g | all+r18 | r18+r18g
  contentMode: '',        // '' = 跟 ratingMode；ai = 只刷 AI；ai+r18g = 只刷 AI 且只要 R-18/R-18G
  ratingShare: 30,        // 混合模式下后半边占多少 %
  onlyTags: [],           // 只刷这些标签（AND，必须全中）
  mustTags: [],          // 必中这些标签（OR，这一层必须过）
  anyTags: [],           // 任选这些标签（OR，命中其中一个就行）
  boostTags: [],         // 加分标签：不淘汰，但命中越多排得越前（用来表达「更想要这种长相」）
  maxPerChar: 2,         // 同一角色每轮最多几件（0 = 不限）—— 名角色火起来会刷屏
  noAi: true,            // 排除 AI 生成的作品（画师自己标了 AI 标签的那种）
  blockTags: [],          // 黑名单
  contentNote: '',        // 「我想看到的内容」：写画面/场景，由看图模型逐张判断 match / reject
  authorPerN: 0,          // 每 N 张里同作者最多 authorMax 张，0 = 不限
  authorMax: 1,
  minBookmarks: 0,
  minViews: 0,
  minComments: 0,
  minLikes: 0,
  weightOn: false,
  weightViews1000: 10,    // 1000 浏览折算多少收藏
  weightComment: 5,
  weightLikes100: 10,     // 100 点赞折算多少收藏
  minWeightedBookmarks: 0,
  minTagHits: 0,          // 除 onlyTags 外，喜好标签至少命中几个
  favOnly: false,         // 只推命中「喜爱的标签」的作品
  followedMin: 0,         // 每轮至少出现几个不同已关注作者的新作
  freshDays: 0,           // 只推近 N 天发布的作品（0=不限）
  skipEngaged: false,     // 跳过已点赞 / 已收藏的作品
  uniqueAuthors: false,   // 同一作者每轮最多 1 件
  r18gProb: false,        // R18G 是否按评分动态夹带（平稳航班）
  manMode: false,         // man！🚁 的特殊完成效果
  /* 壁纸类：主筛选看原始宽高比，壁纸标签只是入场券。
     ratio = wide（16:9，PC 热门）/ tall（9:16，手机热门）；'' = 不按比例筛。
     ratioTol 是相对偏差上限，0 = 用默认（wide 0.12 / tall 0.22，后者宽到能吃下 9:19.5）。 */
  ratio: '',
  ratioTol: 0,
  hitRoll: false,       // 壁纸精挑：每轮掷骰要求命中喜爱标签 1/2/3 个
  /* 壁纸类的分辨率地板：壁纸站（wallhaven / Wallpaper Engine 库）一律按屏幕档位卡下限，
     1080p 是地板，2K/4K 才叫「壁纸级」—— 尺寸不够的放大后发软，直接淘汰。 */
  minWidth: 0,
  minHeight: 0,
  singleOnly: false,      // 只要单图：多图漫画拼不成壁纸
  cardColor: '',          // 预设自己的颜色：下拉色点 + 主界面卡片的边框/徽章/光晕
  glowColor: '',
  downloadRoot: '',       // 空 = 跟随画廊默认
  fileTemplate: '',       // 空 = 跟随画廊默认
}

export const PRESET_BUILTIN = [
  {
    ...PRESET_DEFAULT,
    name: '探索模式',
    builtin: true,
    /* 探索＝天蓝（比壁纸·横屏更亮一档，两个蓝要能一眼分开） */
    cardColor: '#38bdf8',
    glowColor: '#bae6fd',
    source: 'all',
    ratingMode: 'all+r18',
    ratingShare: 30,       // 全年龄:R18 = 7:3
    authorPerN: 100,
    authorMax: 1,
    minBookmarks: 300,
    weightOn: true,
    minWeightedBookmarks: 0,
    minTagHits: 2,
    note: '每 100 张里同一作者只出现 1 张；收藏 ≥300（可叠加加权）；喜好标签至少命中 2 个；R18 开时 7:3。',
    detail: '探索模式：广撒网找没看过的作者。每 100 张里同作者只留 1 张；收藏 ≥300 才进（开启加权后按 1000 浏览=50 收藏、1 评论=20、100 点赞=30 折算，加权值更高者优先）；喜好标签至少命中 2 个；R18 开着时全年龄:R18 默认 7:3。适合想持续发现新画师。',
  },
  {
    ...PRESET_DEFAULT,
    name: '溺爱模式',
    builtin: true,
    /* 溺爱＝粉 */
    cardColor: '#ec4899',
    glowColor: '#fbcfe8',
    source: 'mix',
    followedRatio: 40,
    ratingMode: 'all+r18',
    ratingShare: 40,       // 全年龄:R18 = 6:4
    authorPerN: 50,
    authorMax: 1,
    weightOn: true,
    minWeightedBookmarks: 0,
    minTagHits: 2,
    favOnly: true,
    followedMin: 3,
    freshDays: 365,
    skipEngaged: true,
    note: '聚焦于已关注作者和自己喜爱的标签，真正意义上的舒适区~',
    detail: '溺爱模式：只推命中喜爱标签（至少 2 个）的作品；每轮至少 3 位不同已关注作者的新作，只取未评分/未点赞/未收藏、近一年内发布的作品；同一作者每 50 张最多出现 1 次；每一件都命中目标标签；全年龄:R18 = 6:4。',
  },
  /* ── 壁纸精挑 ─────────────────────────────────────────────────────────
     主人 2026-12-11：很多壁纸级作品根本没打壁纸标签，所以主筛选看的是原始宽高比，
     壁纸标签只当「入场券」（OR，命中其一即可）。横屏对 PC 热门 16:9，竖屏对手机 9:16。 */
  {
    ...PRESET_DEFAULT,
    name: '壁纸精挑·横屏',
    builtin: true,
    /* 柔和的天蓝，跟「探索」那个更亮的蓝分开 */
    cardColor: '#7fb6e8',
    glowColor: '#dbeafe',
    ratio: 'wide',        // 16:9（1920×1080 / 2560×1440 / 3840×2160 都吃下）
    ratioTol: 0.15,       // 2026-12-12 二调：±15%（16:10 / 轻微裁切 / 略窄的 3:2 也能进），实测严格档一轮只出 1~3 张
    hitRoll: true,
    minWidth: 1920,       // 2026-12-12 主人授权「画质也能降」：1920→1600，保住 900p 级
    minHeight: 1080,
    singleOnly: true,
    strictness: 'balance', // 壁纸图大、识图费 token：默认平衡（一半快跑 + 一半 AI），要看画风可手动切严格
    source: 'all',
    ratingMode: 'all+r18',
    ratingShare: 0,
    authorPerN: 0,
    authorMax: 1,
    maxPerChar: 0,
    weightOn: true,
    minWeightedBookmarks: 0,
    minBookmarks: 50,     // 2026-12-12 二调：100→50，冷门壁纸也收（实测 100 时严格档只出 1 张）
    freshDays: 0,         // 壁纸不看新鲜度：几年前的经典壁纸照样能用
    skipEngaged: true,
    /* 2026-12-12：只靠「壁紙/wallpaper」两个词，头两轮就搜完了，第 3 轮起只剩 1~2 张。
       这里给一份壁纸专用搜索词表（日文为主、量最大），严格档每词翻 8 页。 */
    keywords: '横長,pc壁紙,デスクトップ壁紙,高解像度,4k,16:9,1920x1080,壁紙 横,横長イラスト,デスクトップ,壁紙,desktop wallpaper,高画質,壁紙 高画質',
    /* 前两个变体会直接变成搜索词（日文量最大 + 英文），其余只做 judge 的 OR 校验 */
    mustTags: ['壁紙', 'wallpaper', '壁纸', '壁紙(背景)', 'pc壁紙', 'デスクトップ壁紙', 'wallpaper(background)', 'desktop wallpaper', '4k', '16:9', '16：9', '高解像度', '1080p', '横長', 'デスクトップ'],
    note: '横屏壁纸：原始比例接近 16:9 才算数，壁纸标签命中任意一个变体就进池，收藏 ≥300 再按加权排序。',
    detail: '壁纸精挑·横屏：不看标签看比例 —— 原始宽高比接近 16:9（容差 ±15%，平衡档放宽到 ±27%，16:10 与 3:2 也收，4:3 与 21:9 挡掉）、原始尺寸 ≥1920×1080（平衡档放宽到 ≥1344×756）、单图作品，三条全过才算壁纸级；壁纸标签（壁紙 / wallpaper / 壁纸 / pc壁紙 / デスクトップ壁紙 / 4K / 16:9 等中英日变体）命中任意一个即可入场；收藏 ≥50 是硬门槛，再过加权排序；不限制发布年份（经典壁纸也能选上）；已评分/已点赞/已收藏的跳过；不收 AI 作品。 【严格度】壁纸预设默认走「平衡」（一半快跑 + 一半 AI 精挑）：壁纸图大，逐张识图又慢又费 token，平衡档够用；想只看 AI 精挑过的，切到严格即可，切去别的预设会自动回到您原来那档，壁纸预设不会改写您设的全局严格度。',
  },
  {
    ...PRESET_DEFAULT,
    name: '壁纸精挑·竖屏',
    builtin: true,
    /* 清新的青草色 */
    cardColor: '#7cc48a',
    glowColor: '#dcfce7',
    ratio: 'tall',        // 9:16（1080×1920），容差放宽到能吃下 9:19.5 的全面屏
    ratioTol: 0.22,       // 2026-12-12 二调：±22%，9:16 ~ 9:19.5 与略窄都收，3:4 仍挡
    hitRoll: true,
    minWidth: 1080,
    minHeight: 1920,
    singleOnly: true,
    strictness: 'balance',
    source: 'all',
    ratingMode: 'all+r18',
    ratingShare: 0,
    authorPerN: 0,
    authorMax: 1,
    maxPerChar: 0,
    weightOn: true,
    minWeightedBookmarks: 0,
    minBookmarks: 50,     // 2026-12-12 二调：100→50（与横屏一致）
    freshDays: 0,
    skipEngaged: true,
    keywords: '縦長,スマホ壁紙,手机壁纸,iphone壁紙,壁紙 縦,高解像度,1080x1920,9:16,縦イラスト,壁紙,壁紙 高画質,vertical wallpaper',
    mustTags: ['壁紙', 'wallpaper', '壁纸', 'スマホ壁紙', '手机壁纸', '手機壁紙', 'iphone壁紙', '縦長', '9:16', '9：16', '高解像度', '縦壁紙', '1080x1920'],
    note: '竖屏壁纸：原始比例接近 9:16（全面屏 9:19.5 也认），壁纸标签命中任意一个变体就进池。',
    detail: '壁纸精挑·竖屏：原始宽高比接近 9:16（容差 ±22%，平衡档放宽到 ±39.6%，9:19.5 的全面屏也收，3:4 与横图挡掉）、原始尺寸 ≥1080×1920（平衡档放宽到 ≥756×1344）、单图作品，三条全过才算手机壁纸；壁纸标签（壁紙 / wallpaper / 壁纸 / スマホ壁紙 / 手机壁纸 / iphone壁紙 / 縦長 / 9:16 等）命中任意一个即可入场；收藏 ≥50 再按加权排序；不限发布年份；已评分/已点赞/已收藏跳过；不收 AI 作品。 【严格度】壁纸预设默认走「平衡」（一半快跑 + 一半 AI 精挑）：壁纸图大，逐张识图又慢又费 token，平衡档够用；想只看 AI 精挑过的，切到严格即可，切去别的预设会自动回到您原来那档，壁纸预设不会改写您设的全局严格度。',
  },
]

const strList = (v) => (Array.isArray(v) ? v : String(v || '').split(/[\n,，]/)).map((s) => String(s).trim()).filter(Boolean)
const num = (v, min, max, def) => {
  const n = Number(v)
  if (!Number.isFinite(n)) return def
  return Math.round(Math.min(max, Math.max(min, n)))
}
const bool = (v, def = false) => (v === undefined || v === null ? def : Boolean(v))

const normTagStats = (v) => (Array.isArray(v) ? v : []).map((x) => {
  const tag = String(x?.tag || '').trim().slice(0, 80)
  const avg = Number(x?.avg)
  return {
    tag,
    works: Math.max(0, Math.round(Number(x?.works) || 0)),
    rated: Math.max(0, Math.round(Number(x?.rated) || 0)),
    avg: Number.isFinite(avg) ? Math.round(avg * 10) / 10 : null,
  }
}).filter((x) => x.tag).slice(0, 400)

export function normalizePreset(raw, fallbackName = '') {
  const __detail = String(raw?.detail || '').trim()
  const p = raw && typeof raw === 'object' ? raw : {}
  const mode = ['all', 'r18', 'r18g', 'all+r18', 'r18+r18g'].includes(String(p.ratingMode)) ? String(p.ratingMode) : 'all'
  const source = ['followed', 'all', 'mix'].includes(String(p.source)) ? String(p.source) : 'all'
  return {
    detail: __detail,
    name: String(p.name || fallbackName || '').trim().slice(0, 24),
    builtin: Boolean(p.builtin),
    note: String(p.note || '').slice(0, 200),
    source,
    followedRatio: num(p.followedRatio, 1, 100, 100),
    cards: num(p.cards, 1, 16, 16),
    images: num(p.images, 0, 40, 6),
    strictness: ['strict', 'balance', 'quantity'].includes(String(p.strictness)) ? String(p.strictness) : '',
    newCheck: bool(p.newCheck, true),
    ratingMode: mode,
    contentMode: ['ai', 'ai+r18g'].includes(String(p.contentMode)) ? String(p.contentMode) : '',
    ratingShare: num(p.ratingShare, 0, 100, 30),
    onlyTags: strList(p.onlyTags).slice(0, 40),
    mustTags: strList(p.mustTags).slice(0, 20),
    anyTags: strList(p.anyTags).slice(0, 80),
    boostTags: strList(p.boostTags).slice(0, 60),
    maxPerChar: Math.max(0, Math.min(16, Number(p.maxPerChar) || 0)),
    noAi: p.noAi !== false,
    blockTags: strList(p.blockTags).slice(0, 40),
    contentNote: String(p.contentNote || '').trim().slice(0, 600),
    authorPerN: num(p.authorPerN, 0, 1000, 0),
    authorMax: num(p.authorMax, 1, 20, 1),
    minBookmarks: num(p.minBookmarks, 0, 1e7, 0),
    minViews: num(p.minViews, 0, 1e8, 0),
    minComments: num(p.minComments, 0, 1e7, 0),
    minLikes: num(p.minLikes, 0, 1e7, 0),
    weightOn: bool(p.weightOn, false),
    weightViews1000: num(p.weightViews1000, 0, 100000, 50),
    weightComment: num(p.weightComment, 0, 100000, 20),
    weightLikes100: num(p.weightLikes100, 0, 100000, 30),
    minWeightedBookmarks: num(p.minWeightedBookmarks, 0, 1e8, 60),
    minTagHits: num(p.minTagHits, 0, 40, 0),
    favOnly: bool(p.favOnly, false),
    followedMin: num(p.followedMin, 0, 30, 0),
    freshDays: num(p.freshDays, 0, 3650, 0),
    skipEngaged: bool(p.skipEngaged, false),
    uniqueAuthors: bool(p.uniqueAuthors, false),
    r18gProb: bool(p.r18gProb, false),
    manMode: bool(p.manMode, false),
    ending: String(p.ending || '').trim().slice(0, 60),
    ratio: ['wide', 'tall'].includes(String(p.ratio)) ? String(p.ratio) : '',
    ratioTol: num(p.ratioTol, 0, 0.6, 0),
    hitRoll: bool(p.hitRoll, false),        // 每轮掷骰决定「喜爱标签至少命中几个」（壁纸精挑用）
    minWidth: num(p.minWidth, 0, 30000, 0),
    minHeight: num(p.minHeight, 0, 30000, 0),
    singleOnly: p.singleOnly === true,
    cardColor: /^#[0-9a-f]{6}$/i.test(String(p.cardColor || '')) ? String(p.cardColor).toLowerCase() : '',
    glowColor: /^#[0-9a-f]{6}$/i.test(String(p.glowColor || '')) ? String(p.glowColor).toLowerCase() : '',
    tagStats: normTagStats(p.tagStats),
    downloadRoot: String(p.downloadRoot || '').trim().slice(0, 260),
    fileTemplate: String(p.fileTemplate || '').trim().slice(0, 160),
  }
}

/** 记住的自建预设（不含内置，名字去重） */
export function customPresets(state) {
  const list = Array.isArray(state?.config?.runPresets) ? state.config.runPresets : []
  return list.map((p) => ({ ...normalizePreset(p), builtin: false })).filter((p) => p.name)
}

/** 全部可选预设：三个内置 + 自建 */
export function allPresets(state) {
  const savedBm = wallSoftBmSaved() ?? state?.config?.wallSoftBm ?? 300
  const builtin = PRESET_BUILTIN.map((p) => {
    const np = normalizePreset(p)
    if (savedBm != null && (np.ratio === 'wide' || np.ratio === 'tall')) np.softBm = savedBm
    return np
  })
  const seen = new Set(builtin.map((p) => p.name))
  const extra = customPresets(state).filter((p) => !seen.has(p.name))
  if (extra.length) return [...builtin, ...extra]
  return [...builtin, normalizePreset({ ...PRESET_DEFAULT, name: '自定义' })]
}

export function activePreset(state) {
  const active = String(state?.config?.runPresetActive || '').trim()
  const list = allPresets(state)
  const hit = list.find((p) => p.name === active)
  if (hit) return hit
  const draft = state?.config?.runPresetDraft ? normalizePreset(state.config.runPresetDraft, '自定义') : null
  // draft 只有在名字还存在于列表里时才算数：预设删掉以后不能继续把那个幽灵当当前选中的
  if (draft && draft.name && draft.name !== '自定义' && list.some((p) => p.name === draft.name)) return draft
  return normalizePreset({ ...(PRESET_BUILTIN[0] || PRESET_DEFAULT) })
}

/** 保存/另存一个预设；返回新的 config 片段 */
export function savePreset(state, raw, { renameFrom = '' } = {}) {
  const preset = normalizePreset(raw, '自定义')
  preset.builtin = false            // 副本不是内置：否则改名/备注/个性化/导出/删除会全部被禁用
  if (!preset.name) preset.name = '自定义'
  const list = customPresets(state)
  const from = String(renameFrom || '').trim()
  const idx = list.findIndex((p) => p.name === (from || preset.name))
  if (idx >= 0) list[idx] = preset
  else list.push(preset)
  return { presets: list.filter((p) => p.name !== '自定义').slice(0, 40), activePreset: preset.name, presetDraft: preset }
}

export function deletePreset(state, name) {
  const nm = String(name || '').trim()
  const list = customPresets(state).filter((p) => p.name !== nm)
  const fallback = PRESET_BUILTIN[0]?.name || '自定义'
  const wasActive = state?.config?.runPresetActive === nm
  const active = wasActive ? fallback : (state?.config?.runPresetActive || fallback)
  return { presets: list, activePreset: active }
}

/** 预设 → 刷Pixiv 的 config 补丁（只写需要覆盖的键） */
export function presetToScrollPatch(preset, favoriteTags = []) {
  const p = normalizePreset(preset)
  const patch = {
    perRound: Math.max(1, Math.min(16, Number(p.cards) || 16)),
    maxImages: p.images,
    ratingMode: p.ratingMode,
    ratingShare: p.ratingShare,
    allowR18: p.ratingMode !== 'all',
    authorPerN: p.authorPerN,
    authorMax: p.authorMax,
    bookmarkMin: p.minBookmarks,
    bookmarkMax: 0,
    minViews: p.minViews,
    minComments: p.minComments,
    minLikes: p.minLikes,
    weightOn: p.weightOn,
    weightViews1000: p.weightViews1000,
    weightComment: p.weightComment,
    weightLikes100: p.weightLikes100,
    minWeightedBookmarks: p.minWeightedBookmarks,
    minTagHits: p.minTagHits,
    requiredTags: p.onlyTags,
    excludeTags: p.blockTags,
  }
  if (p.source === 'followed') {
    patch.followedOnly = true
    patch.followedMinShare = 100
    patch.mustPushWeight = 99
  } else if (p.source === 'mix') {
    patch.followedOnly = true
    patch.followedMinShare = p.followedRatio
    patch.mustPushWeight = 1
  } else {
    patch.followedOnly = false
    patch.followedMinShare = 0
    patch.mustPushWeight = 1
  }
  const tags = Array.isArray(favoriteTags) ? favoriteTags : []
  if (!patch.requiredTags.length && tags.length && p.minTagHits > 0) patch.requiredTags = []
  return patch
}

/** 完整恢复用的键列表 */
export const SCROLL_PATCH_KEYS = [
  'perRound', 'maxImages', 'ratingMode', 'ratingShare', 'allowR18',
  'authorPerN', 'authorMax', 'bookmarkMin', 'minViews', 'minComments', 'minLikes',
  'weightOn', 'weightViews1000', 'weightComment', 'weightLikes100', 'minWeightedBookmarks',
  'minTagHits', 'requiredTags', 'excludeTags', 'followedOnly', 'followedMinShare', 'mustPushWeight',
]

export function presetSummary(preset) {
  const p = normalizePreset(preset)
  const parts = []
  parts.push(p.source === 'followed' ? '只刷已关注' : p.source === 'mix' ? `兼顾（关注 ≥${p.followedRatio}%）` : '刷全部')
  parts.push(`每轮 ${p.cards} 张卡片 · AI 看 ${p.images} 张图`)
  const rm = { all: '只全年龄', r18: '只 R18', r18g: '只 R18G', 'all+r18': `全年龄+R18 ${100 - p.ratingShare}:${p.ratingShare}`, 'r18+r18g': `R18+R18G ${100 - p.ratingShare}:${p.ratingShare}` }
  parts.push(rm[p.ratingMode])
  if (p.authorPerN) parts.push(`每 ${p.authorPerN} 张同作者 ≤${p.authorMax}`)
  if (p.minBookmarks) parts.push(`收藏 ≥${p.minBookmarks}`)
  if (p.weightOn) parts.push('加权收藏')
  if (p.minTagHits) parts.push(`喜好命中 ≥${p.minTagHits}`)
  return parts.join(' · ')
}

export { normScore }

/** 壁纸轮「每轮软收藏」的落盘值：存在插件目录一个小 json 里，重启后也记得 */
const __WBM = () => joinPath()
function joinPath() { return __PD + '/wall-softbm.json' }
export function wallSoftBmSaved() {
  try {
    const j = JSON.parse(__rf(__WBM(), 'utf8'))
    const v = Math.floor(Number(j && j.softBm))
    return Number.isFinite(v) && v >= 0 && v <= 5000 ? v : null
  } catch { return null }
}
export function saveWallSoftBm(v) {
  const n = Math.max(0, Math.min(5000, Math.floor(Number(v) || 0)))
  const path = __WBM()
  const tmp = path + '.tmp-' + process.pid
  try {
    __wf(tmp, JSON.stringify({ softBm: n, at: Date.now() }), 'utf8')
    __rename(tmp, path)
  } catch (err) { try { __rm(tmp, { force: true }) } catch { /* ignore */ } throw err }
  return n
}
