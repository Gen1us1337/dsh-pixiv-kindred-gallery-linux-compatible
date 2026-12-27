/**
 * ShadowRelay 本地代理兼容回归（1.12.0）：
 *   · 规则 JSON 白名单（接受 rules.json / shadowrelay-rules.json，拒绝 bootstrap/client.json/token）
 *   · 规则覆盖：pixiv.net 覆盖 www.pixiv.net（反向不成立）
 *   · 只读探活：TCP 本地端口（headless 不依赖 PAC/浏览器；不访问 Pixiv）
 *   · proxyMode：auto / prefer / only；only 失败不回退
 *   · ensureProxy 不 spawn shadowrelay-client
 *   · duty 路由 smoke（不依赖 DSH）
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import http from 'node:http'
import net from 'node:net'

import {
  parseShadowRelayRulesJson, shadowrelayCoverage, isDomainCovered,
  saveShadowRelayRules, readShadowRelayRules, clearShadowRelayRules,
  probeShadowRelay, shadowrelayStatus, isShadowRelayClientPath, shadowrelayRulesPath,
  normalizeLocalProxyUrl, SHADOWRELAY_DEFAULT_PROXY,
} from '../duty/lib/shadowrelay.mjs'
import {
  CONTROL_TYPE_API_REQUEST, CONTROL_TYPE_API_RESPONSE,
  encodeControlFrame, decodeControlFrames,
  normalizeControlFingerprint, validateControlConnection,
  saveShadowRelayControlConfig, publicShadowRelayControlConfig,
  readShadowRelayControlConfig, clearShadowRelayControlConfig,
} from '../lib/shadowrelay-control.mjs'

let bad = 0
const ok = (cond, msg) => {
  if (cond) console.log('  ✓ ' + msg)
  else { bad += 1; console.log('  ✗ ' + msg) }
}

const sampleRules = {
  schemaVersion: 1, kind: 'shadowrelay-rules',
  domains: ['Pixiv.net', '*.pximg.net', 'pixiv.org', 'pixiv.net'],
  ports: [443, 80, 443], ipCidrs: ['10.0.0.0/8'],
}
const tmpHome = mkdtempSync(join(tmpdir(), 'pg-shadowrelay-'))

try {
  console.log('[1] 规则 JSON 白名单 / 拒绝连接凭据')
  const p1 = parseShadowRelayRulesJson(JSON.stringify(sampleRules))
  ok(p1.ok === true, '完整 v0.2.x 旧版规则（schemaVersion/kind/domains/ports/ipCidrs）接受（v0.3.0 新客户端不再有本地 rules.json）')
  ok(p1.rules.domains.length === 3 && p1.rules.domains.includes('pximg.net'), 'domains 小写、去 *.、去重并去尾点')
  ok(p1.rules.ports.length === 2 && p1.rules.ports[0] === 80 && p1.rules.ports[1] === 443, 'ports 去重排序')
  ok(parseShadowRelayRulesJson('{"domains":["pixiv.org"],"ports":[443]}').ok === true, '最小形式 domains/ports 也接受')
  ok(parseShadowRelayRulesJson('{"domains":["pixiv.org"],"ports":[443],"extra":"x"}').ok === false, '未知顶层字段拒绝')
  const boot = {
    schemaVersion: 1, serverHost: 'hk.example.net', serverPort: 8443, tlsCertSha256: 'x'.repeat(64),
    token: 'SECRET-SHOULD-NOT-LEAK', domains: ['pixiv.net'], ipCidrs: [], ports: [443],
  }
  const pb = parseShadowRelayRulesJson(JSON.stringify(boot))
  ok(pb.ok === false && /连接配置|token|轮换/.test(String(pb.error)), 'client-bootstrap.json（token/服务器字段）被拒绝并提示轮换')
  ok(!JSON.stringify(pb).includes('SECRET-SHOULD-NOT-LEAK'), '拒绝结果不回显 token')
  ok(parseShadowRelayRulesJson(JSON.stringify({ domains: ['pixiv.net'], ports: [443], proxy: {}, rules: {}, server: {} })).ok === false, 'client.json 的 proxy/rules/server 包装被拒绝')
  ok(parseShadowRelayRulesJson('{"domains":"pixiv.net","ports":[443]}').ok === false, 'domains 非数组拒绝')
  ok(parseShadowRelayRulesJson('{"domains":["pixiv.net"],"ports":[70000]}').ok === false, 'ports 超范围拒绝')
  ok(parseShadowRelayRulesJson('{"domains":["pixiv.net"],"ports":[443],"schemaVersion":2}').ok === false, '非法 schemaVersion 拒绝')
  ok(parseShadowRelayRulesJson('{"domains":["pixiv.net"],"ports":[443],"kind":"other"}').ok === false, '非法 kind 拒绝')
  ok(parseShadowRelayRulesJson('{bad json').ok === false, '非法 JSON 拒绝')
  ok(parseShadowRelayRulesJson(' '.repeat(70000)).ok === false, '超过 64KiB 的文本拒绝')

  console.log('[2] 规则快照只写插件自己的文件（0600），失败不覆盖')
  const goodText = JSON.stringify(sampleRules)
  const save1 = saveShadowRelayRules(tmpHome, goodText)
  ok(save1.ok === true, '保存规范化规则成功')
  ok(existsSync(shadowrelayRulesPath(tmpHome)) === true, '规则快照位于插件自己的 duty 家目录')
  const rawSaved = readFileSync(shadowrelayRulesPath(tmpHome), 'utf8')
  ok(!rawSaved.includes('token') && !rawSaved.includes('serverHost') && !rawSaved.includes('tlsCertSha256'), '快照不含 token/服务器信息字段')
  const got = readShadowRelayRules(tmpHome)
  ok(got && got.rules.domains.length === 3 && got.rules.ports.includes(443), '可读回规范化规则')
  ok((save1.rules && save1.rules.domains.length === 3), '保存返回规范化规则')
  const saveBad = saveShadowRelayRules(tmpHome, JSON.stringify(boot))
  ok(saveBad.ok === false, '保存 bootstrap 被拒绝')
  ok(readFileSync(shadowrelayRulesPath(tmpHome), 'utf8') === rawSaved, '被拒绝的保存不会改动已有快照')
  ok(clearShadowRelayRules(tmpHome).ok === true && !existsSync(shadowrelayRulesPath(tmpHome)), '清空只删除插件的规则快照')
  ok(clearShadowRelayRules(tmpHome).ok === true, '重复清空幂等')
  ok(readShadowRelayRules(tmpHome) === null, '清空后读不到规则')

  console.log('[3] 规则覆盖方向 / 无快照不误报')
  ok(isDomainCovered(['pixiv.net'], 'www.pixiv.net') === true, 'pixiv.net 覆盖 www.pixiv.net')
  ok(isDomainCovered(['www.pixiv.net'], 'pixiv.net') === false, 'www.pixiv.net 不覆盖 pixiv.net（方向正确）')
  const fullCov = shadowrelayCoverage({ domains: ['pixiv.net', 'pximg.net', 'pixiv.org'], ports: [443] })
  ok(fullCov.checked === true && fullCov.ok === true && fullCov.warnings.length === 0, '完整覆盖无警告')
  const miss = shadowrelayCoverage({ domains: ['www.pixiv.net'], ports: [80] })
  ok(miss.ok === false && miss.missingDomains.includes('pixiv.net') && miss.missingPorts.includes(443), '缺域名/缺 443 给出警告')
  const emptyCov = shadowrelayCoverage(null)
  ok(emptyCov.checked === false && emptyCov.ok === null && emptyCov.warnings.length === 1, '无快照时 checked=false，不产生“缺失覆盖”警告')

  console.log('[4] headless 只读探活：只 TCP 连本机代理端口，不依赖 PAC/浏览器，不访问 Pixiv')
  const probes = []
  const goodServer = http.createServer((req) => { probes.push(req.method + ' ' + req.url); req.resume() })
  await new Promise((resolve) => goodServer.listen(0, '127.0.0.1', resolve))
  const goodPort = goodServer.address().port
  const st1 = await probeShadowRelay(`http://127.0.0.1:${goodPort}`, { timeoutMs: 500 })
  ok(st1.configured === true && st1.listening === true && st1.ready === true && st1.error === '', 'TCP 端口可连 → 本地 HTTP 代理端口已监听（ready）')
  ok(probes.length === 0, '探活不向本地端口发 HTTP 请求/PAC，更不访问 Pixiv')
  ok(!Object.prototype.hasOwnProperty.call(st1, 'pacOk'), '状态里不再有 PAC 检测字段')
  goodServer.close()

  const portProbe = net.createServer()
  await new Promise((resolve) => portProbe.listen(0, '127.0.0.1', resolve))
  const closedPort = portProbe.address().port
  await new Promise((resolve) => portProbe.close(resolve))
  const st3 = await probeShadowRelay(`http://127.0.0.1:${closedPort}`, { timeoutMs: 300 })
  ok(st3.configured === true && st3.listening === false && st3.ready === false && /未检测到/.test(String(st3.error)), '端口没开 → 未检测到本地代理')

  const st4 = await probeShadowRelay('http://8.8.8.8:17890', { timeoutMs: 100 })
  ok(st4.configured === true && st4.listening === false && /回环/.test(String(st4.error)), '非回环 proxyUrl 不探测（SSRF 限制）')
  ok(normalizeLocalProxyUrl('http://localhost:17890').proxyUrl === 'http://127.0.0.1:17890', 'localhost 规范化为 127.0.0.1 再探活')
  ok(normalizeLocalProxyUrl('http://127.0.0.1:17890/other').ok === false, '带路径的 proxyUrl 拒绝')
  ok(normalizeLocalProxyUrl('socks5://127.0.0.1:17890').ok === false, 'SOCKS 不当作 ShadowRelay HTTP 代理探测')
  const srSrc = readFileSync(new URL('../duty/lib/shadowrelay.mjs', import.meta.url), 'utf8')
  ok(!srSrc.includes("'/proxy.pac'") && !srSrc.includes('httpHead'), '探活实现不再依赖 /proxy.pac 或浏览器 PAC')

  const stSaved = await shadowrelayStatus({ home: tmpHome, proxyUrl: `http://127.0.0.1:${goodPort}` })
  ok(stSaved.defaultProxyUrl === SHADOWRELAY_DEFAULT_PROXY && stSaved.rules.present === false, 'status 无快照时仍返回默认地址并标未粘贴')
  saveShadowRelayRules(tmpHome, goodText)
  const stSaved2 = await shadowrelayStatus({ home: tmpHome, proxyUrl: `http://127.0.0.1:${closedPort}` })
  ok(stSaved2.rules.present === true && stSaved2.rules.coverage.checked === true, 'status 带快照摘要与覆盖结果')
  clearShadowRelayRules(tmpHome)
  console.log('[5] proxyMode：auto 保持旧顺序；only 仅走配置代理、绝不回退')
  const cfgMod = await import('../duty/lib/config.mjs')
  ok(cfgMod.DEFAULTS.proxyMode === 'auto', 'proxyMode 默认 auto')
  ok(cfgMod.normalizeCfg({ proxyMode: 'only' }).proxyMode === 'only', 'normalizeCfg 接受 only')
  ok(cfgMod.clampCfg({ proxyMode: 'bogus' }).proxyMode === 'auto', '非法的 proxyMode 回落到 auto')
  const { setProxyProvider, proxyCandidates, lastResortImage } = await import('../lib/net.mjs')
  const envKeys = ['PIXIV_GALLERY_PROXY', 'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']
  const oldEnv = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]))
  const pUrl = 'http://127.0.0.1:17890'
  const envUrl = 'http://127.0.0.1:17999'
  try {
    for (const k of envKeys) delete process.env[k]
    process.env.PIXIV_GALLERY_PROXY = envUrl
    setProxyProvider(() => ({ url: pUrl, mode: 'only' }))
    const only = await proxyCandidates({ force: true })
    ok(only.length === 1 && only[0] === pUrl, 'only → [proxyUrl]（无 env、无直连）')
    let imageFallbackBlocked = false
    try {
      await lastResortImage('https://i.pximg.net/img-master/img/1.jpg', {}, new Error('proxy route failed'))
    } catch (e) { imageFallbackBlocked = String(e?.message) === 'proxy route failed' }
    ok(imageFallbackBlocked, 'only 模式下图片直连兜底也不会绕过代理')
    setProxyProvider(() => ({ url: pUrl, mode: 'prefer' }))
    const pref = await proxyCandidates({ force: true })
    ok(pref.length === 3 && pref[0] === pUrl && pref[1] === envUrl && pref[2] === '', 'prefer → [proxyUrl, env, 直连]')
    setProxyProvider(() => ({ url: pUrl, mode: 'auto' }))
    const auto = await proxyCandidates({ force: true })
    ok(auto.length === 3 && auto[0] === '' && auto[1] === pUrl && auto[2] === envUrl, 'auto → [直连, proxyUrl, env]（旧顺序保持）')
    setProxyProvider(() => ({ url: '', mode: 'only' }))
    const noUrl = await proxyCandidates({ force: true })
    ok(noUrl.length === 0, 'only 且没配 proxyUrl → 空候选（不偷偷直连）')
  } finally {
    setProxyProvider(null)
    for (const k of envKeys) { if (oldEnv[k] === undefined) delete process.env[k]; else process.env[k] = oldEnv[k] }
  }

  console.log('[6] ensureProxy 不 spawn shadowrelay-client；only 失败中止')
  const { ensureProxy } = await import('../duty/lib/runner.mjs')
  const fakeSr = join(tmpHome, 'shadowrelay-client')
  writeFileSync(fakeSr, '#!/bin/sh\n')
  ok(isShadowRelayClientPath(fakeSr) === true, '识别 ShadowRelay 客户端路径名')
  ok(isShadowRelayClientPath(join(tmpHome, 'mihomo')) === false, '其它代理程序不被误伤')
  const rGuard = await ensureProxy({ proxyUrl: 'http://127.0.0.1:1', vpnAuto: true, vpnPath: fakeSr, proxyMode: 'auto' }, { probeMs: 100 })
  ok(rGuard.ok === false && /ShadowRelay/.test(String(rGuard.error)) && /手动/.test(String(rGuard.error)), 'vpnAuto + shadowrelay-client → 不 spawn，提示手动启动')
  const rOnlyNo = await ensureProxy({ proxyUrl: '', proxyMode: 'only', vpnAuto: false }, { probeMs: 100 })
  ok(rOnlyNo.ok === false && /仅用配置代理|only/.test(String(rOnlyNo.error)), 'only 且没配代理 → 中止')
  const rOnlyDown = await ensureProxy({ proxyUrl: 'http://127.0.0.1:1', proxyMode: 'only', vpnAuto: false }, { probeMs: 100 })
  ok(rOnlyDown.ok === false && /仅用配置代理|only/.test(String(rOnlyDown.error)), 'only 且代理端口不通 → 中止，不回退')
  const rAutoDown = await ensureProxy({ proxyUrl: 'http://127.0.0.1:1', proxyMode: 'auto', vpnAuto: false }, { probeMs: 100 })
  ok(rAutoDown.ok === true, 'auto 且代理不通 → 保留旧行为（照常开跑/预检再判）')

  console.log('[7] duty HTTP 路由 smoke（无 DSH 依赖）')
  const { createApi } = await import('../duty/lib/http.mjs')
  const api = createApi({ home: tmpHome, toolset: {}, log: () => {}, ctx: null })
  ok(Boolean(api.routes['/proxy/shadowrelay/status'] && api.routes['/proxy/shadowrelay/rules']), 'ShadowRelay 两个 duty 路由已注册')
  const rStatus = await api.handle('GET', '/proxy/shadowrelay/status', new URLSearchParams(), undefined)
  ok(rStatus.status === 200 && rStatus.body?.ok === true && rStatus.body.defaultProxyUrl === SHADOWRELAY_DEFAULT_PROXY, 'GET status 返回默认地址与状态')
  const rSave = await api.handle('POST', '/proxy/shadowrelay/rules', new URLSearchParams(), { text: goodText })
  ok(rSave.status === 200 && rSave.body?.saved === true && rSave.body?.rules?.present === true, 'POST rules 保存并返回快照状态')
  const rBad = await api.handle('POST', '/proxy/shadowrelay/rules', new URLSearchParams(), { text: JSON.stringify(boot) })
  ok(rBad.status === 400 && rBad.body?.ok === false, 'POST bootstrap 返回 400 且不保存')
  const rClear = await api.handle('POST', '/proxy/shadowrelay/rules', new URLSearchParams(), { clear: true })
  ok(rClear.status === 200 && rClear.body?.cleared === true && rClear.body?.rules?.present === false, 'POST clear 只清空插件快照')

  console.log('[8] 登录 Pixiv 也与抓图走同一套代理（token 验证 / 浏览器登录）')
  const loginSrc = readFileSync(new URL('../duty/lib/login-pixiv.mjs', import.meta.url), 'utf8')
  ok(loginSrc.includes('net.proxiedRequest(TOKEN_URL'), '登录换 token 走 lib/net.mjs（proxyUrl / proxyMode）')
  ok(!/await fetch\(TOKEN_URL/.test(loginSrc), '登录不再裸 fetch 绕过代理')
  ok(/launchPersistentContext\([\s\S]*?\bproxy,/.test(loginSrc), 'Playwright 浏览器登录配置 proxy')
  ok(/chromium\.launch\(\{ channel, headless: true, proxy \}\)/.test(loginSrc), '浏览器内换 token 的兜底也带 proxy')

  console.log('[9] 手贴 refresh_token 的登录态判定（不能被网页游客态误判）')
  const idxSrc = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  ok(/if \(!loginOk && String\(cred\?\.refreshToken/.test(idxSrc), '无网页 cookie 时，refresh_token 视为已登录')
  ok(idxSrc.includes("loginVia = 'refresh_token'"), '预检返回 loginVia=refresh_token')
  ok(!idxSrc.includes('请先在刷Pixiv 插件里重新登录账号'), '登录失败提示不再指向不存在的独立刷Pixiv插件')
  const clientSrc = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  ok(!clientSrc.includes('在刷Pixiv 插件里重新登录 pixiv 账号'), '前端“账号未登录”弹窗不再要求去刷Pixiv插件登录')

  console.log('[10] ShadowRelay v0.3.0 Control API 客户端（帧 / 校验 / 本地连接配置）')
  ok(normalizeControlFingerprint('AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99') === 'aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899', '指纹去冒号并转小写（与 Hashes.normalizeFingerprint 一致）')
  let badFp = false
  try { normalizeControlFingerprint('not-a-fingerprint') } catch { badFp = true }
  ok(badFp, '非法证书指纹被拒绝')
  let badTok = false
  try { validateControlConnection({ host: '127.0.0.1', port: 1, tlsCertSha256: 'a'.repeat(64), token: 'short' }) } catch { badTok = true }
  ok(badTok, '过短的客户端令牌被拒绝')
  let badHost = false
  try { validateControlConnection({ host: 'https://x', port: 1, tlsCertSha256: 'a'.repeat(64), token: 'x'.repeat(16) }) } catch { badHost = true }
  ok(badHost, '带 http(s):// 的服务器地址被拒绝')
  const body = Buffer.from(JSON.stringify({ id: 1, op: 'ping', token: 'x'.repeat(16), args: {}, clientId: 'pixiv-gallery' }), 'utf8')
  const frame = encodeControlFrame(CONTROL_TYPE_API_REQUEST, body)
  ok(frame[0] === 1 && frame[1] === CONTROL_TYPE_API_REQUEST && frame.readUInt16BE(2) === body.length, 'API 请求帧头：version=1 / type=10 / u16 长度')
  const together = Buffer.concat([frame, encodeControlFrame(CONTROL_TYPE_API_RESPONSE, Buffer.from('{"id":1,"ok":true}'))])
  const dec = decodeControlFrames(together)
  ok(dec.frames.length === 2 && dec.frames[0].type === CONTROL_TYPE_API_REQUEST && dec.frames[1].type === CONTROL_TYPE_API_RESPONSE && dec.rest.length === 0, 'API 帧可连续解码')
  const partial = decodeControlFrames(frame.subarray(0, 5))
  ok(partial.frames.length === 0 && partial.rest.length === 5, '半截帧留在 rest，不误解析')
  let badFrame = false
  try { decodeControlFrames(Buffer.from([2, 10, 0, 1, 0])) } catch { badFrame = true }
  ok(badFrame, '版本不匹配的帧被拒绝')
  let tooLarge = false
  try { encodeControlFrame(CONTROL_TYPE_API_REQUEST, Buffer.alloc(32769)) } catch { tooLarge = true }
  ok(tooLarge, '超过 32 KiB 的 API 帧被拒绝')
  const ctlPin = 'b'.repeat(64), ctlTok = 'tok-' + 'x'.repeat(28)
  const pub1 = saveShadowRelayControlConfig(tmpHome, { host: '127.0.0.1', port: 19443, tlsCertSha256: ctlPin, token: ctlTok })
  ok(pub1.configured === true && pub1.tokenSaved === true && !JSON.stringify(pub1).includes(ctlTok) && pub1.tlsCertSha256 === ctlPin, '控制连接配置保存成功，公开视图不回显令牌')
  const stored = readShadowRelayControlConfig(tmpHome)
  ok(stored && stored.token === ctlTok && stored.host === '127.0.0.1' && stored.port === 19443, '插件自己的 shadowrelay-control.json 保存了连接信息')
  saveShadowRelayControlConfig(tmpHome, { host: '127.0.0.1', port: 19444, tlsCertSha256: ctlPin })
  const kept = readShadowRelayControlConfig(tmpHome)
  ok(kept && kept.token === ctlTok && kept.port === 19444, '令牌留空保存时保留已有令牌（只改端口/地址）')
  clearShadowRelayControlConfig(tmpHome)
  ok(publicShadowRelayControlConfig(tmpHome).configured === false && readShadowRelayControlConfig(tmpHome) === null, '可清除控制连接配置')
  const idxControlSrc = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  const cliControlSrc = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  ok(idxControlSrc.includes("'/proxy/shadowrelay/control/status'") && idxControlSrc.includes("'/proxy/shadowrelay/control/ensure-pixiv'"), '宿主注册 v0.3.0 Control API 状态/补规则路由')
  ok(cliControlSrc.includes('ShadowRelayControlPanel') && cliControlSrc.includes('ShadowRelay v0.3.0 服务器 Control API') && cliControlSrc.includes('rules.add'), '客户端有 v0.3.0 控制面板并明确 rules.add 语义')
  ok(cliControlSrc.includes('server-only') && cliControlSrc.includes('v0.3.0 Linux'), '客户端说明 v0.3.0 Linux server-only 的本地代理边界')
} finally {
  try { rmSync(tmpHome, { recursive: true, force: true }) } catch { /* ignore */ }
}

console.log(bad ? `\n有 ${bad} 项失败` : '\n全部通过')
process.exit(bad ? 1 : 0)
