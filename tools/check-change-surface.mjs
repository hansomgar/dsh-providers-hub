#!/usr/bin/env node
/**
 * ★★★ **改动面检查**：`--changed` 够用，还是必须跑全量？
 *
 * ## 它解决什么问题
 *
 * `vitest --changed HEAD` 靠 **import 图**判断影响面。本仓有大量 spec
 * 用 `readFileSync` **读源码文本**再用正则断言 —— 那些在 import 图里
 * **没有依赖边**，`--changed` 一个都不会跑。
 *
 * ## ⚠️⚠️ 关键区分：不是所有「读文本」都是盲区
 *
 * | 形态 | `--changed` 能看到吗 |
 * |---|---|
 * | 既 `import` 该模块、又读它文本 | ✅ 能（import 边已在图里）|
 * | **只**读文本、不 import | ❌ **不能（真盲区）** |
 *
 * 实测（733 个 spec）：
 * - 293 个两者都有 → 不是盲区
 * - 343 个只有 import → 完全覆盖
 * - **80 个只读文本 → 真盲区**
 * - 17 个两者都无（纯逻辑/常量断言）→ 与源码无关
 *
 * ⇒ 脚本必须按「**没有 import 边**」来判盲区，否则会把 293 个安全文件
 * 误报成危险（`provider-registry.ts` 那例：真盲区只有 **7** 个，
 * 而粗糙判据会报 35 个）。
 *
 * ## 用法
 *
 * ```bash
 * node tools/check-change-surface.mjs                    # 当前工作区改动
 * node tools/check-change-surface.mjs HEAD~1             # 某个 commit
 * node tools/check-change-surface.mjs --files src/x.ts    # 指定文件
 * ```
 *
 * ## 退出码
 *
 * | 码 | 含义 | 建议 |
 * |---|---|---|
 * | 0 | 无真盲区 ⇒ `--changed` 够用 | 跑 `vitest run --changed` |
 * | 1 | **有真盲区** ⇒ `--changed` 会漏 | **跑全量** |
 * | 2 | 脚本出错 | 看 stderr |
 *
 * ## 判据边界（如实登记）
 *
 * - 只认**字面量路径**（`'../../src/foo.ts'` / `` `src/foo.ts` ``）。
 *   变量拼接的路径会漏 —— 实测这类极少。
 * - 目录级引用（`plugin-src/client`）按前缀匹配。
 * - 扩展名互换（`.ts` ↔ `.js`）算同一个文件。
 * - **保守取向**：宁可多报（多跑 69 秒）也不漏报（带坏代码提交）。
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '..')
const SPEC_DIR = join(REPO, 'tests', 'unit')

/**
 * 剥掉 `import ... from '...'` 语句。
 *
 * ⚠️ 剥掉的目的是**只保留运行时读取**，因为 import 边 `--changed` 已经能看见。
 */
function stripImports(source) {
  return source
    .replace(/^\s*import\s[\s\S]*?from\s*['"][^'"]+['"];?\s*$/gm, '')
    .replace(/^\s*import\s*['"][^'"]+['"];?\s*$/gm, '')
    .replace(/^\s*\}?\s*from\s*['"][^'"]+['"];?\s*$/gm, '')
}

/**
 * 匹配「指向 src/ 或 plugin-src/ 的路径字面量」。
 *
 * ⚠️⚠️ **不要加 `(?:^|\/)` 前缀约束** —— 那要求 `src/` 前必须有斜杠或行首，
 * 而模板串 `` `src/foo.ts` `` 里 `src` 前面是**反引号** ⇒ 全部漏掉。
 * 实测：加约束只命中 225 个文件，不加则 368 个（漏 143 个）。
 */
const PATH_LITERAL = /['"`][^'"`\n]*?(?:src|plugin-src)\/[A-Za-z0-9_.\-/]*['"`]/g

/** 把各种相对写法归一成「repo 根相对路径」。 */
function normalize(raw) {
  let p = raw.replace(/^['"`]|['"`]$/g, '')
  if (p.startsWith('../../')) p = p.slice(6)
  else if (p.startsWith('../')) p = p.slice(3)
  else if (p.startsWith('./')) p = p.slice(2)
  return p.replace(/\/+$/, '')
}

/** 去掉扩展名，用于 `.ts` ↔ `.js` 互换比对。 */
function stem(p) {
  return p.replace(/\.(ts|js|mjs|cjs)$/, '')
}

/**
 * ★★★ **建源码的 import 反向图**（`--changed` 的传递闭包基础）。
 *
 * ## 为什么必须做传递闭包（2026-12-01 实测教训）
 *
 * 只看「spec 直接 import 了 changed 吗」会**误判**：实测 12 个被
 * `provider-registry.ts` 打破的 spec 里，只有 8 个直接 import 它，
 * 另 4 个 import 的是**下游模块**（`jet-hub-rpc.js` / `credits-capabilities.js`
 * / `credential-resolver.js` / `buddy-balance-selector.js`）——
 * 它们经由 `provider-registry → jet-hub-rpc → spec` 这条链被打破。
 *
 * `--changed` 走的是 **import 图**，传递依赖**会**被覆盖 ⇒ 脚本必须同样算闭包，
 * 否则会把那 4 个误报成盲区（假红，让人白跑 69 秒全量）。
 *
 * ⚠️ 反过来也危险：闭包算漏了就会**假绿**。故这里对 `src/` 与 `plugin-src/`
 * 下**所有** `.ts`/`.js` 都建边，而不是只建 spec 直接碰到的那些。
 *
 * ## ⚠️⚠️ **必须把 `tests/` 也纳入遍历**（2026-12-01 实测 bug）
 *
 * 第一版只遍历 `src/` + `plugin-src/` ⇒ **spec 自己的 import 边从未进图**
 * ⇒ `transitiveImporters` 永远看不到 spec，于是**每一个读文本的 spec 都被
 * 判成盲区**。实测后果：`strict-manual-order-wiring.spec.ts` 明明
 * `import { BALANCE_TIERED_PROVIDERS } from '../../src/provider-registry.js'`，
 * 却被报成盲区（假红，会让人白跑全量）。
 *
 * ⇒ 遍历范围必须包含 `tests/`（及其 `helpers/` 子目录）。
 */
function buildImportGraph() {
  /** @type {Map<string, Set<string>>} 被 import 的模块 → 哪些文件 import 了它 */
  const importers = new Map()

  const walk = (dir, out) => {
    let names
    try {
      names = readdirSync(dir, { withFileTypes: true })
    } catch {
      return out
    }
    for (const d of names) {
      const full = join(dir, d.name)
      if (d.isDirectory()) {
        /** ⚠️ 跳过 node_modules / 构建产物（`lib/` 是 tsc 输出，与 `src/` 同源）。 */
        if (d.name === 'node_modules' || d.name === 'lib' || d.name === '.git') continue
        walk(full, out)
      } else if (/\.(ts|js|mjs|cjs)$/.test(d.name)) {
        out.push(full)
      }
    }
    return out
  }

  const files = [
    ...walk(join(REPO, 'src'), []),
    ...walk(join(REPO, 'plugin-src'), []),
    /** ★ 关键：spec 的 import 边也必须在图里（见上方注释）。 */
    ...walk(join(REPO, 'tests'), []),
  ]

  for (const abs of files) {
    const rel = abs.slice(REPO.length + 1).replace(/\\/g, '/')
    let text
    try {
      text = readFileSync(abs, 'utf8')
    } catch {
      continue
    }
    /** 只认相对 import（`./x.js` / `../y.js`）—— 那是本仓内部依赖。 */
    for (const m of text.matchAll(/from\s*['"](\.\.?\/[^'"]+)['"]/g)) {
      const spec = m[1]
      /** 解析成 repo 相对路径（去扩展名，`.js` 写法的目标是 `.ts` 源）。 */
      const baseDir = dirname(rel)
      const joined = resolve(REPO, baseDir, spec).slice(REPO.length + 1).replace(/\\/g, '/')
      const target = stem(joined)
      const set = importers.get(target) ?? new Set()
      set.add(rel)
      importers.set(target, set)
    }
  }
  return importers
}

/**
 * 求「哪些文件（传递地）import 了 `changed`」。
 *
 * ⚠️ 用**显式栈 + visited 集**而不是递归：本仓 `src/index.ts` 的依赖链很深，
 * 递归可能爆栈，且环状依赖（本仓有）会让朴素递归**死循环**。
 */
function transitiveImporters(importers, changed) {
  const seen = new Set()
  const stack = [stem(changed)]
  while (stack.length > 0) {
    const cur = stack.pop()
    for (const next of importers.get(cur) ?? []) {
      const s = stem(next)
      if (seen.has(s)) continue
      seen.add(s)
      stack.push(s)
    }
  }
  return seen
}

/**
 * 建索引：对每个 spec 分别记「它 import 了哪些模块」与「它读了哪些源文件」。
 *
 * ⚠️ 每次现扫（733 文件约 0.3s）而不是落盘缓存 ——
 * 缓存会腐坏，而腐坏在这里的后果正是**漏报**。
 */
function buildIndex() {
  const specs = readdirSync(SPEC_DIR).filter((f) => f.endsWith('.spec.ts'))
  const entries = []

  for (const spec of specs) {
    const raw = readFileSync(join(SPEC_DIR, spec), 'utf8')

    /** ① import 边（`--changed` 看得见，含传递）。 */
    const imports = new Set()
    for (const m of raw.matchAll(/from\s*['"](\.\.\/\.\.\/(?:src|plugin-src)\/[^'"]+)['"]/g)) {
      imports.add(stem(normalize(m[1])))
    }

    /** ② 运行时读取的源文件（剥掉 import 后剩下的才是）。 */
    const reads = new Set()
    for (const m of stripImports(raw).matchAll(PATH_LITERAL)) {
      const p = normalize(m[0])
      if (p.length > 0) reads.add(p)
    }

    entries.push({ spec, imports, reads })
  }
  return { specs, entries }
}

/** 取本次改动的文件列表（repo 根相对）。 */
function changedFiles(since, explicit) {
  if (explicit.length > 0) return explicit
  const tracked = execFileSync('git', ['diff', '--name-only', since], {
    cwd: REPO,
    encoding: 'utf8',
  })
  const untracked = execFileSync('git', ['ls-files', '--others', '--exclude-standard'], {
    cwd: REPO,
    encoding: 'utf8',
  })
  return [...new Set([...tracked.split('\n'), ...untracked.split('\n')])]
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}

/**
 * 判断「某个 spec 读了 changed 这个文件」。
 *
 * ## ⚠️⚠️ **`src` / `plugin-src` 这种裸根目录不算「读了某个具体文件」**
 *
 * 本仓有 spec 写 `` `src` ``（或 `'src'`）来做**目录存在性**断言
 * （如 `opencode-proxy.spec.ts` 检查某目录下有哪些文件）。
 * 若把它按目录前缀匹配，`changed.startsWith('src/')` 会**命中任何** src 下的文件
 * ⇒ 实测改 `src/trae-credits.ts` 时**误报 13 个**盲区（真正相关的只有 3 个）。
 *
 * ⇒ 判据：**裸根目录（`src` / `plugin-src`）直接排除**，只有**更深一层**的
 * 目录引用（`plugin-src/client`）才做前缀匹配。
 *
 * ## 目录级引用（`plugin-src/client`）仍按前缀匹配
 *
 * 改 `plugin-src/client/jet-hub.js` 时，读 `plugin-src/client` 的 spec 确实
 * 会受影响 ⇒ 必须算命中。用 `includes('/')` 区分这两种情形。
 */
function readsTarget(readPath, changed) {
  if (stem(readPath) === stem(changed)) return true
  /** 有扩展名 ⇒ 是具体文件，只能精确比对（上面那行）。 */
  if (/\.[A-Za-z0-9]+$/.test(readPath)) return false
  /**
   * 无扩展名 ⇒ 目录引用。
   * ⚠️ **裸根目录（`src` / `plugin-src`）排除**：那是目录存在性断言，不是「读某文件」。
   */
  if (readPath === 'src' || readPath === 'plugin-src') return false
  return changed.startsWith(readPath + '/')
}

function main() {
  const argv = process.argv.slice(2)
  const filesFlag = argv.indexOf('--files')
  const explicit = filesFlag >= 0
    ? argv.slice(filesFlag + 1).filter((a) => !a.startsWith('-'))
    : []
  const positional = argv.filter((a, i) => !a.startsWith('-') && (filesFlag < 0 || i < filesFlag))
  const since = positional[0] ?? 'HEAD'

  const changed = changedFiles(since, explicit)
  if (changed.length === 0) {
    console.log('  ✓ 没有改动（对比 ' + since + '）—— 无需跑测试')
    process.exit(0)
  }

  const { specs, entries } = buildIndex()
  const importers = buildImportGraph()
  const srcChanges = changed.filter((f) => /^(src|plugin-src)\//.test(f))
  const changedSpecs = changed.filter((f) => f.startsWith('tests/unit/') && f.endsWith('.spec.ts'))

  console.log('')
  console.log('  对比基线: ' + since)
  console.log('  改动文件: ' + changed.length + ' 个（源码 ' + srcChanges.length + '，spec ' + changedSpecs.length + '）')
  console.log('  索引: ' + specs.length + ' 个 spec，' + importers.size + ' 个内部模块')
  console.log('')

  if (srcChanges.length === 0) {
    console.log('  ✓ 没有源码改动 ⇒ `--changed` 的 import 图完整')
    console.log('')
    console.log(changedSpecs.length > 0
      ? '  建议: npx vitest run ' + changedSpecs.join(' ')
      : '  建议: npx vitest run --changed ' + since)
    process.exit(0)
  }

  /**
   * 逐个源码改动，找出「读了它文本、且 `--changed` **不会**跑到」的 spec。
   *
   * ## ⚠️⚠️ 判据必须是「spec 在闭包里吗」，不是「spec 的 import 里有它吗」
   *
   * `transitiveImporters` 返回的是**import 了 changed 的文件集合**
   * （即「谁依赖它」），**不含 changed 自身**。而 spec 的 `imports` 集合里
   * 存的是**被 import 的目标**。两者语义相反 —— 直接比对**永远不相等**
   * （实测：`imports` 有 `src/provider-registry`，闭包里却只有
   * `tests/unit/provider-registry.spec` 等**依赖者**）。
   *
   * ⇒ 正确判据：**spec 自己（其路径）在不在闭包里**。
   *   在 ⇒ 它传递地 import 了 changed ⇒ `--changed` 会跑它 ⇒ 不是盲区。
   */
  const blindByFile = new Map()
  for (const file of srcChanges) {
    const dependents = transitiveImporters(importers, file)
    const blind = []
    for (const e of entries) {
      const reads = [...e.reads].some((r) => readsTarget(r, file))
      if (!reads) continue
      /** spec 自己在依赖者集合里 ⇒ `--changed` 会跑它。 */
      if (dependents.has(stem('tests/unit/' + e.spec))) continue
      blind.push(e.spec)
    }
    if (blind.length > 0) blindByFile.set(file, blind)
  }

  if (blindByFile.size === 0) {
    console.log('  ✓ 改动的源码**没有真盲区**（读它文本的 spec 都 import 了它）')
    console.log('')
    console.log('  建议: npx vitest run --changed ' + since)
    process.exit(0)
  }

  const allBlind = new Set()
  for (const list of blindByFile.values()) for (const s of list) allBlind.add(s)

  console.log('  ⚠️  真盲区（读了源码文本但**没有** import ⇒ `--changed` 不会跑）：')
  console.log('')
  for (const [file, list] of [...blindByFile.entries()].sort((a, b) => b[1].length - a[1].length)) {
    console.log('  ' + file)
    for (const s of list) console.log('      ' + s)
  }
  console.log('')
  console.log('  ★ 合计 ' + allBlind.size + ' 个 spec 会漏。建议**跑全量**：')
  console.log('     npx vitest run')
  process.exit(1)
}

try {
  main()
} catch (error) {
  console.error('  ✗ 检查失败: ' + (error instanceof Error ? error.message : String(error)))
  process.exit(2)
}
