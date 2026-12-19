/**
 * 把内嵌的 duty/client.js（刷 Pixiv 设置页）并进画廊的 client.js。
 *
 * DSH 的一个 bundle 只加载一个 client.js，但 1.9.0 起「刷 Pixiv」已经并进画廊，
 * 它的设置面板仍然要出现在「设置 → 刷Pixiv」里。这里把 duty/client.js 里的 factory
 * 原样包成一个函数放进画廊的 factory，并在画廊 apply(ctx) 末尾调用一次。
 *
 * 幂等：可以反复运行；改了 duty/client.js 后重新跑本脚本即可更新内嵌副本。
 *   node tools/merge-duty-client.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const clientPath = join(root, 'client.js')
const dutyPath = join(root, 'duty', 'client.js')
let client = readFileSync(clientPath, 'utf8')
const duty = readFileSync(dutyPath, 'utf8')

const m = duty.match(/factory:\s*\(require\)\s*=>\s*\{\n/)
if (!m) throw new Error('duty/client.js: 没找到 factory: (require) => {')
const start = m.index + m[0].length
const endMarker = '\n  },\n})\n'
const endIdx = duty.lastIndexOf(endMarker)
if (endIdx < 0) throw new Error('duty/client.js: 没找到 factory 结尾')
const body = duty.slice(start, endIdx)

/* 去掉旧的内嵌副本（如果之前合并过） */
const beginTag = '    /* ==== [1.9.0] 内嵌的刷 Pixiv 客户端'
const endTag = '    const __dutyClient = __dutyClientFactory(require)\n'
const bi = client.indexOf(beginTag)
if (bi >= 0) {
  const ei = client.indexOf(endTag, bi)
  if (ei < 0) throw new Error('client.js: 已合并的 duty 区块结尾找不到')
  client = client.slice(0, bi) + client.slice(ei + endTag.length)
}
const applyLine = "        // [1.9.0] 同一个客户端模块里也挂上内嵌刷 Pixiv 的设置页（settings.section: 刷Pixiv）\n        try { __dutyClient.apply(ctx) } catch (e) { console.error('[pixiv-gallery] embedded duty client apply failed', e) }\n"
client = client.split(applyLine).join('')

const factory = [
  '    /* ==== [1.9.0] 内嵌的刷 Pixiv 客户端（duty/client.js 原样并入；改 duty/client.js 后跑 node tools/merge-duty-client.mjs 重新合并） ==== */',
  '    const __dutyClientFactory = (require) => {',
  body,
  '    }',
  '    const __dutyClient = __dutyClientFactory(require)',
  '',
].join('\n')
const anchor = '    const h = React.createElement\n'
if (!client.includes(anchor)) throw new Error('client.js: 没找到 const h = React.createElement')
client = client.replace(anchor, anchor + factory)
const applyAnchor = "        } catch (e) {\n          console.error('[pixiv-gallery] apply failed', e)"
if (!client.includes(applyAnchor)) throw new Error('client.js: 没找到 apply 末尾的 catch 锚点')
client = client.replace(applyAnchor, applyLine + applyAnchor)
writeFileSync(clientPath, client, 'utf8')
console.log('已合并 duty/client.js → client.js（' + Buffer.byteLength(client) + ' bytes）')
