/**
 * ★★★ **D5：客户端其余三处档位判据也必须接阈值**（2026-11-27 第二轮审计）
 *
 * ## 审计原话
 *
 * > 「另 3 处客户端 tier 判据不接阈值（`badge-model` 1269/1305、`usage-badge` 2596）
 * >  ⇒ **排序/分组分叉**」
 *
 * 加上我自查发现的另外两处（`sumAvailableCredits` / `expiringOf`），共 **5 处**：
 *
 * | # | 位置 | 用途 | 不接的后果 |
 * |---|---|---|---|
 * | 1 | `sumAvailableCredits` | 锁定态「可用积分」| **数字骗人** |
 * | 2 | `orderCreditRows` 的 `tierOf` | 弹窗**排序** | 顺序与选号分叉 |
 * | 3 | `orderCreditRows` 的 `tierOfGroup` | 弹窗**分组** | 分档显示错 |
 * | 4 | `creditRowTierOf`（`usage-badge`）| 起点档位**提示** | 提示说错档位 |
 * | 5 | `expiringOf`（`usage-badge`）| `no-expiring` **不可用判据** | 显示可选、实际跳过 |
 *
 * ## ⚠️ 本文件能测 #1~#3（纯函数）
 *
 * #4 / #5 在 `usage-badge.js`（`import * as React`），**import 不进单测**
 * ⇒ 只能靠源码位置守卫（见文件末尾）。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  backendOrderTier,
  creditOrderOptionsOf,
  orderCreditRows,
  sumAvailableCredits,
  CREDIT_ORDER_TIER,
} from '../../plugin-src/client/badge-model.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = join(HERE, '../../plugin-src/client')

const DAY = 86_400_000
/**
 * ★★★ **时间夹具必须用相对时间，不能写死日期**（2026-11-29 修）。
 *
 * ## 为什么改（这是一个真实的「夹具腐化」缺陷）
 *
 * 原值是 `Date.UTC(2026, 10, 27)`（2026-11-27），配合下面 `row()` 里
 * `deductionEndTime: NOW + 2 * DAY` 造出「2 天后到期」的临期包。
 *
 * ⚠️ 但 `sumAvailableCredits` **内部用的是真实时钟**（它没有 `now` 入口）
 * ⇒ 一旦真实时间越过 `NOW + 2 天`（2026-11-29T00:00Z），那个包就变成
 * **已过期** ⇒ `split.imminent` 归 0 ⇒ 断言 `expect(off).toBe(5)` 拿到 0 ⇒ **必红，且永远红下去**。
 *
 * 实测（2026-11-29 14:36 UTC）：
 * ```
 * 夹具 NOW = 2026-11-27T00:00Z
 * 真实 now = 2026-11-29T14:36Z   ← 相差 2.61 天，包的到期时刻已过去
 * ```
 *
 * ## ⚠️ 副作用（审核指出，也一并修掉）
 *
 * 原用例 `expect(on).toBe(0)`（阈值 20 ⇒ 那 5 分不算可用）在腐化后是**碰巧**成立的
 * —— 因为**全部过期**了，不是因为阈值生效 ⇒ 它对被测行为**零判别力**。
 * 现在 `off`/`on` 两边都重新有了意义。
 */
const NOW = Date.now()

/** 一个账号行：`imminent` 落在临期窗口、`permanent` 远期。 */
function row(id: string, imminent: number, permanent: number) {
  return {
    id,
    accountId: id,
    balance: {
      total: imminent + permanent,
      packages: [
        ...(imminent > 0
          ? [{ name: 'B', unit: 'credit', remaining: imminent, total: imminent, used: 0, active: true, cycleStartTime: '', cycleEndTime: '', expiredTime: '', deductionEndTime: NOW + 2 * DAY }]
          : []),
        ...(permanent > 0
          ? [{ name: 'P', unit: 'credit', remaining: permanent, total: permanent, used: 0, active: true, cycleStartTime: '', cycleEndTime: '', expiredTime: '', deductionEndTime: NOW + 400 * DAY }]
          : []),
      ],
      expiredTotal: 0,
    },
  }
}

/**
 * 公共 options（`windowDays: 15` / `imminentDays: 5`）。
 *
 * ⚠️ **`limit` 必须 > 0**：`orderCreditRows` 的 `shown` 是
 * `ordered.slice(0, limit)` ⇒ `limit: 0` 会返回**空数组**（我第一版就这么错了）。
 */
function opts(extra: Record<string, unknown> = {}) {
  return { windowDays: 15, imminentDays: 5, now: NOW, limit: 99, ...extra }
}

describe('★★★ (D5-1) sumAvailableCredits：可用积分必须与选号层同源', () => {
  it('★★★ 临期 5（阈值 20 ⇒ 临期二档）在锁定态**仍算可用**（八档定案 2026-11-29）', () => {
    /**
     * ## ⚠️ 本条在八档（2026-11-29）**语义反转**，用户明确拍板
     *
     * ### 改前（D5 时代，四档）
     *
     * 「临期 5 / 阈值 20」⇒ 降级到 `permanent` 档 ⇒ 锁定门判 `none`
     * ⇒ 那 5 分**真的不能烧** ⇒ 不计入可用积分（`on` 应为 0）。
     *
     * ### 改后（八档）
     *
     * 低于阈值的临期**不再并入短期/永久**，而是**单独成「临期二档」`[0,1]`**，
     * 且在**锁定门之前**判定 ⇒ 锁定态**照样能烧**。
     *
     * | 判据 | 结果 |
     * |---|---|
     * | 八档 `backendTierRank` | `[0,1]` 临期二档 ⇒ **可用** |
     * | 扁平 `backendOrderTier` | `none` ⇒ 不可用（**只用于落盘快照 / S6**）|
     *
     * ⇒ 用户的定案是「**按八档来，算可用**」：
     *
     * > 「临期二档是要比短期档优先使用的」（第一条定案）
     *
     * ⚠️ 若这里仍算 0，就会与选号层分叉 —— 徽标说「可用 0」而 `select()`
     * 真的会发请求烧掉那 5 分。**这是 D5 当初要消灭的「数字骗人」，只是方向反了。**
     *
     * ⚠️ **零回归**：阈值关闭（= 0）时仍算 5（那时它是临期一档）。
     */
    const accounts = [row('a', 5, 800)]
    const off = sumAvailableCredits(accounts, { locked: true, windowDays: 15, imminentDays: 5 })
    const on = sumAvailableCredits(accounts, {
      locked: true, windowDays: 15, imminentDays: 5, imminentFloor: 20,
    })
    console.log('  [可用积分] 阈值关=' + String(off) + '  阈值20=' + String(on))
    expect(off, '★ 阈值关闭 ⇒ 临期一档 ⇒ 5 分可用').toBe(5)
    expect(
      on,
      '★★★ 阈值 20 ⇒ 临期**二档**（不是降级到永久）⇒ 锁定态仍可烧 ⇒ 必须算 5',
    ).toBe(5)
  })

  it('★★ 反向对照：充足的不受影响', () => {
    const accounts = [row('a', 500, 800)]
    const on = sumAvailableCredits(accounts, {
      locked: true, windowDays: 15, imminentDays: 5, imminentFloor: 20,
    })
    expect(on, '★★ 500 > 20 ⇒ 全额可用').toBe(500)
  })

  it('★★★ 长期一档（长期 500 / 阈值 100）在锁定态**不计入**', () => {
    /**
     * ⚠️ 与上一条**方向相反**，这是八档的核心增量：
     * 长期一档（> 阈值）**会被锁住**，长期二档（≤ 阈值）才仍可用。
     */
    const accounts = [row('a', 0, 500)]
    const on = sumAvailableCredits(accounts, {
      locked: true, windowDays: 15, imminentDays: 5, longTermFloor: 100,
    })
    console.log('  [长期500 / 阈值100] 可用 = ' + String(on))
    expect(on, '★★★ 长期一档锁住 ⇒ 不计入').toBe(0)
  })

  it('★★★ 长期二档（长期 50 / 阈值 100）在锁定态**仍计入**', () => {
    const accounts = [row('a', 0, 50)]
    const on = sumAvailableCredits(accounts, {
      locked: true, windowDays: 15, imminentDays: 5, longTermFloor: 100,
    })
    console.log('  [长期50 / 阈值100] 可用 = ' + String(on))
    expect(on, '★★★ 长期二档锁定后仍可用 ⇒ 必须计入').toBe(50)
  })
})

describe('★★★ (D5-2/3) orderCreditRows：排序与分组都必须接阈值', () => {
  it('★★★ 设阈值 ⇒ 降档的号**排到后面**', () => {
    /**
     * `a`（临期 5，会被降档）+ `b`（临期 500）。
     * 阈值关闭：两者都在 imminent 档 ⇒ 按位次 ⇒ `a` 在前。
     * 阈值 20：`a` 降到 permanent ⇒ **`b` 在前**。
     */
    const rows = [row('a', 5, 800), row('b', 500, 0)]
    const off = orderCreditRows(rows, opts())
    const on = orderCreditRows(rows, opts({ imminentFloor: 20 }))
    const offOrder = off.shown.map((r: { id: string }) => r.id)
    const onOrder = on.shown.map((r: { id: string }) => r.id)
    console.log('  [排序] 阈值关=' + offOrder.join(',') + '  阈值20=' + onOrder.join(','))
    expect(offOrder[0], '★ 阈值关 ⇒ a 在前').toBe('a')
    expect(onOrder[0], '★★★ 阈值 20 ⇒ a 被降档 ⇒ b 在前').toBe('b')
  })

  it('★★★ `creditOrderOptionsOf` 必须透传两个阈值', () => {
    /**
     * ⚠️ 这条守的是**入口**：`orderCreditRows` 的判据再对，
     * 若 `creditOrderOptionsOf` 不透传，`options.imminentFloor` 仍是 `undefined`。
     */
    const o = creditOrderOptionsOf({
      windowDays: 15, imminentDays: 5, imminentFloor: 20, expiringFloor: 30, now: NOW,
    }) as Record<string, unknown>
    expect(o.imminentFloor, '★★★ 必须透传 imminentFloor').toBe(20)
    expect(o.expiringFloor, '★★★ 必须透传 expiringFloor').toBe(30)
  })

  it('★★ 不传阈值 ⇒ options 里没有该键（零回归）', () => {
    const o = creditOrderOptionsOf({ windowDays: 15, imminentDays: 5, now: NOW }) as Record<string, unknown>
    expect(o.imminentFloor, '★ 不传 ⇒ undefined（不是 0，保持形状不变）').toBeUndefined()
  })
})

describe('★★★ (D5-4/5) usage-badge 两处：现已升级为**行为级**', () => {
  /**
   * ⚠️ 2026-11-27：这两处原先是**源码位置守卫**（因为 `usage-badge.js`
   * `import * as React` ⇒ 单测 import 不进来）。
   *
   * 现已搬进 `credit-floor-pure.js`（纯函数）⇒ **行为级守卫在
   * `credit-floor-pure.spec.ts` 里**（真值断言，能挡 `if(false)`）。
   *
   * ⇒ 本组保留两条**接线守卫**：确认 `usage-badge.js` 真的**调用**了新模块，
   *   而不是把旧实现留着自己算（那会让新模块形同虚设）。
   */
  const src = readFileSync(join(SRC, 'usage-badge.js'), 'utf8')

  it('★★★ `creditRowTierOf` 必须调用抽出的 `startTierOf`（不能自己算）', () => {
    expect(src, '★★★ 必须调用 startTierOf（否则行为级守卫只管新模块、管不到实际渲染）')
      .toMatch(/return startTierOf\(packages, value \?\? \{\}, value\?\.locked !== true, Date\.now\(\)\)/)
  })

  it('★★★ `expiringOf` 必须调用抽出的 `expiringUsableOf`（不能自己算）', () => {
    expect(src, '★★★ 必须调用 expiringUsableOf')
      .toMatch(/return expiringUsableOf\(packages, value \?\? \{\}, undefined\)/)
  })

  it('★★ 那两个闭包内不得再有内联计算（搬走后不许留两份实现）', () => {
    /**
     * ⚠️ **不能简单断言「文件里没有 `splitCreditsByExpiry`」** ——
     * `expirySplitParts`（金额展示）**仍然需要它**，且那里**刻意不用阈值过滤**
     *（用户第 6 条定案：降级只改排队顺序，不改烧包顺序）。
     *
     * ⇒ 精确判据：**在 `expiringOf` / `creditRowTierOf` 两个函数的函数体内**，
     *   不得再出现 `splitCreditsByExpiry` / `backendOrderTier` 调用。
     */
    /**
     * ⚠️ **取「函数体」要精确**：上一版从函数名往后截 900 字符，
     * 把**紧邻的 `reasonOf` 注释里提到的 `splitCreditsByExpiry`** 也算进来了 ⇒ 假红。
     *
     * ⇒ 改为「从函数名到**它自己的 `return` 行**」—— 这两个函数都是
     *   「找 row → 调纯函数 → return」的一段式，`return` 就是函数体末尾。
     */
    const bodyOf = (name: string): string => {
      const start = src.indexOf(name)
      if (start < 0) return ''
      const retAt = src.indexOf('return ', start)
      if (retAt < 0) return ''
      /** 取到该 return 语句结束（行尾分号）。 */
      const end = src.indexOf(';', retAt)
      return src.slice(start, end < 0 ? retAt + 200 : end + 1)
    }
    for (const fn of ['function expiringOf', 'const creditRowTierOf = ']) {
      const body = bodyOf(fn)
      expect(body, `★★ ${fn} 必须已改为调用纯函数`).not.toBe('')
      expect(
        body.includes('splitCreditsByExpiry(') || body.includes('backendOrderTier('),
        `★★ ${fn} 内仍有内联计算 ⇒ 会与 credit-floor-pure.js 形成两份实现。\n`
          + `实际函数体：${body.slice(0, 200)}`,
      ).toBe(false)
    }
  })
})

describe('★★★ (D5-入口) 服务端 4 处 usage 载荷必须回传阈值', () => {
  /**
   * ⚠️ **这是整条链路的最后一环**：服务端不回传 ⇒ 客户端全部回落 0
   * ⇒ 上面所有守卫都退化成「阈值关闭」= 等于没做。
   */
  it('★★★ `jet-hub-rpc.ts` 里 4 处 usage 载荷都带 floor', () => {
    const rpc = readFileSync(join(HERE, '../../src/jet-hub-rpc.ts'), 'utf8')
    const n = (rpc.match(/imminentFloor: w\.imminentFloor/g) ?? []).length
    expect(n, '★★★ 4 处 usage 载荷（usage.badge + 3×credits.balances）都必须回传').toBe(4)
  })
})
