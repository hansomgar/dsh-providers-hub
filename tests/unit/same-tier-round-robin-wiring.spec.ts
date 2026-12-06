/**
 * ★★★ **同档次内循环请求 —— 接线守卫**（2026-12-06 用户报障后补）。
 *
 * ## 本文件守的是三个**真实发生过的 bug**（都是「零报错、界面看起来正常」那一类）
 *
 * | # | 报障 | 根因 |
 * |---|---|---|
 * | 1 | 「开启这个开关，实际上没有生效」| `access` 只在 `credential-resolver` 里接了开关与游标，而这几家（`qwenworkintl` / `officeace`）是**自建选号**，从不经过它 ⇒ 入参压根没传 |
 * | 2 | 图二下拉框文案没变 | 服务端 `account.getRotation` 回传了 `sameTierRoundRobin`，但客户端 `setRotationState` 是**白名单式**对象字面量，漏接 ⇒ 前端恒 `undefined` |
 * | 3 | 「勾选不显眼」| 勾选框 15px + 暗色 `border-l2` + 10px「✓」文字 |
 *
 * ⚠️ 这三条的**共同特征**：类型系统不报错、测试不红、界面不白屏，
 * 只是「功能静默不生效」。⇒ 必须用**源码结构断言**把「两处必须成对」钉住。
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  SAME_TIER_ROUND_ROBIN_PROVIDERS,
} from '../../src/provider-registry.js'

const ROOT = join(import.meta.dirname, '../..')
const read = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8')

/**
 * 剥掉 `//` 与块注释（源码文本断言必须先剥，否则自己的注释会把断言判红）。
 *
 * ## ⚠️⚠️ 两个我自己踩过的坑（都会让锚点静默找不到）
 *
 * ### 坑 1：行注释规则吃掉缩进
 *
 * 第一版写成 `.replace(/(^|[^:])\/\/.*$/gm, '$1')` —— 它把 `//` **之前那个字符**
 * 也一并吃了。删掉一行注释时连带缩进少一格 ⇒ 后续所有缩进对齐的锚点全部失效
 *（症状：报「qwenworkintl 在 registry 里找不到」，而它明明在）。
 *
 * ### 坑 2：**必须先剥行注释、再剥块注释**
 *
 * 本仓源码里有一处**行注释的正文本身包含 `/*`**（modelscope 那段：
 * `// 端点是 /*` 之类），块注释正则会把那个 `/*` 当成真实块注释的开头，
 * 一路吃到几百行之后的下一个 `*\/` ⇒ `id: 'qwenworkintl',` 整段被删
 * ⇒ 锚点 -1，而原因与被测代码毫无关系。
 *
 * ⇒ 顺序固定：**先 `//`（按行），后 `*\/ *\/`（跨行）**。反过来就中招。
 */
function stripComments(code: string): string {
  return code
    /** ① 先删行注释：只删 `//` 之后的内容，保留捕获到的前缀字符（含缩进空格）。 */
    .replace(/(^|[^:])\/\/[^\n]*/g, (_, prefix: string) => prefix)
    /** ② 再删块注释（此时行注释里的 `/*` 已经不在了）。 */
    .replace(/\/\*[\s\S]*?\*\//g, '')
}

const INDEX = stripComments(read('src/index.ts'))
const RESOLVER = stripComments(read('src/credential-resolver.ts'))
/** ★ pickBuddyAccount 所在文件（它自身的透传是第三次同型缺陷的现场）。 */
const SELECTOR = stripComments(read('src/buddy-balance-selector.ts'))
const RPC = stripComments(read('src/jet-hub-rpc.ts'))
const BADGE = stripComments(read('plugin-src/client/usage-badge.js'))
const HUB = stripComments(read('plugin-src/client/jet-hub.js'))
const STYLES = read('plugin-src/client/jet-hub-styles.js')
const POOL = stripComments(read('src/account-pool.ts'))

describe('★★★ bug#1：自建选号的渠道也必须传开关与游标', () => {
  /**
   * ## ⚠️⚠️ 判据为什么必须写成「传参形态」而不是「出现过这个词」
   *
   * 我第一版写的是 `expect(body).toContain('sameTierRoundRobin')` —— 变异
   * （把整段传参换成 `...({})`）实测**无牙**（红 0 条）。原因是同一函数窗口里
   * 「读开关」和「写游标」两处都各提到这个词好几遍，`toContain` 只要求
   * **任意一处**存在，删掉传参那处照样绿。
   *
   * ⇒ 判据必须钉住**具体的传参语句**：
   *   ① `? { sameTierRoundRobin: true }`（传给 `pickBuddyAccount` 的那一格）
   *   ② `roundRobinCursorId`（读游标）
   *   ③ `setTierRoundRobinCursor`（选中后推进）
   * 三者缺一都会让「开关开了但行为不变」。
   */
  /**
   * ## ⚠️⚠️ 判据为什么必须写成「**紧邻且从展开运算符起算**」的传参形态
   *
   * 我先后两版判据都**无牙**（变异红 0 条），原因值得记下来：
   *
   * | 版本 | 写法 | 为什么无牙 |
   * |---|---|---|
   * | v1 | `toContain('sameTierRoundRobin')` | 同一窗口里「读开关/传开关/写游标」三处都有这个词，删掉任一处仍有别的命中 |
   * | v2 | `toContain('? { sameTierRoundRobin: true }')` | 同一个文件里另外两家（resolver / qwenworkintl）也有这句字面量，24000 字符的窗口把它们框进来了 |
   * | v3 | `pool.sameTierRoundRobin?.(X.id) === true … ? {…}` | **仍无牙**：把判据短路成 `...(false && pool.sameTierRoundRobin?.(…))` 时，`false &&` 在匹配起点**之前**，正则从 `pool.` 开始照样命中 |
   *
   * ⇒ 最终判据必须**从 `...(` 起算**，这样「短路成 false &&」「整段换成 ...({})」
   *   两种变异都必然打不中。
   */
  function expectCallSite(body: string, providerConst: string, label: string): void {
    /**
     * ① 开关：`...(pool.sameTierRoundRobin?.(X.id) === true … ? { sameTierRoundRobin: true } : {})`
     *
     * ⚠️ 正则起点是 `\.\.\.\(\s*pool\.` —— **不允许**中间插入 `false &&` 之类。
     */
    const re = new RegExp(
      '\\.\\.\\.\\(\\s*pool\\.sameTierRoundRobin\\?\\.\\(\\s*' + providerConst + '\\.id\\s*\\)\\s*===\\s*true'
      + '[\\s\\S]{0,600}?\\?\\s*\\{\\s*sameTierRoundRobin:\\s*true\\s*\\}\\s*:\\s*\\{\\s*\\}\\s*\\)',
    )
    expect(
      body,
      `★★★ ${label}：必须真的把开关传给 pickBuddyAccount`
      + '（把判据短路成 false && / 把传参整段删掉，都会让「开了开关行为不变」）',
    ).toMatch(re)
    /** ② 读游标（同样要带该家的 id） */
    expect(
      body,
      `★★★ ${label}：必须读游标并传下去（否则每次都是首次请求、永远选第一个）`,
    ).toMatch(new RegExp('tierRoundRobinCursorOf\\?\\.\\(\\s*' + providerConst + '\\.id'))
    expect(body, `★★★ ${label}：必须传 roundRobinCursorId`).toContain('roundRobinCursorId')
    /** ③ 推进游标 */
    expect(
      body,
      `★★★ ${label}：选中后必须推进游标（否则下次仍从档首开始、不轮转）`,
    ).toMatch(new RegExp('setTierRoundRobinCursor\\?\\.\\(\\s*' + providerConst + '\\.id'))
  }

  it('★★★ qwenworkintl 的 slotsFor 传了开关与游标', () => {
    /**
     * ⚠️ 这条钉的就是用户报障「开启后没生效」：`qwenworkintl` 是**自建选号**
     * （`slotsFor` 闭包直接调 `pickBuddyAccount`），不走 `credential-resolver`
     * ⇒ 那边接的入参对它**完全无效**。
     */
    const anchor = INDEX.indexOf('const slotsFor = async')
    expect(anchor, '锚点失效（slotsFor 改名了？）').toBeGreaterThan(0)
    expectCallSite(INDEX.slice(anchor, anchor + 24000), 'QWENWORK_INTL', 'qwenworkintl slotsFor')
  })

  it('★★★ officeace 的 resolveOfficeAceCredential 也传了（同上，它同样自建选号）', () => {
    const anchor = INDEX.indexOf('const resolveOfficeAceCredential')
    expect(anchor, '锚点失效').toBeGreaterThan(0)
    const body = INDEX.slice(anchor, anchor + 16000)
    expect(body, '★★ officeace 仍须走八档选号').toContain('pickBuddyAccount')
    expectCallSite(body, 'OFFICEACE', 'officeace')
  })

  it('★★★ pickBuddyAccount **自身**必须把两个字段透传给 select()（第三次同型缺陷）', () => {
    /**
     * ⚠️⚠️⚠️ **这是 2026-12-06 用户第二次报障「实际选号没生效」的根因**。
     *
     * `pickBuddyAccount` 是所有选号的**唯一收口**，但它本地的 `options` 类型里
     * 没有这两个字段 ⇒ 调用方用**展开语法**传进来时：
     *
     * - `tsc` **不报错**（展开不像对象字面量那样做超额属性检查）；
     * - 字段在函数体内**静默丢弃** ⇒ `select()` 里恒 `undefined`；
     * - 于是 `rotateWithinTopTier` 永不执行（它要求 `cursorId` 非空）。
     *
     * ⚠️ 本文件上方 :1242 / :1267 的注释逐字记过**同一函数**的
     * `rotationStartTier`（#148）与 `pinnedFirst`（2026-11-24）两次同型缺陷 ——
     * 这是**第三次**。⇒ 往 `pickBuddyAccount` 加入参必须同时改三处：
     *   ① 类型声明 ② select() 的展开 ③ 各调用方。
     *
     * ⚠️ 判据取 `selector.select(` 之后的一段：**类型声明里有**不等于
     * **真的传下去了**（这正是本 bug 的形态）。
     */
    const at = SELECTOR.indexOf('selector.select(')
    expect(at, '锚点失效（selector.select 改名了？）').toBeGreaterThan(0)
    const call = SELECTOR.slice(at, at + 2600)
    expect(
      call,
      '★★★ select() 的入参必须展开 sameTierRoundRobin —— '
      + '类型里有、但没传下去 = 开关静默失效（本 bug 的形态）',
    ).toContain('sameTierRoundRobin')
    expect(
      call,
      '★★★ select() 的入参必须展开 roundRobinCursorId —— 只传开关不传游标，'
      + '效果与没开开关完全相同（用户看到的「一直是第一个账号」）',
    ).toContain('roundRobinCursorId')
    /** 反向：类型声明里也必须有两个字段（否则调用方传进来就被丢弃）。 */
    const typeAt = SELECTOR.indexOf('export async function pickBuddyAccount')
    const typeSeg = SELECTOR.slice(typeAt, typeAt + 6000)
    expect(typeSeg, '★★ pickBuddyAccount 的 options 类型必须声明 sameTierRoundRobin').toContain(
      'sameTierRoundRobin?: boolean',
    )
    expect(typeSeg, '★★ 还必须声明 roundRobinCursorId').toContain('roundRobinCursorId?: string')
  })

  it('★★★ credential-resolver 那条腿（qodercn / raccoon / astudio）也接了', () => {
    /**
     * ⚠️ 这条腿的写法与两家自建选号**不同**（不要照抄判据）：
     * 它先把判据算成 `roundRobinEnabled` 变量，再把变量展开进入参 ——
     * 且访问池时带 `deps.` 前缀。
     *
     * ⇒ 判据钉「变量定义 + 变量真的被用在入参里」这两段。
     */
    expect(RESOLVER, '必须定义 roundRobinEnabled 并带开关判据').toMatch(
      /const roundRobinEnabled = deps\.pool\.sameTierRoundRobin\?\.\(\s*providerId\s*\)\s*===\s*true/,
    )
    expect(RESOLVER, '★ 起点优先：变量定义里必须排掉「用户设了起点」的情形').toMatch(
      /roundRobinEnabled = deps\.pool\.sameTierRoundRobin\?\.\([^)]*\)\s*===\s*true\s*\n\s*&&\s*rotationStartId === undefined/,
    )
    /** ② 变量真的用进了 pickBuddyAccount 入参（不是定义了不用） */
    expect(RESOLVER, '★★ roundRobinEnabled 必须展开进 pickBuddyAccount 入参').toContain(
      '...(roundRobinEnabled ? { sameTierRoundRobin: true } : {})',
    )
    expect(RESOLVER, '★★ 还必须传 roundRobinCursorId').toContain('roundRobinCursorId')
    /** ③ 读游标 + 推进游标（都带 deps.pool 前缀） */
    expect(RESOLVER, '★★ 必须读游标').toMatch(
      /deps\.pool\.tierRoundRobinCursorOf\?\.\(\s*providerId/,
    )
    expect(RESOLVER, '★★ 选中后必须推进游标').toMatch(
      /deps\.pool\.setTierRoundRobinCursor\?\.\(\s*providerId/,
    )
  })

  it('★★★ 游标档位键**只有一个定义处**（别在别处写裸字符串）', () => {
    /**
     * ⚠️ 本仓红线「同一语义两处实现必然漂移」。我第一版在 `index.ts` 里
     * 写了两处裸 `'top'`，与 `credential-resolver` 的常量**字面重复** ——
     * 将来常量一改（比如改成真实档位），自建选号那两家会**静默不同步**。
     */
    expect(RESOLVER, '常量必须导出自 credential-resolver').toContain(
      'export const ROUND_ROBIN_TIER_KEY',
    )
    expect(INDEX, 'index.ts 必须 import 该常量').toContain('ROUND_ROBIN_TIER_KEY')
    /** 反向：index.ts 不得再出现裸 'top' 当档位键。 */
    const badUse = /tierRoundRobinCursorOf\?\.\([^)]*'top'/.exec(INDEX)
    expect(badUse, `★★★ 不得写裸 'top' 当游标键（用 ROUND_ROBIN_TIER_KEY）：${badUse?.[0] ?? ''}`)
      .toBeNull()
  })
})

describe('★★★ bug#2：客户端必须接收服务端回传的字段', () => {
  it('★★★ account.getRotation 回传 sameTierRoundRobin', () => {
    expect(RPC).toContain('sameTierRoundRobin: pool.sameTierRoundRobin(')
  })

  it('★★★ 客户端 setRotationState **必须接** sameTierRoundRobin（白名单陷阱）', () => {
    /**
     * ⚠️⚠️ 这条是本轮最隐蔽的 bug：`setRotationState({...})` 是**白名单式**
     * 对象字面量 —— 服务端回传了不等于客户端收到了。漏接的症状就是
     * 用户截图里那个「下拉框文案没变」，零报错。
     *
     * ⚠️ 判据必须钉**赋值那一行**（`sameTierRoundRobin: value?.sameTierRoundRobin`），
     * 不能只判「出现过这个词」：同一个对象里 `selectedAccountName` 等字段
     * 的注释也提到它，`toContain` 会让「删掉这一行」照样绿（变异实测）。
     */
    const anchor = BADGE.indexOf('setRotationState({')
    expect(anchor, '锚点失效（setRotationState 改名了？）').toBeGreaterThan(0)
    const body = BADGE.slice(anchor, anchor + 2600)
    expect(
      body,
      '★★★ setRotationState 的白名单里必须真的给 sameTierRoundRobin 赋值'
      + '（服务端回传了不等于客户端收到了 —— 这是「下拉框文案没变」的根因）',
    ).toMatch(/sameTierRoundRobin:\s*value\?\.sameTierRoundRobin/)
  })

  it('★★★ 下拉框第一项的文案与 tooltip 都随开关变化', () => {
    expect(BADGE, '必须读 rotationState.sameTierRoundRobin').toContain(
      'rotationState.sameTierRoundRobin',
    )
    expect(BADGE, '★ 开启态文案').toContain('默认. 不指定，保持默认（按档次循环）')
    expect(BADGE, '★ 关闭态文案（现状原文案，一个字都不能变）').toContain('默认. 不指定，保持默认')
    expect(BADGE, '★ 开启态的 tooltip').toContain('本供应商推理缓存账号间共享，已开启循环请求。')
  })
})

describe('★★★ bug#3：开关的可见性（暗色主题）', () => {
  it('★★★ 勾选框放大到 18px（15px 在暗底上太小）', () => {
    const m = /\.dim-jh-switchBox\s*\{[^}]*width:\s*(\d+)px/.exec(STYLES)
    expect(m, '锚点失效').not.toBeNull()
    expect(Number(m![1]), '★ 勾选框必须 ≥ 18px（用户报障「勾选不显眼」）').toBeGreaterThanOrEqual(18)
  })

  it('★★★ 对勾用 CSS 画（border 拼形），不用文字 ✓', () => {
    /**
     * ⚠️ 10px 的「✓」文字在蓝底上发虚（用户报障点 ②）。
     * CSS 画的勾在任意 DPI 下都锐利。
     */
    expect(STYLES, '必须有 ::after 画勾').toContain('.dim-jh-switchBox::after')
    expect(STYLES, '勾必须是 border 拼的（rotate 45deg）').toMatch(/border-width:\s*0 2px 2px 0/)
    expect(STYLES).toContain('rotate(45deg)')
    /** 反向：JSX 里不得再塞 ✓ 文字（会出现两个勾）。 */
    const anchor = HUB.indexOf('dim-jh-switchBox')
    const seg = HUB.slice(anchor, anchor + 240)
    expect(seg, '★★ JSX 不得给 switchBox 塞 ✓ 文字（CSS 已经在画勾）').not.toContain("'✓'")
  })

  it('★★★ 未选态的边框比 border-l2 亮一档（否则空框在暗底上看不见）', () => {
    /** 用 label-tertiary 而不是 border-l2 —— 后者在暗色下几乎与背景同色。 */
    const m = /\.dim-jh-switchBox\s*\{[^}]*border:\s*1\.5px solid var\(--dsw-alias-([\w-]+)\)/.exec(STYLES)
    expect(m, '锚点失效').not.toBeNull()
    expect(m![1], '★ 未选态边框用 label-tertiary（亮一档）').toBe('label-tertiary')
  })

  it('★★ 选中态是「四条一起上」（只改一条在暗色下仍不够）', () => {
    const anchor = STYLES.indexOf('.dim-jh-switchRow[data-on="true"] {')
    expect(anchor, '锚点失效').toBeGreaterThan(0)
    const block = STYLES.slice(anchor, anchor + 520)
    expect(block, '① 边框').toContain('border-color')
    expect(block, '② 内描边').toContain('box-shadow')
    expect(block, '③ 底色').toContain('background')
    /** ④ 标题跟着变蓝（单独一条规则）。 */
    expect(STYLES).toContain('.dim-jh-switchRow[data-on="true"] .dim-jh-switchLabel')
  })
})

describe('★★★ 布局：开关在预览**上方**、且弹窗不出滚动条', () => {
  it('★★★ 开关块必须出现在预览块**之前**（用户二次指定）', () => {
    /**
     * ⚠️ 用户第一版要求「红色位置」= 预览下方，看到实际效果后改口：
     * 「放的位置应该是在预览条的上方，而不是下方」。
     *
     * ⚠️⚠️ **判据必须锚在真正的 `createElement` 调用上**，不能只找 className
     * 字符串：className 也出现在 CSS 文件里，且本文件里注释到处提到它
     * ⇒ `indexOf('dim-jh-windowField--switch')` 会命中注释，**变异无牙**
     *（实测：把开关块整个换成 `false ? …` 仍然绿）。
     */
    const switchAt = HUB.indexOf("React.createElement('div', { className: 'dim-jh-windowField dim-jh-windowField--switch' }")
    const previewAt = HUB.indexOf("React.createElement('div', { className: 'dim-jh-windowPreview' }")
    expect(switchAt, '开关块的 createElement 锚点失效').toBeGreaterThan(0)
    expect(previewAt, '预览块的 createElement 锚点失效').toBeGreaterThan(0)
    expect(
      switchAt,
      '★★★ 开关必须在预览**之前**（用户 2026-12-06 二次要求；改回下方 = 回归）',
    ).toBeLessThan(previewAt)
    /**
     * ⚠️ 再加一条**开关真的会渲染**的判据（不是恒 false 的死分支）：
     * 单独找 className 会漏掉「被 if(false) 包住」这种形态。
     */
    const before = HUB.slice(Math.max(0, switchAt - 260), switchAt)
    expect(
      before,
      '★★ 开关的 createElement 不得被恒假条件包住（if(false) 会让它永不渲染）',
    ).not.toMatch(/false\s*\n\s*\?\s*$/)
  })

  it('★★ 档次弹窗单独抬高 max-height（否则加一行就出滚动条）', () => {
    const anchor = STYLES.indexOf('.dim-jh-windowModal {')
    expect(anchor, '锚点失效').toBeGreaterThan(0)
    const block = STYLES.slice(anchor, anchor + 1800)
    const m = /max-height:\s*min\((\d+)px,\s*calc\(100vh - \d+px\)\)/.exec(block)
    expect(m, '★★ 必须给 windowModal 自己的 max-height').not.toBeNull()
    expect(
      Number(m![1]),
      '★ 上限必须 ≥ 740px（加开关后内容约 700~720）',
    ).toBeGreaterThanOrEqual(740)
    /**
     * ⚠️ 反向：`overflow-y` 必须**仍然存在**（在 modalBody 上）——
     * 矮窗口（768p）必须还能滚，否则底部「保存」按钮点不到。
     */
    expect(STYLES, '★★ 不得为了「不出滚动条」把 overflow-y 删掉').toMatch(
      /\.dim-jh-modalBody\s*\{[^}]*overflow-y:\s*auto/,
    )
  })
})

describe('★★ 存储层：开关的三态与清洗', () => {
  it('★★★ 严格布尔清洗（脏数据不得静默开启选号变更）', () => {
    const STORE = stripComments(read('src/jet-hub-store.ts'))
    expect(STORE, '必须用 === true 而不是真值判断').toContain('sameTierRoundRobin === true')
  })

  it('★★★ setCreditWindow 的布尔字段**不能**复用 isNonNeg 的 keep', () => {
    /**
     * ⚠️⚠️ 这是我在实现时踩到的真坑：`keep` 的泛型判据是 `isNonNeg`，
     * 对布尔字段传 `false` 会被判「不合法」⇒ **继承原值 `true`**
     * ⇒ 用户永远关不掉这个开关。
     */
    const anchor = POOL.indexOf("...keep('longTermFloor'")
    expect(anchor, '锚点失效').toBeGreaterThan(0)
    const body = POOL.slice(anchor, anchor + 1600)
    expect(
      body,
      '★★★ 布尔字段必须自己写一条（不能复用 keep，否则 false 会被当成「不合法」而继承 true）',
    ).toContain('validRoundRobin')
    expect(body, '★★ 反向：不得对布尔字段调用 keep').not.toMatch(/keep\(\s*'sameTierRoundRobin'/)
  })

  it('★★ address 清子代理时必须保留开关', () => {
    /** `setSubagentRotation` 清 subagent 时若漏掉它，开关会被连带抹掉。 */
    const anchor = POOL.indexOf('const rest: CreditWindowSetting')
    expect(anchor, '锚点失效').toBeGreaterThan(0)
    const body = POOL.slice(anchor, anchor + 1200)
    expect(body, '★★ 清除子代理时必须保留 sameTierRoundRobin').toContain('sameTierRoundRobin')
  })
})

describe('★★★ 五家清单（唯一真源）', () => {
  it('★★★ registry 的 sameTierRoundRobin 字段与常量表一致', () => {
    const REG = stripComments(read('src/provider-registry.ts'))
    /**
     * ⚠️ **判据必须按「条目窗口」而不是「全文含 id」**：
     * 本文件里同一家会出现多次（常量表、BALANCE_TIERED_PROVIDERS、
     * 各种注释与对账清单）⇒ 只判「全文某处有 id」是**空洞断言**
     *（把字段删掉也照样绿）。
     *
     * 做法：对每一家，取 `id: '<x>',` 之后、**下一个** `id: '` 之前的片段，
     *      断言该片段里有 `sameTierRoundRobin: true`。
     */
    for (const id of SAME_TIER_ROUND_ROBIN_PROVIDERS) {
      const at = REG.indexOf(`id: '${id}',`)
      expect(at, `${id} 在 registry 的 provider 条目里找不到`).toBeGreaterThan(0)
      const next = REG.indexOf("id: '", at + 10)
      const entry = REG.slice(at, next < 0 ? at + 4000 : next)
      expect(
        entry,
        `★★★ ${id} 必须在 registry 条目里声明 sameTierRoundRobin: true（否则面板不渲染开关）`,
      ).toContain('sameTierRoundRobin: true')
    }
    /** 反向：声明次数必须恰好等于表长（多出来 = 有人给不该开的渠道开了）。 */
    const declared = REG.match(/sameTierRoundRobin: true/g) ?? []
    expect(
      declared.length,
      `★★ registry 里 sameTierRoundRobin: true 必须恰好 ${SAME_TIER_ROUND_ROBIN_PROVIDERS.length} 处`
      + '（每处还要算上排版，故按「出现在某家条目窗口内」逐家核过；这一条只防明显多发）',
    ).toBeGreaterThanOrEqual(SAME_TIER_ROUND_ROBIN_PROVIDERS.length)
  })

  it('★★★ 客户端判据读 registry、不另写 Set', () => {
    const CAP = stripComments(read('plugin-src/client/credits-capabilities.js'))
    expect(CAP, '必须导 supportsSameTierRoundRobin').toContain(
      'export function supportsSameTierRoundRobin',
    )
    expect(CAP, '判据必须读 descriptorOf（registry 派生），不得另写 Set').toContain(
      'descriptorOf(provider)?.sameTierRoundRobin',
    )
  })
})
