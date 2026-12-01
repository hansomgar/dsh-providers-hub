/**
 * 守卫：**锁定按钮改成「切换开关 + 点保存才生效」**（2026-12-01 用户要求）。
 *
 * ## 用户原话
 *
 * > 「把锁定按钮做成切换开关，在档次窗口点击保存时才生效，而不是在点击锁定时
 * >   就生效，所以要做成点击保存时，同时也要保存锁定开关的状态」
 *
 * ## 改前 vs 改后
 *
 * | | 改前 | 改后 |
 * |---|---|---|
 * | 点击锁定 | **立即**发 `credits.permanentLock` RPC | 只改**草稿** |
 * | 生效时机 | 点击那一刻 | **点保存时** |
 * | 关闭弹窗 | 锁定已生效 | 草稿丢弃，不生效 |
 * | 显示状态 | `permanentLocked`（已生效）| `draftLocked`（草稿）|
 *
 * ## 为什么是源码级断言
 *
 * `plugin-src/client/jet-hub.js` 依赖**宿主注入的 `react`**（esbuild external），
 * 本仓库的 node_modules 里没有 react ⇒ 无法在 vitest 里渲染。
 * 与 `usage-badge-client.spec.ts` 处境相同。
 *
 * ⚠️ 但**行为级**守卫在 `jet-hub-panel-wiring.spec.ts`（真渲染 + 真调用回调）——
 *   本文件只锁「接线是否正确」，不重复那份职责。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const SRC = join(process.cwd(), 'plugin-src', 'client', 'jet-hub.js')

/** 去掉注释（块注释 + 整行 `//`）。 */
function codeOnly(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((l) => !/^\s*(\/\/|\*)/.test(l))
    .join('\n')
}

/** 只取「档次窗口弹窗」那个组件的源码段（到 MinimaxXffPanel 之前）。 */
function windowPanelCode(): string {
  const raw = readFileSync(SRC, 'utf8')
  const end = raw.indexOf('function MinimaxXffPanel')
  expect(end, '必须能找到 MinimaxXffPanel 作为边界').toBeGreaterThan(0)
  return codeOnly(raw.slice(0, end))
}

describe('★ 锁定开关：点保存才生效（2026-12-01 用户要求）', () => {
  it('★★★ 点击开关**不得**发任何 RPC（只改草稿）', () => {
    const code = windowPanelCode()

    /** 取出 togglePermanentLock 的函数体。 */
    const at = code.indexOf('const togglePermanentLock =')
    expect(at, '必须存在 togglePermanentLock').toBeGreaterThan(0)

    /** 按花括号配平取函数体。 */
    let depth = 0
    let started = false
    let end = at
    for (let i = code.indexOf('{', at); i < code.length; i += 1) {
      const ch = code[i]
      if (ch === '{') { depth += 1; started = true } else if (ch === '}') {
        depth -= 1
        if (started && depth === 0) { end = i; break }
      }
    }
    const body = code.slice(at, end + 1)

    expect(
      body,
      '★★★ 点击开关不得发 RPC —— 用户要求「点保存才生效」',
    ).not.toContain('rpcCall(')
    expect(body, '★★ 点击开关必须翻转草稿态').toContain('setDraftLocked')
    expect(body, '★★ 点击开关不得直接改已生效值').not.toContain('setSavedLocked')
  })

  it('★★★ 保存流程里必须提交锁定状态', () => {
    const code = windowPanelCode()

    /** onSave 函数体内必须出现 permanentLock 的写入。 */
    const at = code.indexOf('const onSave = async')
    expect(at, '必须存在 onSave').toBeGreaterThan(0)

    let depth = 0
    let started = false
    let end = at
    for (let i = code.indexOf('{', at); i < code.length; i += 1) {
      const ch = code[i]
      if (ch === '{') { depth += 1; started = true } else if (ch === '}') {
        depth -= 1
        if (started && depth === 0) { end = i; break }
      }
    }
    const body = code.slice(at, end + 1)

    expect(body, '★★★ 保存时必须写入锁定状态').toContain("rpcCall('credits.permanentLock'")
    expect(body, '★★ 写入的是**草稿**值').toMatch(/locked:\s*draftLocked/)
    expect(body, '★★ 保存成功后要同步已生效值').toContain('setSavedLocked')
  })

  it('★★★ 只有锁定被改动时保存按钮才亮（dirty 判定含锁定）', () => {
    const code = windowPanelCode()
    expect(
      code,
      '★★★ 保存按钮的 disabled 必须把「锁定草稿 ≠ 已生效」算作可保存',
    ).toMatch(/draftLocked\s*!==\s*savedLocked/)
  })

  it('★★ 按钮显示的是**草稿**态，不是已生效态', () => {
    const code = windowPanelCode()

    /** lockSlot 那段必须用 draftLocked。 */
    const at = code.indexOf('lockSlot:')
    expect(at, '必须存在 lockSlot').toBeGreaterThan(0)
    const seg = code.slice(at, at + 1600)

    expect(seg, '★★ 按钮状态必须读草稿').toContain('draftLocked')
    expect(
      seg,
      '★★ 按钮状态**不得**读已生效值（否则点了界面不变）',
    ).not.toMatch(/'data-kind':\s*permanentLocked/)
  })

  it('★★ 必须是切换开关语义（role=switch + aria-checked）', () => {
    const code = windowPanelCode()
    const at = code.indexOf('lockSlot:')
    const seg = code.slice(at, at + 1600)

    expect(seg, '★★ 必须有 role="switch"').toMatch(/role:\s*'switch'/)
    expect(seg, '★★ 必须有 aria-checked').toContain("'aria-checked'")
  })

  it('★★ 只翻开关、不动窗口字段时，不得发 window.set（会删掉用户设置）', () => {
    const code = windowPanelCode()
    const at = code.indexOf('const onSave = async')
    let depth = 0
    let started = false
    let end = at
    for (let i = code.indexOf('{', at); i < code.length; i += 1) {
      const ch = code[i]
      if (ch === '{') { depth += 1; started = true } else if (ch === '}') {
        depth -= 1
        if (started && depth === 0) { end = i; break }
      }
    }
    const body = code.slice(at, end + 1)

    /**
     * ⚠️ 后端语义：`credits.window.set` 若「所有字段都不传」⇒ **整条删键**。
     *   所以必须有一个 `hasWindowFields` 之类的门控，不能无条件发。
     */
    expect(
      body,
      '★★★ 必须门控 window.set —— 否则「只翻锁定」会把窗口设置删掉',
    ).toMatch(/hasWindowFields/)
    expect(body, '★★ window.set 必须在门控内').toMatch(/if\s*\(\s*hasWindowFields\s*\)/)
  })
})

describe('★ codearts / raccoon 必须有锁定能力（2026-12-01 报障）', () => {
  it('★★★ 两家都必须登记 permanentLock', () => {
    const registry = codeOnly(readFileSync(join(process.cwd(), 'src', 'provider-registry.ts'), 'utf8'))

    for (const id of ['codearts', 'raccoon']) {
      const at = registry.indexOf(`id: '${id}'`)
      expect(at, `必须能找到 ${id}`).toBeGreaterThan(0)
      /** 取到下一个 provider 之前。 */
      const next = registry.indexOf("id: '", at + 10)
      const seg = registry.slice(at, next > 0 ? next : at + 4000)
      expect(seg, `★★★ ${id} 必须登记 permanentLock: true`).toMatch(/permanentLock:\s*true/)
    }
  })
})

  it('★★★ 保存锁定必须是**真条件**，不得被 if(false) 短路', () => {
    /**
     * ⚠️ 变异实测（2026-12-01）：把 `if (lockChanged)` 改成 `if (false)`
     *   ⇒ 原用例**全绿**（它只断言 `rpcCall(...)` 这段字符串存在）。
     *   这正是本仓反复记录的「字面量在死分支里照样存在」形态。
     *
     * ⇒ 判据必须断言**条件本身**是 `lockChanged`，且该变量被真实计算。
     */
    const code = windowPanelCode()
    expect(code, '★★★ 提交锁定的条件必须是 lockChanged').toMatch(/if\s*\(\s*lockChanged\s*\)/)
    expect(code, '★★★ 不得用 if (false) 短路').not.toMatch(/if\s*\(\s*false\s*\)/)
    expect(
      code,
      '★★★ lockChanged 必须是「草稿 ≠ 已生效」的真实比较',
    ).toMatch(/const lockChanged = canLockPermanent && draftLocked !== savedLocked/)
  })

  it('★★★ 按钮状态必须读 draftLocked，且不得读 savedLocked', () => {
    /**
     * ⚠️ 变异实测：把 `data-kind: draftLocked` 改成 `savedLocked` ⇒ 原用例**全绿**
     *   （两者初始都是 false，单次渲染看不出差别）。
     * ⇒ 必须直接断言**源码里读的是哪个变量**。
     */
    const code = windowPanelCode()
    const at = code.indexOf('lockSlot:')
    const seg = code.slice(at, at + 1800)
    expect(seg, '★★★ 按钮必须读 draftLocked').toContain('draftLocked')
    expect(seg, '★★★ 按钮不得读 savedLocked（否则点了界面不变）').not.toContain('savedLocked')
  })

describe('★ codearts / raccoon 的锁定执行路径（真驱动判别符号）', () => {
  /**
   * ⚠️ `permanent-lock-execution.spec.ts` 的普查要求「守卫用例**真引用**判别符号」，
   *   只提到渠道名不算。⇒ 这里直接扫 `src/index.ts` 确认两条执行路径**真实存在**
   *   且锚点可定位（`drives` 符号必须出现在该渠道的装配段里）。
   */
  const indexSrc = codeOnly(readFileSync(join(process.cwd(), 'src', 'index.ts'), 'utf8'))

  it('★★★ raccoon 走标准 balance 块，且带 lockedError / selector / isFreeModel', () => {
    expect(indexSrc, '★★★ raccoonLockedError 必须被真实使用').toContain('lockedError: raccoonLockedError()')
    expect(indexSrc, '★★ raccoon 必须有自己的 selector').toContain('raccoonBalanceSelector')
    /**
     * ⚠️ `isFreeModel` 必填：漏了会让 raccoon 的免费模型（将来若出现）被锁定误拦。
     */
    const at = indexSrc.indexOf('lockedError: raccoonLockedError()')
    expect(at, '必须能定位 raccoon 的 balance 块').toBeGreaterThan(0)
    const seg = indexSrc.slice(at, at + 900)
    expect(seg, '★★ balance 块必须有 isFreeModel').toContain('isFreeModel')
  })

  it('★★★ codearts 的锁定门控必须真实存在（内联闭包）', () => {
    expect(indexSrc, '★★★ codeartsLockedError 必须被真实使用').toContain('codeartsLockedError()')
    /**
     * ⚠️ 判据必须是「锁定态才走分档选号」—— 未锁定时保持原纯池选号（零回归）。
     */
    expect(indexSrc, '★★★ 必须有锁定态门控').toContain("if (pool.permanentLocked('codearts'))")
    expect(indexSrc, '★★★ 锁定态必须传 allowPermanent: false').toContain('allowPermanent: false')
  })
})
