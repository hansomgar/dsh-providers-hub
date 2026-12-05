/**
 * ★★★ **续期时补写 `nickname`**（2026-12-05 用户报障的收尾）。
 *
 * ## 背景
 *
 * 上一轮让登录/续期从 `refreshToken` 的 `user_profile.account_name` 解出
 * `displayName`，登录入池时用它当 `nickname`。但 **`writebackExpiry` 只回写
 * `expiresAt`** ⇒ **存量账号**（改动前登录的）池里 `nickname` 永远是
 * `OfficeAce 01a19d50` 这种兜底值。
 *
 * 实测证据（本机两个账号）：
 *
 * | 账号 | 池 nickname | 凭据 displayName |
 * |---|---|---|
 * | `officeace-62f4d50f`（改动后登录）| `GT-chenshuiguang` | `GT-chenshuiguang` ✅ |
 * | `officeace-b259ddba`（改动前登录）| `OfficeAce 01a19d50` | `undefined` ⚠️ |
 *
 * ⇒ 后者虽然 `refreshToken` 能解出 `hansomgar`，但池昵称不会自己变。
 *
 * ## 修法
 *
 * 续期成功回写池条目时，**顺带把解出的名字写进 `nickname`**
 * ⇒ 存量账号在下一次续期自动修好，不必重登。
 *
 * ⚠️ 解不出名字时**不动** `nickname`（绝不能把好名字覆盖成空/兜底值）。
 */

import { describe, expect, it } from 'vitest'
import { refreshAccountCredential } from '../../src/officeace-auth.js'

/** 按上游真实形状造 refreshToken（`user_profile` 是 base64 编码的 JSON）。 */
function makeRefreshToken(accountName: string): string {
  const profile = Buffer.from(JSON.stringify({
    account_id: '01a19d50056f7354a3a13363256be613',
    account_name: accountName,
    principal_urn: `iam::01a19d50056f7354a3a13363256be613:user:${accountName}`,
  }), 'utf8').toString('base64')
  const payload = Buffer.from(JSON.stringify({
    iss: 'cn-north-4',
    type: 'refreshToken',
    user_profile: profile,
  }), 'utf8').toString('base64url')
  /** 头部用不含 `eyJ` 的占位（`repo-pii-guard` 会拦 `eyJ<10+>.<10+>.<10+>`）。 */
  return 'headpart0.' + payload + '.sigpart0'
}

/** 新凭据（续期会产出这个形态）。 */
function nextCredential(expiresAt: string, refreshToken: string, displayName?: string): object {
  return {
    /**
     * ⚠️ **必须非空**：`readCredential()` 的判据是
     * `typeof parsed.modelAppKey === 'string' && parsed.modelAppKey.length > 0`
     * ⇒ 空串会被判成「没有凭据」，函数转去 `refreshStoredCredential()`
     *（真网络）⇒ 用例既测不到 `writebackExpiry`，还会真发请求。
     * 我第一版就写成空串，实测 `patches` 恒 `[]`、且无报错（静默走错分支）。
     */
    modelAppKey: 'k',
    modelAppSecret: 's',
    maasBaseUrl: 'https://officeace.example',
    access: 'ak',
    secret: 'sk',
    securityToken: 'tok',
    projectId: 'p',
    expiresAt,
    refreshToken,
    dpopPrivateJwk: { kty: 'EC', crv: 'P-256', x: '', y: '' },
    ...displayName === undefined ? {} : { displayName },
  }
}

/**
 * 造一个 credentials 后端 + 池替身。
 *
 * ⚠️ `refreshAccountCredential` 会：读凭据 → 判断是否临近过期 →
 *   命中则真调 STS 续期。为了**不真发网络**，这里用「凭据还有效但已在
 *   `isExpiring` 窗口内 + 注入 fetcher」两条腿。
 *   但本文件真正要测的是**写回池的那一步**，故走「他处已续期」这条短路：
 *   让 `readCredential` 第二次返回**换过 refreshToken 且未过期**的值
 *   ⇒ `writebackExpiry` 被调用，而无需任何网络。
 */
function makeHarness(stored: object): {
  pool: { updateAccount: (id: string, patch: Record<string, unknown>) => Promise<void> }
  patches: Array<{ id: string; patch: Record<string, unknown> }>
  credentials: { resolve: (ref: unknown) => Promise<{ value: string } | undefined>; set: () => Promise<void> }
} {
  const patches: Array<{ id: string; patch: Record<string, unknown> }> = []
  const credentials = {
    async resolve() { return { value: JSON.stringify(stored) } },
    async set() { /* 写盘不是本用例的观测面 */ },
  }
  const pool = {
    async updateAccount(id: string, patch: Record<string, unknown>) {
      patches.push({ id, patch })
    },
  }
  return { pool, patches, credentials }
}

describe('★★★ officeace：续期时补写 nickname（存量账号自动修复）', () => {
  it('★★★ 回写池条目时，`nickname` 必须是解出的账号名', async () => {
    /**
     * ⚠️ 走 **「距过期还早 ⇒ 只对账不发请求」** 那条短路
     *（`refreshAccountCredential` 的 `shouldRefreshNow` 分支）：
     * 它同样会调 `writebackExpiry`，而**不烧一次性 refresh_token**。
     * STS 寿命约 2 小时，这里给 3 小时 ⇒ 不触发真续期。
     */
    const stored = nextCredential(
      new Date(Date.now() + 3 * 3_600_000).toISOString(),
      makeRefreshToken('hansomgar'),
      'hansomgar',
    )
    const h = makeHarness(stored)
    await refreshAccountCredential(
      'OFFICEACE_ACCOUNT_TEST',
      h.pool as never,
      'officeace-test0001',
      h.credentials as never,
    )
    expect(h.patches.length, '★ 必须回写过池条目').toBeGreaterThan(0)
    const patch = h.patches[h.patches.length - 1]!.patch
    expect(patch.nickname, '★★★ 必须把账号名写回池昵称').toBe('hansomgar')
    expect(typeof patch.expiresAt, '★ 有效期仍必须回写').toBe('number')
    expect(h.patches[h.patches.length - 1]!.id, '★ 必须写回本账号').toBe('officeace-test0001')
  })

  it('★★★ 解不出名字时**不动** nickname（不得覆盖成空）', async () => {
    /**
     * ⚠️ 凭据**没有 `displayName`**（模拟上游未下发 `user_profile`）
     * ⇒ 回写时 `nickname` 键必须**缺席**，绝不能写成空串/undefined。
     */
    const stored = nextCredential(
      new Date(Date.now() + 3 * 3_600_000).toISOString(),
      makeRefreshToken('y'),
    )
    const h = makeHarness(stored)
    await refreshAccountCredential(
      'OFFICEACE_ACCOUNT_TEST2',
      h.pool as never,
      'officeace-test0002',
      h.credentials as never,
    )
    expect(h.patches.length, '★ 必须回写过池条目').toBeGreaterThan(0)
    const patch = h.patches[h.patches.length - 1]!.patch
    expect(Object.hasOwn(patch, 'nickname'), '★★ 无名字时不得写 nickname 键').toBe(false)
    expect(typeof patch.expiresAt, '★ 有效期仍必须回写').toBe('number')
  })
})
