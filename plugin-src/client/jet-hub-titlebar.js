/**
 * Windows 标题栏菜单的 **Jet Hub 注入项**（2026-12-04）。
 *
 * ## ⚠️⚠️ 这里为什么是 DOM 注入而不是槽位
 *
 * 宿主**没有**给标题栏菜单（那排「应用 / 编辑 / 重启」）开任何 slot ——
 * 我扫遍 asar 里 122 个槽位名，`shell.leading` 是**单例**且已被宿主的
 * `HeaderLeadingControls` 占着，其余没有任何一个落在窗口菜单条上。
 *
 * 那排菜单是 **Electron 原生菜单**（`/lib/main.js` 的
 * `Menu.setApplicationMenu(Menu.buildFromTemplate(...))`）**在渲染进程里的
 * Shadow DOM 投影**：
 *
 * ```html
 * <div data-windows-menu>          ← 宿主节点（document 层）
 *   #shadow-root
 *     <div role="menubar">         ← 真正的菜单条
 *       <button role="menuitem">应用</button>
 *       <button role="menuitem">编辑</button>
 *       ...
 * ```
 *
 * ## 蓝本：`dsh-restart-now` v1.3.1（本机已装，注释原话）
 *
 * > ⑥ Windows 标题栏菜单「重启」项（v1.3.1：**shadow DOM 注入**，落在
 * >    「应用 编辑」后面；官方出正式槽位后迁移）
 *
 * 本模块照抄它的做法（同样的 `[data-windows-menu]` → `shadowRoot` →
 * `[role="menubar"]` 三级查找、`MutationObserver` 补挂、注销时移除节点）。
 *
 * ## ⚠️ 四条必须守住的边界
 *
 * 1. **只在 Windows 生效**：`[data-windows-menu]` 只在 win32 的窗口镶边上存在。
 *    查不到就**静默不动**（不是报错）—— macOS / Linux 上本就该没有这一项。
 * 2. **失败绝不影响插件其余功能**：整段包在 `try/catch` 里。标题栏项只是
 *    一个「快捷入口」，它挂不上不该让 Jet Hub 面板/设置页出问题。
 * 3. **必须可撤销**：宿主会重建菜单条（语言切换 / 主题切换 / 重新
 *    `setApplicationMenu`）⇒ 用 `MutationObserver` 盯 `documentElement` 的
 *    `childList + subtree` 补挂；注销时断开 observer 并移除节点。
 * 4. **`pointerdown` / `mousedown` 必须 `preventDefault`**：与宿主自家的
 *    caption 按钮一致 —— 否则按下会把焦点从编辑器抢走（蓝本注释原话：
 *    「与 preload 自家 caption 按钮一致：按下不抢编辑器焦点」）。
 *
 * ⚠️ **这是一处「非官方接口」的依赖**：宿主改版（改 `data-windows-menu` /
 *   `role="menubar"` 任一处）就会静默失效。届时**不会报错、只是那一项没了**，
 *   这是刻意选的降级形态（比抛错砸掉整个客户端插件好）。
 */

/** 标记属性：用它认领「这一项是我们插的」（宿主重建后据此找回，也用于防重复插）。 */
const TITLEBAR_ATTR = 'data-jet-hub-titlebar';

/** 菜单项文案（与侧栏行、设置节保持同一个名字）。 */
const TITLEBAR_LABEL = 'Jet Hub';

/** 注入项的模块级状态。 */
const state = {
  /** 是否已武装（`start` 之后、`stop` 之前）。 */
  mounted: false,
  /** 我们插入的那个 `<button>`（`null` = 当前没插着）。 */
  button: null,
  /** `MutationObserver` 句柄。 */
  observer: null,
};

/**
 * 找到菜单条并确保我们的按钮在里面（幂等）。
 *
 * ⚠️ **三级查找任一失败就 return**（不是抛错）：非 Windows、宿主改版、
 *   菜单条还没挂载 —— 三种情况都该「安静地什么都不做」。
 */
function mount() {
  if (typeof document === 'undefined' || !state.mounted) return;
  let host;
  let root;
  let bar;
  try {
    host = document.querySelector('[data-windows-menu]');
    /** ⚠️ Shadow DOM 是**闭合还是开放**由宿主决定；`shadowRoot` 为 null 就放弃。 */
    root = host !== null && host.shadowRoot !== null ? host.shadowRoot : null;
    bar = root === null ? null : root.querySelector('[role="menubar"]');
  } catch {
    return;
  }
  if (bar === null) {
    /** 宿主节点消失（改版 / 非 Windows）⇒ 清引用，等下次 DOM 变化再试。 */
    if (state.button !== null && state.button.parentNode === null) state.button = null;
    return;
  }
  /** 已经插过（宿主没重建）⇒ 认领回来即可，不重复插。 */
  const existing = bar.querySelector('[' + TITLEBAR_ATTR + ']');
  if (existing !== null) {
    state.button = existing;
    return;
  }
  try {
    const node = document.createElement('button');
    node.type = 'button';
    node.setAttribute('role', 'menuitem');
    node.setAttribute(TITLEBAR_ATTR, '');
    node.textContent = TITLEBAR_LABEL;
    /**
     * ⚠️ **按下不抢编辑器焦点**（与宿主自家 caption 按钮 / 蓝本同款处理）。
     * 少了这两行，点一下标题栏菜单会先把焦点从编辑器挪走再触发 click。
     */
    node.addEventListener('pointerdown', (event) => { event.preventDefault(); });
    node.addEventListener('mousedown', (event) => { event.preventDefault(); });
    node.addEventListener('click', () => { openJetHubPanel(); });
    bar.appendChild(node);
    state.button = node;
  } catch {
    /* 插入失败（宿主把 menubar 冻住了 / 只读）：放弃本次，等下次 DOM 变化 */
  }
}

/**
 * 点击后做的事：打开 Jet Hub 面板。
 *
 * ## ⚠️ 为什么是**注入的回调**而不是直接 import
 *
 * `panel-entry.js` 与本文件会互相引用（本文件要 `openJetHubPanelByKey`，
 * `index.js` 又要 import 本文件）—— 直接 `import('./panel-entry.js')`
 * 会形成**循环依赖**：ESM 在环里求值时，某一边拿到的是**尚未初始化的绑定**
 * （TDZ），表现为「刷新后第一次点击无效、第二次才好」这种极难查的形态。
 *
 * ⇒ 由 `index.js` 在装配时把打开函数**传进来**，本文件对它零类型依赖。
 *   未注入时 `openPanel` 为 undefined ⇒ 点击**静默无操作**（不是抛错）。
 */
let openPanel;

/**
 * 注入「打开 Jet Hub 面板」的回调。
 *
 * @param {(() => void) | undefined} fn
 */
export function setJetHubTitlebarOpener(fn) {
  openPanel = typeof fn === 'function' ? fn : undefined;
}

/**
 * 点击后做的事：打开 Jet Hub 面板。
 *
 * ⚠️ **不能直接 throw**：这是 DOM 事件回调，未捕获异常会冒到全局
 *   （宿主会显示一条「渲染错误」横幅）。故整段 try/catch。
 */
function openJetHubPanel() {
  if (openPanel === undefined) return;
  try {
    openPanel();
  } catch {
    /* 打不开面板不影响其余功能；用户仍可从侧栏进入 */
  }
}

/**
 * 开始注入（幂等）。
 *
 * ⚠️ **必须自己重建 observer**：宿主会重建菜单条，observer 断了就再也不补挂。
 */
export function startJetHubTitlebarEntry() {
  state.mounted = true;
  mount();
  if (typeof MutationObserver === 'undefined' || state.observer !== null) return;
  try {
    state.observer = new MutationObserver(() => {
      if (!state.mounted) return;
      mount();
    });
    /**
     * ⚠️ 盯**整个 documentElement 子树**（不是只盯菜单条本体）：
     *   宿主重建的是 `[data-windows-menu]` 那个宿主节点本身，
     *   盯它自己的 childList 抓不到「自己被换掉」。
     */
    state.observer.observe(document.documentElement, { childList: true, subtree: true });
  } catch {
    state.observer = null;
  }
}

/**
 * 撤销注入（幂等）。
 *
 * ⚠️ 顺序：**先断开 observer 再移除节点** —— 反过来的话移除动作本身
 *   会触发 observer，又去 `mount()` 把按钮插回来。
 */
export function stopJetHubTitlebarEntry() {
  state.mounted = false;
  if (state.observer !== null) {
    try {
      state.observer.disconnect();
    } catch {
      /* ignore */
    }
    state.observer = null;
  }
  const button = state.button;
  state.button = null;
  if (button !== null && button.parentNode !== null) {
    try {
      button.parentNode.removeChild(button);
    } catch {
      /* ignore */
    }
  }
}

/** 供单测断言用（不参与运行时逻辑）。 */
export const JET_HUB_TITLEBAR_ATTR = TITLEBAR_ATTR;
