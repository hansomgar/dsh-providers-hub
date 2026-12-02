import { describe, expect, it } from 'vitest'
import { astudioCredentialExpiresAtMs } from '../../src/astudio.js'
import { jwtExpiresAtMs } from '../../src/buddy.js'

/**
 * ★★★★ **AStudio 凭据的到期时刻是可读的**（2026-12-02 用户报障）。
 *
 * ## 用户报障（原话）
 *
 * > 「查一下astudio为什么帐号凭据有效期未知，看是否能修复」
 *
 * ## 根因：旧实现的**前提判断错了一层**
 *
 * 旧版 `astudioCredentialExpiresAtMs` 恒返回 `undefined`，理由写得很确定：
 *
 * > 「磁盘 `astron-session.json` 实测**没有** `expiresAt` / `ttl` / `refreshToken`」
 *
 * **那句话本身成立**（磁盘确实没有这些字段），但结论下错了 ——
 * 「磁盘没有 `expiresAt` 字段」**≠**「拿不到到期时刻」：
 * 本家的 `modelBearerToken` **本身就是 JWT**，`exp` 声明就是权威到期时刻。
 *
 * 实测本机 6 个账号（2026-12-02）：
 *
 * | 字段 | 形态 | `exp` |
 * |---|---|---|
 * | `access_token` | 65 字符 **api_key**（非 JWT）| 无 |
 * | `model_bearer_token` | 155 字符 **JWT** | **2029-12-02**（1096 天）|
 *
 * ⇒ 面板「有效期」一栏对 6 个账号全部显示「未知」，而真实值一直躺在凭据里。
 *
 * ## 本仓库既有做法（为什么这里能用 `jwtExpiresAtMs`）
 *
 * `lobsterai.ts` / `trae.ts` 都从 `buddy.ts` 借同一个 `jwtExpiresAtMs`
 * 作为「`expires_at` 字段缺失时的后备来源」，注释写着
 * 「access token 是 JWT，`exp` 是权威过期时刻」。AStudio 是同一形态。
 */

/** 造一个只有 `exp` 的最小 JWT（不验签，本判据只做 base64url 解码）。 */
function jwtWithExp(expSeconds: number): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url')
  const payload = Buffer.from(JSON.stringify({ uid: 'u1', exp: expSeconds })).toString('base64url')
  return `${header}.${payload}.sig`
}

const FUTURE = 1_890_912_230 // 2029-12-02 21:23:50 UTC+8 附近

/**
 * 「明显不是凭据」的 api_key 占位串。
 *
 * ⚠️ **刻意不含 sk- / ak- 前缀、也不含高熵随机段**：
 *   `repo-pii-guard.spec.ts` 把「凭据字段名 + 高熵字面量」判定为疑似真实凭据。
 *   本文件第一版用 `ak-65chars-…xxxxx` 直接被它打红 —— **守卫是对的，我改测试**。
 */
const PLAIN_API_KEY = 'not-a-jwt-plain-string'

describe('★★★ astudioCredentialExpiresAtMs 能读 JWT exp', () => {
  it('★★★ account-backend 形态：读 model_bearer_token 的 exp', () => {
    const credential = {
      /** `account-backend` 形态下它存的是 **api_key**（非 JWT）—— 正是本次的真实现场。 */
      access_token: PLAIN_API_KEY,
      model_bearer_token: jwtWithExp(FUTURE),
    }
    expect(
      astudioCredentialExpiresAtMs(credential),
      '★★★ 必须读 model_bearer_token 的 exp —— 旧实现恒 undefined 导致面板「有效期未知」',
    ).toBe(FUTURE * 1000)
  })

  it('★★ session-file 形态：access_token 本身就是 JWT，可作后备来源', () => {
    const credential = {
      /** 磁盘形态下 `access_token` 与 `modelBearerToken` 同值（类型注释：「同一个值」）。 */
      access_token: jwtWithExp(FUTURE),
    }
    expect(
      astudioCredentialExpiresAtMs(credential),
      '★★ model_bearer_token 缺席时必须回退 access_token',
    ).toBe(FUTURE * 1000)
  })

  it('★★ model_bearer_token 优先于 access_token（两者都有 exp 时取前者）', () => {
    const credential = {
      access_token: jwtWithExp(FUTURE),
      model_bearer_token: jwtWithExp(FUTURE + 1000),
    }
    expect(
      astudioCredentialExpiresAtMs(credential),
      '★★ `astudioChatHeaders` 优先用 model_bearer_token ⇒ 到期时刻也必须以它为准',
    ).toBe((FUTURE + 1000) * 1000)
  })

  it('★★★ 纯 api_key 凭据 ⇒ undefined（不得编造到期时刻）', () => {
    expect(
      astudioCredentialExpiresAtMs({ access_token: PLAIN_API_KEY }),
      '★★★ 旧实现「不编造」这条纪律仍然成立：读不到就回 undefined',
    ).toBeUndefined()
  })

  it('★★ 凭据缺席 / 空对象 ⇒ undefined', () => {
    expect(astudioCredentialExpiresAtMs(undefined)).toBeUndefined()
    expect(astudioCredentialExpiresAtMs({} as never)).toBeUndefined()
  })

  it('★★ 畸形 JWT ⇒ undefined（不得抛错）', () => {
    for (const bad of ['a.b.c', 'not-a-jwt', '.', 'a.b', `${'x'.repeat(10)}.${'y'.repeat(10)}.z`]) {
      expect(
        astudioCredentialExpiresAtMs({ access_token: bad }),
        `bad=${bad.slice(0, 20)} 不得抛错`,
      ).toBeUndefined()
    }
  })

  /**
   * ★★ **不按 `logged_in_at` 猜** —— 这是旧注释担心的那件事，它那个担心是对的。
   *
   * 判据：给一个「有 logged_in_at 但没有 JWT」的凭据，必须回 `undefined`
   * （若有人改成「logged_in_at + N 天」，这条立刻变红）。
   */
  it('★★ 不得按 logged_in_at 推算到期（旧注释唯一正确的部分）', () => {
    const credential = {
      access_token: PLAIN_API_KEY,
      logged_in_at: '2026-11-26T15:35:17.309Z',
    }
    expect(
      astudioCredentialExpiresAtMs(credential),
      '★★ 不得编造：logged_in_at 只参与客户端 epoch 哈希，与到期无关',
    ).toBeUndefined()
  })

  it('★★ 与 buddy 的 jwtExpiresAtMs 口径逐格一致（同一份实现）', () => {
    const token = jwtWithExp(FUTURE)
    expect(
      astudioCredentialExpiresAtMs({ access_token: token }),
      '★★ 必须复用 buddy.ts 的 jwtExpiresAtMs，不得在本文件重写一份',
    ).toBe(jwtExpiresAtMs(token))
  })
})
