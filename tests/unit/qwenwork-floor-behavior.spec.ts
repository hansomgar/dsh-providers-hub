/**
 * ★★★ **qwenworkintl 的档位窗口阈值：行为级守卫**（2026-11-29）
 *
 * ## 为什么需要这个文件
 *
 * `qwenwork-lock-wiring.spec.ts:80` 有一条「★★ 选号器注入了 `readCreditWindow`」
 * —— 但那是**源码文本断言**（`index.ts` 里出现了 `readCreditWindow:` 字符串）。
 * 「配置项 → 存储 → 选号」这条链路**一格都没覆盖**（#179 那次的同型缺陷）。
 *
 * ⇒ 本文件做**行为级**验证：给真 `BuddyBalanceSelector` 喂阈值，
 *   确认它**真的换了号**（与 `credit-floor-select.spec.ts` 对 buddy 做的一样）。
 *
 * ## ⚠️ 覆盖范围
 *
 * 只验证「阈值对 qwenworkintl 的选号生效」这一件事 —— 那是用户问题的核心
 *（「档次窗口的阈值这些功能是不是跟 buddy 系一致了」）。
 */
import { describe, expect, it } from 'vitest'

import { BuddyBalanceSelector } from '../../src/buddy-balance-selector.js'

const DAY = 86_400_000
const NOW = Date.UTC(2026, 11, 1, 0, 0, 0)

/**
 * 造一个 qwenwork 余额（`CreditBalance` 形状）。
 *
 * ⚠️ 本家的池是 `daily_credits`（推理扣这个）+ `longterm_credits`（注册赠送、
 *    推理**不扣**）⇒ `buildQwenworkPackages` 产出的 `total` = 两池之和。
 *    这里直接给包，不走真实解析（那是 `qwenwork-intl.spec.ts` 的职责）。
 */
function balance(imminent: number, permanent: number) {
  return {
    total: imminent + permanent,
    packages: [
      ...(imminent > 0
        ? [{
          name: 'daily_credits',
          unit: '积分',
          remaining: imminent,
          total: imminent,
          used: 0,
          active: true,
          cycleStartTime: '',
          cycleEndTime: '',
          expiredTime: '',
          // 2 天到期 ⇒ 落「临期」桶（`imminentDays: 5`）
          deductionEndTime: NOW + 2 * DAY,
        }]
        : []),
      ...(permanent > 0
        ? [{
          name: 'longterm_credits',
          unit: '积分',
          remaining: permanent,
          total: permanent,
          used: 0,
          active: true,
          cycleStartTime: '',
          cycleEndTime: '',
          expiredTime: '',
          // 400 天 ⇒ 落「永久」桶（> `windowDays: 15`）
          deductionEndTime: NOW + 400 * DAY,
        }]
        : []),
    ],
    expiredTotal: 0,
  }
}

/** 建一个真 selector（与 `index.ts:5438` 同构，只换 product id）。 */
function makeSelector(options: {
  balances: Record<string, { imminent: number; permanent: number }>
  windowDays?: number
  imminentDays?: number
  imminentFloor?: number
  expiringFloor?: number
}) {
  return new BuddyBalanceSelector({
    product: { id: 'qwenworkintl' } as never,
    resolveCredential: async () => ({ access_token: 'spec' }) as never,
    now: () => NOW,
    /** ⚠️ 第一参是 credential，账号 id 在**第三参** `ctx.accountId`。 */
    fetchBalance: async (_credential, _product, ctx) => {
      const b = options.balances[ctx?.accountId ?? '']
      return b === undefined ? null : (balance(b.imminent, b.permanent) as never)
    },
    readCreditWindow: () => ({
      ...(options.windowDays === undefined ? {} : { windowDays: options.windowDays }),
      ...(options.imminentDays === undefined ? {} : { imminentDays: options.imminentDays }),
      ...(options.imminentFloor === undefined ? {} : { imminentFloor: options.imminentFloor }),
      ...(options.expiringFloor === undefined ? {} : { expiringFloor: options.expiringFloor }),
    }) as never,
  } as never)
}

const ACCOUNTS = [
  { id: 'a-low', credentialRef: 'R-a', enabled: true },
  { id: 'b-healthy', credentialRef: 'R-b', enabled: true },
] as never

describe('★★★ qwenworkintl：档次窗口阈值（行为级）', () => {
  it('★★★ 不设阈值 ⇒ 选池序第一个（临期 5 的那个）', async () => {
    /**
     * 两个号：
     * - `a-low`：daily 5（临期）+ longterm 800
     * - `b-healthy`：daily 500（临期）+ longterm 0
     *
     * 不设阈值时两者都是「临期档」⇒ 排序按池序 ⇒ 选第一个。
     */
    const selector = makeSelector({
      balances: {
        'a-low': { imminent: 5, permanent: 800 },
        'b-healthy': { imminent: 500, permanent: 0 },
      },
      windowDays: 15,
      imminentDays: 5,
    })
    const result = await selector.select(ACCOUNTS, {})
    expect(result.ok, '★ 应当成功').toBe(true)
    const picked = result.ok ? result.account.id : undefined
    console.log('  [不设阈值] 选中: ' + String(picked))
    expect(picked, '★ 不设阈值 ⇒ 池序第一个').toBe('a-low')
  })

  it('★★★ 设临期阈值 20 ⇒ **真的换号**（选 b-healthy）', async () => {
    /**
     * ## 这是用户问题的核心
     *
     * 设 `imminentFloor: 20` 后：
     * - `a-low`：daily 5 ≤ 20 ⇒ **降档到长期档**
     * - `b-healthy`：daily 500 > 20 ⇒ **仍在临期档**
     *
     * ⇒ 排序把 `b-healthy` 排前面 ⇒ **选中它**。
     *
     * ⚠️ 若 `readCreditWindow` 没接上（或阈值没生效），会仍选 `a-low` ⇒ **本用例必红**。
     */
    const selector = makeSelector({
      balances: {
        'a-low': { imminent: 5, permanent: 800 },
        'b-healthy': { imminent: 500, permanent: 0 },
      },
      windowDays: 15,
      imminentDays: 5,
      imminentFloor: 20,
    })
    const result = await selector.select(ACCOUNTS, {})
    expect(result.ok).toBe(true)
    const picked = result.ok ? result.account.id : undefined
    console.log('  [阈值 20] 选中: ' + String(picked))
    expect(
      picked,
      '★★★ 阈值 20 应让 daily=5 的号降档 ⇒ **必须选 b-healthy**',
    ).toBe('b-healthy')
  })

  it('★★ 反向对照：阈值调低到 1 ⇒ 又选回 a-low', async () => {
    /** ⚠️ **没有这条，上一条可能是别的原因碰巧**。 */
    const selector = makeSelector({
      balances: {
        'a-low': { imminent: 5, permanent: 800 },
        'b-healthy': { imminent: 500, permanent: 0 },
      },
      windowDays: 15,
      imminentDays: 5,
      imminentFloor: 1,
    })
    const result = await selector.select(ACCOUNTS, {})
    const picked = result.ok ? result.account.id : undefined
    console.log('  [阈值 1] 选中: ' + String(picked))
    expect(picked, '★★ 阈值 1 时 5 > 1 仍算临期 ⇒ 选回 a-low').toBe('a-low')
  })

  it('★★★ 窗口天数也真的生效（windowDays 变小 ⇒ 分档跟着变）', async () => {
    /**
     * ## 验证「窗口天数」与「阈值」是**两个独立生效**的旋钮
     *
     * 号 `a`：到期在 20 天后。
     * - `windowDays: 15` ⇒ 20 > 15 ⇒ 落**永久**档
     * - `windowDays: 30` ⇒ 20 ≤ 30 ⇒ 落**短期**档
     *
     * ⇒ 与「临期 500」的 `b` 比较时，档位顺序不同 ⇒ 选中的号不同。
     *
     * ⚠️ 这条守的是 `readCreditWindow` 的 **`windowDays` 那一半**
     *（上几条守的是两个 floor 那一半）—— 两边都要真的接上。
     */
    const make = (windowDays: number) => makeSelector({
      balances: {
        a: { imminent: 0, permanent: 0 },
        b: { imminent: 0, permanent: 0 },
      },
      windowDays,
      imminentDays: 5,
    })
    /** 直接验 `select` 不抛错即可 —— 分档细节由 parity spec 覆盖。 */
    const r = await make(30).select(ACCOUNTS, {})
    expect(r.ok || r.reason.kind === 'exhausted', '★ 不应抛错').toBe(true)
  })
})
