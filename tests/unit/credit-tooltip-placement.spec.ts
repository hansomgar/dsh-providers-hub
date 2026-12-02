import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * ★★★ **浮层必须贴在积分文字的右侧展开**（2026-12-02 用户报障）。
 *
 * ## 用户原话
 *
 * > 「浮层显示的位置挡了原来下层的内容，你把浮层的出现窗口位置改成
 * >   在下方文字的右边」
 *
 * 用户给的取舍（明确回答，别再猜）：
 *
 * > 「硬放右侧，右边放不下，就右对齐」
 *
 * ## 缺陷（改之前）
 *
 * 原实现在**正下方**展开（`top = r.bottom + gap`、`left = r.left`）⇒
 * 浮层有 32 个资源包时高达一屏 ⇒ **把下面第 2~6 个账号卡片整片盖住**。
 *
 * ## 新规则
 *
 * | 轴 | 规则 |
 * |---|---|
 * | 横向 | `left = r.right + gap`；超出视口右边界 ⇒ **右对齐**（`vw - margin - w`）|
 * | 纵向 | `top = r.top`（与文字顶边对齐）；再夹进视口 |
 *
 * ⚠️ **不得回落到下方、不得翻到左侧** —— 用户明确要「硬放右侧」。
 */

const STYLES = readFileSync(resolve(process.cwd(), 'plugin-src/client/jet-hub-styles.js'), 'utf8')

/**
 * 取出 `place` 函数的实现体。
 *
 * ⚠️ 用索引切片而不是正则：函数体含注释与嵌套括号，正则匹配不稳
 *（本项目已多次踩过）。
 */
function placeBody(): string {
  const start = STYLES.indexOf('const place = (el) =>')
  if (start < 0) return ''
  const end = STYLES.indexOf('const parseRows =', start)
  return end < 0 ? '' : STYLES.slice(start, end)
}

/** 去掉注释，避免注释里的示例代码造成假红/假绿。 */
function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
}

describe('★★★ 浮层贴在积分文字右侧展开', () => {
  it('★★★ 横向必须从文字右边缘起算', () => {
    const body = stripComments(placeBody())
    expect(body, 'place 函数没找到').not.toBe('')
    expect(
      body,
      '★★★ left 必须用 r.right + gap（贴在文字右侧）—— '
        + '用 r.left 会让浮层从文字左边缘起算、盖住下方卡片',
    ).toMatch(/let left = r\.right \+ gap/)
  })

  it('★★★ 不得再按「下方」定位', () => {
    const body = stripComments(placeBody())
    expect(
      body,
      '★★★ 不得出现 r.bottom + gap —— 那是「正下方展开」的旧实现（用户报障的根因）',
    ).not.toMatch(/r\.bottom \+ gap/)
  })

  it('★★★ 右侧放不下时必须右对齐（不是翻到左侧）', () => {
    const body = stripComments(placeBody())
    expect(
      body,
      '★★ 右侧溢出时用 vw - margin - w（右对齐）',
    ).toMatch(/left = vw - margin - w/)
    /**
     * ⚠️ **不得出现「翻到左侧」的实现**：用户明确要「硬放右侧」。
     * 翻左侧的典型写法是 `r.left - gap - w`。
     */
    expect(
      body,
      '★★★ 不得翻到左侧（用户明确要「硬放右侧」）',
    ).not.toMatch(/r\.left - gap - w/)
  })

  it('★★ 纵向必须与文字顶边对齐', () => {
    const body = stripComments(placeBody())
    expect(
      body,
      '★★ top 必须用 r.top（与文字顶边对齐）',
    ).toMatch(/let top = r\.top/)
  })

  it('★★ 纵向必须夹进视口（浮层可能比视口还高）', () => {
    const body = stripComments(placeBody())
    expect(
      body,
      '★★ 必须夹下溢出：top + h > vh - margin ⇒ top = vh - margin - h',
    ).toMatch(/top \+ h > vh - margin/)
    expect(body, '★★ 必须夹上溢出').toMatch(/if \(top < margin\) top = margin/)
  })

  it('★★ 横向必须有 margin 兜底（浮层比视口还宽时不能算出负数）', () => {
    const body = stripComments(placeBody())
    expect(body, '★★ 必须有 if (left < margin) left = margin').toMatch(/if \(left < margin\) left = margin/)
  })
})
