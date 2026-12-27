/**
 * 路由级集成自测（不需要启动 DSH）：
 *   用假的 Cordis ctx 调真实的 index.js apply()，通过 connection.fetch 注册表直接打 fetch handler，
 *   验证 1.9.0 新增的 /vision/providers、/vision/preset、/config 持久化、/presets（通用预设）与删除的 /deps/install。
 *
 * 运行：node tests/routes.test.mjs
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tmpHome = mkdtempSync(join(tmpdir(), 'pg-routes-'))
const oldHome = process.env.DSH_HOME
process.env.DSH_HOME = tmpHome
process.env.DSH_PROFILE = 'desktop'
delete process.env.DSH_PROFILE_DIR

mkdirSync(join(tmpHome, 'profiles', 'desktop'), { recursive: true })
writeFileSync(join(tmpHome, '.credentials.yaml'), 'version: 1\nrefs:\n  TEST_API_KEY: sk-route-test\n', 'utf8')
writeFileSync(join(tmpHome, 'profiles', 'desktop', 'cordis.patch.yml'), JSON.stringify([
  {
    id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai',
    config: { providers: { testprov: { displayName: '测试来源', apiKeyEnv: 'TEST_API_KEY', api: 'openai-completions', baseURL: 'http://127.0.0.1:59999/v1', models: [{ id: 'vl-model', name: 'VL Model', input: ['text', 'image'] }, { id: 'plain-model', name: 'Plain', input: ['text'] }] } } },
  },
  { id: 'agent-default-model', config: { provider: 'testprov', model: 'vl-model' } },
]), 'utf8')

let bad = 0
const ok = (cond, msg) => {
  if (cond) console.log('  ✓ ' + msg)
  else { bad += 1; console.log('  ✗ ' + msg) }
}

const fetchRoutes = new Map()
const llmStub = {
  listProviders: () => [{ id: 'fakehost', name: 'Fake Host' }],
  listConfigurableProviders: async () => [],
  listModels: async () => [{ id: 'vision-x', name: 'Vision X', inputModalities: ['text', 'image'] }, { id: 'text-y', name: 'Text Y', inputModalities: ['text'] }],
}
const ctx = {
  get(name) {
    if (name === 'connection') return { fetch: { register(def) { fetchRoutes.set(def.path, def); return () => {} } } }
    if (name === 'llm') return llmStub
    return undefined
  },
  get llm() { return llmStub },
  get webServer() {
    return { register() { return () => {} } }
  },
  logger: () => ({ info() {}, warn() {}, error() {} }),
  effect() { return () => {} },
  // 故意不调用 tools 回调：这个测试不启动内嵌 duty（它由真 DSH 里的插件管理器验证）
  inject() {},
}

const mod = await import('../index.js')
await mod.apply(ctx)

const call = async (path, method = 'GET', body) => {
  const def = fetchRoutes.get('/api/pixiv-gallery' + path)
  if (!def) throw new Error('route not registered: ' + path)
  const req = new Request('http://local/api/pixiv-gallery' + path, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const res = await def.fetch(req)
  let data = null
  try { data = await res.json() } catch { /* 非 JSON */ }
  return { status: res.status, data }
}

console.log('[1] 路由注册与状态')
{
  ok(fetchRoutes.has('/api/pixiv-gallery/vision/providers'), '/vision/providers 已注册')
  ok(fetchRoutes.has('/api/pixiv-gallery/vision/preset'), '/vision/preset 已注册')
  ok(fetchRoutes.has('/api/pixiv-gallery/vision/test'), '/vision/test 已注册')
  ok(!fetchRoutes.has('/api/pixiv-gallery/vision/hub/install'), '/vision/hub/install 已移除（不再依赖 dsh-providers-hub）')
  ok(!fetchRoutes.has('/api/pixiv-gallery/qq-group-qr'), '原 QQ 群二维码路由已移除')
  const st = await call('/status')
  ok(st.status === 200 && st.data?.version === '1.14.0', '/status 版本 = 1.14.0')
  ok(st.data?.pixivDep?.pluginInstalled === true, '/status 的 pixivDep.pluginInstalled = true（内嵌）')

  /* 1.13.0：代理设置与 ShadowRelay 助手都在画廊侧路由，duty 不再单独挂设置页。 */
  const ps0 = await call('/proxy/settings')
  ok(ps0.status === 200 && ps0.data?.config?.proxyMode === 'auto', '画廊 /proxy/settings 可读（proxyMode 默认 auto）')
  const ps1 = await call('/proxy/settings', 'POST', { proxyUrl: 'http://127.0.0.1:17890', proxyMode: 'only', vpnAuto: false })
  ok(ps1.status === 200 && ps1.data?.config?.proxyUrl === 'http://127.0.0.1:17890' && ps1.data?.config?.proxyMode === 'only' && ps1.data?.config?.vpnAuto === false, '画廊 /proxy/settings 可写（代理地址/only/vpnAuto=false）')
  const sr0 = await call('/proxy/shadowrelay/status')
  ok(sr0.status === 200 && sr0.data?.defaultProxyUrl === 'http://127.0.0.1:17890' && !('pacOk' in (sr0.data || {})), '画廊 /proxy/shadowrelay/status 只做 TCP 探活（无 PAC 字段）且返回默认地址')
  const sr1 = await call('/proxy/shadowrelay/rules', 'POST', { text: JSON.stringify({ domains: ['pixiv.net', 'pximg.net', 'pixiv.org'], ports: [443] }) })
  ok(sr1.status === 200 && sr1.data?.saved === true && sr1.data?.rules?.present === true, '画廊 /proxy/shadowrelay/rules 可保存规则快照')
  const sr2 = await call('/proxy/shadowrelay/rules', 'POST', { text: JSON.stringify({ token: 'secret', serverHost: 'x', domains: ['pixiv.net'], ports: [443] }) })
  ok(sr2.status === 400, '画廊侧也拒绝含 token 的 bootstrap JSON')
  const ctl0 = await call('/proxy/shadowrelay/control')
  ok(ctl0.status === 200 && ctl0.data?.config?.configured === false, '画廊 /proxy/shadowrelay/control 初始未配置')
  const ctlBad = await call('/proxy/shadowrelay/control', 'POST', { host: '127.0.0.1', port: 19443, tlsCertSha256: 'a'.repeat(64) })
  ok(ctlBad.status === 400, '没有令牌时保存控制连接被拒绝')
  const ctlTok = 't'.repeat(16)
  const ctl1 = await call('/proxy/shadowrelay/control', 'POST', { host: '127.0.0.1', port: 19443, tlsCertSha256: 'a'.repeat(64), token: ctlTok })
  ok(ctl1.status === 200 && ctl1.data?.config?.configured === true && ctl1.data?.config?.tokenSaved === true && !JSON.stringify(ctl1.data).includes(ctlTok), '保存 v0.3.0 控制连接成功且不回显令牌')
  const ctl2 = await call('/proxy/shadowrelay/control', 'POST', { clear: true })
  ok(ctl2.status === 200 && ctl2.data?.config?.configured === false, '可清除画廊保存的控制连接')

  const pv = await call('/config', 'POST', { privateFavoriteTags: ['隔离标签A', '隔离标签B'] })
  ok(pv.status === 200, '/config 可写 privateFavoriteTags')
  const pc = await call('/config')
  ok(Array.isArray(pc.data?.config?.privateFavoriteTags) && pc.data.config.privateFavoriteTags.length === 2, 'privateFavoriteTags 已持久化并随 /config 返回')
}

console.log('[2] /vision/providers 来源与模型清单')
let sourceList = null
{
  const r = await call('/vision/providers', 'GET')
  sourceList = r.data
  ok(r.status === 200 && Array.isArray(r.data?.providers), '返回 providers 数组')
  const p = (r.data?.providers || []).find((x) => x.id === 'prov:testprov')
  ok(Boolean(p), '发现 profile 的 prov:testprov 来源')
  ok(p && p.group === 'provider · testprov' && p.label === '测试来源', 'group / label 来自配置')
  ok(p && p.base === 'http://127.0.0.1:59999/v1' && p.hasKey === true, 'base 与 hasKey 正确')
  ok(p && !Object.prototype.hasOwnProperty.call(p, 'key'), '响应里不含 key')
  ok(p && p.models.some((m) => m.id === 'vl-model' && m.vision === true), '模型带 vision 标记')
  ok((r.data?.providers || []).some((x) => x.id === 'host:fakehost' && x.models.some((m) => m.id === 'vision-x')), '宿主 provider 的模型也被列出')
  ok((r.data?.providers || []).some((x) => x.id === 'custom' && x.kind === 'custom'), '来源里有「自定义端点」入口')
  ok(!(r.data?.providers || []).some((x) => x.kind === 'gateway' || String(x.id).startsWith('local:')), 'providers 里不再出现 8326 网关 / 8327 代理来源')
}

console.log('[3] /vision/preset 写入画廊配置并持久化')
{
  const r = await call('/vision/preset', 'POST', { id: 'prov:testprov', model: 'vl-model' })
  ok(r.status === 200 && r.data?.ok === true && r.data?.source === 'prov:testprov', '选 prov:testprov 成功')
  ok(r.data?.key === 'sk-route-test', '/vision/preset 把选中的密钥回给设置页（防止自动保存用旧 state 覆盖）')
  const cfg = await call('/config')
  const c = cfg.data?.config || cfg.data || {}
  ok(c.visionBaseUrl === 'http://127.0.0.1:59999/v1', '/config: visionBaseUrl 写入')
  ok(c.visionApiKey === 'sk-route-test', '/config: visionApiKey 从 credentials refs 带入')
  ok(c.visionModel === 'vl-model' && c.visionSource === 'prov:testprov', '/config: model 与 source 写入')
  const r2 = await call('/vision/preset', 'POST', { id: 'host:fakehost', model: 'vision-x' })
  ok(r2.status === 200 && r2.data?.model === 'vision-x', '选 host:fakehost 成功')
  const cfg2 = await call('/config')
  const c2 = cfg2.data?.config || cfg2.data || {}
  ok(c2.visionBaseUrl === '' && c2.visionApiKey === '' && c2.visionModel === 'vision-x' && c2.visionSource === 'host:fakehost', '选宿主来源会清空自定义端点，保留宿主模型名')
  const r3 = await call('/vision/preset', 'POST', { id: 'prov:nope' })
  ok(r3.status === 404, '不存在的来源返回 404')
  const r4 = await call('/vision/preset', 'POST', { custom: true, base: 'http://127.0.0.1:60000/v1', key: 'sk-x', model: 'my-vl' })
  ok(r4.status === 200 && r4.data?.source === 'custom', '自定义三格写入成功')
  const cfg3 = await call('/config')
  const c3 = cfg3.data?.config || cfg3.data || {}
  ok(c3.visionBaseUrl === 'http://127.0.0.1:60000/v1' && c3.visionApiKey === 'sk-x' && c3.visionModel === 'my-vl' && c3.visionSource === 'custom', '自定义配置持久化')
  const r5 = await call('/vision/preset', 'POST', { id: 'custom' })
  ok(r5.status === 200 && r5.data?.source === 'custom' && r5.data?.base === 'http://127.0.0.1:60000/v1' && r5.data?.model === 'my-vl', '选「自定义端点」不会清掉已填的三格')
  const r6 = await call('/vision/preset', 'POST', { id: 'local:gateway' })
  ok(r6.status === 404, '旧的 local:gateway 来源已不存在（404）')
}

console.log('[4] 预设与内容筛选字段')
{
  const r = await call('/presets')
  const text = JSON.stringify(r.data)
  ok(r.status === 200 && text.includes('探索模式'), '/presets 返回里有通用内置「探索模式」')
  const presetNames = (r.data?.presets || []).filter((p) => p.builtin).map((p) => p.name)
  ok(presetNames.length === 4 && presetNames.every((n) => ['探索模式', '溺爱模式', '壁纸精挑·横屏', '壁纸精挑·竖屏'].includes(n)), '预设响应只含通用内置模板，不含个性化预设')
  ok(text.includes('壁纸') || text.includes('contentNote'), '预设含通用搜索/内容字段')
  const r2 = await call('/config', 'POST', { runPresetDraftContentNote: 'x' })
  ok(r2.status === 200, '/config 可调用')
}

console.log('[5] 安装按钮后端已下线')
{
  const r = await call('/deps/install', 'POST', {})
  ok(r.status === 410, '/deps/install 返回 410（不再允许安装 pixiv-duty）')
  ok(String(r.data?.error || '').includes('不需要再安装'), '返回清楚的说明文案')
}

console.log('[6] 下载目录校验：跨平台绝对路径 + 确认时自动创建')
{
  const nested = join(tmpHome, 'downloads-test', 'nested', '出图')
  const r = await call('/dlroot/check', 'POST', { path: nested })
  ok(r.status === 200 && r.data?.ok === true && r.data?.willCreate === true, '不存在的目录：只读校验通过并标记 willCreate')
  ok(!existsSync(nested), '只读检查不提前建目录（避免输入过程中产生半截目录）')
  const r2 = await call('/dlroot/check', 'POST', { path: nested, create: true })
  ok(r2.data?.ok === true && r2.data?.created === true && existsSync(nested), '确认时自动递归创建目录成功（create:true）')
  const r3 = await call('/dlroot/check', 'POST', { path: nested })
  ok(r3.data?.ok === true && r3.data?.exists === true && r3.data?.created === false, '已存在的目录校验通过')
  const f = join(tmpHome, 'not-a-dir.txt')
  writeFileSync(f, 'x')
  const r4 = await call('/dlroot/check', 'POST', { path: f })
  ok(r4.data?.ok === false && /不是目录/.test(String(r4.data?.reason || '')) && Boolean(r4.data?.error), '指向文件时失败，且 error 与 reason 都有文案（不会只显示 HTTP 200）')
  const r5 = await call('/dlroot/check', 'POST', { path: 'relative/path' })
  ok(r5.data?.ok === false && /完整路径/.test(String(r5.data?.reason || '')), '相对路径给出明确的完整路径错误')
  const src = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  ok(src.includes('!isAbsolute(expanded)') && src.includes('mkdirSync(v, { recursive: true })'), '校验用跨平台 isAbsolute（接受 Linux 的 /root/...）并在 create:true 时 mkdir')
  ok(!/if \(!\/\^\[a-z\]:\[\\\\\/\]\/i\.test\(raw\)/.test(src), '旧的「只认 Windows 盘符」路径校验已移除')
}

console.log('[7] headless Linux：Windows 专属路由已降级 / 旧 PDF 路由已删除')
{
  const r = await call('/restart-dsh', 'POST', {})
  ok(r.status === 501 && /headless Linux/.test(String(r.data?.error || '')), '/restart-dsh 不再用 WMI/taskkill，返回 501 与终端重启提示')
  const c1 = await call('/clipboard/works', 'POST', { items: [{ name: 'x' }] })
  ok(c1.status === 501 && /剪贴板/.test(String(c1.data?.error || '')), '/clipboard/works 在 headless Linux 明确返回 501')
  const c2 = await call('/clipboard/file', 'POST', {})
  ok(c2.status === 501 && /剪贴板/.test(String(c2.data?.error || '')), '/clipboard/file 在 headless Linux 明确返回 501')
  for (const p of ['/preferences/report/info', '/preferences/reports', '/preferences/report/open']) {
    ok(!fetchRoutes.has('/api/pixiv-gallery' + p), '旧 PDF 路由已删除：' + p)
  }
  const d = await call('/dirs')
  ok(d.status === 200 && Array.isArray(d.data?.entries) && d.data.entries.some((e) => e.path === '/'), '/dirs 初始位置包含根目录 /（Linux 目录选择器）')
}

try { rmSync(tmpHome, { recursive: true, force: true }) } catch { /* ignore */ }
if (oldHome === undefined) delete process.env.DSH_HOME
else process.env.DSH_HOME = oldHome

console.log(bad ? `\n有 ${bad} 项失败` : '\n全部通过')
process.exit(bad ? 1 : 0)
