/**
 * 1.11.0 回归：插件主要面向 headless Linux，不再有 Windows 专属行为/工具/脚本。
 * 纯静态 + duty 的 dsh 入口解析，不启动 DSH。
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

let bad = 0
const ok = (cond, msg) => {
  if (cond) console.log('  ✓ ' + msg)
  else { bad += 1; console.log('  ✗ ' + msg) }
}

const root = fileURLToPath(new URL('..', import.meta.url))

console.log('[1] 包内不再含 Windows 专用脚本/二进制')
for (const rel of ['install.ps1', 'lib/focus-explorer.ps1', 'lib/open-explorer.ps1', 'tools/7zr.exe']) {
  ok(!existsSync(join(root, rel)), '已删除 ' + rel)
}
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
ok(!(pkg.files || []).includes('install.ps1'), 'package.json 的 files 不再包含 install.ps1')
const windowsScripts = []
const walk = (d) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist') continue
    const p = join(d, e.name)
    if (e.isDirectory()) walk(p)
    else if (/\.(ps1|exe|cmd|bat|vbs)$/i.test(e.name)) windowsScripts.push(p.slice(root.length))
  }
}
walk(root)
ok(windowsScripts.length === 0, '工作包内不再有 .ps1/.exe/.cmd/.bat/.vbs 文件' + (windowsScripts.length ? '：' + windowsScripts.join(', ') : ''))

console.log('[2] gallery / duty 运行代码不再引用 Windows 专属命令与分支')
const files = ['index.js', 'client.js']
for (const e of readdirSync(join(root, 'lib'))) if (['.mjs', '.cjs', '.js'].includes(extname(e))) files.push('lib/' + e)
files.push('duty/index.js', 'duty/agent.js', 'duty/client.js')
for (const e of readdirSync(join(root, 'duty', 'lib'))) if (['.mjs', '.cjs', '.js'].includes(extname(e))) files.push('duty/lib/' + e)
for (const e of readdirSync(join(root, 'duty', 'tools'))) if (['.mjs', '.cjs', '.js'].includes(extname(e))) files.push('duty/tools/' + e)
const badHits = []
const patterns = [
  ["process.platform === 'win32'", /process\.platform\s*===\s*['"]win32['"]/],
  ['powershell.exe', /powershell\.exe/i],
  ['cmd.exe', /\bcmd\.exe\b/i],
  ['taskkill', /\btaskkill\b/i],
  ['windowsHide', /\bwindowsHide\b/],
  ['process.resourcesPath', /process\.resourcesPath/],
  ["process.versions.electron", /process\.versions\.electron/],
  ['APPDATA / LOCALAPPDATA / ProgramFiles', /process\.env\.(APPDATA|LOCALAPPDATA|ProgramFiles|ProgramFiles\(x86\))/],
  ['7zr.exe / install.ps1', /7zr\.exe|install\.ps1|open-explorer\.ps1|focus-explorer\.ps1/],
]
for (const rel of files) {
  const src = readFileSync(join(root, rel), 'utf8')
  for (const [label, re] of patterns) if (re.test(src)) badHits.push(rel + ': ' + label)
}
ok(badHits.length === 0, '无 Windows 运行分支/命令' + (badHits.length ? '：' + badHits.slice(0, 12).join('；') : ''))

console.log('[3] duty 的 dsh 入口解析（headless Linux）')
{
  const { resolveDsh } = await import('../duty/lib/runner.mjs')
  const tmp = mkdtempSync(join(tmpdir(), 'pg-linux-only-'))
  try {
    const jsFile = join(tmp, 'dsh')
    writeFileSync(jsFile, '#!/usr/bin/env node\nconsole.log(1)\n')
    const r1 = resolveDsh({ dshBin: jsFile })
    ok(r1.ok === true && r1.command === process.execPath && r1.args[0] === jsFile && r1.shell === false, 'shebang→node 的 dshBin 用当前 node 显式启动，不再走 shell / ELECTRON_RUN_AS_NODE')
    const binFile = join(tmp, 'dsh-bin')
    writeFileSync(binFile, '#!/bin/sh\nexit 0\n')
    const r2 = resolveDsh({ dshBin: binFile })
    ok(r2.ok === true && r2.command === binFile && r2.args.length === 0 && r2.shell === false, '原生可执行 dshBin 直接 spawn（数组参数，不经 shell）')
    const r3 = resolveDsh({ dshBin: join(tmp, 'not-exist') })
    ok(r3.ok === false && /不存在/.test(r3.error || ''), '不存在的 dshBin 返回明确错误')
    ok(resolveDsh({}).command === 'dsh' && resolveDsh({}).shell === false, '未配置 dshBin 时用 PATH 上的 dsh（shell:false）')
  } finally { rmSync(tmp, { recursive: true, force: true }) }
}

console.log('[4] headless Linux 的代理识别不再读 Windows 注册表 / PowerShell 网卡')
{
  const net = readFileSync(join(root, 'lib', 'net.mjs'), 'utf8')
  ok(!/HKCU|WindowsPowerShell|Get-NetRoute|Get-NetAdapter/.test(net), 'net.mjs 无注册表 / PowerShell 代码')
  ok(/export function tunnelInfo/.test(net), 'tunnelInfo 导出保留（统一返回未检测到）')
  ok(/envProxy\(\)/.test(net), '环境变量代理仍可用')
}

console.log(bad ? `\n有 ${bad} 项失败` : '\n全部通过')
process.exit(bad ? 1 : 0)
