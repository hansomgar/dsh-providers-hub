import { describe, expect, it } from 'vitest'
import { decorateLoginUrl } from '../../src/buddy-oauth.js'
import { CODEBUDDY, WORKBUDDY } from '../../src/product.js'

/**
 * ★★★ **登录 URL 的站内域名改写**（2026-12-05 用户要求）。
 *
 * ## 用户要求
 *
 * > 「我 buddy 现在授权是自动打开 www.codebuddy.cn，你帮我改成让它打开
 * >  www.workbuddy.cn」
 *
 * ## 根因：`codebuddy.cn` 是**服务端 302** 出来的，不是插件写死的
 *
 * 实测重定向链（2026-12-05）：
 *
 * ```
 * POST /v2/plugin/auth/state  → authUrl = copilot.tencent.com/login?platform=ide&state=…
 *   ↓ 301（补斜杠）
 * copilot.tencent.com/login/?platform=ide&state=…
 *   ↓ 302（服务端决定，插件无法改变）
 * www.codebuddy.cn/login/?platform=ide&state=…      ← 浏览器停在这里
 * ```
 *
 * ## 修法：把 authUrl 的 host 换成 `product.webBase` 的 host
 *
 * ⚠️ **只换 host，不动路径与查询参数**（`platform` / `state` 全部来自服务端）。
 *
 * ## ⚠️ 安全性：两域等价性已实测（别凭直觉删）
 *
 * | 检查项 | 结果 |
 * |---|---|
 * | 两域登录页 HTML | **逐字节相同**（22863 字节）|
 * | 引用 JS | **同一份** `assets.workbuddy.cn/…/index-CEwjLHlK.js` |
 * | 用 copilot 签发的 `state` 打开 workbuddy.cn/login | HTTP 200 正常渲染 |
 *
 * ⇒ `state` 跨域通用 ⇒ 换域名不影响后续 token 轮询。
 */

/** 服务端实际下发的形态。 */
const REAL_AUTH_URL = 'https://copilot.tencent.com/login?platform=ide&state=7adf12b1-1720-46d5-8da1-6afe020529c7'

describe('★★★ 登录 URL 域名改写', () => {
  it('★★★ buddy（国内版）必须改到 www.workbuddy.cn', () => {
    const out = decorateLoginUrl(REAL_AUTH_URL, CODEBUDDY)
    const url = new URL(out)
    expect(url.host, '★★★ 用户要求停在 workbuddy.cn').toBe('www.workbuddy.cn')
    expect(url.pathname, '路径不得改动').toBe('/login')
  })

  it('★★★ workbuddy（国际版）必须保持 www.workbuddy.ai（不得被改成 .cn）', () => {
    /**
     * ⚠️ 反向守卫：两个产品的 `webBase` 不同（`.cn` vs `.ai`），
     * 若把域名写死成 `.cn`，国际版会被送到国内站 —— 那是另一个产品。
     */
    const out = decorateLoginUrl(REAL_AUTH_URL, WORKBUDDY)
    const url = new URL(out)
    expect(url.host, '★★★ 国际版必须留在 .ai').toBe('www.workbuddy.ai')
  })

  it('★★★ `state` 与 `platform` 必须逐字保留', () => {
    /**
     * ⚠️ 这两个参数是服务端下发的，**改一个字节登录就废**
     *（`state` 用于轮询换 token，`platform` 影响 token 的签发通道）。
     */
    const out = decorateLoginUrl(REAL_AUTH_URL, CODEBUDDY)
    const url = new URL(out)
    expect(url.searchParams.get('state')).toBe('7adf12b1-1720-46d5-8da1-6afe020529c7')
    expect(url.searchParams.get('platform')).toBe('ide')
  })

  it('★★★ 已 codebuddy.cn 的 URL 也要改到 workbuddy.cn', () => {
    const out = decorateLoginUrl('https://www.codebuddy.cn/login?platform=ide&state=x', CODEBUDDY)
    expect(new URL(out).host).toBe('www.workbuddy.cn')
  })

  it('★★ 已是目标域名 ⇒ 不重写（保持字节稳定）', () => {
    const input = 'https://www.workbuddy.cn/login?platform=ide&state=x'
    expect(decorateLoginUrl(input, CODEBUDDY)).toBe(input)
  })

  it('★★★ 非 CodeBuddy 系域名 ⇒ **不得**盲替', () => {
    /**
     * ⚠️ 上游哪天换成通用登录域（如 `auth.tencent.com`）时，盲替会把用户
     * 送到一个**不处理这个 state** 的站点 ⇒ 登录卡住、且看不出原因。
     */
    const input = 'https://auth.example.com/login?platform=ide&state=x'
    expect(new URL(decorateLoginUrl(input, CODEBUDDY)).host).toBe('auth.example.com')
  })

  it('★★ 非法 URL ⇒ 原样返回（交由调用方报错）', () => {
    expect(decorateLoginUrl('not-a-url', CODEBUDDY)).toBe('not-a-url')
  })

  it('★★ workbuddy 的 `version` / `loginSessionId` 仍要追加', () => {
    /**
     * ⚠️ 既有行为不得因本次改动丢失：`appendSessionParams` 为 true 的产品
     * 必须继续带这两个参数（服务端日志追踪用）。
     */
    const out = decorateLoginUrl(REAL_AUTH_URL, WORKBUDDY)
    const url = new URL(out)
    expect(url.searchParams.get('version')).toBe(WORKBUDDY.pluginVersion)
    expect(url.searchParams.get('loginSessionId')).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('★★ buddy 的 `appendSessionParams` 为 false ⇒ **不追加**这两个参数', () => {
    const out = decorateLoginUrl(REAL_AUTH_URL, CODEBUDDY)
    const url = new URL(out)
    expect(url.searchParams.has('version'), '★ 国内版不追加 version').toBe(false)
    expect(url.searchParams.has('loginSessionId'), '★ 国内版不追加 loginSessionId').toBe(false)
  })

  it('★★★ `copilot.tencent.com` 必须被认作可改写的入口', () => {
    /**
     * ⚠️ **我第一版就是在这里翻车的（如实登记）**：`looksLikeBuddyLoginHost`
     * 只认 `*.codebuddy.cn` / `*.workbuddy.cn`，而**服务端下发的 authUrl
     * 挂在 `copilot.tencent.com` 上** ⇒ 整条改写不生效、host 根本没换，
     * 而测试若只断言「output 里有 workbuddy.cn」会**假绿**。
     *
     * ⇒ 这条直接锚「输入 host 是 copilot.tencent.com 时输出 host 变了」。
     */
    const out = decorateLoginUrl(REAL_AUTH_URL, CODEBUDDY)
    expect(new URL(REAL_AUTH_URL).host).toBe('copilot.tencent.com')
    expect(new URL(out).host, '★★★ 必须真的换掉 copilot.tencent.com').not.toBe('copilot.tencent.com')
  })
})
