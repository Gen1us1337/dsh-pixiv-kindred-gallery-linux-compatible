/**
 * 1.10.0 回归：口味报告不再生成 PDF，改成发到「知心画廊」工作区的固定对话；
 * 首次没有会话才新建，之后用同一 session id（--session-id 复用）；原会话被删才重新新建。
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let bad = 0
const ok = (cond, msg) => {
  if (cond) console.log('  ✓ ' + msg)
  else { bad += 1; console.log('  ✗ ' + msg) }
}

const tempHome = mkdtempSync(join(tmpdir(), 'pg-report-session-'))
const workspace = join(tempHome, 'gallery-workspace')
mkdirSync(workspace, { recursive: true })
const sessionsRoot = join(tempHome, 'sessions', '--gallery--')
mkdirSync(sessionsRoot, { recursive: true })
const fakeCli = join(tempHome, 'fake-dsh.mjs')
writeFileSync(fakeCli, '// fake CLI for tests\n')
const oldHome = process.env.DSH_HOME
const oldBin = process.env.DSH_BIN
process.env.DSH_HOME = tempHome
process.env.DSH_BIN = fakeCli

try {
  const mod = await import('../lib/report-session.mjs')
  console.log('[1] hasSession')
  ok(typeof mod.hasSession === 'function', '导出 hasSession')
  mkdirSync(join(sessionsRoot, 'session-fixed-1'), { recursive: true })
  ok(mod.hasSession('session-fixed-1') === true, '存在的 session 能识别')
  ok(mod.hasSession('session-not-exist') === false, '不存在的 session 返回 false')

  console.log('[2] launchReportSession：首次新建、再次复用（--session-id）、删除后重建')
  const calls = []
  let createdCount = 0
  const fakeSpawn = (cmd, args, opts) => {
    calls.push({ cmd, args, opts })
    if (!args.includes('--session-id')) {
      createdCount += 1
      mkdirSync(join(sessionsRoot, `session-new-${createdCount}`), { recursive: true })
    }
    return { pid: 4300 + calls.length, on() {}, unref() {} }
  }
  const attachCalls = []
  const attach = async (sid) => { attachCalls.push(sid); return true }
  const logs = []

  const r1 = await mod.launchReportSession({ home: workspace, log: (m) => logs.push(m), attach, waitMs: 4000, spawnImpl: fakeSpawn })
  ok(r1.ok === true && r1.sessionId === 'session-new-1' && r1.reused === false, '第一次没有固定会话 → 新建 session-new-1')
  ok(calls[0] && !calls[0].args.includes('--session-id'), '新建时命令行不带 --session-id')
  ok(calls[0] && calls[0].args.includes('--profile') && calls[0].args.includes('--patch') && calls[0].opts.cwd === workspace, '仍走 headless profile + overlay，cwd=画廊工作区')
  ok(attachCalls.includes('session-new-1'), '新建会话挂进了工作区')

  const callsBeforeReuse = calls.length
  const r2 = await mod.launchReportSession({ home: workspace, log: (m) => logs.push(m), attach, waitMs: 4000, sessionId: r1.sessionId, spawnImpl: fakeSpawn })
  ok(r2.ok === true && r2.reused === true && r2.sessionId === 'session-new-1', '第二次带固定 sessionId → 复用同一会话')
  ok(calls.length === callsBeforeReuse + 1, '复用只起一个 headless 进程，不轮询新会话')
  const args2 = calls[calls.length - 1].args
  const iSid = args2.indexOf('--session-id')
  const iPrompt = args2.findIndex((a) => String(a).startsWith('读取本工作区里的 preference-report.md'))
  ok(iSid >= 0 && args2[iSid + 1] === 'session-new-1', '复用时命令行带 --session-id session-new-1')
  ok(iSid >= 0 && iPrompt > iSid, '--session-id 排在 prompt 之前')
  ok(readdirSync(sessionsRoot).filter((n) => n.startsWith('session-new-')).length === 1, '复用时没有新建 session 目录')
  ok(attachCalls.includes('session-new-1'), '复用时会尽量确保会话仍在工作区')

  const r3 = await mod.launchReportSession({ home: workspace, log: (m) => logs.push(m), attach, waitMs: 4000, sessionId: 'session-deleted', spawnImpl: fakeSpawn })
  ok(r3.ok === true && r3.reused === false && r3.sessionId === 'session-new-2', '固定会话被删 → 自动新建 session-new-2')
  ok(calls[calls.length - 1].args.includes('--session-id') === false, '不存在的会话不带 --session-id（否则 CLI 会报错）')

  console.log('[3] 宿主 / 客户端不再生成 PDF，改成报告投递到对话')
  const idx = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  const cli = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  ok(idx.includes('reportDelivery') && !idx.includes('reportPdf: reportPdf'), 'readPreferences 返回 reportDelivery 而不是 reportPdf')
  ok(!/const r = await buildReportPdf\(readText\(mdPath\)/.test(idx), '/preferences/report/build 不再调用 PDF 生成')
  ok(idx.includes('await api.readPreferences?.({ auto: true })'), '自动读取会传 auto:true（以遵守「自动读取后发报告」开关）')
  ok(idx.includes('const savedReportSessionId = String(load().config?.reportSessionId') && idx.includes('rememberReportSession(r.sessionId)'), '宿主把固定报告 sessionId 存进 gallery.json 并回传')
  ok(!cli.includes('reportPdf') && !cli.includes('openReportList') && !cli.includes('rebuildReport') && !cli.includes('PDF 报告'), '客户端去掉了 PDF 报告按钮 / 历史弹窗 / reportPdf 读取')
  ok(cli.includes('报告已发到「知心画廊」工作区对话') && cli.includes('沿用固定对话'), '客户端展示发送结果（新建 / 复用固定对话）')
} finally {
  if (oldHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = oldHome
  if (oldBin === undefined) delete process.env.DSH_BIN
  else process.env.DSH_BIN = oldBin
  try { rmSync(tempHome, { recursive: true, force: true }) } catch { /* ignore */ }
}

console.log(bad ? `\n有 ${bad} 项失败` : '\n全部通过')
process.exit(bad ? 1 : 0)
