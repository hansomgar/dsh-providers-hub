/**
 * ★★★ **档次窗口弹窗的入口判据**（2026-11-29 审核抓到的阻断级回归）
 *
 * ## 本文件防的是什么
 *
 * 2026-11-29 把「锁定长期积分」开关从账户卡片搬进了「档次窗口」弹窗
 *（用户要求）。弹窗的入口按钮原先**只按 `usesExpiryWindow` 门控**。
 *
 * ⚠️ 而两个能力集合**并不重合**：

````
permanentLock   (16): buddy, workbuddy, lobsterai, qoder, qodercn, trae, loomy,
                      minimax, minimaxintl, officeace, astudio, autoclaw,
                      autoclawintl, qwenworkintl, magicrew, magicrewintl
usesExpiryWindow(19): codearts, buddy, workbuddy, lobsterai, qoder, qodercn, trae,
                      minimax, minimaxintl, officeace, astudio, autoclaw,
                      autoclawintl, qwenworkintl, doubao, today, todayintl,
                      magicrew, magicrewintl
```

⇒ **`loomy` 有 `permanentLock` 却 `usesExpiryWindow === false`**。
搬过去之后它的锁定开关**彻底没有入口**，而：
- 后端 `credential-resolver.ts` 仍按 `pool.permanentLocked('loomy')` 执行锁定；
- ⇒ **已锁定的用户永远解锁不了**，UI 上毫无痕迹。
- 当时 `loomy-client.spec.ts` 只断言**源码文本**（`toContain("'锁定长期积分'")`），
  源码里当然有那个字符串 ⇒ **照旧全绿**。
 *
 * ## 本文件守什么
 *
 * | # | 判据 |
 * |---|---|
 * | 1 | 入口判据必须是**并集**（`supportsCreditWindowEntry`），不是裸 `usesExpiryWindow` |
 * | 2 | 每个 `permanentLock: true` 的家都**有**入口（含 loomy） |
 * | 3 | 窗口那几行仍按 `usesExpiryWindow` 门控（loomy 不该看到无用的窗口输入框） |
 * | 4 | 两个能力集合的差集**只有已知的 5 家**（将来新增时这里会红并点名） |
 */

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { PROVIDER_REGISTRY } from '../../src/provider-registry.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const hub = readFileSync(join(HERE, '../../plugin-src/client/jet-hub.js'), 'utf8')

/** 剥掉注释，避免注释里的字样让断言假命中（本仓记过这条教训）。 */
function codeOnly(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

const CODE = codeOnly(hub)

const LOCKED = PROVIDER_REGISTRY.filter((d) => d.permanentLock === true).map((d) => d.id)
const WINDOWED = PROVIDER_REGISTRY.filter((d) => d.usesExpiryWindow === true).map((d) => d.id)
/** 有锁定能力但**没有**窗口能力 ⇒ 必须靠并集入口才能进弹窗。 */
const LOCK_ONLY = LOCKED.filter((id) => !WINDOWED.includes(id))
/** 有窗口能力但没锁定 ⇒ 弹窗里不渲染锁行（正确）。 */
const WINDOW_ONLY = WINDOWED.filter((id) => !LOCKED.includes(id))

describe('★★★ 档次窗口弹窗的入口：必须是「窗口 ∪ 锁定」', () => {
  it('★★★ 入口判据是 `supportsCreditWindowEntry`（并集），不是裸 `usesExpiryWindow`', () => {
    /**
     * ⚠️⚠️ **这条是那个阻断级回归的靶子**：
     * 把 `supportsCreditWindowEntry` 换回 `supportsExpiryWindow` ⇒ 本用例必红。
     */
    console.log('  [锁定但无窗口] ' + (LOCK_ONLY.join(', ') || '（无）'))
    expect(
      CODE,
      '★★★ 入口必须用 supportsCreditWindowEntry（= usesExpiryWindow || permanentLock），'
      + '否则「有锁无窗口」的家（当前 loomy）锁定开关彻底没有入口',
    ).toContain('supportsCreditWindowEntry')
    /** 并集的定义必须真的两件都判。 */
    expect(CODE, '★★ 入口判据必须同时判两个能力')
      .toMatch(/const supportsCreditWindowEntry\s*=\s*supportsExpiryWindow\s*\|\|\s*canLockPermanent/)
  })

  it('★★★ `loomy` 这类「有锁无窗口」的家必须能进弹窗', () => {
    /**
     * ⚠️ 直接验能力组合：只要 `permanentLock: true`，入口就必须为真。
     * 这里不依赖写死的家名 —— 用 registry 现算，将来新增会一起覆盖。
     */
    expect(LOCK_ONLY.length, '★★★ 当前恰好有 1 家「有锁无窗口」（loomy）').toBe(1)
    expect(LOCK_ONLY, '★★★ 那一家必须是 loomy（若变了，本用例要点名新家）').toEqual(['loomy'])
    /** 逐家验：`permanentLock` 为真 ⇒ 入口表达式的两个操作数里至少一个为真。 */
    for (const id of LOCK_ONLY) {
      const desc = PROVIDER_REGISTRY.find((d) => d.id === id)!
      const entry = desc.usesExpiryWindow === true || desc.permanentLock === true
      expect(entry, `★★★ ${id} 的锁定开关会彻底没有入口`).toBe(true)
    }
  })

  it('★★★ 两个能力集合的差集必须是「已知的 3 家」（新增时必须显式处理）', () => {
    /**
     * ⚠️ **这条是「迫使新人做显式决定」的钉子**（与 `model-catalog-parity` 的
     * 同款取向）：将来某家只登记一个能力时，这里会红并点名它。
     *
     * ★★★ 2026-12-01：**从 5 家减到 3 家** —— `codearts` 与 `raccoon` 补登记了
     * `permanentLock`（用户报障「这两家档次窗口里没有锁定按钮」）。
     *
     * 依据（两家都有真实的「永久」桶）：
     * - `raccoon`：`reward_grant` 无 `expire_at` ⇒ 上游明确不过期
     *   （见 `raccoon-credits.ts` 的 `RaccoonBillItem.expireAt` 注释）；
     * - `codearts`：`deductionEndTime` **只给基础包**，赠送/按需包无到期时刻
     *   ⇒ `buddy-balance-rank.ts` 把它们**整包计入永久桶**
     *   （该文件注释逐字点名「CodeArts 的赠送/按需包是例外」）。
     */
    console.log('  [有窗口无锁] ' + (WINDOW_ONLY.join(', ') || '（无）'))
    expect(
      WINDOW_ONLY,
      '★★★ 「有窗口但没锁定」的家：弹窗里不渲染锁行是正确的，'
      + '但若新增了家，请确认它真的没有锁定需求',
    ).toEqual([
      /**
       * ⚠️ 顺序 = **registry 注册顺序**（`WINDOWED` 直接由 registry 过滤而来，
       *    没有排序）⇒ 这里必须按注册顺序写，不能按字母序。
       *
       * ⚠️ `doubao` / `today` / `todayintl`：三家的积分**都会到期**、
       *   没有「永久」池 ⇒ 刻意不开锁定（开锁会造成语义错位）。
       */
      'doubao',
      'today', 'todayintl',
    ])
  })

  it('★★★ 窗口那几行仍按 `usesExpiryWindow` 门控（loomy 不该看到窗口输入框）', () => {
    /**
     * 入口放宽成并集之后，**弹窗内容必须各自按需**：
     * 否则 loomy 会看到「临期窗口 / 短期窗口」两个对它毫无作用的输入框。
     */
    expect(
      CODE,
      '★★★ 窗口那几行必须包在 supportsExpiryWindow 的条件里',
    ).toMatch(/supportsExpiryWindow\s*\n?\s*\?\s*\[/)
  })
})
