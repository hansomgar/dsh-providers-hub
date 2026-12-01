/**
 * 守卫：**弹窗不整体滚，只让账号列表滚**（2026-12-01 用户要求）。
 *
 * ## 用户原话
 *
 * > 「帐号很多时，出现了下拉条，但是下拉到底部后，弹窗顶部的信息看不到，
 * >   所以我要你把弹窗改成当帐号多需要下拉条时，只在帐号列表出现下拉条即可，
 * >   不用整个弹窗都滚动」
 *
 * 并确认：
 * 1. 「订阅套餐」与「帐号总数/合计」算**固定区**；
 * 2. 签到页内容过多时**也做成滚动**。
 *
 * ## 结构
 *
 * ```
 * .dim-jh-badgePop              overflow: hidden（不整体滚）
 *   ├─ .dim-jh-badgeHead        固定
 *   ├─ .dim-jh-badgeTabPanel    固定（flex column）
 *   │   ├─ 工具行（轮换起点）     固定
 *   │   ├─ .dim-jh-badgeFixed    固定（订阅套餐）
 *   │   ├─ 积分节标题（合计行）   固定
 *   │   └─ .dim-jh-badgeScroll   ★ 唯一可滚区（账号行 + 展开按钮）
 *   └─ ...
 * ```
 *
 * ⚠️ 这条**必须**是源码级 + 结构级双重守卫：
 * - 源码级挡「把 overflow 改回 auto」；
 * - 结构级挡「把账号行挪到滚动区外」。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const CLIENT = join(process.cwd(), 'plugin-src', 'client')
const read = (f: string) => readFileSync(join(CLIENT, f), 'utf8')

describe('★ 弹窗只在账号列表滚动（2026-12-01 用户要求）', () => {
  it('★★★ 弹窗本体必须 overflow: hidden（不得整体滚）', () => {
    const styles = read('jet-hub-styles.js')
    /** 取 `.dim-jh-badgePop { ... }` 规则体。 */
    const m = /\.dim-jh-badgePop \{([^}]*)\}/.exec(styles)
    expect(m, '必须存在 .dim-jh-badgePop 规则').not.toBeNull()
    const body = m![1]!

    expect(body, '★★★ 弹窗本体必须 overflow: hidden').toContain('overflow: hidden')
    expect(
      body,
      '★★★ 弹窗本体不得有 overflow-y: auto —— 那正是「整个弹窗滚」的根因',
    ).not.toMatch(/overflow-y:\s*auto/)
  })

  it('★★★ 两个内联样式（宽屏锚定 / 窄屏 portal）同样不得整体滚', () => {
    const src = read('usage-badge.js')

    /** ① POPOVER_ANCHOR_STYLE */
    const anchorAt = src.indexOf('const POPOVER_ANCHOR_STYLE')
    expect(anchorAt, '必须存在 POPOVER_ANCHOR_STYLE').toBeGreaterThan(0)
    const anchorBody = src.slice(anchorAt, anchorAt + 1400)
    expect(anchorBody, '★★ 宽屏内联样式必须 overflow: hidden').toContain("overflow: 'hidden'")
    expect(
      anchorBody.slice(0, anchorBody.indexOf('});')),
      '★★ 宽屏内联样式不得有 overflowY auto',
    ).not.toContain("overflowY: 'auto'")

    /** ② NARROW_POPOVER_STYLE */
    const narrowAt = src.indexOf('const NARROW_POPOVER_STYLE')
    expect(narrowAt, '必须存在 NARROW_POPOVER_STYLE').toBeGreaterThan(0)
    const narrowBody = src.slice(narrowAt, narrowAt + 1400)
    expect(narrowBody, '★★ 窄屏内联样式必须 overflow: hidden').toContain("overflow: 'hidden'")
    expect(
      narrowBody.slice(0, narrowBody.indexOf('});')),
      '★★ 窄屏内联样式不得有 overflowY auto',
    ).not.toContain("overflowY: 'auto'")
  })

  it('★★★ 滚动区必须用 flex 吸收剩余空间（min-height:0 不可省）', () => {
    const styles = read('jet-hub-styles.js')
    const m = /\.dim-jh-badgeScroll \{([^}]*)\}/.exec(styles)
    expect(m, '必须存在 .dim-jh-badgeScroll 规则').not.toBeNull()
    const body = m![1]!

    expect(body, '★★ 必须可滚').toMatch(/overflow-y:\s*auto/)
    /**
     * ⚠️ `min-height: 0` 是 flex 子项能真正收缩的前提。
     *   默认 `min-height: auto` 会让内容撑破父容器 ⇒ 滚动条失效。
     */
    expect(body, '★★★ min-height: 0 是 flex 滚动的前提，不可省').toMatch(/min-height:\s*0/)
    expect(body, '★★ 必须能吸收剩余空间').toMatch(/flex:\s*1/)
  })

  it('★★★ 账号行必须在滚动容器内，不得散在弹窗直系', () => {
    const src = read('usage-badge.js')

    /** 找到积分节的滚动容器。 */
    const at = src.indexOf("className: 'dim-jh-badgeScroll',")
    expect(at, '必须存在积分节滚动容器').toBeGreaterThan(0)

    /**
     * 从滚动容器起，`shown.map` 必须在它**之后**（即被包进去）。
     * ⚠️ 用位置比较而不是正则嵌套匹配：JSX 嵌套用正则不可靠。
     */
    const mapAt = src.indexOf('shown.map((row)', at)
    expect(mapAt, '★★★ 账号行（shown.map）必须在滚动容器之后 = 被包在里面').toBeGreaterThan(at)

    /** 展开按钮同样在滚动区内。 */
    const moreAt = src.indexOf("key: 'more'", at)
    expect(moreAt, '★★ 展开按钮也应在滚动区内').toBeGreaterThan(at)

    /**
     * ⚠️ 反向断言：滚动容器闭合之后不应再有账号行。
     *
     * ⚠️⚠️ 第一版这里直接数 `shown.map(` 出现次数 ⇒ 得到 2 而**假红**：
     *   第二处是**注释**里的反例说明（`不能用 shown.map((row, i) => i + 1)`）。
     *   ⇒ 必须先剥注释再数。
     */
    const renderCreditsEnd = src.indexOf('function renderNote', at)
    expect(renderCreditsEnd, '必须能找到 renderCredits 的结束边界').toBeGreaterThan(at)
    const seg = src
      .slice(at, renderCreditsEnd)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('\n')
      .filter((l) => !/^\s*(\/\/|\*)/.test(l))
      .join('\n')
    expect(
      (seg.match(/shown\.map\(/g) ?? []).length,
      '★★ 滚动区内只应有一处账号行渲染（已剥注释）',
    ).toBe(1)
  })

  it('★★ 签到页内容过多时也滚动', () => {
    const src = read('usage-badge.js')
    /** claim 分支必须包一层滚动容器。 */
    const claimAt = src.indexOf("if (activeTab === 'claim')")
    expect(claimAt, '必须存在 claim 分支').toBeGreaterThan(0)
    const claimSeg = src.slice(claimAt, claimAt + 1200)

    expect(
      claimSeg,
      '★★ 签到页内容必须包进 .dim-jh-badgeScroll（用户要求「签到文本做成滚动」）',
    ).toContain("className: 'dim-jh-badgeScroll'")
  })

  it('★★ 固定区容器存在且不含账号行', () => {
    const src = read('usage-badge.js')
    const at = src.indexOf("className: 'dim-jh-badgeFixed'")
    expect(at, '必须存在固定区容器').toBeGreaterThan(0)

    /** 固定区内应有订阅套餐。 */
    const seg = src.slice(at, at + 600)
    expect(seg, '★ 订阅套餐属于固定区（用户确认）').toContain('renderSubscription()')
    expect(seg, '★★ 固定区不得含账号行').not.toContain('shown.map(')
  })
})

  it('★★★ 高度测量必须用 scrollHeight（flex 布局下 rect.height 是被约束值）', () => {
    /**
     * ⚠️⚠️ 这是改成 flex 滚动布局时**连带发现的真缺陷**：
     *
     * - 改前：面板 `display:block` + 弹窗 `overflow-y:auto`
     *   ⇒ `getBoundingClientRect().height` = 内容自然高度；
     * - 改后：面板 `flex:1 1 auto; min-height:0` + 弹窗 `overflow:hidden`
     *   ⇒ rect.height 被弹窗高度**约束**（≈58vh），不再是内容高度。
     *
     * 后果：签到页那句「不矮于积分页」的 minHeight **静默失效**
     *（退化成「不矮于当前视口」）。
     *
     * ⇒ 必须用 `scrollHeight` 取内容总高。
     */
    const src = read('usage-badge.js')
    const at = src.indexOf('creditsPaneHeightRef.current = height')
    expect(at, '必须存在高度测量写入点').toBeGreaterThan(0)

    /** 往回取测量表达式。 */
    const seg = src.slice(Math.max(0, at - 400), at)
    expect(seg, '★★★ 必须用 scrollHeight 量内容自然高度').toContain('scrollHeight')
    expect(
      seg,
      '★★★ 不得用 getBoundingClientRect().height —— flex 布局下它是被约束值',
    ).not.toContain('getBoundingClientRect().height')
  })

  it('★★★ 不得写全局直系子项 flex 规则（会把内容裁掉而非滚动）', () => {
    /**
     * ⚠️⚠️ 2026-12-01 真实报障（用户）：
     *
     * > 「你是不是改了帐号间的间隔或者文字大小了，怎么不出现下拉条了？」
     *
     * 根因：我写了 `.dim-jh-badgePop > * { flex: none }` 这条**全局**规则
     * ⇒ 所有直系子项都不收缩 ⇒ 内容撑破 58vh 后被 overflow:hidden
     *   **直接裁掉**（看起来像行距变小 + 没有滚动条），而不是产生滚动。
     *
     * ⇒ 只给**真正需要**的元素定 flex：
     *   - `.dim-jh-badgeHead` → flex: none（保护标题行）
     *   - `.dim-jh-badgeScroll` → flex: 1（吸收剩余）
     *   - `.dim-jh-badgeFixed` → flex: none（固定区）
     * 绝不能写成 `.dim-jh-badgePop > *`。
     */
    const styles = read('jet-hub-styles.js')
    expect(
      styles,
      '★★★ 不得有 .dim-jh-badgePop > * 的全局 flex 规则（内容会被裁切而非滚动）',
    ).not.toMatch(/\.dim-jh-badgePop\s*>\s*\*\s*\{/)
  })

  it('★★★ 账号行样式不得被滚动改造波及（字号 / 行高）', () => {
    /**
     * 用户明确要求：「你不要改我帐号列表的间隔文字等样式呀」。
     *
     * 账号行的 `font-size: 12px` / `line-height: 20px` 是 2026-11-18
     * 用户亲自定的（「字号再大一号」），滚动改造**不得**动它。
     */
    const styles = read('jet-hub-styles.js')
    const m = /\.dim-jh-badgeRow\.dim-jh-badgeRowInline \{([^}]*)\}/.exec(styles)
    expect(m, '必须存在 RowInline 规则').not.toBeNull()
    const body = m![1]!.replace(/\/\*[\s\S]*?\*\//g, '')
    expect(body, '★★★ 字号必须是 12px（用户 2026-11-18 定的）').toMatch(/font-size:\s*12px/)
    expect(body, '★★★ 行高必须是 20px').toMatch(/line-height:\s*20px/)
    expect(body, '★★ 必须仍是 display:block（flex 会拆行）').toMatch(/display:\s*block/)
  })
