import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * ★★★ **浮层触发区只覆盖文字本身**（2026-12-02 用户报障）。
 *
 * ## 用户原话
 *
 * > 「供应商积分浮层的触发区域太大了，太容易触发了，改成只有当鼠标浮在
 * >   积分那一行文字上时才触发就行」
 *
 * ## 缺陷
 *
 * `data-jet-hub-tip` 挂在 `dd.dim-jh-creditValue` 上，而它是 `display: block`
 * ⇒ 撑满整个网格列宽 ⇒ 鼠标落在**文字右侧那大片空白**也会触发浮层。
 *
 * 实测：`dd` 宽度 = 面板内容宽 − 52px 标签列，而文字常常只占三分之一
 * ⇒ **三分之二的空白都是热区**。
 *
 * ## 修法
 *
 * 把 `dd` 收缩到内容宽度：`width: fit-content` + `max-width: 100%`。
 *
 * ⚠️ **不能改成 `display: inline-block`**：`dd` 是 CSS Grid 的 grid item，
 *   规范要求 grid item 被 blockify ⇒ 写 `inline-block` 会被强制变回 `block`
 *   ⇒ **等于没写**。这是本用例要钉住的第一条。
 */

const STYLES = readFileSync(resolve(process.cwd(), 'plugin-src/client/jet-hub-styles.js'), 'utf8')

/** 取出 `dd.dim-jh-creditValue` 那条「触发区收缩」规则的声明体。 */
function shrinkRule(): string {
  /**
   * ⚠️ 用「width: fit-content」定位那一条（文件里有多条
   * `dd.dim-jh-creditValue` 规则，直接按选择器找会命中第一条 display 规则）。
   *
   * ⚠️⚠️ 这条规则**跨两行**（`... creditValue { width: fit-content;` 换行
   * `max-width: 100%; }`）⇒ 按「同一行」取会得到空串（第一版就踩了）。
   * ⇒ 取 `{` 到其后第一个 `}` 之间，再剥掉其中的注释。
   */
  const at = STYLES.indexOf('width: fit-content')
  if (at < 0) return ''
  const open = STYLES.lastIndexOf('{', at)
  const close = STYLES.indexOf('}', at)
  if (open < 0 || close < 0) return ''
  return STYLES.slice(open + 1, close).replace(/\/\*[\s\S]*?\*\//g, '')
}

describe('★★★ 浮层触发区只覆盖文字本身', () => {
  it('★★★ dd.dim-jh-creditValue 必须收缩到内容宽度', () => {
    const decl = shrinkRule()
    expect(decl, '找不到 `width: fit-content` 规则').not.toBe('')
    expect(decl, '★★★ 必须 fit-content 收缩').toContain('width: fit-content')
  })

  it('★★★ 必须有 max-width: 100% 兜住超长文字', () => {
    const decl = shrinkRule()
    expect(
      decl,
      '★★ 只写 fit-content 会让超长文字把列撑破；必须配 max-width: 100%',
    ).toContain('max-width: 100%')
  })

  /**
   * ⚠️⚠️ **不得改用 display: inline-block**。
   *
   * `dd` 的父级 `.dim-jh-metaRow` 是 `display: grid` ⇒ `dd` 是 grid item
   * ⇒ CSS Grid 规范 §6.1 要求 grid item 被 **blockify**（inline-block → block）
   * ⇒ 写了 `inline-block` 会被浏览器强制变回 `block`，**等于没写**。
   *
   * ⇒ 收缩只能靠 `width: fit-content`，不能靠改 display。
   */
  it('★★★ 不得靠 display: inline-block 收缩（grid item 会被 blockify）', () => {
    const decl = shrinkRule()
    expect(decl, '找不到收缩规则').not.toBe('')
    expect(
      decl,
      '★★★ grid item 上的 inline-block 会被强制 blockify ⇒ 等于没写',
    ).not.toContain('inline-block')
  })

  it('★★ 省略号三件套不得被收缩规则破坏', () => {
    /**
     * `dd` 的**第一条**规则（display: block）承载省略号。收缩规则只改宽度，
     * 不得把 `overflow` / `text-overflow` / `white-space` 改成别的值。
     */
    const decl = shrinkRule()
    expect(decl, '★ 不得在收缩规则里写 overflow: visible').not.toContain('overflow: visible')
    expect(decl, '★ 不得在收缩规则里写 white-space: normal').not.toContain('white-space: normal')
    /** 原规则必须仍然存在。 */
    expect(
      STYLES,
      '★ 省略号三件套的原规则不得被删',
    ).toMatch(/dd\.dim-jh-creditValue \{ display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; \}/)
  })

  it('★ 触发属性仍只挂在积分 dd 上（不得挪到整行容器）', () => {
    const HUB = readFileSync(resolve(process.cwd(), 'plugin-src/client/jet-hub.js'), 'utf8')
    const hits = HUB.match(/'data-jet-hub-tip':/g) ?? []
    expect(hits.length, '★ 只能有一处挂 data-jet-hub-tip').toBe(1)
    /** 它必须出现在 `createElement('dd'` 之后不远处（即 dd 的属性对象里）。 */
    const at = HUB.indexOf("'data-jet-hub-tip':")
    const ddAt = HUB.lastIndexOf("createElement('dd'", at)
    expect(ddAt, '★ data-jet-hub-tip 必须挂在 dd 的属性里').toBeGreaterThan(0)
    expect(at - ddAt, '★ 距离 dd 起点过远，可能挂到了别的元素').toBeLessThan(400)
  })
})
