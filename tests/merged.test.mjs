/**
 * 1.9.0 整合改造自测：node tests/merged.test.mjs
 * 覆盖：通用内置预设（个性化预设已移除）、contentNote 归一化、内容硬筛选纯函数、
 *       模型来源发现（profile + 宿主）、报告会话 overlay / headless profile。
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let bad = 0
const ok = (cond, msg) => {
  if (cond) console.log('  ✓ ' + msg)
  else { bad += 1; console.log('  ✗ ' + msg) }
}

console.log('[1] 通用内置预设与个性化字段')
{
  const { allPresets, PRESET_DEFAULT, normalizePreset } = await import('../lib/presets.mjs')
  const list = allPresets({ config: {} })
  const names = list.filter((p) => p.builtin).map((p) => p.name)
  ok(names.length === 4 && names.every((n) => ['探索模式', '溺爱模式', '壁纸精挑·横屏', '壁纸精挑·竖屏'].includes(n)), '内置预设只剩通用模板，不含个性化预设')
  ok(names.length >= 1 && names.includes('探索模式') && names.includes('壁纸精挑·横屏'), '通用模板内置预设仍在')
  ok(PRESET_DEFAULT.contentNote === '' && normalizePreset({ name: 'x' }).contentNote === '', 'contentNote 默认空，缺省不丢字段')
  const longNote = normalizePreset({ name: 'n', contentNote: 'x'.repeat(900) }).contentNote
  ok(longNote.length === 600, 'contentNote 超长截到 600 字符（实际 ' + longNote.length + '）')
  const custom = normalizePreset({ name: '自定义', contentNote: '雨夜的车站', mustTags: ['a'], anyTags: ['b'] })
  ok(custom.contentNote === '雨夜的车站' && custom.mustTags.includes('a') && custom.anyTags.includes('b'), 'contentNote/标签可由用户自定义保存')
}

console.log('[2] 内容硬筛选纯函数')
{
  const { contentRejectReason } = await import('../lib/fastrun.mjs')
  ok(contentRejectReason({ contentNote: '' }, { match: false }) === '', '没设 contentNote 时 match=false 不淘汰')
  ok(contentRejectReason({ contentNote: '雨夜的车站' }, { match: true }) === '', 'match=true 通过')
  ok(contentRejectReason({ contentNote: '雨夜的车站' }, { match: false }) === '没有想看的内容', '设了 contentNote 且 match=false 淘汰')
  ok(contentRejectReason({ contentNote: '雨夜的车站' }, { match: true, reject: '没有撑伞' }) === '没有撑伞', '有 reject 直接淘汰')
  ok(contentRejectReason({ contentNote: '' }, { match: true, reject: '  ' }) === '', '空 reject 不淘汰')
  const src = readFileSync(new URL('../lib/fastrun.mjs', import.meta.url), 'utf8')
  ok(src.includes('快跑：内容模式（只出通过内容筛选的') && src.includes('passed.length = 0') && src.includes('不补位'), '内容模式不补位代码在')
  const vsrc = readFileSync(new URL('../lib/vision.mjs', import.meta.url), 'utf8')
  ok(vsrc.includes('★ 我特别想看到的画面') && vsrc.includes('match=false') && vsrc.includes('reject'), '看图提示词含内容硬规则与 match/reject')
  ok(vsrc.includes('contentSummary') && vsrc.includes('plots') && vsrc.includes('traits'), '画风画像含内容 / 情节 / 表现特点')
}

console.log('[3] 视觉来源发现 / 模型清单')
{
  const tempHome = mkdtempSync(join(tmpdir(), 'pg-merged-'))
  const oldHome = process.env.DSH_HOME
  process.env.DSH_HOME = tempHome
  try {
    const profDir = join(tempHome, 'profiles', 'demo')
    mkdirSync(profDir, { recursive: true })
    writeFileSync(join(tempHome, '.credentials.yaml'), 'version: 1\nrefs:\n  TEST_API_KEY: sk-test\n', 'utf8')
    writeFileSync(join(profDir, 'cordis.patch.yml'), JSON.stringify([
      {
        id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai',
        config: { providers: { siliconflow: { displayName: '硅基流动', apiKeyEnv: 'TEST_API_KEY', api: 'openai-completions', baseURL: 'https://api.siliconflow.cn/v1', models: [{ id: 'Qwen/Qwen3-VL-30B-A3B-Instruct', name: 'Qwen VL', input: ['text', 'image'] }, { id: 'text-only', input: ['text'] }] } } },
      },
      { id: 'agent-default-model', config: { provider: 'siliconflow', model: 'Qwen/Qwen3-VL-30B-A3B-Instruct' } },
    ]), 'utf8')
    const { readProfileProviders, discoverVisionProviders } = await import('../lib/vision-providers.mjs')
    const ps = readProfileProviders(tempHome)
    ok(ps.length === 1 && ps[0].id === 'prov:siliconflow', '读出 profile 的 provider')
    ok(ps[0].base === 'https://api.siliconflow.cn/v1' && ps[0].key === 'sk-test', 'baseURL 与 credentials refs 里的密钥都取到了')
    ok(ps[0].models.some((m) => m.id === 'Qwen/Qwen3-VL-30B-A3B-Instruct' && m.vision === true), '模型 vision 标记来自 input 声明')
    ok(ps[0].models.some((m) => m.id === 'text-only' && m.vision === false), '纯文本模型被标为非视觉')
    const fakeCtx = {
      llm: {
        listProviders: () => [{ id: 'fakehost', name: 'Fake Host' }],
        listModels: async () => [{ id: 'vision-x', name: 'Vision X', inputModalities: ['text', 'image'] }, { id: 'text-y', inputModalities: ['text'] }],
      },
    }
    const galleryHome = join(tempHome, 'gallery')
    mkdirSync(galleryHome, { recursive: true })
    const r = await discoverVisionProviders({ ctx: fakeCtx, galleryHome, refresh: false })
    const sp = r.providers.find((x) => x.id === 'prov:siliconflow')
    ok(Boolean(sp) && sp.hasKey === true, 'providers 返回 hasKey 标记')
    ok(Boolean(sp) && !Object.prototype.hasOwnProperty.call(sp, 'key'), '公开 providers 不回传 key')
    const hp = r.providers.find((x) => x.id === 'host:fakehost')
    ok(Boolean(hp) && hp.models.some((m) => m.id === 'vision-x' && m.vision === true), '宿主 llm 的视觉模型也列出来了')
    ok(existsSync(join(galleryHome, 'vision-providers-cache.json')), 'provider 清单已写缓存')
    const cacheText = readFileSync(join(galleryHome, 'vision-providers-cache.json'), 'utf8')
    ok(!cacheText.includes('sk-test'), '缓存里不落密钥')
    const r2 = await discoverVisionProviders({ ctx: fakeCtx, galleryHome, refresh: false })
    ok(r2.cached === true, '第二次读走缓存')
  } finally {
    if (oldHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
    try { rmSync(tempHome, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}

console.log('[4] 报告会话：跨平台模块 / overlay / headless profile')
{
  const tempHome = mkdtempSync(join(tmpdir(), 'pg-report-'))
  try {
    const profDir = join(tempHome, 'profiles', 'demo')
    mkdirSync(profDir, { recursive: true })
    writeFileSync(join(profDir, 'cordis.patch.yml'), JSON.stringify([
      { id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai', config: { providers: { siliconflow: { displayName: '硅基', apiKeyEnv: 'SF', baseURL: 'https://api.siliconflow.cn/v1', models: [{ id: 'm1' }] } } } },
      { id: 'agent-default-model', config: { provider: 'siliconflow', model: 'm1' } },
    ]), 'utf8')
    const m = await import('../lib/report-session.mjs')
    const ov = m.buildReportOverlay({ home: tempHome, profile: 'demo' })
    const ids = ov.map((x) => x.id)
    ok(ids.includes('credentials') && ov.find((x) => x.id === 'credentials').disabled === false, 'overlay 启用 credentials')
    ok(ids.includes('tool-bash') && ov.find((x) => x.id === 'tool-bash').disabled === true, 'overlay 禁用 tool-bash')
    ok(ov.find((x) => x.id === 'tool-fs').config.write === false, 'overlay 的 tool-fs 只读')
    ok(ids.includes('llm-pi-ai') && ids.includes('agent-default-model'), 'overlay 带上当前 profile 的 provider 与默认模型（避免 NO_ADAPTER）')
    const hp = m.ensureHeadlessProfile({ home: tempHome, log: () => {} })
    ok(hp.ok && existsSync(join(tempHome, 'profiles', 'headless', 'package.json')), 'headless profile 已创建')
    const pkg = JSON.parse(readFileSync(join(tempHome, 'profiles', 'headless', 'package.json'), 'utf8'))
    ok(pkg.dsh.profile.bundles.includes('@deepseek-ai/dsh-headless'), 'headless bundles 含 dsh-headless')
    ok(m.REPORT_PROMPT.includes('8–14 行') && m.REPORT_PROMPT.includes('嫌弃') && m.REPORT_PROMPT.includes('主人'), '报告提示词是「嫌弃 + 认命 + 害臊」版本')
    ok(typeof m.findDshCli === 'function' && typeof m.launchReportSession === 'function', '导出 findDshCli / launchReportSession')
    const idx = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
    ok(idx.includes("import('./lib/report-session.mjs?v=hot'"), 'index.js 已接入跨平台报告会话模块')
    ok(idx.includes('__libInst') && idx.includes("v=hot' + __libInst"), 'lib 热重载 URL 带每实例随机段')
  } finally {
    try { rmSync(tempHome, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}

console.log('[5] 整合标记')
{
  const idx = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  const cli = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  ok(idx.includes("import('./duty/index.js')"), '宿主 index.js 启动内嵌 duty')
  ok(cli.includes('__dutyClientFactory') && cli.includes('__dutyClient.apply(ctx)'), '客户端内嵌 duty 设置页')
  ok(!idx.includes('async function installPixivPlugin'), '宿主端安装 pixiv-duty 的函数已删除')
  ok(!cli.includes('data-pg-depinstall') && !cli.includes("api('/deps/install'"), '客户端安装 pixiv-duty 按钮与调用已删除')
  ok(cli.includes("/vision/providers") && cli.includes("/vision/preset") && cli.includes("/vision/test"), '客户端有来源 / 预设 / 测试接口')
  ok(idx.includes("'/vision/providers'") && idx.includes("'/vision/preset'") && idx.includes("'/vision/test'"), '宿主有来源 / 预设 / 测试路由')
  ok(cli.includes('我想看到的内容（看图判断，写画面/场景）'), '预设编辑区有 contentNote 文本框')
  ok(cli.includes('data-pg-contenttaste') && cli.includes('你喜欢看什么（内容与情节）'), '画像区有内容与情节展示')
}

console.log('[6] 反馈入口 / 二改声明 / 私密标签隔离')
{
  const idx = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  const cli = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  ok(cli.includes("const PG_ISSUES_URL = 'https://github.com/Gen1us1337/dsh-pixiv-kindred-gallery-linux-compatible/issues'"), '客户端反馈链接指向本分支 Issues')
  ok(!cli.includes('qq-group-qr') && !cli.includes('1135741595') && !cli.includes('QQ_GROUP') && !cli.includes('BV19YWn6CEur') && !cli.includes('splanternQAQ/dsh-pixiv-Kindred-Gallery/issues'), '客户端已删除原作者 QQ群 / B站视频 / 原版 issue 反馈入口')
  ok(!idx.includes("'/qq-group-qr'"), '宿主已移除 QQ 群二维码路由')
  ok(!existsSync(new URL('../assets/qq-group.png', import.meta.url)), 'QQ 群二维码图片已从包内删除')
  ok(cli.includes('privateFavoriteTags') && cli.includes('已排除') && cli.includes('cleanList'), '导出偏好预设会过滤隔离的旧喜爱标签')
  ok(pkg.bugs?.url === 'https://github.com/Gen1us1337/dsh-pixiv-kindred-gallery-linux-compatible/issues', 'package.json bugs 指向本分支 Issues')
  ok(readme.includes('未经原作者许可') && readme.includes('不是原插件的附属') && readme.includes('可靠程度和稳定程度无法保证') && readme.includes('514276803@qq.com'), 'README 明确未经许可二改 / 不保证稳定 / 侵权邮箱')
}

console.log(bad ? `\n有 ${bad} 项失败` : '\n全部通过')
process.exit(bad ? 1 : 0)
