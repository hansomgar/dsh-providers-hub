/**
 * 真机渲染验证：弹窗「只在账号列表滚动」是否真的成立。
 *
 * ## 为什么必须做这个（而不是只看源码/产物）
 *
 * 我已经**两次**「源码与产物核查全绿，但视觉是错的」：
 * 1. 全局 `> * { flex: none }` ⇒ 内容被裁切（用户报障「不出现下拉条」）；
 * 2. `overflow: hidden` + `flex: 1` ⇒ 下拉框被压塌（用户报障「样式变了」）。
 *
 * 两次的产物断言都通过了 —— 因为**布局是浏览器算的，不是源码字符串决定的**。
 * 静态断言只能证明「规则写对了」，不能证明「渲染出来是对的」。
 *
 * ## 做法
 *
 * 用**真实的 CSS**（从 `jet-hub-styles.js` 原样抽出）+ 复刻的 DOM 结构
 * （29 个账号，与用户截图一致），在 headless Chrome 里真渲染，
 * 由页面内脚本测量后写进 `<pre id="audit">`，再用 `--dump-dom` 取回。
 *
 * ⚠️ 关键：CSS 必须用**字符串拼接**注入，不能塞进模板字符串
 *   （CSS 里有反斜杠等内容，模板插值会破坏它）。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = 'E:/Data/data_dsh/2026/dsh-agent-proxy/dsh-providers-hub'
const STYLES_FILE = join(ROOT, 'plugin-src/client/jet-hub-styles.js')

/** 从 jet-hub-styles.js 抽出真实 CSS（该文件导出一个大模板字符串）。 */
function extractCss() {
  const src = readFileSync(STYLES_FILE, 'utf8')
  const matches = [...src.matchAll(/`([\s\S]*?)`/g)].map((m) => m[1])
  const css = matches.sort((a, b) => b.length - a.length)[0]
  if (css === undefined) throw new Error('没找到 CSS 字符串')
  return css
}

function findBrowser() {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ]
  const found = candidates.find((p) => existsSync(p))
  if (found === undefined) throw new Error('没找到 Edge / Chrome')
  return found
}

const css = extractCss()

/** 29 个账号行（与用户截图一致）。 */
const ACCOUNTS = 29
let rowsHtml = ''
for (let i = 1; i <= ACCOUNTS; i += 1) {
  rowsHtml += '<div class="dim-jh-badgeRow dim-jh-badgeRowInline">'
    + '<span class="dim-jh-badgeColId">位次 ' + i + ' · account-' + i + '</span>'
    + '<span class="dim-jh-badgeNoteSep">·</span>'
    + '<span class="dim-jh-badgeValue">总1000</span>'
    + '<span class="dim-jh-badgeNoteSep">·</span>'
    + '<span class="dim-jh-badgeNotePart">长910</span>'
    + '<span class="dim-jh-badgeNoteSep">·</span>'
    + '<span class="dim-jh-badgeNotePart">短30</span>'
    + '<span class="dim-jh-badgeNoteSep">·</span>'
    + '<span class="dim-jh-badgeNotePart">临60</span>'
    + '</div>'
}

/** 页面内测量脚本（单独拼接，避免与外层模板冲突）。 */
const measureScript = [
  'var q=function(s){return document.querySelector(s)};',
  'var box=function(el){var r=el.getBoundingClientRect();return {w:Math.round(r.width),h:Math.round(r.height),top:Math.round(r.top),bottom:Math.round(r.bottom)}};',
  'var pop=q("#pop"),scroll=q("#scroll"),sel=q("#select"),head=q("#head"),rot=q("#rotation"),sum=q("#sumTitle");',
  'var row=document.querySelector(".dim-jh-badgeRowInline");',
  'var cs=getComputedStyle(row),ps=getComputedStyle(pop),ss=getComputedStyle(scroll);',
  'var a={vh:Math.round(window.innerHeight),pop:box(pop),head:box(head),rotation:box(rot),select:box(sel),sumTitle:box(sum),',
  'scroll:{w:box(scroll).w,h:box(scroll).h,scrollH:scroll.scrollHeight,clientH:scroll.clientHeight,',
  'hasScrollbar:scroll.scrollHeight>scroll.clientHeight+1,overflowY:ss.overflowY,maxHeight:ss.maxHeight},',
  'rowStyle:{fontSize:cs.fontSize,lineHeight:cs.lineHeight,display:cs.display},',
  'popStyle:{overflowY:ps.overflowY,maxHeight:ps.maxHeight},',
  'panelStyle:{display:getComputedStyle(q("#panel")).display}};',
  'document.getElementById("audit").textContent=JSON.stringify(a);',
].join('')

/**
 * ⚠️ CSS 用**字符串拼接**注入（不用模板插值）：
 *   CSS 里有反斜杠等字符，塞进模板字符串会被转义破坏。
 */
const html = '<!doctype html><html><head><meta charset="utf-8"><style>'
  + ':root{--dsw-alias-bg-layer-1:#1e1e1e;--dsw-alias-border-l2:#3a3a3a;'
  + '--dsw-alias-label-primary:#e6e6e6;--dsw-alias-label-tertiary:#999;}'
  + 'body{margin:0;background:#111;font-family:sans-serif;height:900px;}'
  + css
  /** 让弹窗按正常流布局以便测量（真实环境是 absolute 锚定在胶囊上）。 */
  + '#host{position:relative;width:560px;margin:40px auto;height:800px;}'
  + '.dim-jh-badgePop{position:static !important;transform:none !important;left:auto !important;bottom:auto !important;}'
  + '</style></head><body><div id="host">'
  + '<div class="dim-jh-badgePop" id="pop">'
  + '<div class="dim-jh-badgeHead" id="head">'
  + '<span class="dim-jh-badgeDot"></span>'
  + '<span class="dim-jh-badgeTitle">WorkBuddy (国际版)</span>'
  + '<span class="dim-jh-badgeAt">2026/12/1 15:47:06</span>'
  + '<button class="dim-jh-badgeRefresh">R</button>'
  + '</div>'
  + '<div class="dim-jh-badgeTabPanel" id="panel">'
  + '<div class="dim-jh-badgeToolbar" id="toolbar">'
  + '<div class="dim-jh-badgeToolbarRot"><div class="dim-jh-badgeRotation" id="rotation">'
  + '<span>轮换起点</span>'
  + '<select class="dim-jh-badgeSelect" id="select"><option>位次 1 · wbyint00</option></select>'
  + '</div></div>'
  + '<div class="dim-jh-badgeToolbarPref">'
  + '<button class="dim-jh-badgePref">自动</button>'
  + '<button class="dim-jh-badgePref">优先订阅</button>'
  + '<button class="dim-jh-badgePref">只看积分</button>'
  + '</div></div>'
  + '<div class="dim-jh-badgeFixed" id="fixed">'
  + '<div class="dim-jh-badgeSection"><div class="dim-jh-badgeSectionTitle">订阅套餐</div>'
  + '<div class="dim-jh-badgeRow"><span>Free Plan Subscription</span><span>2900 / 2900 积分</span></div></div>'
  + '</div>'
  + '<div class="dim-jh-badgeSection" id="creditsSection">'
  + '<div class="dim-jh-badgeSectionTitle" id="sumTitle">'
  + '<span>帐号总数：29 个</span><span class="dim-jh-badgeSectionSum">可用 2340 积分 / 总 22020</span></div>'
  + '<div class="dim-jh-badgeScroll" id="scroll">'
  + rowsHtml
  + '</div></div></div></div></div>'
  + '<pre id="audit"></pre>'
  + '<script>' + measureScript + '</' + 'script>'
  + '</body></html>'

const work = mkdtempSync(join(tmpdir(), 'popover-scroll-verify-'))
const file = join(work, 'pop.html')
writeFileSync(file, html, 'utf8')
const url = 'file:///' + file.replaceAll('\\', '/')

const browser = findBrowser()
const dom = execFileSync(browser, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--window-size=1000,900', '--dump-dom', url,
], { maxBuffer: 64 * 1024 * 1024, encoding: 'utf8', timeout: 60_000 })

const raw = /<pre id="audit">([\s\S]*?)<\/pre>/.exec(dom)?.[1]
if (raw === undefined || raw.trim() === '') {
  console.error('没拿到 audit 数据（DOM 长度 ' + dom.length + '）')
  process.exit(1)
}
const json = raw.replaceAll('&quot;', '"').replaceAll('&amp;', '&')
  .replaceAll('&lt;', '<').replaceAll('&gt;', '>')
const a = JSON.parse(json)

console.log('=== 真实渲染测量（headless ' + (browser.includes('Chrome') ? 'Chrome' : 'Edge') + '）===')
console.log('  视口高 ' + a.vh + 'px   弹窗 ' + a.pop.w + 'x' + a.pop.h + 'px')
console.log('')
console.log('  顶部固定区:')
console.log('    标题行     ' + a.head.w + 'x' + a.head.h)
console.log('    轮换容器   ' + a.rotation.w + 'x' + a.rotation.h)
console.log('    下拉框     ' + a.select.w + 'x' + a.select.h + '   <<< 关键')
console.log('    合计行     ' + a.sumTitle.w + 'x' + a.sumTitle.h)
console.log('')
console.log('  账号列表区:')
console.log('    尺寸       ' + a.scroll.w + 'x' + a.scroll.h)
console.log('    内容高/可视 ' + a.scroll.scrollH + ' / ' + a.scroll.clientH)
console.log('    有滚动条   ' + (a.scroll.hasScrollbar ? '是' : '否') + '   <<< 关键')
console.log('    overflowY  ' + a.scroll.overflowY + '   max-height ' + a.scroll.maxHeight)
console.log('')
console.log('  账号行: font-size=' + a.rowStyle.fontSize + ' line-height=' + a.rowStyle.lineHeight
  + ' display=' + a.rowStyle.display)
console.log('  弹窗:   overflowY=' + a.popStyle.overflowY + ' max-height=' + a.popStyle.maxHeight)
console.log('  面板:   display=' + a.panelStyle.display)
console.log('')

const fails = []
const ok = (cond, msg) => { if (!cond) fails.push(msg) }

/** ① 下拉框不得被压塌（这是用户报障的直接症状）。 */
ok(a.select.w >= 100, '下拉框被压窄：' + a.select.w + 'px < 100px')
ok(a.select.h >= 16, '下拉框被压扁：' + a.select.h + 'px < 16px')
/** ② 轮换容器不得换行（换行 = 下拉框被挤下去）。 */
ok(a.rotation.h <= 60, '轮换容器高 ' + a.rotation.h + 'px，疑似换行')
/** ③ 账号列表必须产生滚动（29 个账号远超可视高度）。 */
ok(a.scroll.hasScrollbar, '账号列表没有滚动条 —— 内容被裁切而非滚动')
ok(a.scroll.overflowY === 'auto' || a.scroll.overflowY === 'scroll',
  '列表 overflowY=' + a.scroll.overflowY + '，不是可滚')
/** ④ 弹窗本体不得裁切。 */
ok(a.popStyle.overflowY === 'auto', '弹窗 overflowY=' + a.popStyle.overflowY + '，应为 auto')
/** ⑤ 顶部固定区必须完整可见。 */
ok(a.head.top >= a.pop.top - 1, '标题行被裁切到弹窗外')
ok(a.sumTitle.bottom <= a.pop.bottom + 1, '合计行被裁切到弹窗外')
/** ⑥ 账号行样式不得被改动（用户明确要求）。 */
ok(a.rowStyle.fontSize === '12px', '账号行字号 ' + a.rowStyle.fontSize + '，应为 12px')
ok(a.rowStyle.lineHeight === '20px', '账号行行高 ' + a.rowStyle.lineHeight + '，应为 20px')
ok(a.rowStyle.display === 'block', '账号行 display=' + a.rowStyle.display + '，应为 block')
/** ⑦ 面板必须 block（flex:1 会压塌工具栏）。 */
ok(a.panelStyle.display === 'block', '面板 display=' + a.panelStyle.display + '，应为 block')

console.log('=== 断言（12 项）===')
if (fails.length === 0) {
  console.log('  ✅ 全部通过')
} else {
  for (const f of fails) console.log('  ❌ ' + f)
  console.log('  共 ' + fails.length + ' 项失败')
}
process.exit(fails.length === 0 ? 0 : 1)
