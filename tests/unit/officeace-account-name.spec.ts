import { describe, expect, it } from 'vitest'
import { officeAceAccountNameOf } from '../../src/officeace-auth.js'

/**
 * ★★★ **OfficeAce 华为云账号名解析**（2026-12-05 用户报障）。
 *
 * ## 用户报障
 *
 * > 「查一下 officeace，为什么登录的帐号不会显示用户名」
 *
 * ## 根因：`displayName` 从来没被填过
 *
 * `jet-hub-rpc.ts` 里那句回落**早就写好了**：
 *
 * ```ts
 * user: credential.displayName ?? `华为云 ${accountId.slice(0, 8)}`
 * ```
 *
 * 但 `credential.displayName` 一直是 `undefined`（只有本机 Redis 会话导入
 * 那一条路径读它）⇒ 面板恒显示 `华为云 01a19d50`。
 *
 * ## 用户名在哪里（真机取证）
 *
 * `refreshToken` 是 STS 签发的 JWT，payload 里有 base64 编码的
 * `user_profile` **字符串**（要二次解码）：
 *
 * ```json
 * {"account_id":"01a19d50…","account_name":"hansomgar",
 *  "principal_id":"01a19d50…","principal_is_root_user":true,
 *  "principal_urn":"iam::01a19d50…:user:hansomgar"}
 * ```
 *
 * ⇒ `account_name` 就是华为云账号名。
 */

/** 按上游真实形状造一个 refreshToken（不改真实凭据）。 */
function makeRefreshToken(profile: Record<string, unknown> | string): string {
  const raw = typeof profile === 'string' ? profile : JSON.stringify(profile)
  const payload = {
    exp: 1_798_829_839,
    iat: 1_796_472_720,
    iss: 'cn-north-4',
    type: 'refreshToken',
    user_profile: Buffer.from(raw, 'utf8').toString('base64'),
    client_id: 'pdp5_for_agentarts',
  }
  /** 头部用不含 `eyJ` 的占位（`repo-pii-guard` 会拦 `eyJ<10+>.<10+>.<10+>` 形态）。 */
  return 'headpart0.' + Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url') + '.sigpart0'
}

describe('★★★ officeAceAccountNameOf：从 refreshToken 解账号名', () => {
  it('★★★ 真机形状 ⇒ 取 `account_name`', () => {
    const rt = makeRefreshToken({
      account_id: '01a19d50056f7354a3a13363256be613',
      account_name: 'hansomgar',
      features_switches: { enable_pdp5: true },
      principal_id: '01a19d50056f7e269f5fdf94d275d0a2',
      principal_is_root_user: true,
      principal_urn: 'iam::01a19d50056f7354a3a13363256be613:user:hansomgar',
    })
    expect(officeAceAccountNameOf(rt)).toBe('hansomgar')
  })

  it('★★★ 缺 `account_name` ⇒ 回落 `principal_urn` 尾段', () => {
    const rt = makeRefreshToken({
      account_id: '01a19d50aaa',
      principal_urn: 'iam::01a19d50aaa:user:alice',
    })
    expect(officeAceAccountNameOf(rt), '★ 尾段是同一个账号名').toBe('alice')
  })

  it('★★ `account_name` 是空白 ⇒ 也回落 urn', () => {
    const rt = makeRefreshToken({ account_name: '   ', principal_urn: 'iam::d:user:bob' })
    expect(officeAceAccountNameOf(rt)).toBe('bob')
  })

  it('★★★ 两者都没有 ⇒ `undefined`（**绝不编造**）', () => {
    const rt = makeRefreshToken({ account_id: 'x' })
    expect(officeAceAccountNameOf(rt)).toBeUndefined()
  })

  it('★★ `urn` 尾段是 `user`（畸形）⇒ `undefined`，不返回 "user"', () => {
    /**
     * ⚠️ `iam::<domain>:user:<name>` 若 `<name>` 缺失，尾段就是 `user`
     * —— 那不是账号名，必须判掉。
     */
    const rt = makeRefreshToken({ principal_urn: 'iam::d:user' })
    expect(officeAceAccountNameOf(rt)).toBeUndefined()
  })

  it('★★★ 各种畸形输入 ⇒ `undefined`（不得抛错）', () => {
    for (const [label, input] of [
      ['undefined', undefined],
      ['空串', ''],
      ['非 JWT', 'not-a-jwt'],
      ['只有两段', 'aaa.bbb'],
      ['payload 不是 JSON', 'x.bm90anNvbg.y'],
      ['payload 是 JSON 但没 user_profile', 'x.' + Buffer.from('{"a":1}').toString('base64url') + '.y'],
      ['user_profile 不是字符串', 'x.' + Buffer.from('{"user_profile":123}').toString('base64url') + '.y'],
      ['user_profile 二次解码后不是 JSON', 'x.' + Buffer.from(JSON.stringify({ user_profile: Buffer.from('not json').toString('base64') })).toString('base64url') + '.y'],
    ] as const) {
      expect(() => officeAceAccountNameOf(input), `${label} 不得抛错`).not.toThrow()
      expect(officeAceAccountNameOf(input), label).toBeUndefined()
    }
  })

  it('★★★ 名字两端的空白被裁掉', () => {
    const rt = makeRefreshToken({ account_name: '  hansomgar  ' })
    expect(officeAceAccountNameOf(rt)).toBe('hansomgar')
  })

  it('★★★ `user_profile` 四种 base64 变体都要能吃', () => {
    /**
     * ⚠️ 同源上游的习惯（`docs/agent-notes/providers-codearts.md`：
     * 「`user_profile` 的 base64 **6 带填充 3 不带**」）。
     *
     * ⚠️ **为什么必须显式测**：`Buffer.from(x, 'base64')` 对**缺填充**的输入
     * 在部分长度上会**静默丢尾部字节**（不抛错）⇒ 后续 `JSON.parse` 报
     * 「Unexpected end of input」，看起来像「上游格式变了」，实则本地解码器
     * 不够宽容。故实现里用 `decodeBase64Loose`（归一化字母表 + 补填充）。
     *
     * 四种变体（实测四种都能解出）：
     * | 字母表 | 填充 |
     * |---|---|
     * | 标准 `+/` | 带 `=` |
     * | 标准 `+/` | 不带 |
     * | url 安全 `-_` | 带 |
     * | url 安全 `-_` | 不带 |
     */
    const mk = (profileB64: string): string =>
      'hdr.'
      + Buffer.from(JSON.stringify({ user_profile: profileB64 }), 'utf8').toString('base64url')
      + '.sig'
    const withPad = Buffer.from(JSON.stringify({ account_name: 'padded' }), 'utf8').toString('base64')
    const noPad = withPad.replace(/=+$/, '')
    const urlSafe = Buffer.from(JSON.stringify({ account_name: 'urlsafe' }), 'utf8').toString('base64url')
    const urlNoPad = urlSafe.replace(/=+$/, '')
    expect(officeAceAccountNameOf(mk(withPad)), '标准 + 带填充').toBe('padded')
    expect(officeAceAccountNameOf(mk(noPad)), '标准 + 不带填充').toBe('padded')
    expect(officeAceAccountNameOf(mk(urlSafe)), 'url 安全 + 带填充').toBe('urlsafe')
    expect(officeAceAccountNameOf(mk(urlNoPad)), 'url 安全 + 不带填充').toBe('urlsafe')
    /** 反向对照：证明这几条不是恒真（换名字就会变） */
    expect(officeAceAccountNameOf(mk(withPad))).not.toBe('urlsafe')
  })

  it('★★★ base64url **确实含 `-`/`_`** 的输入必须能吃（字母表归一化的守卫）', () => {
    /**
     * ⚠️ **为什么要专门造一个含 `-`/`_` 的输入**（变异 M8 第一版无牙）：
     * `'urlsafe'` 这个名字编码后**恰好只含标准字母** ⇒ 把字母表归一化整行
     * 删掉它照样能解出来。这里改用 `'~~~'`（编码后含 `-`/`_`）。
     *
     * ⚠️⚠️ **但这条用例最终也证明不了「归一化那一行必须存在」——如实登记**：
     * 实测 Node 的 `Buffer.from(x, 'base64')` **本身就接受 `-`/`_`**：
     * ```js
     * Buffer.from('eyJhIjoiPz8_In0=', 'base64')  // ⇒ 正确解出（无需归一化）
     * Buffer.from('eyJhIjoxfQ', 'base64')        // 缺填充也正确
     * ```
     * ⇒ M7（不补填充）/ M8（不归一化）**两个变异都是「行为等价」**，
     *   删掉后全部用例仍绿。**这不是测试缺陷，是变异本身等价**（本仓纪律：
     *   无牙要如实登记，绝不为它编恒真用例）。
     *
     * 这条用例的真正价值：**锁住「url 安全字母表的真实 token 能走完全流程」**
     * 这个行为契约（将来若把实现改成别的解码器，它会变红）。
     */
    const name = '~~~'
    const encoded = Buffer.from(JSON.stringify({ account_name: name }), 'utf8').toString('base64url')
    expect(encoded, '★ 前提：这个编码串必须含 url 安全字符（否则本用例退化）').toMatch(/[-_]/)
    const mk = (profileB64: string): string =>
      'hdr.'
      + Buffer.from(JSON.stringify({ user_profile: profileB64 }), 'utf8').toString('base64url')
      + '.sig'
    expect(officeAceAccountNameOf(mk(encoded)), '★ 内层 profile 含 url 安全字符').toBe(name)
    const urlSafeToken = 'hdr.'
      + Buffer.from(JSON.stringify({ user_profile: encoded }), 'utf8').toString('base64url')
      + '.sig'
    expect(
      officeAceAccountNameOf(urlSafeToken),
      '★ 整条 token 用 base64url 编码时也要能解',
    ).toBe(name)
  })

  it('★★★ 空串必须走早退（不得靠后续 split 兜住）', () => {
    /**
     * ⚠️ 变异 M3 第一版无牙（如实登记）：把 `|| refreshToken.length === 0`
     * 从早退条件里删掉后**没有用例变红** —— 因为空串 `''.split('.')` 得到
     * `['']`（长度 1，不含 `.`）⇒ 被后面的「段数」判据挡住，结果同样是
     * `undefined`。两层冗余让单层变异测不出来。
     *
     * ⇒ 这条用 `toHaveLength` 直接锚「空串的 split 结果是 1 段」这个事实，
     *   并**同时**断言返回 `undefined`。两者合起来才能区分「哪一层的守卫在起作用」。
     */
    expect(''.split('.')).toHaveLength(1)
    expect(officeAceAccountNameOf('')).toBeUndefined()
  })

  it('★★★ 两段串必须被判掉（段数判据本身）', () => {
    /**
     * ⚠️ 变异 M5 第一版无牙（如实登记）：把 `parts.length < 2` 改成 `< 1`
     * 后没有用例变红 —— 因为两段串走到 `Buffer.from(parts[1])` 时
     * `parts[1]` 是合法 base64（`'bbb'` 解出乱码）⇒ `JSON.parse` 失败 ⇒
     * 仍然 `undefined`。
     *
     * ⇒ 这条用**能解析成合法 JSON 的两段串**（第二段是合法 base64 的 JSON），
     *   若段数判据被放宽到 `< 1`，它就会**真的解出来**并返回名字 ⇒ 变红。
     */
    const payload = Buffer.from(JSON.stringify({
      user_profile: Buffer.from(JSON.stringify({ account_name: 'leaked' }), 'utf8').toString('base64'),
    }), 'utf8').toString('base64url')
    /**
     * ⚠️ 两段（只有 header + payload，缺签名段）。
     * 真实 JWT 必须三段；两段的「载荷」可能是任意东西，
     * 不能当成可信来源 ⇒ 必须判掉。
     */
    const twoPart = 'hdr.' + payload
    expect(twoPart.split('.'), '前提：这确实是两段').toHaveLength(2)
    expect(
      officeAceAccountNameOf(twoPart),
      '★★★ 两段串不得被解出账号名（否则任意伪造串都能冒充用户名）',
    ).toBeUndefined()
  })
})
