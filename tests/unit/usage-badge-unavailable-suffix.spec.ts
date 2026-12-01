/**
 * 限流「多久后可用」—— **通用**（所有 provider 共用，2026-12-01）。
 *
 * ## 用户需求（原话）
 *
 * > 「有帐号在该模型下限流了，现在的 tooltip 只是显示限流，
 * >   但是不显示多久后可用，需要加上。这点不单是对商汤修改，
 * >   而是对全部的供应商都修改，凡是在积分弹窗列表支持的都修改，
 * >   做成通用功能」
 *
 * ## 为什么测纯函数而不是组件
 *
 * `usage-badge.js` 顶层 `import * as React`（esbuild external，本仓 node_modules
 * 没有 React）⇒ **vitest 根本 import 不进来**。留在组件内只能做源码文本断言，
 * 而本仓已四次实测「文本断言挡不住 `if (false)`」。
 * ⇒ 逻辑抽到 `badge-model.js` 的 `unavailableReasonSuffix`，这里做**行为级**断言。
 *
 * ## 两条必须守的不变量
 *
 * 1. **有解禁时刻 ⇒ 必须显示「多久后可用」**（这是本次需求本体）；
 * 2. **没有解禁时刻 / 已过期 / 老服务端 ⇒ 逐字节等同旧文案**（零回归）。
 */
import { describe, expect, it } from 'vitest'
import { rateLimitUntilOf, unavailableReasonSuffix } from '../../plugin-src/client/badge-model.js'

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

/** 固定时钟，避免用例随真实时间漂移。 */
const NOW = Date.UTC(2026, 11, 1, 3, 0, 0)

/** 造一个限流账号。 */
const limited = (until?: number) => ({
  id: 'a1',
  nickname: '账号',
  position: 1,
  rateLimited: true,
  ...until === undefined ? {} : { rateLimitedUntil: until },
})

describe('rateLimitUntilOf：解禁时刻的取值与边界', () => {
  it('★★ 未来时刻 ⇒ 原样返回该毫秒数', () => {
    const until = NOW + 2 * HOUR
    expect(rateLimitUntilOf({ rateLimitedUntil: until }, NOW)).toBe(until)
  })

  it('★★★ 缺失 / 非数字 ⇒ undefined（不编造）', () => {
    for (const bad of [undefined, null, '', 'abc', Number.NaN, Infinity]) {
      expect(rateLimitUntilOf({ rateLimitedUntil: bad }, NOW), String(bad)).toBeUndefined()
    }
  })

  it('★★★ 已过期 ⇒ undefined（不显示「0 分钟后可用」）', () => {
    expect(rateLimitUntilOf({ rateLimitedUntil: NOW }, NOW)).toBeUndefined()
    expect(rateLimitUntilOf({ rateLimitedUntil: NOW - 1 }, NOW)).toBeUndefined()
  })

  it('★ 账号为 null / undefined ⇒ undefined（不抛）', () => {
    for (const bad of [null, undefined]) {
      expect(() => rateLimitUntilOf(bad, NOW)).not.toThrow()
      expect(rateLimitUntilOf(bad, NOW)).toBeUndefined()
    }
  })
})

describe('unavailableReasonSuffix：限流文案', () => {
  it('★★★ 有解禁时刻 ⇒ 显示「多久后可用」（本次需求本体）', () => {
    const s = unavailableReasonSuffix('rate-limited', limited(NOW + 2 * HOUR + 16 * MIN), NOW)
    expect(s).toBe('（本模型限流，2时16分后可用）')
  })

  it('★★ 跨天时长走天数形态', () => {
    const s = unavailableReasonSuffix('rate-limited', limited(NOW + 3 * DAY + 4 * HOUR), NOW)
    expect(s).toBe('（本模型限流，3天4时后可用）')
  })

  it('★★ 只有分钟时也正确', () => {
    const s = unavailableReasonSuffix('rate-limited', limited(NOW + 9 * MIN), NOW)
    expect(s).toBe('（本模型限流，9分后可用）')
  })

  it('★★★ 无解禁时刻 ⇒ **逐字节等同旧文案**（零回归）', () => {
    expect(unavailableReasonSuffix('rate-limited', limited(undefined), NOW)).toBe('（本模型限流）')
  })

  it('★★★ 解禁时刻已过期（服务端数据滞后）⇒ 退回旧文案，不显示负数', () => {
    const s = unavailableReasonSuffix('rate-limited', limited(NOW - HOUR), NOW)
    expect(s).toBe('（本模型限流）')
    expect(s).not.toContain('-')
  })

  it('★ 账号为 null ⇒ 退回旧文案（不抛）', () => {
    expect(unavailableReasonSuffix('rate-limited', null, NOW)).toBe('（本模型限流）')
  })
})

describe('unavailableReasonSuffix：其余原因不受影响（零回归）', () => {
  it('★★ 账号受限 / 无短临积分 文案不变', () => {
    expect(unavailableReasonSuffix('policy-blocked', limited(NOW + HOUR), NOW)).toBe('（账号受限）')
    expect(unavailableReasonSuffix('no-expiring', limited(NOW + HOUR), NOW)).toBe('（无短临积分）')
  })

  it('★ 未知原因 / null ⇒ 空串（调用方据此不渲染）', () => {
    for (const bad of [undefined, null, '', 'something-else']) {
      expect(unavailableReasonSuffix(bad, limited(undefined), NOW)).toBe('')
    }
  })
})

describe('★ 通用性：不依赖任何 provider 身份', () => {
  it('★ 同一份逻辑对所有 provider 生效（函数不接受 provider 参数）', () => {
    /**
     * ⚠️ 这条是**设计约束**的守卫：一旦有人给函数加 `provider` 分支
     *   （比如只为 raccoon 显示时长），参数个数会变，这里立刻红。
     *   用户明确要求「做成通用功能，凡是在积分弹窗列表支持的都修改」。
     */
    const s = unavailableReasonSuffix('rate-limited', limited(NOW + HOUR), NOW)
    expect(s).toContain('后可用')
    expect(unavailableReasonSuffix.length, '不应新增 provider 参数').toBeLessThanOrEqual(3)
  })
})

describe('★ 两种变体：可见文本用 short、tooltip 用 full（2026-12-01 用户定稿）', () => {
  /**
   * 用户原话：
   * > 「把『位次 2 · 枫帅6294（本模型限流，1时12分后可用）』改成
   * >   『位次 2 · 枫帅6294（限流，1时12分后可用）』，
   * >   但是 tooltip 的内容还是按照现在的来就行」
   */
  it('★★★ short（可见文本）⇒ 去掉「本模型」', () => {
    const s = unavailableReasonSuffix('rate-limited', limited(NOW + 2 * HOUR + 16 * MIN), NOW, 'short')
    /** ★ 用户定稿格式：`（限流1时12分）` —— **无逗号、无「后可用」**。 */
    expect(s).toBe('（限流2时16分）')
    expect(s, '可见文本不得出现「本模型」').not.toContain('本模型')
    expect(s, '不得带逗号').not.toContain('，')
    expect(s, '不得带「后可用」').not.toContain('后可用')
  })

  it('★★★ full（tooltip）⇒ 保留「本模型」', () => {
    const s = unavailableReasonSuffix('rate-limited', limited(NOW + 2 * HOUR + 16 * MIN), NOW, 'full')
    expect(s).toBe('（本模型限流，2时16分后可用）')
  })

  it('★★ 无时长时两种变体各自退回自己的短/全文案', () => {
    expect(unavailableReasonSuffix('rate-limited', limited(undefined), NOW, 'short')).toBe('（限流）')
    expect(unavailableReasonSuffix('rate-limited', limited(undefined), NOW, 'full')).toBe('（本模型限流）')
  })

  it('★★ 缺省 variant = full（老调用方零回归）', () => {
    const s = unavailableReasonSuffix('rate-limited', limited(NOW + HOUR), NOW)
    expect(s).toBe('（本模型限流，1时后可用）')
  })

  it('★ 其余原因的两种变体完全一致（本改动只影响限流文案）', () => {
    for (const reason of ['policy-blocked', 'no-expiring']) {
      expect(unavailableReasonSuffix(reason, limited(NOW + HOUR), NOW, 'short'))
        .toBe(unavailableReasonSuffix(reason, limited(NOW + HOUR), NOW, 'full'))
    }
  })
})
