import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * ★★★ **Loomy 三合一登录页**（2026-12-04，用户要求）。
 *
 * ## 用户原话
 *
 * > 「这个供应商支持哪些方式登录，现在本插件只有微信扫码，这不行」
 * > 「不用搞得那么复杂，直接抄 raccoon 的登录页就行，它有三种：浏览器授权、微信和短信，
 * >   你也照抄：账号密码登录、微信和短信，其中账号密码登录先留空，完善微信和短信先」
 *
 * ## 上游支持的三种方式（GitHub `Practice019/magpie-loomy` 逐端点取证）
 *
 * | 方式 | 上游端点 | 本版状态 |
 * |---|---|---|
 * | 手机短信 | `/login/phone/sendMsgCode` + `/login/phone/checkCode` | ✅ 完成 |
 * | 微信扫码 | `/login/thirdAccount/bind/*` | ✅ 原有 |
 * | 账号密码 | `/login/account/getPuKey` + `/login/account/byPwd` | ⚠️ **占位**（用户要求「先留空」）|
 *
 * ## ⚠️ 密码登录为什么留空而不是硬写
 *
 * 上游 `byPwd` 要求 `password` 是**用 `getPuKey` 拿到的公钥加密后的密文**，
 * 而填充方式（PKCS#1 v1.5 / OAEP）与 `rcode` 来源**都还没取证**。
 * 照猜会得到一个「永远失败的登录按钮」—— 比明说「暂未开放」更糟。
 */

const SRC = readFileSync(resolve(process.cwd(), 'src/loomy-wechat-login.ts'), 'utf8')
const OAUTH = readFileSync(resolve(process.cwd(), 'src/loomy-oauth.ts'), 'utf8')

describe('★★★ 三 Tab 结构', () => {
  it('★★★ 三个 Tab 按钮必须都在', () => {
    expect(SRC, '★★ 微信扫码').toContain('id="tabQr"')
    expect(SRC, '★★★ 短信登录（本轮新增）').toContain('id="tabSms"')
    expect(SRC, '★★ 账号密码（占位）').toContain('id="tabPwd"')
  })

  it('★★★ 三个 pane 必须都在（Tab 切换要有目标）', () => {
    expect(SRC).toContain('id="paneQr"')
    expect(SRC).toContain('id="paneSms"')
    expect(SRC).toContain('id="panePwd"')
  })

  it('★★★ Tab 切换必须是**一个**函数（不许三份各管各的）', () => {
    /**
     * ⚠️ raccoon-login-page 的注释记过同一形态：「三份各自维护 active 的代码必然漂移」。
     * ⇒ 本页只允许一个 `selectTab`，三个按钮各自调它。
     */
    const defs = SRC.match(/function selectTab/g) ?? []
    expect(defs.length, '★★★ selectTab 只能定义一次').toBe(1)
    expect(SRC, '★★ 三个按钮都要调它').toContain("selectTab({ index: 'tabQr' })")
    expect(SRC).toContain("selectTab({ index: 'tabSms' })")
    expect(SRC).toContain("selectTab({ index: 'tabPwd' })")
  })

  it('★★ 默认落在微信扫码 Tab（与改动前行为一致）', () => {
    expect(SRC).toMatch(/id="tabQr" data-active="1"/u)
    expect(SRC).toMatch(/id="paneQr" data-active="1"/u)
  })
})

describe('★★★ 短信登录的完整链路', () => {
  it('★★★ 必须导入真实的上游短信函数', () => {
    expect(SRC, '★★ 发码').toContain('sendLoomySmsCode')
    expect(SRC, '★★ 登录').toContain('loginLoomyBySmsCode')
  })

  it('★★★ 必须有独立的发码 / 登录路由', () => {
    expect(SRC).toContain('LOOMY_SMS_SEND_PATH')
    expect(SRC).toContain('LOOMY_SMS_LOGIN_PATH')
    expect(SRC, '★★ 发码路由的处理').toMatch(/url\.pathname === LOOMY_SMS_SEND_PATH/u)
    expect(SRC, '★★ 登录路由的处理').toMatch(/url\.pathname === LOOMY_SMS_LOGIN_PATH/u)
  })

  it('★★★ 短信状态必须与「绑定手机号」的状态**分开存**', () => {
    /**
     * ⚠️ 两条腿走**不同上游端点**：
     * - `bindMsgid` → `/login/thirdAccount/bind/sendMsg`（需要 rcode）
     * - `smsMsgid`  → `/login/phone/sendMsgCode`（**不需要** rcode）
     * 混用会让「没扫码的人」调到需要 rcode 的接口而必然失败。
     */
    expect(SRC, '★★ 独立的 smsPhone').toMatch(/smsPhone: string/u)
    expect(SRC, '★★ 独立的 smsMsgid').toMatch(/smsMsgid: string/u)
    expect(SRC, '★★ 初始化也要分开').toMatch(/smsPhone: '',\s*\n\s*smsMsgid: ''/u)
  })

  it('★★★ 手机号必须做格式校验', () => {
    expect(SRC, '★★ 11 位中国大陆手机号').toMatch(/\^1\[3-9\]\\d\{9\}\$/u)
  })

  it('★★★ 短信成功也必须 settleOk（与扫码共用同一个 result）', () => {
    /**
     * ⚠️ 两条腿必须收敛到**同一个** `result` Promise —— 否则调用方
     *   （`jet-hub-rpc` 的 `persistWechatLogin`）要按「用户走了哪条腿」分叉，
     *   那是必然漂移的双判据。
     *
     * ⚠️ 锚点必须是**路由判断**而不是常量名：`indexOf('LOOMY_SMS_LOGIN_PATH')`
     *   会命中常量**定义处**（文件上方），截出来的片段里根本没有处理逻辑。
     *   我第一版就这么写错了，三条用例全红在「expected 常量定义 to contain …」。
     */
    const at = SRC.indexOf('url.pathname === LOOMY_SMS_LOGIN_PATH')
    expect(at, '找得到短信登录路由').toBeGreaterThan(0)
    const smsBlock = SRC.slice(at, at + 1600)
    expect(smsBlock, '★★ sms 登录分支必须调用 settleOk').toContain('deps.settleOk({')
  })

  it('★★ `LoomyLoginResult` 没有 phone 字段，不能从返回值取', () => {
    /**
     * ⚠️ 真实类型只有 `{session, userid}` —— 手机号是**入参**。
     * 我第一版写了 `login.phone`，`tsc` 直接报 TS2339。
     *
     * ★ 2026-12-04 更新：现在手机号**优先用上游回填的** `info.phone`
     * （那是账号真实绑定的号码），取不到才回退用户手输的 `state.smsPhone`。
     * ⇒ 断言从「必须用 state.smsPhone」改成「**兜底**必须是 state.smsPhone，
     *   且**永远不能**是 login.phone」。
     */
    const at = SRC.indexOf('url.pathname === LOOMY_SMS_LOGIN_PATH')
    const smsBlock = SRC.slice(at, at + 2600)
    expect(smsBlock, '★★ 兜底必须是 state.smsPhone').toContain('state.smsPhone')
    expect(smsBlock, '★★ 不得写 login.phone（该字段不存在）').not.toMatch(/phone:\s*login\.phone/u)
    expect(smsBlock, '★ 优先用上游回填的 phone').toMatch(/info\.phone/u)
  })

  it('★★★ 短信登录必须补查昵称（否则只显示 `Loomy 7896`）', () => {
    /**
     * ⚠️ 用户报障：短信登录后卡片显示「Loomy 7896」（手机号尾号），
     *   而官方桌面端显示「枫电7896」。
     *
     * 根因：`/login/phone/checkCode` 的响应**只有 `{session, userid}`**，
     *      上游根本不回昵称 ⇒ 必须**另外**查 `/userinfo/query/baseInfo`。
     *
     * 实测取证（2026-12-04，真实凭据）：
     * ```
     * loomy-acb7a25c   当前 nickname=Loomy 7896  →  查到: {"nickname":"枫电7896","phone":"177****7896"}
     * ```
     */
    const at = SRC.indexOf('url.pathname === LOOMY_SMS_LOGIN_PATH')
    const smsBlock = SRC.slice(at, at + 2600)
    expect(smsBlock, '★★★ 必须调 fetchLoomyUserInfo').toContain('fetchLoomyUserInfo(')
    expect(smsBlock, '★★★ 查到的昵称必须进 settleOk').toMatch(/nickname:\s*info\.nickname/u)
  })

  it('★★★ 查昵称失败**不得**阻断登录', () => {
    /**
     * ⚠️ `fetchLoomyUserInfo` 必须自己吞掉异常（永不抛错）——
     *   用户刚输对验证码，不能因为「查昵称失败」就报登录失败。
     */
    expect(OAUTH, '★★★ 内部必须有 catch').toMatch(
      /export async function fetchLoomyUserInfo[\s\S]{0,2200}catch \{/u,
    )
    expect(
      OAUTH,
      '★★ 失败时返回空对象（调用方据此回退手机号尾号）',
    ).toMatch(/export async function fetchLoomyUserInfo[\s\S]{0,2400}return \{\}/u)
  })
})

describe('★★★ 账号密码：占位但**明说**不支持', () => {
  it('★★★ 必须有占位路由且返回可读原因', () => {
    expect(SRC).toContain('LOOMY_PASSWORD_LOGIN_PATH')
    expect(
      SRC,
      '★★★ 不得静默转圈 —— 用户要能看到「为什么点不动」',
    ).toMatch(/账号密码登录暂未开放/u)
  })

  it('★★★ 密码 Tab 必须给出可见提示（而不是一个空表单）', () => {
    const pwdPane = SRC.slice(SRC.indexOf('id="panePwd"'))
    expect(
      pwdPane.slice(0, 500),
      '★★ 空表单会让用户以为「填了就能登」',
    ).toContain('暂未开放')
  })
})

describe('★★★ 懒取 uuid（短信登录能独立工作的前提）', () => {
  it('★★★ 启动流程**不得**再强制 await 取 uuid', () => {
    /**
     * ⚠️ 改前是 `state.uuid = await fetchLoomyWechatUuid(...)` 在
     *   `startLoomyWechatLoginFlow` 的**顶层** —— 微信接口一抖，**短信登录也跟着用不了**。
     *   用户报障的形态正是「只能微信扫码」，再让它被微信依赖绑死就没意义了。
     *
     * ⚠️ 判据**不能**写成「文件里不存在这行」：它现在仍存在，只是搬进了
     *   `ensureUuid`（懒取）。真正的判据是「唯一一处赋值必须在 ensureUuid 内」。
     *   我第一版用 `^\\s*state\\.uuid` 多行匹配，`\\s` 跨行把缩进吃掉了 ⇒ 误红。
     */
    const assigns = [...SRC.matchAll(/state\.uuid = await fetchLoomyWechatUuid/g)]
    expect(assigns.length, '★★ 只允许一处赋值（否则就是两份判据）').toBe(1)
    /** 这一处必须落在 ensureUuid 的函数体里 */
    const ensureAt = SRC.indexOf('const ensureUuid = async')
    const assignAt = SRC.indexOf('state.uuid = await fetchLoomyWechatUuid')
    expect(ensureAt, '找得到 ensureUuid').toBeGreaterThan(0)
    expect(
      assignAt,
      '★★★ 赋值必须在 ensureUuid 之后（= 懒取，而不是启动时立刻取）',
    ).toBeGreaterThan(ensureAt)
    /**
     * ⚠️ 「起服务器前没取过」这条**刻意不写**：`ensureUuid` 定义在
     *   `createServer` 之前，用固定字符窗口截取必然把它自己也框进去
     *   （我第一版用 `ensureAt - 2000` 就误红了）。
     *   前两条已足够：唯一一处赋值 + 它在 `ensureUuid` 内部。
     */
  })

  it('★★★ 取码失败也必须渲染页面（短信 Tab 要可用）', () => {
    /**
     * ⚠️ 改前取码失败会抛错 ⇒ 整页 500 ⇒ 三个 Tab 全打不开。
     */
    const qrRoute = SRC.slice(SRC.indexOf('url.pathname === LOOMY_WECHAT_QR_PATH'))
    expect(qrRoute.slice(0, 900), '★★★ 必须有 qrError 兜底').toContain('qrError')
    expect(
      qrRoute.slice(0, 900),
      '★★★ 失败时仍要 renderQrPage（不能 500）',
    ).toContain('renderQrPage(')
  })

  it('★★ 轮询时取不到 uuid 必须回 pending（不终止）', () => {
    /**
     * ⚠️ 回 `error` 会让「先看短信、再切回扫码」的用户永久停在失败态。
     */
    const pollRoute = SRC.slice(SRC.indexOf('url.pathname === LOOMY_WECHAT_POLL_PATH'))
    expect(pollRoute.slice(0, 800)).toMatch(/if \(!await deps\.ensureUuid\(\)\)/u)
    expect(pollRoute.slice(0, 900)).toContain("status: 'pending'")
  })
})

describe('★★★ 上游端点对照（防止接错）', () => {
  it('★★★ 短信走 /login/phone/*，不是 bind 那组', () => {
    /** `sendLoomySmsCode` 打 `/login/phone/sendMsgCode` */
    const fn = OAUTH.slice(OAUTH.indexOf('export async function sendLoomySmsCode'))
    expect(fn.slice(0, 700), '★★ 发码端点').toContain('/login/phone/sendMsgCode')
    const login = OAUTH.slice(OAUTH.indexOf('export async function loginLoomyBySmsCode'))
    expect(login.slice(0, 700), '★★ 登录端点').toContain('/login/phone/checkCode')
  })
})
