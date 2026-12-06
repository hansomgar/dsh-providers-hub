/**
 * ★★★ **子代理 follow 随机同档起点** + **绿/红提示** 的守卫（2026-12-06 用户要求）。
 *
 * ## 用户原话
 *
 * > 「在follow+打开开关+主代理当前是默认策略时，子代理的轮换起点就是随机在
 * >  主代理默认策略下同档次内选择一个账号作为起点，后续每次请求都按照主代理
 * >  默认策略一样，在同档次内循环。」
 *
 * ## 本文件守的四件事
 *
 * | # | 不变量 |
 * |---|---|
 * | 1 | `pickRandomInTopTier` **只在同档内**随机（不跨档） |
 * | 2 | 它真的**随机**（不是恒取档首） |
 * | 3 | follow 随机后**不写** `preferredRotation`（否则同档循环被关掉） |
 * | 4 | 提示条按「缓存是否共享」分绿/红，**文案不同** |
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buddyTierRank,
  rankBuddyAccountsByBalance,
  type BuddyAccountBalance,
} from '../../src/buddy-balance-rank.js'

const ROOT = join(import.meta.dirname, '../..')

function stripComments(code: string): string {
  return code
    .replace(/(^|[^:])\/\/[^\n]*/g, (_, prefix: string) => prefix)
    .replace(/\/\*[\s\S]*?\*\//g, '')
}

const RESOLVER = stripComments(readFileSync(join(ROOT, 'src/credential-resolver.ts'), 'utf8'))
const INDEX = stripComments(readFileSync(join(ROOT, 'src/index.ts'), 'utf8'))
const SELECTOR = stripComments(readFileSync(join(ROOT, 'src/buddy-balance-selector.ts'), 'utf8'))
const HUB = stripComments(readFileSync(join(ROOT, 'plugin-src/client/jet-hub.js'), 'utf8'))
const STYLES = readFileSync(join(ROOT, 'plugin-src/client/jet-hub-styles.js'), 'utf8')

type Account = BuddyAccountBalance & { id: string }
const acc = (
  id: string,
  b: { imminent?: number; expiring?: number; longTerm?: number; permanent?: number } = {},
): Account => ({
  id,
  expiringBalance: b.expiring ?? 0,
  imminentBalance: b.imminent ?? 0,
  longTermBalance: b.longTerm ?? 0,
  permanentBalance: b.permanent ?? 0,
}) as Account

const OPTS = { allowPermanent: true }

/**
 * 复刻 `pickRandomInTopTier` 的**核心算法**（取最高可用档的整组 → 随机挑）。
 *
 * ⚠️ 这里复刻而不是直接调 `BuddyBalanceSelector`：后者构造函数要 product /
 * fetchBalance 等一大串依赖，单测里搭桩成本高且容易测到桩而非实现。
 * 但**判据必须与实现同源**（同一个 `rankBuddyAccountsByBalance` +
 * `buddyTierRank` + `buddyTierUsable`），否则会漂移。
 */
function pickRandom(pool: readonly Account[], random: () => number): string | undefined {
  const ranked = rankBuddyAccountsByBalance(pool, OPTS)
  if (ranked.length === 0) return undefined
  const topRank = buddyTierRank(ranked[0]!, OPTS)
  if (topRank[0] === 3) return undefined
  const group: string[] = []
  for (const account of ranked) {
    const rank = buddyTierRank(account, OPTS)
    if (rank[0] !== topRank[0] || rank[1] !== topRank[1]) break
    group.push(account.id)
  }
  if (group.length === 0) return undefined
  const idx = Math.min(group.length - 1, Math.floor(random() * group.length))
  return group[idx < 0 ? 0 : idx]
}

describe('★★★ pickRandomInTopTier：只在同档内随机', () => {
  const POOL = [
    acc('临期A', { imminent: 100 }),
    acc('临期B', { imminent: 200 }),
    acc('临期C', { imminent: 300 }),
    acc('永久A', { permanent: 900 }),
    acc('无额度'),
  ]

  it('★★★ 随机范围**只有临期档的三个**（永久 / none 永不出现）', () => {
    const seen = new Set<string>()
    for (let i = 0; i < 60; i += 1) {
      const id = pickRandom(POOL, () => i / 60)
      if (id !== undefined) seen.add(id)
    }
    expect([...seen].sort(), '★★★ 只能从临期档里挑（档位优先不变）').toEqual([
      '临期A', '临期B', '临期C',
    ].sort())
    expect(seen.has('永久A'), '★★ 绝不能在永久档里随机（否则临期会白白过期）').toBe(false)
    expect(seen.has('无额度'), '★★ 绝不能挑到无额度的号').toBe(false)
  })

  it('★★★ 真的随机：`random()=0` 与 `random()→1` 取到不同账号', () => {
    const first = pickRandom(POOL, () => 0)
    const last = pickRandom(POOL, () => 0.999)
    expect(first).not.toBe(last)
  })

  it('★★★ `random()` 恰好返回 1.0 时**不越界**（必须夹住）', () => {
    const id = pickRandom(POOL, () => 1)
    expect(id, '★★ 自定义 random 可能返回 1.0，索引必须夹到 length-1').toBeDefined()
  })

  it('★★ 全部不可用 ⇒ undefined（不是抛错）', () => {
    expect(pickRandom([acc('空1'), acc('空2')], () => 0)).toBeUndefined()
  })

  it('★★ 空池 ⇒ undefined', () => {
    expect(pickRandom([], () => 0)).toBeUndefined()
  })

  it('★★★ 同档只有一个号 ⇒ 恒返回它（随机退化为定点，仍正确）', () => {
    const one = [acc('独苗', { imminent: 100 }), acc('永久', { permanent: 900 })]
    for (const r of [0, 0.5, 0.99]) {
      expect(pickRandom(one, () => r)).toBe('独苗')
    }
  })
})

describe('★★★ 实现里必须真的这么写（不与上面复刻漂移）', () => {
  it('★★★ `pickRandomInTopTier` 存在且**取同档整组**（不是 slice(0,1)）', () => {
    const at = SELECTOR.indexOf('async pickRandomInTopTier')
    expect(at, '锚点失效').toBeGreaterThan(0)
    const body = SELECTOR.slice(at, at + 2600)
    expect(body, '★ 必须与 select() 同源排序').toContain('rankBuddyAccountsByBalance')
    expect(body, '★ 必须判可用性').toContain('buddyTierUsable')
    /**
     * ⚠️ 反向：不能写成 `[0]` 直接取档首（那就永远不随机了）。
     */
    expect(body, '★★ 必须有 group 收集同档账号').toMatch(/group\.push/)
    expect(body, '★★ 必须用 random()').toMatch(/random\(\)/)
  })

  it('★★★ 三处自建选号 + resolver 都接了随机起点', () => {
    expect(RESOLVER, 'resolver 那条腿（qodercn/raccoon/astudio/trae）').toContain('pickRandomInTopTier')
    /** 自建选号三家：qwenworkintl / officeace / codearts */
    const n = (INDEX.match(/pickRandomInTopTier/g) ?? []).length
    expect(n, '★★ 三家自建选号各一处').toBe(3)
  })

  it('★★★ follow 随机后**绝不写 preferredRotation**（否则同档循环被关掉）', () => {
    /**
     * ⚠️⚠️ 这是本功能最容易写错的地方：写了 `preferredRotation` ⇒
     * `roundRobinEnabled` 的 `rotationStartId === undefined` 判据不成立 ⇒
     * 子代理退回「固定起点」语义，同档循环完全失效。
     *
     * 判据：`followRoundRobin` 为真的分支里不得出现 `setPreferredRotation`。
     */
    for (const [label, src, varName] of [
      ['resolver', RESOLVER, 'followRoundRobin'],
      ['qwenworkintl', INDEX, 'followRoundRobin'],
    ] as const) {
      const at = src.indexOf(`const ${varName} = `)
      expect(at, `${label} 锚点失效`).toBeGreaterThan(0)
      /** 取 if 块到 else if 之间 */
      const elseAt = src.indexOf('} else if (', at)
      const body = src.slice(at, elseAt > at ? elseAt : at + 1600)
      expect(body, `★★★ ${label} 的 follow 随机分支里不得写 preferredRotation`).not.toContain(
        'setPreferredRotation',
      )
      expect(body, `★★ ${label} 必须写游标`).toContain('setTierRoundRobinCursor')
    }
  })

  it('★★★ codearts / officeace 的随机分支**不覆盖 rotationStartId**', () => {
    /**
     * 这两家用 `rotationStartId = subagentStart.startId` 覆盖局部变量，
     * 覆盖了就等于「有显式起点」⇒ 开关失效。随机成功后必须**保持 undefined**。
     */
    for (const varName of ['codeartsFollowRoundRobin', 'officeaceFollowRoundRobin']) {
      const at = INDEX.indexOf(`const ${varName} = `)
      expect(at, `${varName} 锚点失效`).toBeGreaterThan(0)
      const elseAt = INDEX.indexOf('} else if (subagentStart.startId !== undefined)', at)
      expect(elseAt, `${varName} 的 else 分支锚点失效`).toBeGreaterThan(at)
      const randomBranch = INDEX.slice(at, elseAt)
      /**
       * ⚠️ 正则必须排除 `===` / `!==`（那是**判据**，不是赋值）。
       * 我第一版写 `/rotationStartId\s*=/` 就把
       * `&& rotationStartId === undefined` 也判红了（假阳性）。
       * ⇒ 只匹配「单个 `=`」。
       */
      expect(
        randomBranch,
        `★★★ ${varName} 的随机分支不得写 rotationStartId（会关掉开关）`,
      ).not.toMatch(/rotationStartId\s*=(?!=)/)
    }
  })

  it('★★★ follow 随机的三条前置判据都在（且**不被恒假短路**）', () => {
    /** ① decidedBy === 'follow' ② 开关开 ③ 主代理无显式起点 */
    expect(RESOLVER).toMatch(/firstDecision\.decidedBy === 'follow'/)
    expect(RESOLVER).toMatch(/sameTierRoundRobin\?\.\(providerId\) === true/)
    expect(INDEX).toMatch(/subagentStart\.decidedBy === 'follow'/)
    /**
     * ⚠️⚠️ **反向守卫：判据不得被恒假条件短路**。
     *
     * 我第一版的用例只检查「分支体里有没有 `pickRandomInTopTier`」—— 把
     * `const xxxFollowRoundRobin = subagentStart.decidedBy === 'follow'` 改成
     * `= false && subagentStart.decidedBy === 'follow'` 时**仍然全绿**（变异实测）。
     *
     * ⇒ 必须逐条断言「`= ` 之后**不是** `false` / `0` / `undefined` 开头」。
     */
    for (const [label, src, varName] of [
      ['resolver', RESOLVER, 'followRoundRobin'],
      ['codearts', INDEX, 'codeartsFollowRoundRobin'],
      ['officeace', INDEX, 'officeaceFollowRoundRobin'],
    ] as const) {
      const re = new RegExp(`const ${varName} = ([^\\n]*)`)
      const m = re.exec(src)
      expect(m, `${label} 的 ${varName} 找不到`).not.toBeNull()
      const rhs = (m![1] ?? '').trim()
      expect(
        rhs.startsWith('false') || rhs.startsWith('0') || rhs === 'undefined',
        `★★★ ${label} 的 ${varName} 被恒假短路了（rhs=${rhs.slice(0, 60)}）`,
      ).toBe(false)
    }
  })
})

describe('★★★ 提示条：绿/红双色', () => {
  it('★★★ 共享缓存 ⇒ `--ok`（绿）', () => {
    expect(HUB, '必须按 sharesPromptCacheAcrossAccounts 分流').toContain(
      'sharesPromptCacheAcrossAccounts(provider)',
    )
    expect(HUB, '★ 绿分支').toContain('dim-jh-switchNote--ok')
    expect(STYLES, '★ 绿样式必须存在').toContain('.dim-jh-switchNote--ok')
  })

  it('★★★ 不共享缓存 ⇒ `--warn`（红）', () => {
    expect(HUB, '★ 红分支').toContain('dim-jh-switchNote--warn')
    expect(STYLES, '★ 红样式必须存在').toContain('.dim-jh-switchNote--warn')
    /** ⚠️ 红必须用 error 色（用户明确要求「红色」，不是橙） */
    const at = STYLES.indexOf('.dim-jh-switchNote--warn')
    expect(STYLES.slice(at, at + 420), '★★ 红用 state-error-primary').toContain(
      'state-error-primary',
    )
  })

  it('★★★ 两份文案都在，且不共享那份说清了代价', () => {
    expect(HUB, '★ 共享文案').toContain('本供应商推理缓存账号间共享，已开启循环请求。')
    expect(HUB, '★★ 不共享文案必须说清「命中率低、首字慢」').toContain(
      '本供应商账号间不共享推理缓存，开启本开关后可能造成请求缓存命中率低、首字慢等情况。',
    )
  })

  it('★★★ 开关的 tooltip 也分两套', () => {
    const at = HUB.indexOf('dim-jh-switchRow')
    expect(at).toBeGreaterThan(0)
    const body = HUB.slice(at, at + 1400)
    expect(body, '★ tooltip 必须按缓存是否共享分流').toContain('sharesPromptCacheAcrossAccounts(provider)')
    expect(body, '★ 不共享的 tooltip 要警示').toContain('可能造成缓存命中率低、首字慢')
  })

  it('★★★ hint 也对不共享的渠道追加警示', () => {
    const at = HUB.indexOf('dim-jh-switchHint')
    expect(at).toBeGreaterThan(0)
    const body = HUB.slice(at, at + 900)
    expect(
      body,
      '★★ 不共享的渠道 hint 要加警示（用户要求「hint 也要对应修改」）',
    ).toContain('可能降低缓存命中率、首字变慢')
  })
})

describe('★★★ UI 细节（2026-12-06 用户二次要求）', () => {
  it('★★★ 勾选框选中态 = **绿色**（不是 brand 蓝）', () => {
    /**
     * 用户原话：「能不能把已经勾选打开的开关做成绿色，现在它是白色，不好看」
     *
     * ⚠️ 判据必须锚在**选中态那条规则**上：整份 CSS 里 brand-primary 到处都是，
     *   全文搜「有没有绿色」是空洞断言。
     */
    const at = STYLES.indexOf('.dim-jh-switchRow[data-on="true"] .dim-jh-switchBox')
    expect(at, '锚点失效').toBeGreaterThan(0)
    /**
     * ⚠️ **必须剥注释再断言**：我在那条规则的注释里写了「改前用 brand-primary」
     * ⇒ 不剥的话 `not.toContain('brand-primary')` 会被自己的注释判红（假阳性）。
     */
    const stripCss = (t: string): string => t.replace(/\/\*[\s\S]*?\*\//g, '')
    const rule = stripCss(STYLES.slice(at, STYLES.indexOf('}', at) + 1))
    expect(rule, '★★★ 选中态勾选框必须是 success 绿').toContain('state-success-primary')
    expect(rule, '★ 不得再用 brand 蓝').not.toContain('brand-primary')
    /** 整行选中态也跟绿 */
    const rowAt = STYLES.indexOf('.dim-jh-switchRow[data-on="true"] {')
    const row = stripCss(STYLES.slice(rowAt, STYLES.indexOf('\n  }', rowAt) + 4))
    expect(row, '★★ 整行选中态也应是绿色系').toContain('state-success-primary')
    expect(row, '★ 整行不得再用 brand 蓝').not.toContain('brand-primary')
  })

  it('★★★ 「子代理设置」后面**不再有「新」后缀**', () => {
    /**
     * 用户原话：「把子代理设置后面的新后缀去除」。
     * ⚠️ 判据必须看**实际渲染调用**，不能只看 CSS 类名还在不在
     *（样式保留着不碍事，关键是别再渲染那个 span）。
     */
    const at = HUB.indexOf('dim-jh-subagentTitle')
    expect(at, '锚点失效').toBeGreaterThan(0)
    const body = HUB.slice(at, at + 500)
    expect(
      body,
      '★★ 不得再渲染 dim-jh-subagentNew（「新」后缀已按用户要求移除）',
    ).not.toMatch(/dim-jh-subagentNew['"]\s*\},\s*'新'/)
  })

  it('★★★ 不共享缓存的 hint **独立成一行**（不是同一行拼接）', () => {
    /**
     * 用户原话：「不共享缓存的供应商的开关 hint 改成两行显示」。
     *
     * ⚠️ 判据：警示必须是**独立的 createElement**（带 --warn 类），
     * 而不是拼进功能说明那个 span 的字符串里 —— 后者浏览器按**宽度**断行，
     * 会把句子拆在中间（截图实测「…⚠️ 本供应商账」被拆开）。
     */
    const at = HUB.indexOf('dim-jh-switchHint')
    expect(at, '锚点失效').toBeGreaterThan(0)
    const body = HUB.slice(at, at + 1400)
    expect(body, '★★ 必须有一个独立的 --warn hint 元素').toContain('dim-jh-switchHint--warn')
    /** 反向：警示文案不得出现在「功能说明」那个字符串拼接里 */
    const warnAt = HUB.indexOf('dim-jh-switchHint--warn', at)
    const firstHint = HUB.slice(at, warnAt > at ? warnAt : at + 700)
    expect(
      firstHint,
      '★★ 功能说明那段不得再拼警示文案（那会导致按宽度断行）',
    ).not.toContain('不共享推理缓存')
    /** CSS 侧要有那个类 */
    expect(STYLES, '★ --warn 样式必须存在').toContain('.dim-jh-switchHint--warn')
  })
})

describe('★★★ 胶囊「默认」→「默认循环」', () => {
  const BADGE = stripComments(readFileSync(join(ROOT, 'plugin-src/client/usage-badge.js'), 'utf8'))

  it('★★★ 开关开 + 无起点 ⇒ 显示「默认循环」', () => {
    expect(BADGE, '必须读 sameTierRoundRobin').toContain('rotationState?.sameTierRoundRobin === true')
    expect(BADGE, '★ 显示文案').toContain("'默认循环'")
    expect(BADGE, '★ 关闭态保持原文案').toContain("'默认'")
  })

  it('★★★ tooltip 也跟着变', () => {
    expect(BADGE).toContain('当前轮换起点：默认循环（同档次内轮换）')
    expect(BADGE, '★ 关闭态 tooltip 逐字不变').toContain('当前轮换起点：默认（不指定）')
  })
})
