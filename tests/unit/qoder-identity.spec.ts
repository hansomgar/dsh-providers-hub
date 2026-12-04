import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  hasQoderBlockedIdentity,
  stripQoderBlockedIdentity,
  stripQoderSystemIdentity,
} from '../../src/qoder-identity.js'

/**
 * ★★★ **Qoder 身份串剥离**（本仓 issue #191）。
 *
 * ## 报障
 *
 * > 现象为，**远端始终无回传数据，亦无错误提示**；同一账号在 QoderCN 官方客户端完全正常。
 *
 * ## 定性（issue #191 评论 10，报障者自己定位）
 *
 * > **系统提示词中不能出现非 Qoder 的其他 Harness，否则就会被路由到一条无尽的
 * > 等待队列中去。**
 *
 * 关掉身份注入后（评论 12）：**所有模型都可用**（qwen 家族、step 5 等）。
 *
 * ## 上游形态（magpie-community/plugins#1220 逐帧取证）
 *
 * 请求发得出去、上游回 200，但回的是一个 `10605` 排队帧，
 * 且队列状态**逐字节不变**，agent 只收到 `: keepalive` —— 零内容、零错误。
 *
 * ## 为什么是「删除」不是「换措辞」
 *
 * 已验证的 workaround 是 `includeHarnessIdentity: false`（= 不注入该 section
 * = 整句不存在）。而 marvis 那套「换成另一句」不适用于本家：Qoder 的判据是
 * 「这段文本像不像别的 harness 自述」，换任何 `You are …` 仍在同一判定面上。
 */

const SRC = readFileSync(resolve(process.cwd(), 'src/qoder-adapter.ts'), 'utf8')

/** DSH 真实注入的身份句（2026-12-04 从安装目录逐字取证）。 */
const DSH_IDENTITY = 'You are an AI agent powered by DeepSeek Harness.'

/** web-app 的 personaPrefix 真实值。 */
const PERSONA = 'You are a coding agent powered by the deepseek-flash model.'

describe('★★★ 剥离身份串', () => {
  it('★★★ 单独一句 ⇒ 被删干净', () => {
    const out = stripQoderBlockedIdentity(DSH_IDENTITY)
    expect(out, '删空之后应当没有残留').toBe('')
    expect(hasQoderBlockedIdentity(out)).toBe(false)
  })

  it('★★★ 真实 prompt 形态：persona + 身份句 + 正文 ⇒ 只删身份句', () => {
    /**
     * ⚠️ 这是**真实形状**（DSH 用 section 拼 prompt，personaPrefix 在前）。
     *   判据必须落在「只删那一句、别的内容一字不动」上。
     */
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
    const out = stripQoderBlockedIdentity(prompt)
    expect(hasQoderBlockedIdentity(out), '身份句必须消失').toBe(false)
    /** 其余内容必须逐字保留 */
    expect(out).toContain(PERSONA)
    expect(out).toContain('You are an AI coding agent working in the DeepSeek Harness Web GUI.')
    expect(out).toContain('# 项目指令')
    expect(out).toContain('本仓库的规则……')
  })

  it('★★★ 句末无句号 / 多次出现 / 大小写变体都要认', () => {
    for (const variant of [
      'You are an AI agent powered by DeepSeek Harness',
      'You are an AI agent powered by DeepSeek Harness. and more',
      'you are an ai agent powered by deepseek harness.',
      'You  are  an  AI  agent  powered  by  DeepSeek  Harness.',
    ]) {
      expect(
        hasQoderBlockedIdentity(stripQoderBlockedIdentity(variant)),
        '变体未被剥离：' + variant,
      ).toBe(false)
    }
    /** 多次出现 */
    const twice = DSH_IDENTITY + '\n中间\n' + DSH_IDENTITY
    expect(stripQoderBlockedIdentity(twice).trim()).toBe('中间')
  })

  it('★★ 没有命中时**逐字返回**（含行首空白也一字不动）', () => {
    /**
     * ⚠️ **更正一处我写错的说法（如实登记）**：我最初在这条上写「返回同一引用」并断言
     *   `out === text` —— 那是**无效判据**：JS 字符串是**原始类型**，
     *   `===` 比较的是**值**、根本没有「引用相同」这回事。
     *   变异实测（把 `if (out === text) return text` 改成 `if (false)`）**零红**
     *   ⇒ 那条断言从来没在承重。
     *
     * ⇒ 真正可测的契约是**值层面**的「没命中就一字不动」，
     *   其中最容易破的是**行首空白**（`trimStart` 无条件执行会吃掉它）。
     */
    const text = PERSONA + '\n\n没有身份串的普通 prompt'
    expect(stripQoderBlockedIdentity(text)).toBe(text)

    /** ★ 行首空白：没有身份串时，`trimStart` **不得**被执行 */
    const withLeadingWs = '   \n\n' + PERSONA
    expect(
      stripQoderBlockedIdentity(withLeadingWs),
      '未命中时不得 trimStart（会吃掉用户/上游有意留的行首空白）',
    ).toBe(withLeadingWs)
  })

  it('★★ 删掉首句后不得留下大片空行', () => {
    /**
     * ⚠️ 身份句通常是 prompt 的**第一句**；只删句子会留下连续空行，
     *   落盘后看起来像「配置错乱」，排查时误导人。
     *   ⇒ 行首靠 `trimStart` 收，**段落内的空洞靠正则的前置 `\n*` 收**。
     */
    const out = stripQoderBlockedIdentity('\n\n' + DSH_IDENTITY + '\n\n正文')
    expect(out.startsWith('\n'), '开头不得留空行').toBe(false)
    expect(out.startsWith('正文')).toBe(true)
  })

  it('★★★ 段落中间的身份句删掉后，相邻两段只留一个空行', () => {
    /**
     * ⚠️ 实测踩过：只删句子（不吃前置换行）会在原地留下 `\n` 空洞 ⇒
     *   剥离后出现**连续 3 个空行**，与我文档里写的「不得留下大片空行」矛盾。
     *   修法是把**前置 `\n*` 一起吃掉**，段落自然收拢。
     */
    const prompt = [PERSONA, '', DSH_IDENTITY, '', '正文段落'].join('\n')
    const out = stripQoderBlockedIdentity(prompt)
    expect(out, '身份句必须消失').not.toContain('DeepSeek Harness.')
    expect(
      out,
      '不得留下连续 3 个空行（段落之间只该有一个空行）',
    ).not.toMatch(/\n{3,}/u)
    expect(out).toBe(PERSONA + '\n\n正文段落')
  })

  it('★★★ 句末不得把下一段的空行一起吃掉（`[ \\t]` 而非 `\\s`）', () => {
    /**
     * ⚠️ 反向约束：句末若用 `\s*`，会把**下一段的空行**也吃掉 ⇒
     *   后面整段正文被「粘」到上一段末尾，段落结构被破坏。
     */
    const prompt = PERSONA + '\n\n' + DSH_IDENTITY + '\n\n# 标题\n\n正文'
    const out = stripQoderBlockedIdentity(prompt)
    expect(out, '段落结构必须保留').toBe(PERSONA + '\n\n# 标题\n\n正文')
  })

  it('★★ 不得误伤「提到了 Harness 但不是在自述身份」的正文', () => {
    /**
     * ⚠️ 这是**刻意的窄判据**：只删 `You are an AI agent powered by X.` 这一形态。
     *   本仓 buddy 的取证记录过「裸 token `DeepSeek Harness` 是放行的」
     *   ⇒ 没有任何理由把正文里的 `DeepSeek Harness` 字样也删掉。
     */
    const text = '本次任务在 DeepSeek Harness 里完成，请参考 DeepSeek Harness 的文档。'
    expect(stripQoderBlockedIdentity(text)).toBe(text)
  })
})

describe('★★★ messages[] 的 system 块（真正的触发面）', () => {
  it('★★★ system 角色的身份句必须被剥离', () => {
    /**
     * ⚠️⚠️ **这是本问题的真正触发面**（2026-12-04 真机实测）：
     *
     * | 身份句放在哪 | 结果 |
     * |---|---|
     * | 顶层 `system` 字段 | ✅ 200 / 906ms |
     * | **`messages[]` 的 `role:'system'`** | **⛔ 60s 无响应（黑洞）** |
     * | 两处都不放 | ✅ 200 / 494ms |
     *
     * 第一版只剥了顶层 `system` ⇒ 等于没做（这就是「A 有效、B 无效」的原因）。
     */
    const messages = [
      { role: 'system', content: PERSONA + '\n\n' + DSH_IDENTITY },
      { role: 'user', content: '你好' },
    ]
    const out = stripQoderSystemIdentity(messages)
    const sys = out[0].content as string
    expect(hasQoderBlockedIdentity(sys), 'system 块里不得残留').toBe(false)
    expect(sys, 'persona 必须保留').toContain('You are a coding agent')
    /** ⚠️ user 消息一字不动 */
    expect(out[1]).toBe(messages[1])
  })

  it('★★★ 只动 system 角色（user / assistant 正文不碰）', () => {
    /**
     * ⚠️ 探针实测：user / assistant 正文里放身份句**全部 200**
     *   （Claude Code / Cursor / Cline 三个变体都是 ✅）
     *   ⇒ 改它们既换不来放行、又破坏历史回读证据。
     */
    const messages = [
      { role: 'user', content: DSH_IDENTITY },
      { role: 'assistant', content: DSH_IDENTITY },
    ]
    const out = stripQoderSystemIdentity(messages)
    expect(out[0].content).toBe(DSH_IDENTITY)
    expect(out[1].content).toBe(DSH_IDENTITY)
  })

  it('★★★ 多模态 content（块数组）也要剥', () => {
    const messages = [
      { role: 'system', content: [{ type: 'text', text: DSH_IDENTITY }, { type: 'image_url', image_url: { url: 'x' } }] },
    ]
    const out = stripQoderSystemIdentity(messages as readonly { role?: unknown; content?: unknown }[])
    const blocks = out[0].content as Array<{ type?: string; text?: string }>
    expect(hasQoderBlockedIdentity(blocks[0].text ?? '')).toBe(false)
    expect(blocks[1], '非 text 块原样保留').toEqual({ type: 'image_url', image_url: { url: 'x' } })
  })

  it('★★ 无命中时返回**同一数组引用**（调用方可跳过重建）', () => {
    const messages = [{ role: 'user', content: '你好' }]
    expect(stripQoderSystemIdentity(messages)).toBe(messages)
  })
})

describe('★★★ 接线：只作用于 qoder 的 system 文本', () => {
  it('★★★ qoder-adapter 必须调 stripQoderBlockedIdentity', () => {
    expect(SRC, '★★ 必须 import').toContain("from './qoder-identity.js'")
    expect(SRC, '★★ 必须调用').toContain('stripQoderBlockedIdentity(options.system)')
    /** ★★★ 真正的触发面：messages[] 的 system 块 */
    expect(SRC, '★★★ 必须剥 messages[] 的 system 块').toContain('stripQoderSystemIdentity(serializeMessages(')
  })

  it('★★★ 剥离必须发生在 systemText 构造处（否则发出去仍是原文）', () => {
    const at = SRC.indexOf('const systemText =')
    expect(at, '找得到 systemText 构造').toBeGreaterThan(0)
    const block = SRC.slice(at, at + 400)
    expect(block, '★★★ systemText 必须经过剥离').toContain('stripQoderBlockedIdentity')
    /** 反向：不得直接原样赋值（那是修复前的形态） */
    expect(block, '★ 不得出现「原样取用」的形态').not.toMatch(/const systemText = options\.system$/mu)
  })

  it('★★★ 其它 provider 不得被波及（上游名单各家不同源）', () => {
    /**
     * ⚠️ Marvis 有自己的一张表（`marvis-identity.ts`），buddy 有共用登记表。
     *   把 qoder 的剥离挂到别处 = 用一个渠道的名单改另一个渠道的请求。
     */
    const users = readFileSync(resolve(process.cwd(), 'src/qoder-adapter.ts'), 'utf8')
    /** 只允许 qoder-adapter 出现该调用 */
    const others = ['marvis-adapter.ts', 'buddy-adapter.ts', 'zcode-adapter.ts']
    for (const f of others) {
      const text = readFileSync(resolve(process.cwd(), 'src', f), 'utf8')
      expect(text, f + ' 不得引用 qoder 的剥离').not.toContain('stripQoderBlockedIdentity')
    }
    expect(users).toContain('stripQoderBlockedIdentity')
  })
})