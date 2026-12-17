/* DataSwarm 真实前端 -> 系统插件 iframe 的运行时适配层。
 *
 * 这是 classic script（非 ES module），必须在主 bundle 的 module script 之前同步执行。
 * 不修改 DataSwarm 前端任何组件 / CSS / 路由源码，只在运行时做四件事：
 *
 *   1) workspace_id：写入 localStorage('dw.workspace')（datasourceWorkspaceStore 的
 *      持久化键，模块加载时同步读取），并 patch fetch 给所有同源 /api/ 请求自动补
 *      workspace_id 参数 —— 与 DataSwarm 后端「workspace_id 为公共查询参数」契约一致。
 *   2) 页面直达：按 ?page=<id> 点击侧边栏 [data-variant=<id>] 导航项。该属性来自
 *      SessionSidebar/index.tsx 的 mainNavItems，值即 MainNavKey，与扩展包 PAGES 一一对应，
 *      因此 5 个在用的页面（含无 URL 路由的 data-source / metrics-v2）都能精确直达。
 *      （数据开发/数仓治理/BI 看板/分析追踪/语义浏览器为弃用界面，已收口不再提供。）
 *   3) 单侧边栏形态（按交接文档 1 §4）：iframe 页面是「纯业务页面」，侧边栏 / 菜单入口 /
 *      footer 切换器全部归宿主 UPP 原本那套。这里把 iframe 内 DataSwarm 自带的 icon rail
 *      （含 logo、8 个导航、工作空间切换器）与连接态 toast 隐藏，并把 app-shell 的 grid
 *      收成单列，让业务内容区铺满 iframe。导航仍由宿主菜单驱动，隐藏的 nav 项保留在 DOM
 *      中，编程 .click() 依旧能驱动 React 路由（已实测），故「页面直达」逻辑不变。
 *   4) 剪贴板兜底：宿主 iframe sandbox 未开 clipboard-write，navigator.clipboard.writeText
 *      被 Permissions Policy 拒绝；前端复制函数失败时不走自身 execCommand 兜底，故在此
 *      包装 writeText，原生失败时回退 document.execCommand('copy')（iframe 内实测可用）。
 *
 * 选择器均来自 develop-refactor 前端真实构建产物的 DOM 实测（data-testid 稳定）：
 *   div[data-testid="app-shell"].shell--icon-rail  (grid: 72px 1342px / "nav content")
 *     ├─ aside[data-testid="session-sidebar-rail"]  (grid-area: nav)   <-- 隐藏
 *     └─ main.content                              (grid-area: content) <-- 保留铺满
 */
(function () {
  'use strict';

  var params = new URLSearchParams(window.location.search);
  var page = params.get('page') || '';
  var workspaceId = params.get('workspace_id') || '';
  var embed = params.get('embed') === '1' || !!page;

  // 0) 在 React 挂载前把 URL 对齐到真实路由。App.tsx 的 activeNav 初始值、
  //    useGovernanceRoute / useDevelopmentRoute 都从 pathname 解析；
  //    用 /embed 这类伪路径会让治理页等子路由 hook 拿不到预期结构。
  // 仅保留用户确认在用的 5 个数据类页面；弃用界面不再映射。
  var ROUTES = {
    'data-management': '/data-management',
    'data-source': '/data-source',
    'metrics-v2': '/dataagent/metrics-v2',
    'glossary': '/dataagent/glossary',
    'business-knowledge': '/dataagent/knowledge'
  };
  if (embed && page && ROUTES[page] && window.location.pathname !== ROUTES[page]) {
    try {
      window.history.replaceState(window.history.state, '', ROUTES[page] + window.location.search);
    } catch (e) { /* opaque origin */ }
  }

  // 1) workspace_id -> store 持久化键（必须在主 bundle 加载前写入）
  if (workspaceId) {
    try { window.localStorage.setItem('dw.workspace', workspaceId); } catch (e) { /* opaque origin */ }
  }

  // 1b) 同源业务 API 自动携带 workspace_id
  if (workspaceId && typeof window.fetch === 'function') {
    var origFetch = window.fetch;
    window.fetch = function (input, init) {
      try {
        var u = typeof input === 'string'
          ? input
          : (input && typeof input.url === 'string' ? input.url : '');
        if (u.charAt(0) === '/' && u.indexOf('/api/') === 0 && u.indexOf('workspace_id=') < 0) {
          var next = u + (u.indexOf('?') >= 0 ? '&' : '?') +
            'workspace_id=' + encodeURIComponent(workspaceId);
          if (typeof input === 'string') input = next;
          else if (typeof Request !== 'undefined' && input instanceof Request) input = new Request(next, input);
          else input = next;
        }
      } catch (e) { /* 保持原请求 */ }
      return origFetch.call(window, input, init);
    };
  }

  // 1c) 剪贴板兜底：宿主官方 Iframe.tsx 的 sandbox 不含 allow-clipboard-write、
  //     allow 属性为空 -> 跨域 iframe 的 clipboard-write 被 Permissions Policy 拒绝，
  //     navigator.clipboard.writeText 抛 NotAllowedError；而前端复制函数 Roe() 在
  //     clipboard API 抛错时直接 return false，不会执行它自己的 execCommand 兜底。
  //     实测 document.execCommand('copy') 在本 iframe 内可用（返回 true），故在此把
  //     writeText 包装成「原生失败 -> execCommand 兜底」，让前端拿到 resolve。
  (function patchClipboard() {
    try {
      var clip = navigator.clipboard;
      if (!clip || typeof clip.writeText !== 'function') return;
      var proto = Object.getPrototypeOf(clip);
      var orig = proto && proto.writeText;
      if (typeof orig !== 'function') return;
      proto.writeText = function (text) {
        return orig.call(this, text).catch(function (err) {
          var ta = document.createElement('textarea');
          ta.value = String(text == null ? '' : text);
          ta.setAttribute('readonly', '');
          ta.style.position = 'fixed';
          ta.style.left = '-9999px';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          try {
            if (document.execCommand('copy')) return undefined;
          } catch (e) { /* 继续抛出原错误 */ }
          finally { ta.remove(); }
          throw err;
        });
      };
    } catch (e) { /* 保持原行为 */ }
  })();

  // 3) 单侧边栏形态：只在 embed 下注入覆盖样式。
  //    - 标记 html.ds-embed-full（可观测，也作为 CSS 作用域前缀）
  //    - 隐藏 iframe 内 DataSwarm 自带 icon rail / logo / 工作空间切换器 / 连接态 toast
  //    - app-shell grid 收成单列，main.content 占满整个 iframe 宽度
  //    基准页（非 embed，直接打开 /）完全不受影响，仍是 DataSwarm 原本完整页面。
  var STYLE_ID = 'ds-embed-single-sidebar-style';
  var CSS = [
    'html.ds-embed-full [data-testid="app-shell"] {',
    '  grid-template-columns: minmax(0, 1fr) !important;',
    '  grid-template-areas: "content" !important;',
    '}',
    'html.ds-embed-full [data-testid="session-sidebar-rail"] {',
    '  display: none !important;',
    '}',
    'html.ds-embed-full [data-testid="app-connection-toast"] {',
    '  display: none !important;',
    '}'
  ].join('\n');

  function ensureStyles() {
    if (!document.head || document.getElementById(STYLE_ID)) return;
    var style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  if (embed) {
    document.documentElement.classList.add('ds-embed-full');
    ensureStyles();
    // 主 bundle 挂载后 head 若被重写，补一次（幂等）
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', ensureStyles);
    }
    window.setTimeout(ensureStyles, 0);
    window.setTimeout(ensureStyles, 200);
  }

  // 2) 按 page 直达对应业务页（等 React 挂载出导航项后点击）。
  //    导航项虽被隐藏，但仍在 DOM 中；.click() 触发的 React 路由跳转不受 display 影响。
  if (page) {
    var tries = 0;
    var timer = window.setInterval(function () {
      tries += 1;
      var btn = document.querySelector(
        '[data-testid="session-sidebar-nav-item"][data-variant="' + page + '"]'
      );
      if (btn) {
        window.clearInterval(timer);
        if (!btn.classList.contains('icon-rail-nav-item--active')) btn.click();
      } else if (tries > 200) {
        window.clearInterval(timer);
      }
    }, 100);
  }
})();
