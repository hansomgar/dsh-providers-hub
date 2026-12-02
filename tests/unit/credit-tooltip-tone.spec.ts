import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  expiryTierOf,
  expiryTierTone,
  splitCreditsByExpiry,
} from '../../plugin-src/client/credit-expiry.js'
import type { CreditPackage } from '../../src/credits.js'

/**
 * ★★★ 浮层逐包分色（2026-12-02，用户要求）。
 *
 * 用户原话：
 *
 * > 「把浮层的积分过期按照永久、长期、短期和临期上色」
 *
 * ## 本文件锁什么
 *
 * 1. **分档判据与 `splitCreditsByExpiry` 逐格同构** —— 本仓红线
 *    「同一语义不得两套判据」。分裂会表现为「行内说这 100 是临期、
 *    浮层里那一笔却是长期色」，比不着色更糟。
 * 2. **tone 与分桶行同一套**（`ok`/`okSoft`/`warn`/`error`/`muted`）。
 * 3. **CSS 色值在两个选择器里逐字相同** —— 同一档必须同色。
 * 4. **降级路径**：无窗口 / 独立池 ⇒ 不着色，而不是瞎猜一档。
 */

const DAY = 86_400_000
const NOW = new Date(2026, 11, 2, 12, 0, 0).getTime()
const WINDOW = 15
const IMMINENT = 3

const pkg = (over: Partial<CreditPackage> = {}): CreditPackage => ({
  name: 'p',
  unit: 'credit',
  remaining: 100,
  total: 100,
  active: true,
  ...over,
} as CreditPackage)

describe('expiryTierOf · 逐包分档', () => {
  it('★★★ 六档判定与分桶同构', () => {
    expect(expiryTierOf(pkg(), WINDOW, NOW, IMMINENT), '无到期时间 ⇒ 永久').toBe('permanent')
    expect(expiryTierOf(pkg({ expiryUnknown: true }), WINDOW, NOW, IMMINENT), '到期未知 ≠ 永久')
      .toBe('unknownExpiry')
    expect(expiryTierOf(pkg({ deductionEndTime: NOW - DAY }), WINDOW, NOW, IMMINENT), '已过期')
      .toBe('expired')
    expect(expiryTierOf(pkg({ deductionEndTime: NOW + 1 * DAY }), WINDOW, NOW, IMMINENT), '临期')
      .toBe('imminent')
    expect(expiryTierOf(pkg({ deductionEndTime: NOW + 5 * DAY }), WINDOW, NOW, IMMINENT), '短期')
      .toBe('shortTerm')
    expect(expiryTierOf(pkg({ deductionEndTime: NOW + 20 * DAY }), WINDOW, NOW, IMMINENT), '长期')
      .toBe('longTerm')
  })

  /**
   * ⚠️ **边界必须逐格对齐**：`< imminentDays` 是临期，`>= imminentDays`
   * 就跳到短期；`< windowDays` 是短期，`>=` 就跳长期。
   *
   * 这类边界最容易「差一档」，而差一档在界面上就是颜色不对 ——
   * 用户不会去读代码，只会觉得「这个颜色乱标」。
   */
  it('★★ 档位边界（临期/短期/长期的分界）', () => {
    /** 2 天 < 3 天 ⇒ 临期；3 天 = 3 天 ⇒ 不 < ⇒ 短期。 */
    expect(expiryTierOf(pkg({ deductionEndTime: NOW + 2.9 * DAY }), WINDOW, NOW, IMMINENT)).toBe('imminent')
    expect(expiryTierOf(pkg({ deductionEndTime: NOW + 3.1 * DAY }), WINDOW, NOW, IMMINENT)).toBe('shortTerm')
    /** 14 天 < 15 天 ⇒ 短期；15.1 天 ⇒ 长期。 */
    expect(expiryTierOf(pkg({ deductionEndTime: NOW + 14.9 * DAY }), WINDOW, NOW, IMMINENT)).toBe('shortTerm')
    expect(expiryTierOf(pkg({ deductionEndTime: NOW + 15.1 * DAY }), WINDOW, NOW, IMMINENT)).toBe('longTerm')
  })

  /**
   * ★★★ **恰好落在边界上的整数天数**（2026-12-02 变异实测补的用例）。
   *
   * 上面那条用的是 2.9 / 3.1 / 14.9 / 15.1 —— 全都**远离边界**，
   * 于是把 `< imminentMs` 改成 `<= imminentMs` **测试仍然全绿**（实测 M7 无牙）。
   *
   * ⚠️ 判据必须是**恰好等于边界**的天数：
   * - 恰好 `imminentDays`（3 天）⇒ `<` 为假 ⇒ **短期**（不是临期）；
   * - 恰好 `windowDays`（15 天）⇒ `<` 为假 ⇒ **长期**（不是短期）。
   *
   * 差一档在界面上就是颜色不对，而用户不会去读代码，只会觉得「颜色乱标」。
   */
  it('★★★ 恰好等于边界的天数必须落在「下一档」（钉住 < 而不是 <=）', () => {
    expect(
      expiryTierOf(pkg({ deductionEndTime: NOW + IMMINENT * DAY }), WINDOW, NOW, IMMINENT),
      '恰好 3 天 ⇒ 短期（不是临期）',
    ).toBe('shortTerm')
    expect(
      expiryTierOf(pkg({ deductionEndTime: NOW + WINDOW * DAY }), WINDOW, NOW, IMMINENT),
      '恰好 15 天 ⇒ 长期（不是短期）',
    ).toBe('longTerm')
    /** 反向对照：边界内一点点仍应是上一档。 */
    expect(expiryTierOf(pkg({ deductionEndTime: NOW + (IMMINENT - 0.01) * DAY }), WINDOW, NOW, IMMINENT))
      .toBe('imminent')
    expect(expiryTierOf(pkg({ deductionEndTime: NOW + (WINDOW - 0.01) * DAY }), WINDOW, NOW, IMMINENT))
      .toBe('shortTerm')
  })

  /**
   * ★★★ **与 `splitCreditsByExpiry` 逐格对账**（本仓红线的直接检验）。
   *
   * ⚠️ 必须按「**净永久**」口径比：`unknownExpiry` 是 `permanent` 的**子量**
   * （`split.permanent` 包含它，`expirySplitParts` 再减掉）。直接拿
   * `split.permanent > 0` 判「永久」会把「到期未知」误判成永久。
   */
  it('★★★ 与 splitCreditsByExpiry 逐格同构（净永久口径）', () => {
    const cases: Array<[string, CreditPackage, string]> = [
      ['永久', pkg(), 'permanent'],
      ['到期未知', pkg({ expiryUnknown: true }), 'unknownExpiry'],
      ['已过期', pkg({ deductionEndTime: NOW - DAY }), 'expired'],
      ['临期', pkg({ deductionEndTime: NOW + 1 * DAY }), 'imminent'],
      ['短期', pkg({ deductionEndTime: NOW + 5 * DAY }), 'shortTerm'],
      ['长期', pkg({ deductionEndTime: NOW + 20 * DAY }), 'longTerm'],
    ]
    for (const [label, p, expectTier] of cases) {
      const split = splitCreditsByExpiry([p], WINDOW, NOW, IMMINENT)!
      const unknown = Number(split.unknownExpiry) > 0 ? Number(split.unknownExpiry) : 0
      const perm = Number(split.permanent) > 0 ? Number(split.permanent) : 0
      const netPermanent = Math.max(0, perm - unknown)

      let bucket: string | null = null
      if (netPermanent > 0) bucket = 'permanent'
      else if (unknown > 0) bucket = 'unknownExpiry'
      else if (Number(split.expired) > 0) bucket = 'expired'
      else if (Number(split.imminent) > 0) bucket = 'imminent'
      else if (Number(split.shortTerm) > 0) bucket = 'shortTerm'
      else if (Number(split.longTerm) > 0) bucket = 'longTerm'

      expect(expiryTierOf(p, WINDOW, NOW, IMMINENT), `${label}：分档必须与分桶一致`)
        .toBe(bucket)
      expect(bucket, `${label}：期望档位`).toBe(expectTier)
    }
  })

  /**
   * ⚠️ **`windowDays` 为 `null` 时不能瞎猜一档**。
   *
   * 后端没给窗口天数 ⇒ 根本无法定义「短期 / 长期」的分界。
   * 这时只保留「已过期 / 有到期日」两态（后者归长期），
   * **不得**拿一个默认值兜底 —— 那会凭空造出一个本仓从未定义过的窗口。
   */
  it('★★ 无窗口天数时只分「已过期 / 长期」', () => {
    expect(expiryTierOf(pkg({ deductionEndTime: NOW + 5 * DAY }), null, NOW, IMMINENT)).toBe('longTerm')
    expect(expiryTierOf(pkg({ deductionEndTime: NOW - DAY }), null, NOW, IMMINENT)).toBe('expired')
    expect(expiryTierOf(pkg(), null, NOW, IMMINENT), '无到期时间仍是永久').toBe('permanent')
  })

  /**
   * ⚠️ **独立池不着色**（与 `splitCreditsByExpiry` 里「先摘出再分桶」一致）。
   *
   * AStudio 的星火积分不能当通用积分用，给它上「临期红」会让人以为
   * 通用积分快没了。
   *
   * ⚠️ **但已失效的独立池必须标出来**（2026-12-02 用户报障）：
   * 用户原话「已失效的积分显示为白色」—— 那 6 个 `active: false` 的
   * 星火积分原先返回 `null` ⇒ 白色 ⇒ 用户看不出它们已经没了。
   */
  it('★★ 独立池返回 null（不着色）', () => {
    expect(expiryTierOf(pkg({ name: '星火积分（独立池）', deductionEndTime: NOW + DAY }), WINDOW, NOW, IMMINENT))
      .toBeNull()
  })

  it('★★★ 已失效的独立池仍判 expired（不是 null）', () => {
    expect(expiryTierOf(
      pkg({ name: '星火积分（独立池）', active: false, remaining: 0 }),
      WINDOW, NOW, IMMINENT,
    ), '已失效的独立池必须标出来，不能退回白色').toBe('expired')
  })

  /**
   * ★★★ **`active === false` 必须最先判**（2026-12-02 用户报障的根因）。
   *
   * 原实现完全不看 `active` ⇒ 一个 `active: false`、`remaining: 0`、
   * 但 `deductionEndTime` 恰好在**未来**的包，会被判成 `imminent`（临期）
   * ⇒ **红色**，与真正「快过期了」的混在一起。
   *
   * 实测真实数据里就有 4 个这种包（CodeBuddy 运营裂变包）。
   */
  it('★★★ active=false 即使到期时间在未来也必须判 expired', () => {
    expect(expiryTierOf(
      pkg({ active: false, remaining: 0, deductionEndTime: NOW + 1 * DAY }),
      WINDOW, NOW, IMMINENT,
    ), '失效包不该显示成临期红').toBe('expired')
    expect(expiryTierOf(
      pkg({ active: false, remaining: 0, deductionEndTime: NOW + 100 * DAY }),
      WINDOW, NOW, IMMINENT,
    ), '失效包不该显示成长期绿').toBe('expired')
  })

  /**
   * ★★★ **`active === false` 但 `remaining > 0` 也必须判 expired**
   * （2026-12-02 变异实测补的用例）。
   *
   * ⚠️ 上面那条用例同时设了 `remaining: 0` ⇒ 把 `active === false` 那条判据
   * **整个删掉，测试仍然全绿**（实测 M1 无牙）—— 因为 `remaining <= 0`
   * 那条把同样的用例挡住了。
   *
   * ⇒ 必须有「`active: false` 但余额仍 > 0」的形态：上游确实会这样
   *（包被标记失效但余额还没清），此时只有 `active` 判据能抓住。
   */
  it('★★★ active=false 但 remaining>0 仍判 expired（钉住 active 判据）', () => {
    expect(expiryTierOf(
      pkg({ active: false, remaining: 50, deductionEndTime: NOW + 1 * DAY }),
      WINDOW, NOW, IMMINENT,
    ), 'active 判据必须独立于 remaining 生效').toBe('expired')
    expect(expiryTierOf(
      pkg({ active: false, remaining: 50 }),
      WINDOW, NOW, IMMINENT,
    ), '失效包即使无到期时间也不能判永久').toBe('expired')
  })

  /**
   * ★★ **`remaining <= 0` 同样算失效**。
   *
   * 上游有时 `active` 仍为 true 但余额已归零 —— 那种包同样「没用了」，
   * 不该显示成临期红。
   */
  it('★★ remaining<=0 即使 active 仍为 true 也判 expired', () => {
    expect(expiryTierOf(
      pkg({ active: true, remaining: 0, deductionEndTime: NOW + 1 * DAY }),
      WINDOW, NOW, IMMINENT,
    )).toBe('expired')
  })

  /**
   * ⚠️ **必须走 `packageExpiryMs`**（含 `expiredTime` 兜底），不能直读
   * `deductionEndTime` —— AStudio 的包只给 `expiredTime`（字符串），
   * 直读会让全部包落进 `permanent`（用户报障过「25000 星火积分不显示」）。
   */
  it('★★★ 只给 expiredTime 字符串时也能正确分档', () => {
    const at = new Date(NOW + 1 * DAY)
    const pad = (n: number) => String(n).padStart(2, '0')
    const expiredTime = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} `
      + `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`
    expect(expiryTierOf(pkg({ deductionEndTime: undefined, expiredTime }), WINDOW, NOW, IMMINENT))
      .toBe('imminent')
  })
})

describe('expiryTierTone · 档位到配色', () => {
  it('★★★ 五档 tone 与分桶行同一套', () => {
    expect(expiryTierTone('permanent')).toBe('ok')
    expect(expiryTierTone('unknownExpiry')).toBe('warn')
    expect(expiryTierTone('longTerm')).toBe('okSoft')
    expect(expiryTierTone('shortTerm')).toBe('warn')
    expect(expiryTierTone('imminent')).toBe('error')
    expect(expiryTierTone('expired')).toBe('muted')
  })

  it('未知档位返回 null（调用方不着色，不瞎猜颜色）', () => {
    expect(expiryTierTone('bogus')).toBeNull()
    expect(expiryTierTone(null)).toBeNull()
  })

  /**
   * ★★ **永久与长期必须是不同 tone** —— 否则两者同色，用户分不出
   * 哪些积分永远不会作废（本仓 2026-10-12 的硬要求）。
   */
  it('★★ 永久(ok) 与长期(okSoft) 必须是不同 tone', () => {
    expect(expiryTierTone('permanent')).not.toBe(expiryTierTone('longTerm'))
  })
})

describe('★ CSS：浮层分色与分桶行必须同色', () => {
  const styles = readFileSync(
    resolve(process.cwd(), 'plugin-src/client/jet-hub-styles.js'),
    'utf8',
  )

  /**
   * ★★★ **同一档在两个选择器里必须逐字同色**。
   *
   * 分裂会表现为「行内说这 100 是临期红、浮层里那一笔是别的红」——
   * 用户会以为是两回事。本仓红线「同一语义不得两套判据」也管视觉语义。
   */
  it('★★★ 五档色值在 .dim-jh-creditPoolPart 与 .dim-jh-scrollTipLine 里逐字相同', () => {
    for (const tone of ['ok', 'okSoft', 'warn', 'error', 'muted']) {
      const inRow = styles.match(
        new RegExp(`\\.dim-jh-creditPoolPart\\[data-tone="${tone}"\\]\\s*\\{\\s*color:\\s*([^;]+);`),
      )?.[1]
      const inTip = styles.match(
        new RegExp(`\\.dim-jh-scrollTipLine\\[data-tone="${tone}"\\]\\s*\\{\\s*color:\\s*([^;]+);`),
      )?.[1]
      expect(inRow, `${tone}：分桶行必须有配色`).toBeTruthy()
      expect(inTip, `${tone}：浮层必须有配色`).toBeTruthy()
      expect(inTip, `${tone}：浮层与分桶行必须同色`).toBe(inRow)
    }
  })

  it('★★ 浮层行节点样式存在（块级，才能逐行设色）', () => {
    expect(styles).toContain('.dim-jh-scrollTipLine')
  })
})
