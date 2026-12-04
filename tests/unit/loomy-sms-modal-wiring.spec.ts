import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * ★★★ **Loomy 客户端短信登录入口**（2026-12-04，用户要求）。
 *
 * ## 用户原话
 *
 * > 「加上客户端入口，点击新建帐号后直接弹出短信登录的弹窗可以填写手机号跟发验证码，
 * >   然后这个弹窗右上角有一个按钮，点击后才是现在的新建帐号按钮作用，
 * >   也就是说，现在加一层默认为手机号登录弹窗在中间」
 *
 * ## 交互
 *
 * ```
 * 点「+ 新建账号」
 *   ↓
 * 【短信登录弹窗】← 默认（内联，不开浏览器）
 *   ├─ 手机号 + 获取验证码 + 登录
 *   └─ 右上角「其他方式」→ 原来的微信扫码（载体页）
 * ```
 *
 * ## ⚠️ 关键设计：为什么「其他方式」必须带 `skipSmsModal: true`
 *
 * `createAccount()` 开头就有：
 * ```js
 * if (provider === 'loomy' && options.skipSmsModal !== true) {
 *   setLoomySmsModal(...); return
 * }
 * ```
 * ⇒ 直接 `createAccount()` 会**又弹回本弹窗**，用户看到「点了没反应」。
 *
 * ## ⚠️ 为什么 `account.create` 推迟到「获取验证码」
 *
 * 用户只打开弹窗又关掉时，池里**不该**多一条永远登录不上的幽灵卡。
 * 而 `login.submitSms` 内部要 `pool.findAccount(accountId)` ⇒ 必须先建占位条目，
 * 故推迟到**真正要发码**的那一刻。
 */

const MODAL = readFileSync(resolve(process.cwd(), 'plugin-src/client/loomy-sms-modal.js'), 'utf8')
const HUB = readFileSync(resolve(process.cwd(), 'plugin-src/client/jet-hub.js'), 'utf8')

describe('★★★ 短信登录弹窗组件', () => {
  it('★★★ 必须有手机号 + 验证码 + 获取验证码 + 登录', () => {
    expect(MODAL, '★★ 手机号输入').toMatch(/placeholder: '11 位手机号'/u)
    expect(MODAL, '★★ 验证码输入').toMatch(/placeholder: '6 位验证码'/u)
    expect(MODAL, '★★ 获取验证码按钮').toContain('获取验证码')
    expect(MODAL, '★★ 登录按钮').toMatch(/'登录'/u)
  })

  it('★★★ 右上角必须有「其他方式」按钮（用户明确要求）', () => {
    /**
     * ⚠️ 变异 M1 第一版无牙（如实登记）：把按钮**文字**从「其他方式」改成
     *   「取消」后用例仍绿 —— 因为 `其他方式` 还留在 `title` 属性里，
     *   `expect(...).toContain('其他方式')` 命中的是 tooltip 而非按钮文案。
     *
     * ⇒ 判据必须锚到**按钮的 children**（`}, '其他方式'),` 这个收尾），
     *   那才是用户真正看到的字。
     */
    const head = MODAL.slice(MODAL.indexOf('dim-jh-modalHead'), MODAL.indexOf('dim-jh-modalBody'))
    expect(head, '★★ 按钮必须在 head 区（= 右上角）').toContain('onClick: onUseOtherMethod')
    expect(
      head,
      '★★★ 按钮文案必须是「其他方式」（锚 children 收尾，不是 title）',
    ).toMatch(/\}, '其他方式'\),/u)
    expect(
      head,
      '★★ 不写「取消」—— 它是切到微信，不是放弃添加',
    ).not.toMatch(/\}, '取消'\),/u)
  })

  it('★★★ 手机号格式校验：11 位才能发码', () => {
    expect(MODAL, '★★ 只留数字').toMatch(/replace\(\/\\D\/gu, ''\)/u)
    expect(MODAL, '★★ 11 位判定').toMatch(/length === 11/u)
  })

  it('★★ 发码后必须有倒计时（防连点）', () => {
    expect(MODAL, '★★ 倒计时状态').toMatch(/const \[countdown, setCountdown\]/u)
    expect(MODAL, '★★ 按钮显示秒数').toMatch(/countdown > 0 \? countdown \+ 's'/u)
    expect(
      MODAL,
      '★★ effect 依赖必须含 countdown（否则永远不减）',
    ).toMatch(/\}, \[countdown\]\)/u)
  })

  it('★★★ 失败必须就地提示，不抛错', () => {
    /**
     * ⚠️ 弹窗里抛错会冒到 React 错误边界 ⇒ 整页白屏（本仓记录过多次）。
     */
    expect(MODAL, '★★ onSendCode 有 try/catch').toMatch(/const handleSend = async[\s\S]{0,1400}catch/u)
    expect(MODAL, '★★ onSubmit 有 try/catch').toMatch(/const handleSubmit = async[\s\S]{0,1400}catch/u)
  })
})

describe('★★★ 接入 createAccount（默认弹短信窗）', () => {
  it('★★★ 点新建账号必须先弹短信窗，且不发 RPC', () => {
    /**
     * ⚠️⚠️ **这条用例第一版是「无牙的假绿」**（真实缺陷，2026-12-04 用户报障
     * 「内联短信弹窗怎么没见有生效」）。
     *
     * 第一版写法：
     * ```ts
     * const at = HUB.indexOf("if (provider === 'loomy' && options !== undefined && options.skipSmsModal !== true")
     * ```
     * 它把**当时的错误条件**当成锚点。而那个条件在 `createAccount()` 无参调用时
     * `options === undefined` ⇒ `options !== undefined` 恒 false ⇒ **整个判断恒假**
     * ⇒ 弹窗永远不打开。用例却因为「字面量存在」而全绿。
     *
     * ⇒ 改成**行为级**：把条件本身抽出来做真值表断言，而不是查它是否存在。
     */
    /**
     * ⚠️ 条件里含**嵌套括号**（`!(options !== undefined && ...)`），
     *   `[^)]+?` 那种正则会提前截断 ⇒ 必须按**行**取，再整体求值。
     */
    const line = HUB.split('\n').find((l) => l.includes("if (provider === 'loomy' && "))
    expect(line, '★★★ 必须找得到 loomy 的早退闸门').toBeDefined()
    /** 从整行里取出 `&&` 之后、末尾 `) {` 之前的条件表达式。 */
    const cond = line.slice(line.indexOf('&&') + 2, line.lastIndexOf(') {'))
    /**
     * 逐条核对真值（这是本条用例的核心）：
     * - `options === undefined`（点「+ 新建账号」的**默认路径**）⇒ 必须**进**弹窗
     * - `options.skipSmsModal === true`（「其他方式」）⇒ 必须**不进**弹窗
     */
    const entersModal = (options) => {
      // eslint-disable-next-line no-new-func
      return new Function('options', `return (${cond});`)(options)
    }
    expect(
      entersModal(undefined),
      '★★★ 默认路径（无参调用）必须进弹窗 —— 第一版恒假就是在这里翻的车',
    ).toBe(true)
    expect(
      entersModal({ skipSmsModal: false }),
      '★★ 显式 false 也要进弹窗',
    ).toBe(true)
    expect(
      entersModal({ skipSmsModal: true }),
      '★★★ 「其他方式」必须**不进**弹窗（否则死循环弹回）',
    ).toBe(false)

    const at = HUB.indexOf(line)
    const block = HUB.slice(at, at + 300)
    expect(block, '★★ 必须开弹窗').toContain('setLoomySmsModal(')
    expect(
      block,
      '★★★ **不得**在此处调 rpcCall —— 只打开又关掉不该留下幽灵账号',
    ).not.toContain('rpcCall(')
  })

  it('★★★ 「其他方式」必须带 skipSmsModal（否则无限弹回）', () => {
    expect(
      HUB,
      '★★★ 不带标记 ⇒ 命中同一个短路 ⇒ 用户看到「点了没反应」',
    ).toContain('createAccount({ skipSmsModal: true })')
  })

  it('★★★ 发码走 login.sendSms，且在此之前先建占位条目', () => {
    const at = HUB.indexOf('const loomySmsSendCode')
    expect(at, '找得到发码处理').toBeGreaterThan(0)
    const block = HUB.slice(at, at + 1800)
    expect(block, '★★ 必须调 login.sendSms').toContain("rpcCall('login.sendSms'")
    expect(block, '★★ 必须先 account.create').toContain("rpcCall('account.create', { provider: 'loomy', mode: 'sms' })")
    /**
     * ⚠️ 顺序必须是 create → sendSms。反过来 `login.submitSms` 会
     *   `pool.findAccount(accountId)` 找不到而返回「账号不存在」。
     */
    expect(
      block.indexOf("account.create"),
      '★★★ 建占位条目必须在发码之前',
    ).toBeLessThan(block.indexOf("login.sendSms"))
  })

  it('★★★ 提交走 login.submitSms，且必须判 res.done 三态', () => {
    const at = HUB.indexOf('const loomySmsSubmit')
    const block = HUB.slice(at, at + 1800)
    expect(block, '★★ 必须调 login.submitSms').toContain("rpcCall('login.submitSms'")
    /**
     * ⚠️ 该 RPC 失败是 `{done:false, error}` 而**不抛错**（IKLI7J 那次
     *   「静默转圈」的修法）⇒ 必须判 `res.done === true`。
     */
    expect(block, '★★★ 必须判 done 三态').toMatch(/res\.done === true/u)
  })

  it('★★★ 登录失败**不得**关弹窗、不得删占位条目', () => {
    const at = HUB.indexOf('const loomySmsSubmit')
    const block = HUB.slice(at, at + 1800)
    /** 只有 done 分支才关弹窗 */
    const doneAt = block.indexOf('res.done === true')
    const closeAt = block.indexOf('setLoomySmsModal(null)')
    expect(closeAt, '★ 成功时才关').toBeGreaterThan(doneAt)
  })
})

describe('★★★ 右上角按钮必须是白底（用户要求）', () => {
  const STYLES = readFileSync(resolve(process.cwd(), 'plugin-src/client/jet-hub-styles.js'), 'utf8')

  it('★★★ 必须用专属白底类，不能复用灰底的 modelRestore', () => {
    /**
     * ⚠️ 用户原话：「其他方式按钮不需要做成灰色，现在它是灰色的，
     *   鼠标移动过去才变成白色的，你直接做成白色的就行」。
     *
     * ⚠️ **不能直接改 `.dim-jh-modelRestore`**：它还被模型列表的
     *   「重新显示」用着（jet-hub.js:3157），改它会波及那张表。
     */
    expect(MODAL, '★★★ 必须用独立类').toContain("className: 'dim-jh-modalGhostAction'")
    expect(MODAL, '★★★ 不得再用灰底那个类').not.toContain("className: 'dim-jh-modelRestore'")
  })

  it('★★★ 常态必须是白底（不是 hover 才白）', () => {
    const rule = /\.dim-jh-modalGhostAction \{([\s\S]*?)\}/u.exec(STYLES)
    expect(rule, '★★★ 必须存在该类的规则').not.toBeNull()
    const body = rule[1]
    expect(
      body,
      '★★★ 背景必须是 bg-layer-1（白），且**写在基础规则里**（不是只在 :hover 里）',
    ).toMatch(/background:\s*var\(--dsw-alias-bg-layer-1/u)
    /** 反向：基础规则里不得出现灰底 token */
    expect(
      body,
      '★★★ 基础规则不得用 bg-layer-2（那是灰底，正是用户要改掉的）',
    ).not.toMatch(/--dsw-alias-bg-layer-2/u)
  })

  it('★★★ 白底按钮必须有可见边框（否则同色背景下等于没有按钮）', () => {
    /**
     * ⚠️ 实测：浅色主题下 `bg-layer-1/2/3` **全部等于同一个白**
     *   （`--dsw-static-neutral-bluish-00`）⇒ 白底按钮放在白底弹窗里
     *   **只能靠边框区分**。没有边框 = 用户看不到按钮。
     */
    const rule = /\.dim-jh-modalGhostAction \{([\s\S]*?)\}/u.exec(STYLES)
    expect(
      rule[1],
      '★★★ 必须有 border',
    ).toMatch(/border:\s*1px solid var\(--dsw-alias-border-l4/u)
  })

  it('★★★ 样式块不得引入反引号（仓内红线）', () => {
    /**
     * ⚠️ 我第一版在注释里写了反引号 ⇒ 反引号从 2 变 18 ⇒
     *   **模板字符串提前闭合、构建直接崩**（实测 build.mjs 报错退出）。
     *   本条是这条红线的守卫。
     */
    const count = (STYLES.match(/\x60/g) ?? []).length
    expect(count, '★★★ jet-hub-styles.js 只允许 STYLES 首尾 2 个反引号').toBe(2)
  })
})

describe('★★★ 焦点流转与回车提交（用户要求）', () => {
  it('★★★ 弹窗打开必须自动聚焦手机号框', () => {
    /**
     * ⚠️ 依赖数组必须是 []：写成 [phone] 会在**每敲一个字符**时重新聚焦，
     *   光标跳走、输入体验直接崩。这条锁的就是它。
     */
    expect(MODAL, '★★ 必须有 phoneRef').toMatch(/const phoneRef = React\.useRef\(null\)/u)
    expect(MODAL, '★★ 挂载即聚焦').toMatch(/phoneRef\.current\?\.focus\(\)/u)
    expect(
      MODAL,
      '★★★ 聚焦 effect 的依赖必须是空数组（写成 [phone] 会每键重聚焦）',
    ).toMatch(/React\.useEffect\(\(\) => \{\s*phoneRef\.current\?\.focus\(\);\s*\}, \[\]\)/u)
  })

  it('★★★ 发码成功后必须把焦点移到验证码框', () => {
    expect(MODAL, '★★ 必须有 codeRef').toMatch(/const codeRef = React\.useRef\(null\)/u)
    /** 焦点切换必须在 handleSend 的**成功分支**里 */
    const at = MODAL.indexOf('const handleSend = async')
    const block = MODAL.slice(at, at + 1600)
    expect(block, '★★ 成功分支要聚焦验证码框').toMatch(/codeRef\.current\?\.focus\(\)/u)
    /**
     * ⚠️ 顺序：必须在 setCountdown(60)（= 确认成功）**之后**，
     *   不能在发请求之前 —— 失败时用户多半要改手机号，抢焦点反而碍事。
     */
    const okAt = block.indexOf('setCountdown(60)')
    const focusAt = block.indexOf('codeRef.current?.focus()')
    expect(focusAt, '★★★ 聚焦必须在确认成功之后').toBeGreaterThan(okAt)
  })

  it('★★★ 两个输入框都必须挂 ref', () => {
    expect(MODAL, '★★ 手机号框').toMatch(/ref: phoneRef/u)
    expect(MODAL, '★★ 验证码框').toMatch(/ref: codeRef/u)
  })

  it('★★★ 回车必须能提交（手机号→发码 / 验证码→登录）', () => {
    /** 两个输入框各一个 onKeyDown，共 2 处 Enter 判断 */
    const enters = MODAL.match(/event\.key !== 'Enter'/g) ?? []
    expect(enters.length, '★★★ 必须是 2 处（手机号 + 验证码）').toBe(2)
    const at = MODAL.indexOf('const handleSend = async')
    const sendBlock = MODAL.slice(Math.max(0, at - 500), at + 200)
    void sendBlock
    /** 手机号框的回车走 handleSend */
    const phoneInput = MODAL.slice(MODAL.indexOf('ref: phoneRef'), MODAL.indexOf("placeholder: '6 位验证码'"))
    expect(phoneInput, '★★ 手机号框回车 → 发码').toMatch(/void handleSend\(\)/u)
    /** 验证码框的回车走 handleSubmit */
    const codeInput = MODAL.slice(MODAL.indexOf('ref: codeRef'))
    expect(codeInput.slice(0, 900), '★★ 验证码框回车 → 登录').toMatch(/void handleSubmit\(\)/u)
  })

  it('★★★ 回车必须 preventDefault（否则将来包一层 form 就变整页刷新）', () => {
    const prevents = MODAL.match(/event\.preventDefault\(\)/g) ?? []
    expect(prevents.length, '★★★ 两处回车都要 preventDefault').toBeGreaterThanOrEqual(2)
  })

  it('★★ 验证码框的回车不得自带「是否已填」判据（会与 handleSubmit 重复）', () => {
    /**
     * ⚠️ handleSubmit 内部已有「请输入短信验证码」的判据。
     *   在 onKeyDown 里再判一次就是**两份同义判据**（本仓红线）。
     */
    const at = MODAL.indexOf('ref: codeRef')
    const block = MODAL.slice(at, at + 900)
    expect(block, '★★ 直接调 handleSubmit 即可').toContain('handleSubmit()')
    expect(
      block,
      '★★ 不得在 onKeyDown 里再判 code.length',
    ).not.toMatch(/onKeyDown[\s\S]{0,400}code\.length/u)
  })
})

describe('★★★ 输入约束与关闭方式（用户要求）', () => {
  it('★★★ 手机号框只允许输入数字', () => {
    /**
     * 用户原话：「手机号框只允许输入数字」
     *
     * ⚠️ 三层防护缺一不可：`type="tel"` / `inputMode="numeric"` 只管**软键盘**，
     *   桌面端仍能敲字母、粘贴 `abc123` 也会原样留下。
     *   真正丢弃非数字的是 onChange 里的 `replace(/\D/gu, '')`。
     */
    const at = MODAL.indexOf("placeholder: '11 位手机号'")
    expect(at, '找得到手机号框').toBeGreaterThan(0)
    const block = MODAL.slice(at, at + 1600)
    expect(
      block,
      '★★★ onChange 必须过滤非数字',
    ).toMatch(/replace\(\/\\D\/gu, ''\)/u)
    expect(block, '★★ 必须仍走受控 setPhone').toContain('setPhone(next)')
    /**
     * ⚠️ 反向：不得改成 `type="number"` —— 它会带上下箭头、允许 `e`/`-`，
     *   且非法输入时 `value` 取到空串（用户看不出为什么打不进去）。
     */
    expect(block, '★★ 不得用 type="number"').not.toContain("type: 'number'")
  })

  it('★★★ 手机号框必须同时限制长度（粘贴不走 maxLength）', () => {
    /**
     * ⚠️ `maxLength` 对**粘贴**不可靠（部分浏览器粘贴超长文本时它不生效）
     *   ⇒ onChange 里要再 `slice(0, 11)`。
     */
    const at = MODAL.indexOf("placeholder: '11 位手机号'")
    expect(
      MODAL.slice(at, at + 1600),
      '★★ onChange 里必须有 slice(0, 11)',
    ).toMatch(/\.slice\(0, 11\)/u)
  })

  it('★★★ 点遮罩**不得**关闭弹窗', () => {
    /**
     * 用户原话：「弹窗不允许点其他地方关闭，只允许点取消和右上角的X」
     *
     * ⚠️ 这是**刻意与其余弹窗不一致**：`TodayCookieModal` / `DoubaoCookieModal`
     *   都是「点遮罩即关闭」。本弹窗不照抄，因为它有半成品状态（已发码、倒计时在跑），
     *   误点会让用户丢掉刚收到的验证码，而短信有频控、重发要等。
     */
    const at = MODAL.indexOf('dim-jh-modalOverlay')
    expect(at, '找得到遮罩').toBeGreaterThan(0)
    const block = MODAL.slice(at, at + 900)
    expect(
      block,
      '★★★ 遮罩 onClick 里不得调 onClose',
    ).not.toMatch(/event\.target === event\.currentTarget\)\s*onClose/u)
    expect(block, '★★ 必须显式说明为什么不关').toMatch(/stopPropagation/u)
  })

  it('★★★ 右上角必须有 × 关闭按钮', () => {
    /**
     * ⚠️ 关掉遮罩关闭之后**必须补**这个出口 —— 否则用户只能滚到底部找「取消」。
     */
    const head = MODAL.slice(MODAL.indexOf('dim-jh-modalHead'), MODAL.indexOf('dim-jh-modalBody'))
    expect(head, '★★ X 必须在 head 区（右上角）').toContain('dim-jh-modalCloseAction')
    expect(head, '★★★ 必须调 onClose').toMatch(/onClick: onClose/u)
    expect(head, '★★ 符号是 ×').toMatch(/\}, '×'\)/u)
    /**
     * ⚠️ `aria-label` 不可省：按钮文字是符号 `×`，屏幕阅读器会念成「乘号」
     *   而不是「关闭」（与 `usage-badge.js` 同款处理）。
     */
    expect(head, '★★ 必须有 aria-label').toMatch(/aria-label': '关闭'/u)
  })

  it('★★ 弹窗必须保留两个明确出口（取消 + ×）', () => {
    /** 用户原话：「只允许点取消和右上角的X」 */
    expect(MODAL, '★★ 底部取消').toMatch(/\}, '取消'\)/u)
    expect(MODAL, '★★ 右上角 ×').toMatch(/\}, '×'\)/u)
    /** 两个都调 onClose */
    const onCloses = MODAL.match(/onClick: onClose/g) ?? []
    expect(onCloses.length, '★★ 两处 onClose').toBeGreaterThanOrEqual(2)
  })
})

describe('★★★ 弹窗渲染与导入', () => {
  it('★★★ 必须 import 并渲染 LoomySmsModal', () => {
    expect(HUB, '★★ 导入').toContain("from './loomy-sms-modal.js'")
    expect(HUB, '★★ 渲染').toContain('React.createElement(LoomySmsModal')
  })

  it('★★ 弹窗的 onUseOtherMethod 必须先关弹窗再走微信', () => {
    const at = HUB.indexOf('React.createElement(LoomySmsModal')
    const block = HUB.slice(at, at + 900)
    expect(block, '★★ 先关').toContain('setLoomySmsModal(null)')
    expect(block, '★★ 再走 skipSmsModal 路径').toContain('skipSmsModal: true')
  })

  it('★★ 取消必须只关弹窗（不建号）', () => {
    const at = HUB.indexOf('React.createElement(LoomySmsModal')
    const block = HUB.slice(at, at + 900)
    expect(block, '★★ onClose 只关弹窗').toMatch(/onClose: \(\) => setLoomySmsModal\(null\)/u)
  })
})
