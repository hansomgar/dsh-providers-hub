/**
 * ★★★ **`longTermFloor` 的存储层守卫**（2026-11-29 审核后补）
 *
 * ## 本文件防的两个真实陷阱（审核实测「无牙」）
 *
 * | 变异 | 行为变化 | 修前 |
 * |---|---|---|
 * | `account-pool.setCreditWindow` 的 `keep('longTermFloor')` 删掉 | 写入 `{longTermFloor:100}` 落盘后**丢了** | 全绿 |
 * | 清子代理时丢 `longTermFloor` | `longTermFloor:100` 被**静默抹掉** | 全绿 |
 *
 * ⚠️ 这两个正是本仓 2026-11-24 为「子代理设置被整体替换抹掉」踩过的**同一个**陷阱：
 * `setCreditWindow` / `setSubagentRotation` 都是**白名单式合并**，
 * 漏一个键就会被下一次「只改别的字段」的保存**静默清掉**。
 *
 * ⇒ 本仓早有 `subagent-creditwindow-preserve.spec.ts` 守这个形态，
 *   但它只守 `subagent` 和**另两个**阈值 —— 新增的第三个阈值没进来。
 */
import { describe, expect, it } from 'vitest'

import { sanitizeCreditWindows, type CreditWindowSetting } from '../../src/jet-hub-store.js'
import { isEmptyCreditWindowSetting } from '../../src/credit-window.js'

describe('★★★ `sanitizeCreditWindows`：三态必须保留', () => {
  it('★★★ `longTermFloor: 100` 必须保留（送上来的值不能丢）', () => {
    const out = sanitizeCreditWindows({ buddy: { longTermFloor: 100 } })
    console.log('  [100] ' + JSON.stringify(out))
    expect(out.buddy?.longTermFloor, '★★★ 有值必须保留').toBe(100)
  })

  it('★★★ `longTermFloor: 0` 必须保留（0 = 显式关掉，不能当「没给」丢）', () => {
    /**
     * ⚠️ 这条极易写错：把 `0` 归一成 `undefined` 会让用户**永远关不掉**已设的阈值
     *（本仓 2026-11-27 为另两个阈值登记过同型）。
     */
    const out = sanitizeCreditWindows({ buddy: { longTermFloor: 0 } })
    console.log('  [0] ' + JSON.stringify(out))
    expect(out.buddy?.longTermFloor, '★★★ 0 是合法值（关掉），不能被丢').toBe(0)
  })

  it('★★ 脏值（非数字）必须丢弃', () => {
    const out = sanitizeCreditWindows({ buddy: { longTermFloor: 'abc' } })
    console.log("  ['abc'] " + JSON.stringify(out))
    expect(out.buddy, '★★ 脏值不产生条目').toBeUndefined()
  })

  it('★★★ 只配 `longTermFloor`（无窗口天数）⇒ 整条必须保留', () => {
    /**
     * ⚠️ 这是最隐蔽的合法用法：长期阈值**与窗口天数完全无关**。
     * 若 `sanitizeCreditWindows` 的「全是空就丢」判据漏了它 ⇒ **阈值静默失效**。
     */
    const out = sanitizeCreditWindows({ buddy: { longTermFloor: 50 } })
    expect(out.buddy, '★★★ 只配长期阈值的条目不能被判成空丢掉').toBeDefined()
    expect(out.buddy?.longTermFloor).toBe(50)
  })
})

describe('★★★ `isEmptyCreditWindowSetting`：`longTermFloor` 必须参与', () => {
  it('★★★ 只有 `longTermFloor` ⇒ **不是空**', () => {
    /**
     * ⚠️ 判成空 ⇒ 「恢复默认」会把它误当无操作，或某个「空就删键」的分支
     * **静默删掉用户的阈值**（本仓 2026-11-27 踩过）。
     */
    const setting: CreditWindowSetting = { longTermFloor: 50 }
    console.log('  [只有 longTermFloor:50] isEmpty = ' + String(isEmptyCreditWindowSetting(setting)))
    expect(
      isEmptyCreditWindowSetting(setting),
      '★★★ 只配长期阈值是合法配置，不能被判成空',
    ).toBe(false)
  })

  it('★★★ `longTermFloor: 0` 也算「配了」（0 是显式关掉）', () => {
    expect(
      isEmptyCreditWindowSetting({ longTermFloor: 0 }),
      '★★ 0 是用户显式设的「关掉」，不是「没配」',
    ).toBe(false)
  })

  it('★★ 全空 ⇒ 是空（零回归）', () => {
    expect(isEmptyCreditWindowSetting({}), '★ 真正的空仍是空').toBe(true)
    expect(isEmptyCreditWindowSetting(undefined), '★ undefined 是空').toBe(true)
  })

  it('★★ 另两个阈值的既有判定不受影响（零回归）', () => {
    expect(isEmptyCreditWindowSetting({ imminentFloor: 20 })).toBe(false)
    expect(isEmptyCreditWindowSetting({ expiringFloor: 30 })).toBe(false)
    expect(isEmptyCreditWindowSetting({ windowDays: 15 })).toBe(false)
  })
})

describe('★★★ 三个阈值的归一化必须**同一套规则**', () => {
  /**
   * ⚠️ 三个阈值是同一语义的三个实例，**任何一格规则不同都会让用户困惑**
   *（「为什么这个阈值能填 0，那个不能」）。
   */
  const KEYS = ['imminentFloor', 'expiringFloor', 'longTermFloor'] as const

  for (const key of KEYS) {
    it(`★★ ${key}：有值 / 0 / 脏值 三态一致`, () => {
      expect(sanitizeCreditWindows({ buddy: { [key]: 100 } }).buddy?.[key], '★ 有值保留').toBe(100)
      expect(sanitizeCreditWindows({ buddy: { [key]: 0 } }).buddy?.[key], '★ 0 保留').toBe(0)
      expect(sanitizeCreditWindows({ buddy: { [key]: 'x' } }).buddy, '★ 脏值丢弃').toBeUndefined()
      expect(isEmptyCreditWindowSetting({ [key]: 50 }), '★ 单独出现不算空').toBe(false)
    })
  }
})
