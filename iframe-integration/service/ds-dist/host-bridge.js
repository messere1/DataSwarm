/* host-bridge.js — 宿主侧「单侧栏 + 点原生导航出 iframe」接线脚本
 *
 * 由 :8399 插件服务托管；UPP 宿主 frontend/dist/index.html 加一行 <script src="/host-bridge.js"></script>。
 * 不改 UPP 前端任何业务源码，不动系统插件的 iframe 渲染链路，只做三件事：
 *
 * (1) 隐藏插件注入到侧栏的重复 UI，让侧栏只剩 UPP 原本那一套：
 *     - application.menu 槽的 5 个 Button（数据管理/数据源/指标 V2/术语库/业务知识）→ display:none
 *       （实例仍留在 DOM，作为 (2) 的触发锚点，不删除）
 *     - application.sidebar.footer 槽的「当前空间：…」+ Select → display:none
 *       （工作空间切换以 UPP 原生侧栏为准）
 *
 * (2) 捕获阶段拦截 UPP 原生「数据类」导航点击，转发到对应隐藏的插件菜单 Button：
 *     原生导航 onClick = handleNavClick -> setActiveNav + pushState（渲染 UPP 自己的 React 页），
 *     不经过插件 ui.ready/ui.change。这里 preventDefault + stopPropagation 阻止它，
 *     再 btn.click() 触发插件菜单实例 -> WebUINavigationHost.onActivate
 *       -> App.tsx onOpenPage -> setWebUIPage -> application.menu.main 槽 ui.ready
 *       -> 插件 Handler build_main_root 渲染 Iframe(src=:8399/embed?page=<id>&workspace_id=<ws>&embed=1)。
 *     非数据页（任务/技能/逆向工程/知识/设置）不拦截，保持 UPP 原生行为。
 *
 * (3) 隐藏宿主官方 Iframe.tsx 渲染的「iframe 控件条」：
 *     .webui-iframe__controls / [data-testid="webui-iframe-controls"]，
 *     其中的 .webui-iframe__source 就是那串 http://127.0.0.1:8399/embed?page=...&embed=1
 *     地址文本，右侧还有刷新 / 新窗口打开两个按钮。官方 .webui-iframe 是 flex column，
 *     controls 隐藏后 .webui-iframe__content(flex:1) 自动铺满，视觉上无缝。
 *     用注入 style 而非逐元素 style，React 重渲染 / documentKey 重挂载都持续生效。
 *     若只想藏地址文本、保留右侧按钮，把下面的选择器改成
 *       [data-testid="webui-iframe-source"]{visibility:hidden!important} 即可。
 *
 * 依据（UPP 前端源码）：
 *   - SessionSidebar/index.tsx:290-318 visibleMainNavItems 原生按钮 + WebUINavigationHost(application.menu)
 *   - App.tsx:6374-6390 webUIPageSection / WebUISlotProvider.onOpenPage(->setWebUIPage)
 *   - features/webui/catalog/slots.ts:8-9 application.menu(list) / application.menu.main(single, Iframe)
 *   - dataswarm_iframe/extension.py:188-214, 227-243 每页一个 menu 实例 + menu.main 渲染 Iframe
 *
 * 结果：侧栏只有 UPP 原生一套；点「数据资产/数据接入/指标语义/业务术语/业务知识」
 *       主区即 iframe 页面（develop-refactor 真实前端、纯业务内容区、直连 :30003
 *       带 workspace_id），功能/调用接口一致，无缝衔接，不再多出一套一样的页面。
 *
 * 范围（用户 2026-12-15 确认）：数据开发 / 数仓治理 / BI 看板 / 分析追踪 / 语义浏览器
 *       为弃用界面，不再提供；逆向工程 / 技能 / 任务 / 知识 / 设置等非 DataSwarm 页面
 *       保持 UPP 原生，不做 iframe 插件化。
 */
(function () {
  if (window.top !== window) return;                 // 只在宿主顶层页执行，不进 iframe
  if (document.documentElement.getAttribute('data-ds-host-bridge') === '1') return;
  document.documentElement.setAttribute('data-ds-host-bridge', '1');

  // 插件 5 个菜单 Button 的文案（用于隐藏），与 extension.py 的 PAGES 中文 label 一致
  var MENU_LABELS = [
    '数据管理', '数据源', '指标 V2', '术语库', '业务知识'
  ];
  // UPP 原生导航 data-variant -> 插件菜单 Button 文案（只有数据类页面走 iframe）
  var CLICK_MAP = {
    'data-management':    '数据管理',   // 数据资产
    'data-source':        '数据源',     // 数据接入
    'metrics-v2':         '指标 V2',   // 指标语义
    'glossary':           '术语库',     // 业务术语
    'business-knowledge': '业务知识'    // 业务知识
  };

  function hide(el) { if (el) el.style.setProperty('display', 'none', 'important'); }

  // (1) 隐藏插件注入的重复侧栏 UI（按钮 + footer 工作空间切换器）。动态渲染，MutationObserver 持续生效。
  function txt(el) { return ((el.innerText || el.textContent || '') + '').trim(); }
  function sweep() {
    // 隐藏整个插件实例（不是单个按钮），避免 10 个空实例在 flex gap 下留下空白条
    document.querySelectorAll('[data-testid="webui-button"]').forEach(function (b) {
      if (MENU_LABELS.indexOf(txt(b)) !== -1) {
        hide(b.closest('[data-testid="webui-host-instance"]') || b);
      }
    });
    document.querySelectorAll('[data-testid="webui-host-instance"]').forEach(function (inst) {
      var t = inst.querySelector('[data-testid="webui-text"]');
      if (t && txt(t).indexOf('当前空间') === 0) hide(inst);
    });
  }
  sweep();
  new MutationObserver(sweep).observe(document.documentElement, { childList: true, subtree: true });

  // (3) 隐藏 iframe 顶部那条显示 embed 地址的控件条（宿主官方 Iframe.tsx 的 UI，非浏览器地址栏）
  var style = document.createElement('style');
  style.setAttribute('data-ds-host-bridge-style', '1');
  style.textContent = '[data-testid="webui-iframe-controls"]{display:none!important}';
  (document.head || document.documentElement).appendChild(style);

  // (2) 捕获阶段把 UPP 原生数据页导航点击 -> 转发到隐藏的插件菜单实例
  document.addEventListener('click', function (e) {
    if (!e.isTrusted) return;                       // 忽略程序化转发，避免递归
    var nav = e.target && e.target.closest && e.target.closest('[data-testid="session-sidebar-nav-item"]');
    if (!nav) return;
    var label = CLICK_MAP[nav.getAttribute('data-variant')];
    if (!label) return;                            // 非数据页：保持 UPP 原生行为
    var btn = null;
    document.querySelectorAll('[data-testid="webui-button"]').forEach(function (b) {
      if (!btn && txt(b) === label) btn = b;
    });
    if (!btn) return;                             // 插件菜单尚未渲染则放行，不破坏原生
    e.stopPropagation();                          // 阻止 UPP 原生 setActiveNav / pushState
    e.preventDefault();
    btn.click();                                  // -> 插件 ui.ready -> application.menu.main Iframe
  }, true);
})();
