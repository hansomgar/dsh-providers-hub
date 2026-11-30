/**
 * 左侧 rail 的供应商拖拽排序（2026-11-30）。
 *
 * ## 用户需求
 *
 * > 「jet hub 的设置界面，providers 的列表，支持上下拖动排序，
 * >   然后模型列表就按照我拖动的顺序来展示」
 *
 * ## 本文件的被测对象
 *
 * `renderProviderRow` 在 `jet-hub.js` 的闭包里（不可 import），
 * 而它调用的**全部判据**都在 `provider-toggle.js`（可 import）。
 * ⇒ 这里对纯函数做行为级断言，同时用**源码锚点**确认 rail 真的挂上了拖拽属性。
 *
 * ⚠️ 源码断言只做「接线存在性」，语义正确性全部由行为级用例覆盖
 * （本仓红线：源码文本断言挡不住 `if (false)` 短路）。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  nextProviderOrderAfterGroupDrop,
  sortOpenProvidersByOrder,
} from '../../plugin-src/client/provider-toggle.js'

const ROOT = join(__dirname, '..', '..')
const read = (p) => readFileSync(join(ROOT, p), 'utf8')

describe('rail 拖拽：接线（源码锚点）', () => {
  it('★★ renderProviderRow 接受 dragCtx 并挂 draggable/onDrop', () => {
    const src = read('plugin-src/client/jet-hub.js')
    expect(src, 'renderProviderRow 必须接受第二参 dragCtx').toMatch(
      /const renderProviderRow = \(p, dragCtx\) =>/,
    )
    expect(src, '必须调 railDragPropsFor').toContain('railDragPropsFor(')
    expect(src, '必须挂 draggable').toContain("draggable: 'true'")
    expect(src, '必须挂 onDrop').toContain('onDrop: dragProps.onDrop')
  })

  it('★★ rail 的三个拖拽 state 必须存在', () => {
    const src = read('plugin-src/client/jet-hub.js')
    expect(src).toContain('const [railDraggingId, setRailDraggingId] = React.useState(null)')
    expect(src).toContain('const [railDropTargetId, setRailDropTargetId] = React.useState(null)')
    expect(src).toContain('const [railDropPosition, setRailDropPosition] = React.useState(')
  })

  it('★★ 提交必须走 commitProviderOrder（复用失败回滚 + 上锁）', () => {
    const src = read('plugin-src/client/jet-hub.js')
    // railDragPropsFor 的 onDrop 体里必须调 commitProviderOrder
    const at = src.indexOf('const railDragPropsFor =')
    expect(at).toBeGreaterThan(-1)
    const body = src.slice(at, at + 3200)
    expect(body, 'onDrop 必须调 commitProviderOrder').toContain('commitProviderOrder(next)')
    expect(body, '必须用共享纯函数算新顺序').toContain('nextProviderOrderAfterGroupDrop(')
  })

  it('★★ 「跨渠道」（pinned）块不可拖', () => {
    const src = read('plugin-src/client/jet-hub.js')
    // pinnedBlock 里的 renderProviderRow 只传一个实参 ⇒ dragCtx undefined ⇒ 不可拖
    const at = src.indexOf('dim-jh-railPinned')
    expect(at).toBeGreaterThan(-1)
    const seg = src.slice(at, at + 400)
    expect(seg, 'pinned 块必须不传 dragCtx').toContain('renderProviderRow(p))')
  })

  it('★★ 样式必须定义 data-dragging 与 data-drop-target', () => {
    const css = read('plugin-src/client/jet-hub-styles.js')
    expect(css).toContain('.dim-jh-providerRow[data-dragging="true"]')
    expect(css).toContain('.dim-jh-providerRow[data-drop-target="before"]')
    expect(css).toContain('.dim-jh-providerRow[data-drop-target="after"]')
  })
})

describe('rail 拖拽：排序语义（行为级）', () => {
  const OPEN = ['a', 'b', 'c']
  const CLOSED = ['x', 'y']

  it('★★ 已打开组内往下拖 ⇒ 插到目标之后', () => {
    const next = nextProviderOrderAfterGroupDrop(OPEN, CLOSED, 'a', 'b', 'after', OPEN)
    expect(next, 'a 拖到 b 后面').toEqual(['b', 'a', 'c', 'x', 'y'])
  })

  it('★★ 已打开组内往上拖 ⇒ 插到目标之前', () => {
    const next = nextProviderOrderAfterGroupDrop(OPEN, CLOSED, 'c', 'a', 'before', OPEN)
    expect(next, 'c 拖到 a 前面').toEqual(['c', 'a', 'b', 'x', 'y'])
  })

  it('★★ 已关闭组内也能拖（与弹窗口径一致）', () => {
    const next = nextProviderOrderAfterGroupDrop(OPEN, CLOSED, 'x', 'y', 'after', OPEN)
    expect(next, '已关闭组内重排，open 段不动').toEqual(['a', 'b', 'c', 'y', 'x'])
  })

  it('★★ 跨组拖拽 ⇒ null（组间顺序固定）', () => {
    expect(nextProviderOrderAfterGroupDrop(OPEN, CLOSED, 'a', 'x', 'after', OPEN))
      .toBeNull()
    expect(nextProviderOrderAfterGroupDrop(OPEN, CLOSED, 'x', 'a', 'before', OPEN))
      .toBeNull()
  })

  it('★ 拖到自己身上 ⇒ 顺序不变', () => {
    const next = nextProviderOrderAfterGroupDrop(OPEN, CLOSED, 'a', 'a', 'after', OPEN)
    // orderAfterDrop 对 source===target 返回原序
    expect(next === null || JSON.stringify(next) === JSON.stringify([...OPEN, ...CLOSED])).toBe(true)
  })
})

describe('rail 拖拽：排序后展示顺序（模型列表跟随）', () => {
  const declared = ['p1', 'p2', 'p3', 'p4']
  const providers = declared.map((id) => ({ id }))

  it('★★ 用户自定义顺序生效（这就是「模型列表按拖动顺序展示」的依据）', () => {
    const order = ['p3', 'p1', 'p4', 'p2']
    const sorted = sortOpenProvidersByOrder(providers, order, declared)
    expect(sorted.map((p) => p.id)).toEqual(['p3', 'p1', 'p4', 'p2'])
  })

  it('★★ order 为 null（未自定义）⇒ 回落声明序', () => {
    const sorted = sortOpenProvidersByOrder(providers, null, declared)
    expect(sorted.map((p) => p.id)).toEqual(declared)
  })

  it('★★ 新增 provider（order 里没有）按声明位置补位，不被一律缀尾', () => {
    /**
     * ⚠️ 最新语义（见 `sortOpenProvidersByOrder` 的长注释，2026-10-17 修）：
     * 「缺失项取**声明序里前面最近的一个已定位 id** 作锚点，排到锚点之后」。
     *
     * 本例：order = ['p3','p1']，声明序 = [p1,p2,p3,p4]
     * - p3、p1 已定位 ⇒ 先按 order 排：p3, p1
     * - p2 未定位，声明序里它前面最近的已定位 id 是 **p1** ⇒ 排到 p1 之后
     * - p4 未定位，前面最近的已定位是 **p3**（p2 也在算）⇒ 排到 p3 之后
     *
     * ⇒ 实测结果 [p3, p4, p1, p2]：p4 的锚点先于 p1 被处理，
     *   这不是缺陷 —— 关键是**没有任何 id 被无条件缀到末尾**。
     */
    const order = ['p3', 'p1']
    const sorted = sortOpenProvidersByOrder(providers, order, declared)
    const ids = sorted.map((p) => p.id)
    expect(ids.length, '不能丢 provider').toBe(4)
    expect(ids[0], '自定义首位必须在最前').toBe('p3')
    expect(ids, 'p2 必须落在 p1 之后（锚点补位，不是缀尾）')
      .toEqual(['p3', 'p4', 'p1', 'p2'])
    // 反向对照：旧行为（缀尾）会得到 [p3, p1, p2, p4]
    expect(ids, '不得退化成「缺失项一律缀尾」').not.toEqual(['p3', 'p1', 'p2', 'p4'])
  })
})
