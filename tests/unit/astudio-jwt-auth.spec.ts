/**
 * 守卫：**astudio 推理鉴权必须优先用 JWT，不能用已停用的 api_key**。
 *
 * ## 缺陷本体（2026-12-02 用户报障）
 *
 * 用户用 web 方式登录成功后，选 astudio 模型对话恒报：
 *
 * ```
 * HTTP 401 {"code":"API_KEY_DISABLED",
 *           "message":"你的账号因违反平台使用规范已被封禁…"}
 * ```
 *
 * 但**同一账号在官方 AStudio 客户端能正常对话** ⇒ 不是封禁。
 *
 * ## 真机实测（决定性对照）
 *
 * 同一账号、同一端点（`model-gateway/v1/responses`）、同一 body，
 * **只换 `Authorization`**：
 *
 * | 令牌 | 结果 |
 * |---|---|
 * | `api_key`（65 字符，`bot/models/configs` 下发）| **401 `API_KEY_DISABLED`** |
 * | `modelBearerToken`（155 字符 JWT）| **200 + 正常回复** |
 *
 * ⇒ 上游**已停用 api_key 这条鉴权腿**。
 *
 * ## 客户端真实流程（从 `app.asar` 逆向）
 *
 * ```js
 * const fetchModelBearerToken = async (session) => {
 *   const path = "auth/bearer-token";
 *   const response = await requestWithTimeout(new URL(path, options.authBaseUrl), {
 *     method: "POST",
 *     headers: { Accept: "application/json", Cookie: cookieHeader(session) }
 *   });
 *   const modelBearerToken = payload.data?.modelBearerToken;
 *   if (!isAstronModelBearerJwt(modelBearerToken)) throw ...
 * }
 * ```
 *
 * 本仓此前**只**走 `bot/models/configs` 拿 api_key，从未请求这个端点 ⇒ 必然 401。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  astudioChatHeaders,
  type AstudioCredential,
} from '../../src/astudio.js'
import { ASTUDIO } from '../../src/astudio-product.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '..', '..')

/** 剥掉注释（避免注释里的字样让断言假命中 —— 本仓记过这条教训）。 */
function codeOnly(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !/^\s*\/\//.test(line))
    .join('\n')
}

function cred(extra: Partial<AstudioCredential>): AstudioCredential {
  return { access_token: 'API-KEY-OLD', ...extra }
}

describe('★★★ astudio 推理鉴权：JWT 优先（2026-12-02 修复）', () => {
  /**
   * ★★★ **核心判据**：有 JWT 时必须用它，不能用 api_key。
   *
   * ⚠️ 这是那个 401 的直接靶子：写成 `credential.access_token` 会让
   * web 登录的账号**恒 401**（实测）。
   */
  it('★★★ 有 model_bearer_token ⇒ Authorization 用它，不用 access_token', () => {
    const headers = astudioChatHeaders(
      cred({ access_token: 'API-KEY-OLD', model_bearer_token: 'JWT-NEW' }),
      ASTUDIO,
    )
    expect(headers.Authorization, '★★★ 必须用 JWT').toBe('Bearer JWT-NEW')
    expect(headers.Authorization).not.toContain('API-KEY-OLD')
  })

  it('★ 没有 model_bearer_token ⇒ 退回 access_token（老凭据兼容）', () => {
    const headers = astudioChatHeaders(cred({ access_token: 'API-KEY-OLD' }), ASTUDIO)
    expect(headers.Authorization, '老凭据（本字段出现前登录的）必须仍能工作').toBe('Bearer API-KEY-OLD')
  })

  /**
   * ⚠️ 上游偶发下发空串（本仓已记过 `api_key:""` 的形态）。
   * 空串当令牌会必然 401，且错误形态与「凭据缺失」同形 ⇒ 必须退回兜底。
   */
  it('★★ model_bearer_token 是空串/空白 ⇒ 退回 access_token', () => {
    for (const blank of ['', '   ', '\t\n']) {
      const headers = astudioChatHeaders(
        cred({ access_token: 'API-KEY-OLD', model_bearer_token: blank }),
        ASTUDIO,
      )
      expect(headers.Authorization, `空串（${JSON.stringify(blank)}）不得当令牌`).toBe('Bearer API-KEY-OLD')
    }
  })

  it('★ 其余头保持不变（X-Account-Id / clientType / studioVersion）', () => {
    const headers = astudioChatHeaders(
      cred({ access_token: 'K', model_bearer_token: 'J', account_id: 'ACC' }),
      ASTUDIO,
    )
    expect(headers['X-Account-Id']).toBe('ACC')
    expect(headers.clientType).toBe(ASTUDIO.clientType)
    expect(headers.studioVersion).toBe(ASTUDIO.studioVersion)
    expect(headers.Accept).toBe('application/json')
  })
})

describe('★★★ 登录/刷新链必须真的去取 JWT', () => {
  const oauth = codeOnly(readFileSync(join(REPO, 'src', 'astudio-oauth.ts'), 'utf8'))
  const auth = codeOnly(readFileSync(join(REPO, 'src', 'astudio-auth.ts'), 'utf8'))

  /**
   * ★★★ **JWT 端点必须被定义且真的被请求**。
   *
   * 漏掉这条 ⇒ 登录后 `model_bearer_token` 永远为空 ⇒ 对话回到 401，
   * 而所有既有测试仍会绿（它们只关心 api_key 链路）。
   */
  it('★★★ 定义了 /auth/bearer-token 端点', () => {
    expect(oauth, '必须定义 ASTUDIO_BEARER_TOKEN_PATH').toMatch(
      /ASTUDIO_BEARER_TOKEN_PATH\s*=\s*['"]\/auth\/bearer-token['"]/,
    )
  })

  it('★★★ web 登录（completeAstudioLogin）会请求该端点', () => {
    /**
     * ⚠️⚠️ **不能只断言「文件里出现了这个常量名」** —— 变异实测：
     * 把 `let modelBearerToken: string | undefined;` 改成
     * `const modelBearerToken = undefined` 后，常量名**仍在文件里**（被下面的
     * fetch 调用引用）⇒ 旧断言**全绿**，而登录实际上永远拿不到 JWT。
     *
     * ⇒ 判据必须是「**真的把响应赋给了变量**」：断言 `modelBearerToken = trimmed`
     * 这条赋值存在，且 `fetch` 的目标是 bearer-token 端点。
     */
    expect(oauth, '★★★ 必须真的请求 bearer-token 端点').toMatch(
      /fetcher\(\s*`\$\{authBaseUrl\}\$\{ASTUDIO_BEARER_TOKEN_PATH\}`/,
    )
    expect(oauth, '★★★ 必须把响应里的值赋给 modelBearerToken').toMatch(
      /modelBearerToken\s*=\s*trimmed/,
    )
    expect(oauth, '★★ 必须读 data.modelBearerToken 字段').toMatch(
      /data\?\.modelBearerToken/,
    )
    /**
     * ⚠️⚠️ **声明必须是 `let`，不能是 `const ... = undefined`**（2026-12-02 变异实测）。
     *
     * 把 `let modelBearerToken: string | undefined;` 改成
     * `const modelBearerToken: string | undefined = undefined;` 后：
     * - 常量名仍在（被下面的 fetch 引用）⇒ 弱断言全绿；
     * - `modelBearerToken = trimmed` 那行**字面量也仍在**（TypeScript 语法错误
     *   只在编译期报，源码文本断言看不见）⇒ 仍然全绿；
     * - 而运行时**永远拿不到 JWT** ⇒ 对话回到 401。
     *
     * ⇒ 必须直接钉住声明形态。
     */
    expect(oauth, '★★★ 声明必须是 let（const+undefined 会让赋值静默失效）').toMatch(
      /let modelBearerToken: string \| undefined;/,
    )
    expect(oauth, '★★★ 不得写成 const ... = undefined').not.toMatch(
      /const modelBearerToken[^;]*=\s*undefined/,
    )
  })

  it('★★★ 刷新链（fetchAuthoritativePick）也会重取 JWT', () => {
    expect(auth, '★★ 必须有 refreshModelBearerToken 方法').toMatch(
      /private async refreshModelBearerToken\(/,
    )
    expect(auth, '★★ 方法内必须真的请求该端点').toMatch(
      /\$\{ASTUDIO_BEARER_TOKEN_PATH\}/,
    )
    /**
     * ⚠️⚠️ 变异实测：把 `await this.refreshModelBearerToken(cookie)` 改成
     * `undefined as string | undefined` 后，方法定义**仍在文件里** ⇒
     * 旧断言全绿，而刷新实际上永不重取 JWT。
     * ⇒ 必须断言**调用点**存在。
     */
    expect(auth, '★★★ 必须真的调用该方法（不是只定义）').toMatch(
      /await this\.refreshModelBearerToken\(cookie\)/,
    )
    expect(auth, '★★ 取到的值必须写进 model_bearer_token').toContain('model_bearer_token: freshBearer')
  })

  /**
   * ★★ **JWT 必须是三段式**（与客户端 `isAstronModelBearerJwt` 同源）。
   *
   * 只判非空会把上游偶发下发的错误串当令牌 ⇒ 对话恒 401 且无从归因。
   */
  it('★★ JWT 校验必须是三段式（不是只判非空）', () => {
    /** 登录路径与刷新路径各有一处校验。 */
    const checks = [
      ...oauth.matchAll(/split\('\.'\)\.length\s*===\s*3/g),
      ...auth.matchAll(/split\('\.'\)\.length\s*===\s*3/g),
    ]
    expect(checks.length, '登录与刷新两条路径都必须校验 JWT 形状').toBeGreaterThanOrEqual(2)
  })

  /**
   * ★★ **磁盘路径也要写上该字段**。
   *
   * `astudioCredentialFromSessionFile` 的 `access_token` 本来就是 JWT，
   * 但显式写上 `model_bearer_token` 才能让「JWT 优先」在两条路径上都成立，
   * 不依赖「字段恰好相等」这个隐含事实。
   */
  it('★★ 磁盘路径也写 model_bearer_token', () => {
    const src = codeOnly(readFileSync(join(REPO, 'src', 'astudio.ts'), 'utf8'))
    expect(src, '磁盘路径必须写该字段').toMatch(/model_bearer_token:\s*accessToken/)
  })
})

describe('★★ 错误码判据：API_KEY_DISABLED 不得一律判成「客户端过旧」', () => {
  const src = codeOnly(readFileSync(join(REPO, 'src', 'astudio.ts'), 'utf8'))

  /**
   * ⚠️ 实测：同一个 `API_KEY_DISABLED` 有两种含义。
   *
   * | message | 真实含义 |
   * |---|---|
   * | `Please upgrade to the latest version` | 客户端过旧 |
   * | `你的账号因违反平台使用规范已被封禁` | 账号被封禁 |
   *
   * 本仓只按 code 判成 `client-outdated` ⇒ 后者会被误导成「去升级客户端」。
   * 本次修好 JWT 后，正常用户不再走到这里；但**真被封禁**的用户仍需要正确文案。
   */
  it('★ API_KEY_DISABLED 仍是独立档（不被兜成 auth）', () => {
    expect(src).toMatch(/\[['"]API_KEY_DISABLED['"],\s*['"]client-outdated['"]\]/)
  })
})
