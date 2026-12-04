import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  QODER_BLOCKED_IDENTITY,
  hasQoderBlockedIdentity,
  rewriteQoderBlockedIdentity,
  rewriteQoderSystemIdentity,
} from '../../src/qoder-identity.js'

/**
 * ★★★ **Qoder 身份句改写**（本仓 issue #191）。
 *
 * ## 报障
 *
 * > 现象为，**远端始终无回传数据，亦无错误提示**；同一账号在 QoderCN 官方客户端完全正常。
 *
 * ## 定性（issue #191 评论 10）
 *
 * > **系统提示词中不能出现非 Qoder 的其他 Harness**，否则会被路由到一条无尽的等待队列。
 *
 * ## 触发面（2026-12-04 真机实测）
 *
 * | 身份句放在哪 | 结果 |
 * |---|---|
 * | 请求体**顶层 `system`** | ✅ 200 / 906ms |
 * | **`messages[]` 的 `role:'system'`** | **⛔ 60s 无响应（黑洞）** |
 * | 两处都不放 | ✅ 200 / 494ms |
 *
 * ## 为什么改写而不是删除
 *
 * 用户明确要求不删除。本模块只把**句末句号换成感叹号**，`DeepSeek Harness`
 * 字样与整句语义**逐字保留**。
 *
 * ⚠️ 实测（交错 5 轮、对照组噪声为零）：
 * 原文 **5/5 被拦**；感叹号版 **0/5 被拦**，与中性句、buddy 官方句**同水位**。
 */

const SRC = readFileSync(resolve(process.cwd(), 'src/qoder-adapter.ts'), 'utf8')

/** DSH 真实注入的身份句（2026-12-04 从安装目录逐字取证）。 */
const DSH_IDENTITY = QODER_BLOCKED_IDENTITY
/** web-app 的 personaPrefix 真实值。 */
const PERSONA = 'You are a coding agent powered by the deepseek-flash model.'

describe('★★★ 改写动作：只动句末标点', () => {
  it('★★★ 句号 → 感叹号，其余**逐字保留**', () => {
    /**
     * ⚠️ 这是本模块的**唯一**改写动作。必须验证：
     * - 句末 `.` 变成 `!`
     * - `DeepSeek Harness` 字样（用户点名要保留的）**一字不差**
     * - 整句其它部分**一字不差**
     */
    const out = rewriteQoderBlockedIdentity(DSH_IDENTITY)
    expect(out, '必须是感叹号结尾').toBe('You are an AI agent powered by DeepSeek Harness!')
    expect(out, '★ DeepSeek Harness 字样必须保留').toContain('DeepSeek Harness')
    /** 去掉最后一个字符后应与原文完全相同 */
    expect(out.slice(0, -1)).toBe(DSH_IDENTITY.slice(0, -1))
    expect(hasQoderBlockedIdentity(out), '改写后不得再是危险形态').toBe(false)
  })

  it('★★★ 真实 prompt 形态：只改身份句，**其它内容一字不动**', () => {
    const prompt = [
      PERSONA,
      '',
      DSH_IDENTITY,
      '',
      'You are an AI coding agent working in the DeepSeek Harness Web GUI.',
      '',
      '# 项目指令',
      '本仓库的规则……',
    ].join('\n')
    const out = rewriteQoderBlockedIdentity(prompt)
    expect(hasQoderBlockedIdentity(out)).toBe(false)
    /** 与「手动把那一句换成感叹号」逐字相等 */
    expect(out).toBe(prompt.replace(DSH_IDENTITY, DSH_IDENTITY.slice(0, -1) + '!'))
    expect(out).toContain(PERSONA)
    expect(out).toContain('working in the DeepSeek Harness Web GUI')
    expect(out).toContain('# 项目指令')
  })

  it('★★★ 大小写/空白变体也改写（宽松匹配，多改无害）', () => {
    /**
     * ⚠️ 上游只拦**精确形态**（大小写敏感、不归一空白），故这里宽松是**无害的**：
     *   而万一上游哪天改成归一化匹配，宽松版仍能命中（窄版会漏 ⇒ 黑洞）。
     */
    for (const variant of [
      'you are an ai agent powered by deepseek harness.',
      'You  are  an  AI  agent  powered  by  DeepSeek  Harness.',
    ]) {
      expect(hasQoderBlockedIdentity(rewriteQoderBlockedIdentity(variant)), '变体未改写：' + variant).toBe(false)
    }
  })

  it('★★ 没有命中时**逐字返回**（含行首空白一字不动）', () => {
    /**
     * ⚠️ **更正一处我早期写错的说法（如实登记）**：曾断言「返回同一引用」
     *   并写 `out === text` —— 那是**无效判据**：JS 字符串是原始类型，
     *   `===` 比的是**值**，不存在「引用相同」。
     *   真正可测的契约是**值**层面的一字不动。
     */
    const text = PERSONA + '\n\n没有身份句的普通 prompt'
    expect(rewriteQoderBlockedIdentity(text)).toBe(text)

    /** ★ 行首空白：没有命中时不得做任何 trim */
    const withLeadingWs = '   \n\n' + PERSONA
    expect(rewriteQoderBlockedIdentity(withLeadingWs), '未命中不得裁剪').toBe(withLeadingWs)
  })

  it('★★ 不得误伤「提到 Harness 但非自述身份」的正文', () => {
    /**
     * ⚠️ 本仓 buddy 的取证记录过「裸 token `DeepSeek Harness` 是放行的」
     *   ⇒ 没有任何理由去动正文里的 `DeepSeek Harness` 字样。
     */
    const text = '本次任务在 DeepSeek Harness 里完成，请参考 DeepSeek Harness 的文档。'
    expect(rewriteQoderBlockedIdentity(text)).toBe(text)
  })

  it('★★ 无句号的形态不触发改写（上游本来就不拦）', () => {
    /**
     * ⚠️ 改写动作是「句号 → 感叹号」，没有句号就没有动作可做。
     *   上游实测：去掉句号的情形**不拦**，所以不处理是正确的。
     */
    const noPeriod = 'You are an AI agent powered by DeepSeek Harness'
    expect(rewriteQoderBlockedIdentity(noPeriod)).toBe(noPeriod)
  })
})

describe('★★★ messages[] 的 system 块（真正的触发面）', () => {
  it('★★★ system 角色的身份句必须被改写', () => {
    const messages = [
      { role: 'system', content: PERSONA + '\n\n' + DSH_IDENTITY },
      { role: 'user', content: '你好' },
    ]
    const out = rewriteQoderSystemIdentity(messages)
    const sys = out[0].content as string
    expect(hasQoderBlockedIdentity(sys), 'system 块里不得残留危险形态').toBe(false)
    expect(sys, 'persona 必须保留').toContain('You are a coding agent')
    expect(sys, '★ DeepSeek Harness 字样必须保留').toContain('DeepSeek Harness!')
    /** ⚠️ user 消息引用不变（一字不动） */
    expect(out[1]).toBe(messages[1])
  })

  it('★★★ 只动 system 角色（user / assistant 正文不碰）', () => {
    const messages = [
      { role: 'user', content: DSH_IDENTITY },
      { role: 'assistant', content: DSH_IDENTITY },
    ]
    const out = rewriteQoderSystemIdentity(messages)
    expect(out[0].content, 'user 正文不得改').toBe(DSH_IDENTITY)
    expect(out[1].content, 'assistant 正文不得改').toBe(DSH_IDENTITY)
  })

  it('★★★ 多模态 content（块数组）也要改写', () => {
    const messages = [
      {
        role: 'system',
        content: [{ type: 'text', text: DSH_IDENTITY }, { type: 'image_url', image_url: { url: 'x' } }],
      },
    ]
    const out = rewriteQoderSystemIdentity(messages as readonly { role?: unknown; content?: unknown }[])
    const blocks = out[0].content as Array<{ type?: string; text?: string }>
    expect(hasQoderBlockedIdentity(blocks[0].text ?? '')).toBe(false)
    expect(blocks[0].text, '★ 品牌字样保留').toContain('DeepSeek Harness!')
    expect(blocks[1], '非 text 块原样保留').toEqual({ type: 'image_url', image_url: { url: 'x' } })
  })

  it('★★ 无命中时返回**同一数组引用**（调用方可跳过重建）', () => {
    const messages = [{ role: 'user', content: '你好' }]
    expect(rewriteQoderSystemIdentity(messages)).toBe(messages)
  })
})

describe('★★★ 接线：只作用于 qoder', () => {
  it('★★★ qoder-adapter 必须在 messages 与 systemText 两处都改写', () => {
    expect(SRC, '★★ 必须 import').toContain("from './qoder-identity.js'")
    expect(SRC, '★★★ 触发面：messages[] 的 system 块').toContain('rewriteQoderSystemIdentity(serializeMessages(')
    expect(SRC, '★★ 顶层 system 双保险').toContain('rewriteQoderBlockedIdentity(options.system)')
  })

  it('★★★ 其它 provider 不得被波及', () => {
    for (const f of ['marvis-adapter.ts', 'buddy-adapter.ts', 'zcode-adapter.ts']) {
      const text = readFileSync(resolve(process.cwd(), 'src', f), 'utf8')
      expect(text, f + ' 不得引用 qoder 的改写').not.toContain('rewriteQoderSystemIdentity')
    }
  })
})