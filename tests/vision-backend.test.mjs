/**
 * 1.9.1 视觉后端重写回归测试（不启动 DSH，用本地假 OpenAI 端点 + 假宿主 llm）
 * 覆盖：
 *   - 渠道只有 custom / host，不再有 gateway；
 *   - 选了自定义/provider 时优先走它，即使宿主有可用视觉模型（画风分析不再钉死 host）；
 *   - 宿主渠道带图会先登记附件（attachments.saveImages 被调用），且 host 多模型能顺次回退；
 *   - 自定义失败会自动回退到宿主；
 *   - analyzeStyleProfile / rateAuthorStyle 在宿主可用时仍走自定义端点，走不通时自动回退宿主。
 */
import http from 'node:http'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let bad = 0
const ok = (cond, msg) => {
  if (cond) console.log('  ✓ ' + msg)
  else { bad += 1; console.log('  ✗ ' + msg) }
}

const { resolveVision, visionCall, probeVision } = await import('../lib/visionhub.mjs')
const { analyzeStyleProfile, rateAuthorStyle } = await import('../lib/vision.mjs')

const BATCH_STYLE = JSON.stringify({ summary: '这一批画风总结测试文本', keywords: ['a'], contentSummary: '内容总结测试', contentKeywords: ['c1'], plots: ['plot-1'], traits: ['trait-1'] })
const MERGED_STYLE = JSON.stringify({ summary: '合并后的画风画像总结测试文本', keywords: ['x'], contentSummary: '合并内容总结', contentKeywords: ['c2'], plots: ['plot-2'], traits: ['trait-2'], xpTitle: '测试口味' })
const AUTHOR_STYLE = JSON.stringify({ dims: { line: '细线勾边', color: '赛璐璐', light: '柔光', compose: '局部特写', body: '纤细', cloth: '白丝', mood: '暧昧', spice: '眼神' }, spot: '辨识度测试' })

const readBody = (req) => new Promise((resolve) => {
  let s = ''
  req.on('data', (c) => { s += c })
  req.on('end', () => resolve(s))
})

async function startCustom(handler) {
  const calls = []
  const server = http.createServer(async (req, res) => {
    const raw = await readBody(req)
    let body = null
    try { body = JSON.parse(raw) } catch { /* ignore */ }
    calls.push({ url: req.url, body })
    const out = await handler({ url: req.url, body, raw, calls })
    res.writeHead(out.status || 200, { 'content-type': 'application/json' })
    res.end(out.body !== undefined ? (typeof out.body === 'string' ? out.body : JSON.stringify(out.body)) : '')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  return { base: `http://127.0.0.1:${port}/v1`, calls, close: () => new Promise((r) => server.close(r)) }
}

function chatOK(text) {
  return { status: 200, body: { choices: [{ message: { content: text } }] } }
}

function makeHost(textFor) {
  const calls = { hostCalls: 0, reqs: [], saveCalls: 0, saved: [] }
  const llm = {
    listConfigurableProviders: async () => [],
    listProviders: () => [{ id: 'fakehost', name: 'Fake Host' }],
    listModels: async () => [
      { id: 'host-vl', name: 'Host VL', inputModalities: ['text', 'image'] },
      { id: 'other-vl', name: 'Other VL', inputModalities: ['text', 'image'] },
    ],
    stream: (req) => {
      calls.hostCalls += 1
      calls.reqs.push(req)
      return (async function* () {
        const t = textFor(req, calls)
        if (t === '__ERROR__') {
          yield { type: 'finish', reason: { kind: 'error', failure: { message: 'mock host model error' } } }
          return
        }
        yield { type: 'text-delta', text: t }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const attachments = {
    saveImages: async (arr) => {
      calls.saveCalls += 1
      calls.saved = arr
      return arr.map((_, i) => ({ attachmentId: 'att-' + calls.saveCalls + '-' + i }))
    },
  }
  const ctx = {
    llm, attachments,
    get(name) {
      if (name === 'llm') return llm
      if (name === 'attachments') return attachments
      return undefined
    },
  }
  return { ctx, llm, attachments, calls }
}

console.log('[1] resolveVision：只有 custom / host，不再有 gateway')
{
  const { llm, attachments } = makeHost(() => '')
  const host = { llm, provider: 'fakehost', model: 'host-vl', all: [{ provider: 'fakehost', model: 'other-vl' }], attachments }
  let plan = await resolveVision({ config: {}, host })
  ok(plan.ok && plan.channels.length === 2 && plan.channels.every((c) => c.kind === 'host'), '无自定义端点时只列宿主渠道')
  ok(plan.channels[0].provider === 'fakehost' && plan.channels[0].model === 'host-vl' && plan.channels[0].attachments === attachments, 'host 渠道带 attachments，当前模型排第一')
  plan = await resolveVision({ config: { visionBaseUrl: 'http://127.0.0.1:59999/v1', visionApiKey: 'k', visionModel: 'custom-vl' }, host })
  ok(plan.channels[0].kind === 'custom' && plan.channels[0].model === 'custom-vl', 'auto：自定义端点在前，宿主兜底在后')
  ok(plan.channels.filter((c) => c.kind === 'host').length === 2, '自定义之后仍有宿主各模型渠道')
  ok(plan.channels.every((c) => c.kind === 'custom' || c.kind === 'host'), '返回里绝不出现 gateway 渠道')
  plan = await resolveVision({ config: { visionSource: 'host:fakehost', visionModel: 'other-vl' }, host })
  ok(plan.channels[0].kind === 'host' && plan.channels[0].model === 'other-vl', '选定 host 来源时选中的宿主模型排第一')
  plan = await resolveVision({ config: { visionBaseUrl: 'http://127.0.0.1:59999/v1', visionModel: 'custom-vl' }, host, only: 'host' })
  ok(plan.ok && plan.channels.every((c) => c.kind === 'host'), 'only=host 只保留宿主渠道')
  plan = await resolveVision({ config: {}, host: null, only: 'gateway' })
  ok(!plan.ok, 'only=gateway 已不存在（旧网关测试应失败，不再静默回退其他渠道）')
  plan = await resolveVision({ config: {}, host: null })
  ok(!plan.ok && /DSH/.test(plan.error), '既无自定义端点又无宿主模型时给出明确错误')
}

console.log('[2] visionCall：自定义端点优先，不调用宿主')
{
  const srv = await startCustom(({ url }) => url.endsWith('/chat/completions') ? chatOK('custom-ok') : { status: 404, body: {} })
  const { ctx, calls } = makeHost(() => 'host-should-not-be-called')
  const host = { llm: ctx.llm, provider: 'fakehost', model: 'host-vl', all: [{ provider: 'fakehost', model: 'other-vl' }], attachments: ctx.attachments }
  const got = await visionCall({
    config: { visionSource: 'custom', visionBaseUrl: srv.base, visionApiKey: 'k', visionModel: 'custom-vl', visionEffort: 'normal' },
    host, messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], system: 'sys',
  })
  ok(got.text === 'custom-ok' && got.kind === 'custom', '自定义端点成功返回')
  ok(srv.calls.some((c) => c.url === '/v1/responses') && srv.calls.some((c) => c.url === '/v1/chat/completions'), '先试 Responses，再退 Chat Completions')
  ok(calls.hostCalls === 0, '自定义端点成功时不调用宿主（即使宿主有可用视觉模型）')
  await srv.close()
}

console.log('[3] visionCall：宿主渠道带图要登记附件；单模型失败换下一个宿主模型')
{
  const { ctx, calls } = makeHost((req) => req.model === 'host-vl' ? '__ERROR__' : 'host-fallback-ok')
  const host = { llm: ctx.llm, provider: 'fakehost', model: 'host-vl', all: [{ provider: 'fakehost', model: 'other-vl' }], attachments: ctx.attachments }
  const got = await visionCall({
    config: { visionSource: 'host:fakehost', visionModel: 'host-vl' }, host,
    messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } }, { type: 'text', text: '看图' }] }],
  })
  ok(got.text === 'host-fallback-ok' && got.kind === 'host' && got.model === 'other-vl', 'host-vl 失败后自动换到 other-vl')
  ok(calls.saveCalls >= 1, 'host 带图调用触发了 attachments.saveImages')
  const imgPart = calls.reqs[0]?.messages?.[0]?.content?.[0]
  ok(Boolean(imgPart && imgPart.attachment && imgPart.attachment.attachmentId), '发给宿主 llm 的图片已换成附件引用（不是原始 base64）')
  ok(!calls.reqs[0]?.messages?.[0]?.content?.[0]?.source, '原始 source 字段没有直接交给宿主')
  ok(calls.hostCalls >= 2, '尝试了两个宿主模型')
  ok(got.provider === 'fakehost', '返回里带 provider')
}

console.log('[4] visionCall：自定义失败自动回退宿主')
{
  const srv = await startCustom(() => ({ status: 500, body: { error: 'mock down' } }))
  const { ctx, calls } = makeHost(() => 'host-after-custom-fail')
  const host = { llm: ctx.llm, provider: 'fakehost', model: 'host-vl', all: [], attachments: ctx.attachments }
  const got = await visionCall({
    config: { visionSource: 'custom', visionBaseUrl: srv.base, visionApiKey: 'k', visionModel: 'custom-vl-failover' }, host,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
  })
  ok(got.text === 'host-after-custom-fail' && got.kind === 'host', '自定义端点 500 后回退到了 DSH 宿主')
  ok(calls.hostCalls > 0, '确实调用了宿主模型')
  await srv.close()
}

console.log('[5] analyzeStyleProfile / rateAuthorStyle：宿主可用时仍优先自定义端点')
{
  const home = mkdtempSync(join(tmpdir(), 'pg-vision-'))
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  for (const id of ['101', '102']) {
    mkdirSync(join(home, 'pagecache', id), { recursive: true })
    writeFileSync(join(home, 'pagecache', id, 'p0.jpg'), png)
  }
  const srv = await startCustom(({ url, raw }) => {
    if (!url.endsWith('/chat/completions')) return { status: 404, body: {} }
    if (raw.includes('只看这一位作者')) return chatOK(AUTHOR_STYLE)
    if (raw.includes('合并成一份')) return chatOK(MERGED_STYLE)
    return chatOK(BATCH_STYLE)
  })
  const { ctx, calls } = makeHost((req, c) => {
    const raw = JSON.stringify(req.messages || [])
    if (raw.includes('合并成一份')) return MERGED_STYLE
    return BATCH_STYLE
  })
  const config = { visionSource: 'custom', visionBaseUrl: srv.base, visionApiKey: 'k', visionModel: 'custom-vl-style', visionEffort: 'normal' }
  const works = [
    { id: '101', title: '作品一', artist: 'A', tags: ['a'], score: 9, source: 'test' },
    { id: '102', title: '作品二', artist: 'B', tags: ['b'], score: 9, source: 'test' },
  ]
  const r = await analyzeStyleProfile(ctx, { home, works, config, log: () => {} })
  ok(r.ok === true, 'analyzeStyleProfile 成功')
  ok(r.style && r.style.contentSummary === '合并内容总结' && r.style.plots.includes('plot-2'), '返回内容/情节字段（来自自定义端点的结果）')
  ok(String(r.style.model || '').includes('custom-vl-style'), '画风分析实际走的是自定义端点模型（不是宿主 deepseek）')
  ok(calls.hostCalls === 0, '自定义端点正常时画风分析完全不调用宿主')
  ok(srv.calls.some((c) => c.url === '/v1/chat/completions'), '自定义端点确实收到了画风分析请求')

  const a = await rateAuthorStyle(ctx, { home, author: 'A', work: works[0], config, log: () => {} })
  ok(a.ok === true && a.provider === 'custom' && a.model === 'custom-vl-style', 'rateAuthorStyle 也优先走自定义端点')
  ok(a.style && a.spot === '辨识度测试', '作者画风 JSON 正常解析')
  ok(calls.hostCalls === 0, '作者画风也没有退回宿主')

  /* 自定义失败 → analyzeStyleProfile 自动回退宿主（宿主带图、attachments、JSON 解析都得通） */
  const srvDown = await startCustom(() => ({ status: 503, body: { error: 'mock down' } }))
  const config2 = { visionSource: 'custom', visionBaseUrl: srvDown.base, visionApiKey: 'k', visionModel: 'custom-vl-style-down', visionEffort: 'normal' }
  const before = calls.hostCalls
  const r2 = await analyzeStyleProfile(ctx, { home, works, config: config2, log: () => {} })
  ok(r2.ok === true, '自定义端点挂掉后画风分析仍能靠宿主成功')
  ok(calls.hostCalls > before, '回退时真的调用了宿主模型')
  ok(calls.saveCalls > 0, '回退宿主的带图请求也登记了附件')
  ok(String(r2.style.model || '').startsWith('fakehost/'), '回退后的 style.model 标明是宿主 fakehost')
  await srv.close()
  await srvDown.close()
  rmSync(home, { recursive: true, force: true })
}

console.log('[6] probeVision：只测 custom 时即使宿主可用也不会误判成 ready')
{
  const srv = await startCustom(({ url }) => url.endsWith('/chat/completions') ? chatOK('红色') : { status: 404, body: {} })
  const { ctx } = makeHost(() => AUTHOR_STYLE)
  const host = { llm: ctx.llm, provider: 'fakehost', model: 'host-vl', all: [], attachments: ctx.attachments }
  /* 用只返回 AUTHOR_STYLE 的宿主（答错颜色），但 only=custom 时根本不该碰宿主 */
  const r = await probeVision({ config: { visionSource: 'custom', visionBaseUrl: srv.base, visionModel: 'probe-vl', visionApiKey: 'k' }, host, force: true, only: 'custom' })
  ok(r.ready === true && r.via === 'custom', 'probeVision only=custom 用自定义端点测出能看图')
  await srv.close()
  /* 宿主答错颜色 → ready=false，而不是因为空文本/异常掩盖 */
  const h2 = makeHost(() => '未知')
  const host2 = { llm: h2.ctx.llm, provider: 'fakehost', model: 'host-vl', all: [], attachments: h2.ctx.attachments }
  const r2 = await probeVision({ config: { visionSource: 'host:fakehost', visionModel: 'host-vl' }, host: host2, force: true, only: 'host' })
  ok(r2.ready === false && Array.isArray(r2.checks) && r2.checks.some((x) => x.kind === 'host' && x.ok === false), '宿主答 Unknown 颜色时被正确判为不能看图')
}

console.log(bad ? `\n有 ${bad} 项失败` : '\n全部通过')
process.exit(bad ? 1 : 0)
