import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * ★★★ **浮层必须「停留一会儿」才出现**（2026-12-02 用户要求）。
 *
 * ## 用户原话
 *
 * > 「浮层现在出现得太快了，把它改成跟原生的tooltip一样停留多少毫秒才出现」
 *
 * > 「改成停留300ms出现就行」（2026-12-02 晚定稿）
 *
 * ## 缺陷（改之前）
 *
 * `onOver` 命中触发元素就**立即** `show(el)` —— 鼠标扫过面板时一路弹出浮层。
 *
 * ## 原生 `title` 的行为
 *
 * Chromium 的 `title` tooltip 默认 **约 500ms** 后出现；
 * 用户 2026-12-02 定为 **300ms**（觉得 500 仍偏慢）。
 *
 * ## 新契约
 *
 * | 事件 | 结果 |
 * |---|---|
 * | 悬停进入 tip | 启动 300ms 计时，**到点才 show** |
 * | 计时期间移到**别的** tip | 取消旧的、为新元素重新计时 |
 * | 计时期间离开（无 tip） | 取消 —— **什么都不弹**（快速扫过不弹）|
 * | 计时期间移进已显示的浮层 | 取消 |
 *
 * ⚠️ 显示延时与隐藏延时是**两个独立常量**，当前数值恰好都是 300ms。
 *   语义仍不同（一个管「多久后出现」、一个管「多久后消失」），
 *   别为了「去重」合并成一个。
 */

const STYLES = readFileSync(resolve(process.cwd(), 'plugin-src/client/jet-hub-styles.js'), 'utf8')

/** 去掉注释，避免注释里的示例代码造成假红/假绿。 */
function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
}

/** 取 `scheduleShow` 函数体。 */
function scheduleShowBody(): string {
  const code = stripComments(STYLES)
  const start = code.indexOf('function scheduleShow')
  if (start < 0) return ''
  const end = code.indexOf('const place =', start)
  return end < 0 ? code.slice(start) : code.slice(start, end)
}

/** 取 `onOver` 函数体。 */
function onOverBody(): string {
  const code = stripComments(STYLES)
  const start = code.indexOf('const onOver = (event) =>')
  if (start < 0) return ''
  const end = code.indexOf('const onScroll =', start)
  return end < 0 ? code.slice(start) : code.slice(start, end)
}

describe('★★★ 浮层延时显示（对齐原生 title）', () => {
  it('★★★ 必须有 SHOW_DELAY_MS 且为 300ms', () => {
    expect(STYLES, '★★★ 缺少 SHOW_DELAY_MS 常量').toMatch(/SHOW_DELAY_MS\s*=\s*300/)
  })

  it('★★★ 显示延时与隐藏延时必须是两个独立常量', () => {
    expect(STYLES, '★ 隐藏延时仍为 300').toMatch(/HIDE_DELAY_MS\s*=\s*300/)
    /**
     * ⚠️⚠️ **必须验证「各自用在哪」**（变异 M3 第一版无牙）。
     *
     * 上一版只断言「两个常量都存在」⇒ 把 `scheduleHide` 改成用
     * `SHOW_DELAY_MS` **照样全绿**。
 *
 * ⚠️ **当前两值都是 300ms ⇒ 这不是行为变异，是「语义挪用」**：
 *   换用另一个常量后数值不变、行为完全一样，只有将来把两者调成
 *   不同值时才暴露。所以本用例守的是**语义归属**，不是可观测时序。
     *
     * ⇒ 用函数体限定作用域：`scheduleShow` 只能用 `SHOW_DELAY_MS`、
     *   `scheduleHide` 只能用 `HIDE_DELAY_MS`。
     */
    const showBody = scheduleShowBody()
    expect(showBody, '★★ scheduleShow 必须用 SHOW_DELAY_MS').toContain('SHOW_DELAY_MS')
    expect(
      showBody,
      '★★★ scheduleShow 不得用 HIDE_DELAY_MS（那会让显示变成 300ms）',
    ).not.toContain('HIDE_DELAY_MS')

    const code = stripComments(STYLES)
    const hideStart = code.indexOf('function scheduleHide')
    expect(hideStart, 'scheduleHide 没找到').toBeGreaterThan(0)
    const hideBody = code.slice(hideStart, code.indexOf('function scheduleShow', hideStart))
    expect(hideBody, '★★ scheduleHide 必须用 HIDE_DELAY_MS').toContain('HIDE_DELAY_MS')
    expect(
      hideBody,
      '★★★ scheduleHide 必须用自己的 HIDE_DELAY_MS（语义归属；两值当前同为 300ms，换用不会立刻改变行为，但将来调值就会串味）',
    ).not.toContain('SHOW_DELAY_MS')
  })

  it('★★★ onOver 不得再直接 show(el)，必须走 scheduleShow', () => {
    const body = onOverBody()
    expect(body, 'onOver 没找到').not.toBe('')
    expect(
      body,
      '★★★ 直接 show(el) 就是「立即弹出」—— 用户报障的根因',
    ).not.toMatch(/^\s*show\(el\);\s*$/m)
    expect(body, '★★★ 必须改为 scheduleShow(el)').toContain('scheduleShow(el)')
  })

  it('★★★ scheduleShow 必须用 setTimeout 且用 SHOW_DELAY_MS', () => {
    const body = scheduleShowBody()
    expect(body, 'scheduleShow 没找到').not.toBe('')
    expect(body, '★★ 必须是延时而非同步调用').toContain('setTimeout')
    expect(body, '★★ 必须用 SHOW_DELAY_MS（不是硬编码数字）').toContain('SHOW_DELAY_MS')
  })

  /**
   * ★★★ **快速扫过不得弹任何东西**。
   *
   * 判据：`onOver` 在「移到没有 tip 的地方」时**必须** `cancelShow()`。
   * 少了它，悬停 200ms 就移走 ⇒ 300ms 到点仍会弹出。
   */
  it('★★★ 移到无 tip 处必须 cancelShow（快速扫过不弹）', () => {
    const body = onOverBody()
    expect(body, 'onOver 没找到').not.toBe('')
    expect(
      body,
      '★★★ 移出时必须 cancelShow，否则计时到点仍会弹出',
    ).toContain('cancelShow()')
    /**
     * ⚠️ `cancelShow()` 必须出现在 `scheduleHide()` **之前**或同一分支里
     *   —— 那个分支正是「el === null」。
     */
    const elNullBranch = body.slice(body.indexOf('if (el === null)'),
      body.indexOf('if (el === currentEl)'))
    expect(elNullBranch, '★★ el === null 分支里必须有 cancelShow').toContain('cancelShow()')
  })

  /**
   * ★★★ **`hide()` 必须也取消待显示计时**。
   *
   * 否则：悬停 → 计时启动 → 滚页面（`onScroll` 调 `hide()`）→ 300ms 到点
   * ⇒ 浮层在已隐藏的状态下又被弹出来。
   */
  it('★★★ hide() 必须调 cancelShow（否则滚页面后会诡异地弹出）', () => {
    const code = stripComments(STYLES)
    const start = code.indexOf('const hide = () =>')
    expect(start, 'hide 没找到').toBeGreaterThan(0)
    const body = code.slice(start, code.indexOf('function scheduleHide', start))
    expect(
      body,
      '★★★ hide 里必须有 cancelShow() —— 否则「现在和将来都不显示」不成立',
    ).toContain('cancelShow()')
  })

  /**
   * ★★ **计时器回调里必须再确认一次 `pendingEl`**。
   *
   * 300ms 内鼠标可能已经移到别处，靠 `pendingEl` 被清空兜住。
   */
  it('★★ scheduleShow 的回调必须再确认 pendingEl（防误弹）', () => {
    const body = scheduleShowBody()
    expect(body, '★★ 必须有 pendingEl 记录待显示元素').toContain('pendingEl')
    expect(
      body,
      '★★ 回调里必须检查 target/target !== el 才 show',
    ).toMatch(/target\s*===\s*null|target\s*!==\s*el/)
  })

  /**
   * ⚠️⚠️ **TDZ 守卫**（本仓 2026-12-02 刚出过 `floorSuffix` 白屏）。
   *
   * `scheduleShow` 是**函数声明**（会提升），它内部引用 `show`（`const`）。
   * 只要 `show(...)` 调用发生在 `setTimeout` **回调内部**（异步），
   * 求值时机就晚于模块初始化 ⇒ 安全。
   *
   * 若有人把它改成同步调用（`show(el)` 移到 `setTimeout` 之外），
   * 而 `show` 的 `const` 声明又在 `scheduleShow` 之后 ⇒ **TDZ 白屏**。
   */
  it('★★★ scheduleShow 里的 show() 必须在 setTimeout 回调内（TDZ 安全）', () => {
    const body = scheduleShowBody()
    const setTimeoutAt = body.indexOf('setTimeout')
    const showCallAt = body.indexOf('show(el)')
    expect(setTimeoutAt, '★★ 必须用 setTimeout').toBeGreaterThan(0)
    expect(showCallAt, '★★ 必须有 show(el) 调用').toBeGreaterThan(0)
    expect(
      showCallAt,
      '★★★ show(el) 必须在 setTimeout 之后（回调内），否则可能与 const show 的 TDZ 冲突',
    ).toBeGreaterThan(setTimeoutAt)
  })

  /**
   * ★★★★ **`scheduleShow` 主路径必须先 `cancelHide()`**（2026-12-02 用户报障）。
   *
   * ## 用户原话
   *
   * > 「当鼠标在帐号1停留出现浮层后，然后鼠标移动到帐号2，如果这期间
   * >   帐号1的浮层还未消失（也就是鼠标移动在300ms内完成），
   * >   帐号2的浮层不会出现」
   *
   * ## 根因：两个 300ms 计时器互相踩
   *
   * 从账号1 移到账号2 途中经过**无 tip 的间隙** ⇒ `scheduleHide()`（隐藏计时器），
   * 随后进入账号2 ⇒ `scheduleShow()`（显示计时器）。两个都是 300ms，
   * **隐藏先到点**，而 `hide()` 里也调 `cancelShow()` ⇒ 把刚启动的显示计时器取消：
   *
   * ```
   * t=100  经过间隙 → cancelShow() + scheduleHide()  ← 隐藏计时器 t=400
   * t=150  进入账号2 → scheduleShow(账号2)           ← 显示计时器 t=450
   * t=400  hide() → 里面 cancelShow()                ← 把 t=450 取消了！
   * t=450  ❌ 账号2 永远不出现
   * ```
   *
   * ⚠️ 原实现只在 `el === currentEl` 分支调 `cancelHide()`，**主路径漏了**。
   */
  it('★★★ scheduleShow 主路径必须先 cancelHide（防隐藏计时器取消显示）', () => {
    const body = scheduleShowBody()
    expect(body, 'scheduleShow 没找到').not.toBe('')
    /**
     * ⚠️⚠️ **不能用 `lastIndexOf` 切主路径**（第一版就这么写错了）。
     *
     * 早退分支是 `cancelShow()` → `cancelHide()`，主路径是
     * `cancelHide()` → `cancelShow()` —— 两者**顺序相反**。
     * `lastIndexOf('cancelShow()')` 命中的正是主路径里那个，
     * 从它往后切自然看不到前面的 `cancelHide()` ⇒ 假红。
     *
     * ⇒ 直接用「相邻序列」正则精确匹配主路径的这**一对**调用：
     *   早退分支是反序的，不会误命中。
     */
    expect(
      body,
      '★★★ 主路径必须是 `cancelHide()` 紧跟 `cancelShow()`：'
        + '否则途经间隙的隐藏计时器会把新目标的显示计时器取消掉'
        + '（用户实测「账号2 浮层不出现」）',
    ).toMatch(/cancelHide\(\)\s*\n\s*cancelShow\(\)/)
  })

  it('★★ 早退分支（el === currentEl）保持 original 顺序', () => {
    const body = scheduleShowBody()
    /**
     * 早退分支的语义是「已经显示着它了 ⇒ 保持显示」，
     * 所以先 `cancelShow()`（不该再弹）再 `cancelHide()`（别消失）。
     * 顺序与主路径相反是**刻意的**，这里钉住它免得被「统一」掉。
     */
    expect(
      body,
      '★ 早退分支应是 cancelShow() 后跟 cancelHide()',
    ).toMatch(/cancelShow\(\)\s*\n\s*cancelHide\(\)\s*\n\s*return/)
  })
})
