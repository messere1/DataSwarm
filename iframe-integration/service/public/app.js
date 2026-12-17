/* DataSwarm 业务页面 iframe 插件 —— classic script / IIFE（非 ES module）。
 *
 * 契约：
 *  - 页面只对本独立服务发同源 HTTP（/api/...），不持网关连接、不带网关凭证；
 *  - workspace_id 由宿主工作空间经 iframe src 注入，所有业务请求自动带上；
 *  - 每个页面调用的 API 路径/参数与 DataSwarm develop_oss 各 feature 的 api 文件一致；
 *  - 设置 DS_BACKEND_BASE 后服务把 /api/dataagent/*、/api/inspection/* 反代到真实后端，
 *    本文件无需改动即可与 DataSwarm 独立后端合流。
 *
 * 页面清单与顺序照 DataSwarm SessionSidebar/mainNavItems 数仓系列（10 个整页），
 * 与 validation-packages/dataswarm-iframe/dataswarm_iframe/extension.py 的 PAGES 一一对应。
 */
(function () {
  'use strict';

  var PAGES = [
    {
      id: 'data-management', label: '数据管理', title: '数据管理',
      desc: '库 / 表元数据浏览、结构预览与血缘视图',
      primary: '/api/dataagent/databases', listKeys: ['databases'],
      columns: [['name', '库名'], ['table_count', '表数']],
      stats: [{ label: '数据库', key: 'databases' }],
      checks: [
        '/api/dataagent/databases/dw_prod/tables',
        '/api/dataagent/databases/dw_prod/tables/dwd_order',
        '/api/dataagent/databases/dw_prod/tables/dwd_order/preview?offset=0&limit=100',
        '/api/dataagent/lineage/dw_prod',
        '/api/dataagent/lineage/dw_prod/tables/dwd_order/columns'
      ],
      actions: [
        { label: '表列表', path: '/api/dataagent/databases/dw_prod/tables' },
        { label: '表预览', path: '/api/dataagent/databases/dw_prod/tables/dwd_order/preview?offset=0&limit=100' },
        { label: '库血缘', path: '/api/dataagent/lineage/dw_prod' }
      ],
      apiList: [
        'GET /api/dataagent/databases',
        'GET /api/dataagent/databases/{db}/tables',
        'GET /api/dataagent/databases/{db}/tables/{table}',
        'GET /api/dataagent/databases/{db}/tables/{table}/preview?offset=&limit=',
        'GET /api/dataagent/lineage/{db}',
        'GET /api/dataagent/lineage/{db}/tables/{table}/columns'
      ]
    },
    {
      id: 'data-source', label: '数据源', title: '数据源',
      desc: '数据源接入、连通性测试、目录 / 结构 / 预览与知识派生',
      primary: '/api/dataagent/datasource/list', listKeys: ['sources'],
      columns: [['name', '名称'], ['type', '类型'], ['status', '状态'], ['db_ref', '库引用'], ['table_count', '表数']],
      stats: [{ label: '数据源', key: 'sources' }],
      checks: [
        '/api/dataagent/datasource/types',
        '/api/dataagent/datasource/probe?db_ref=dw_prod&source_id=src_dw_prod',
        '/api/dataagent/datasource/catalog?source_id=src_dw_prod',
        '/api/dataagent/datasource/schema?source_id=src_dw_prod&dataset=dwd_order',
        '/api/dataagent/datasource/preview?source_id=src_dw_prod&dataset=dwd_order&limit=100',
        '/api/dataagent/semantic/runs?source_id=src_dw_prod'
      ],
      actions: [
        { label: '测试连接', method: 'POST', path: '/api/dataagent/datasource/test', body: { type: 'mysql', host: '127.0.0.1', port: 3306 } },
        { label: 'SQL 查询', method: 'POST', path: '/api/dataagent/datasource/query', body: { source_id: 'src_dw_prod', sql: 'select 1', limit: 100 } },
        { label: '新建数据源', method: 'POST', path: '/api/dataagent/datasource/create', body: { name: '新数据源', type: 'mysql' } },
        { label: '触发知识派生', method: 'POST', path: '/api/dataagent/knowledge/schema-enrichment/run', body: { source_id: 'src_dw_prod' } }
      ],
      apiList: [
        'GET /api/dataagent/datasource/list?workspace_id=',
        'GET /api/dataagent/datasource/types',
        'GET /api/dataagent/datasource/probe?db_ref=&source_id=',
        'GET /api/dataagent/datasource/catalog?source_id=',
        'GET /api/dataagent/datasource/schema?source_id=&dataset=',
        'GET /api/dataagent/datasource/preview?source_id=&dataset=&limit=',
        'POST /api/dataagent/datasource/query?workspace_id=',
        'POST /api/dataagent/datasource/test | create-database | create | update | delete | infer',
        'POST /api/dataagent/knowledge/schema-enrichment/run?workspace_id=',
        'POST /api/dataagent/knowledge/schema-enrichment/cancel?workspace_id=',
        'GET|POST /api/dataagent/semantic/runs'
      ]
    },
    {
      id: 'data-asset', label: '数据开发', title: '数据开发 / 运行图',
      desc: '任务编排、工作流定义与运行实例',
      primary: '/api/dataagent/orchestration/tasks', listKeys: ['tasks'],
      columns: [['name', '任务名'], ['status', '状态'], ['schedule', '调度'], ['owner', '负责人']],
      stats: [{ label: '任务', key: 'tasks' }],
      checks: [
        '/api/dataagent/orchestration/workflows',
        '/api/dataagent/orchestration/instances',
        '/api/dataagent/orchestration/tasks/task_sync_order',
        '/api/dataagent/orchestration/instances/inst_001/task-runs'
      ],
      actions: [
        { label: '工作流列表', path: '/api/dataagent/orchestration/workflows' },
        { label: '运行实例', path: '/api/dataagent/orchestration/instances' },
        { label: '发布任务', method: 'POST', path: '/api/dataagent/orchestration/tasks/task_agg_user/publish', body: {} },
        { label: '血缘预览', method: 'POST', path: '/api/dataagent/orchestration/tasks/preview-lineage', body: { task_id: 'task_sync_order' } }
      ],
      apiList: [
        'GET|POST /api/dataagent/orchestration/tasks',
        'GET /api/dataagent/orchestration/tasks/{id}',
        'POST /api/dataagent/orchestration/tasks/{id}/update | delete | publish | unpublish | debug',
        'POST /api/dataagent/orchestration/tasks/preview-lineage',
        'GET|POST /api/dataagent/orchestration/workflows (含 nodes / enable / disable / pause / debug)',
        'GET /api/dataagent/orchestration/instances (含 task-runs / approve / resume / cancel)',
        'GET /api/dataagent/orchestration/task-runs/{runId}/logs?stream='
      ]
    },
    {
      id: 'governance', label: '数仓治理', title: '数仓治理',
      desc: '巡检 run、分维度结果与修复计划',
      primary: '/api/inspection/runs', listKeys: ['runs'],
      columns: [['run_id', 'Run ID'], ['db', '库'], ['status', '状态'], ['findings', '发现数'], ['created_at', '创建时间']],
      stats: [{ label: '巡检', key: 'runs' }],
      checks: [
        '/api/inspection/runs/run_20261209_01',
        '/api/inspection/runs/run_20261209_01/manifest',
        '/api/inspection/完整性?run_id=run_20261209_01',
        '/api/inspection/fix/plan?run_id=run_20261209_01'
      ],
      actions: [
        { label: '发起巡检', method: 'POST', path: '/api/inspection/runs', body: { db: 'dw_prod', baseline_db: '' } },
        { label: '绑定会话', method: 'POST', path: '/api/inspection/runs/run_20261209_01/bind-session', body: { session_id: 'demo-session' } },
        { label: '生成修复计划', method: 'POST', path: '/api/inspection/fix/plan', body: { run_id: 'run_20261209_01' } }
      ],
      apiList: [
        'GET /api/inspection/runs',
        'POST /api/inspection/runs',
        'GET /api/inspection/runs/{runId} | /manifest',
        'GET /api/inspection/{dimension}?run_id=',
        'POST /api/inspection/fix/plan | /context | /execute',
        'GET /api/inspection/fix/plan?run_id=',
        'GET /api/inspection/findings/{uid}?run_id=',
        'POST /api/inspection/runs/{runId}/bind-session'
      ]
    },
    {
      id: 'dashboard', label: 'BI 看板', title: 'BI 看板',
      desc: '看板、维度与图卡管理',
      primary: '/api/dataagent/dashboard/dashboards', listKeys: ['dashboards'],
      columns: [['name', '看板'], ['status', '状态'], ['owner', '负责人'], ['card_count', '图卡数'], ['updated_at', '更新时间']],
      stats: [{ label: '看板', key: 'dashboards' }],
      checks: [
        '/api/dataagent/dashboard/dimensions',
        '/api/dataagent/dashboard/dashboards/dbd_sales',
        '/api/dataagent/dashboard/dashboards/dbd_sales/cards',
        '/api/dataagent/dashboard/dimensions/dim_region/values'
      ],
      actions: [
        { label: '渲染图卡', method: 'POST', path: '/api/dataagent/dashboard/cards/card_1/render', body: { force_refresh: false } },
        { label: '新建维度', method: 'POST', path: '/api/dataagent/dashboard/dimensions', body: { name: '新维度', type: 'string' } },
        { label: '从报告导入', method: 'POST', path: '/api/dataagent/dashboard/import-from-report', body: { spec_path: 'report.yaml', dashboard_name: '报告看板' } }
      ],
      apiList: [
        'GET|POST /api/dataagent/dashboard/dimensions (含 {id}, /values, /update, /delete)',
        'GET|POST /api/dataagent/dashboard/dashboards (含 {id}, /update, /delete, /render, /reorder)',
        'GET|POST /api/dataagent/dashboard/dashboards/{id}/cards (含 /update, /delete)',
        'POST /api/dataagent/dashboard/cards/{cardId}/render',
        'POST /api/dataagent/dashboard/import-from-report'
      ]
    },
    {
      id: 'metrics-v2', label: '指标 V2', title: '指标 V2',
      desc: '指标语义层：定义、修订、发布、查询与术语绑定',
      primary: '/api/dataagent/metrics/v2/metrics', listKeys: ['metrics'],
      columns: [['key', '指标 key'], ['name', '名称'], ['status', '状态'], ['grain', '粒度'], ['source', '数据源']],
      stats: [{ label: '指标', key: 'metrics' }],
      checks: [
        '/api/dataagent/metrics/v2/health',
        '/api/dataagent/metrics/v2/metrics/gmv',
        '/api/dataagent/metrics/v2/releases',
        '/api/dataagent/metrics/v2/query-log?limit=10'
      ],
      actions: [
        { label: '指标查询', method: 'POST', path: '/api/dataagent/metrics/v2/query', body: { metric_key: 'gmv', dims: ['date'] } },
        { label: '创建指标', method: 'POST', path: '/api/dataagent/metrics/v2/metrics', body: { key: 'new_metric', name: '新指标' } },
        { label: '发布版本', method: 'POST', path: '/api/dataagent/metrics/v2/releases/publish', body: { version: 'v2.4' } },
        { label: '术语绑定', method: 'POST', path: '/api/dataagent/metrics/v2/metrics/gmv/terms', body: { term_id: 'term_gmv' } }
      ],
      apiList: [
        'GET /api/dataagent/metrics/v2/health',
        'GET|POST /api/dataagent/metrics/v2/metrics (含 /{key}/update | revisions | delete | context | terms)',
        'GET /api/dataagent/metrics/v2/releases | POST /releases/publish',
        'POST /api/dataagent/metrics/v2/query | GET /query-log',
        'GET /api/dataagent/datasource/list | catalog | schema',
        'GET|POST /api/dataagent/glossary/terms'
      ]
    },
    {
      id: 'glossary', label: '术语库', title: '业务术语库',
      desc: '业务术语定义、检索、导入与索引重建',
      primary: '/api/dataagent/glossary/terms', listKeys: ['terms'],
      columns: [['name', '术语'], ['definition', '定义'], ['status', '状态'], ['domain', '业务域']],
      stats: [{ label: '术语', key: 'terms' }],
      checks: [
        '/api/dataagent/glossary/terms?keyword=GMV&page=1&page_size=20',
        '/api/dataagent/glossary/terms/term_gmv'
      ],
      actions: [
        { label: '新建术语', method: 'POST', path: '/api/dataagent/glossary/terms', body: { name: '新术语', definition: '待补充' } },
        { label: '导入术语', method: 'POST', path: '/api/dataagent/glossary/terms/import', body: { file: 'terms.csv' } },
        { label: '重建索引', method: 'POST', path: '/api/dataagent/glossary/reindex', body: {} }
      ],
      apiList: [
        'GET /api/dataagent/glossary/terms?keyword=&page=&page_size=',
        'GET /api/dataagent/glossary/terms/{id}',
        'POST /api/dataagent/glossary/terms | /{id}/update | /{id}/delete | /import',
        'POST /api/dataagent/glossary/reindex'
      ]
    },
    {
      id: 'business-knowledge', label: '业务知识', title: '业务知识',
      desc: '知识资产、文档抽取与候选发布',
      primary: '/api/dataagent/knowledge/assets', listKeys: ['assets'],
      columns: [['title', '标题'], ['status', '状态'], ['type', '类型'], ['asset_id', '资产 ID']],
      stats: [{ label: '知识资产', key: 'assets' }],
      checks: [
        '/api/dataagent/knowledge/documents',
        '/api/dataagent/knowledge/retired/sources'
      ],
      actions: [
        { label: '上传文档', method: 'POST', path: '/api/dataagent/knowledge/documents/upload', body: { name: 'manual.pdf' } },
        { label: '抽取候选', method: 'POST', path: '/api/dataagent/knowledge/documents/extract', body: { version_id: 'doc_001' } },
        { label: '新建资产', method: 'POST', path: '/api/dataagent/knowledge/assets', body: { title: '新知识', type: 'document' } },
        { label: '清理退役', method: 'POST', path: '/api/dataagent/knowledge/retired/purge', body: {} }
      ],
      apiList: [
        'GET|POST /api/dataagent/knowledge/assets (含 /{id}/update | transition | clone-candidate)',
        'GET /api/dataagent/knowledge/documents | POST /upload | /extract',
        'GET /api/dataagent/knowledge/retired/sources | POST /purge',
        'POST /api/dataagent/knowledge/schema-enrichment/run'
      ]
    },
    {
      id: 'analysis-trace', label: '分析追踪', title: '分析追踪',
      desc: '分析会话与任务追踪（只读评审视图）',
      primary: '/api/dataagent/analysis/sessions', listKeys: ['sessions'],
      columns: [['title', '分析主题'], ['status', '状态'], ['created_at', '创建时间'], ['trace_count', '追踪节点']],
      stats: [{ label: '分析会话', key: 'sessions' }],
      checks: [
        '/api/dataagent/analysis/sessions/ana_20261209_01'
      ],
      actions: [
        { label: '查看追踪详情', path: '/api/dataagent/analysis/sessions/ana_20261209_01' }
      ],
      apiList: [
        'GET /api/dataagent/analysis/sessions',
        'GET /api/dataagent/analysis/sessions/{analysisId}'
      ]
    },
    {
      id: 'semantic-browser', label: '语义浏览器', title: '语义浏览器',
      desc: '语义图表画像、节点 / 边浏览与采集 run',
      primary: '/api/dataagent/semantic/browse', listKeys: ['tables', 'nodes'],
      columns: [['name', '表'], ['columns', '列数'], ['row_count', '行数']],
      stats: [{ label: '语义节点', key: 'nodes' }],
      checks: [
        '/api/dataagent/semantic/runs?source_id=src_dw_prod'
      ],
      actions: [
        { label: '刷新语义图', path: '/api/dataagent/semantic/browse?source_id=src_dw_prod' },
        { label: '触发语义采集', method: 'POST', path: '/api/dataagent/semantic/runs', body: { source_id: 'src_dw_prod', trigger_type: 'manual' } }
      ],
      apiList: [
        'GET /api/dataagent/semantic/browse?...',
        'GET|POST /api/dataagent/semantic/runs'
      ]
    }
  ];

  var PAGE_MAP = {};
  for (var i = 0; i < PAGES.length; i++) PAGE_MAP[PAGES[i].id] = PAGES[i];

  var state = {
    page: PAGE_MAP[new URLSearchParams(location.search).get('page')] ? new URLSearchParams(location.search).get('page') : PAGES[0].id,
    workspaceId: new URLSearchParams(location.search).get('workspace_id') || 'default',
    serviceWorkspaceId: '',
    rows: [],
    apiLog: [],
    result: '点击工具栏按钮查看 API 返回。'
  };

  function esc(v) {
    if (v === null || v === undefined) return '';
    return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function el(id) { return document.getElementById(id); }

  function logApi(method, path, status) {
    state.apiLog.unshift({ method: method, path: path, status: status });
    if (state.apiLog.length > 24) state.apiLog.length = 24;
    var html = '';
    for (var k = 0; k < state.apiLog.length; k++) {
      var e = state.apiLog[k];
      var cls = String(e.status).indexOf('2') === 0 ? 'ok' : (String(e.status).indexOf('4') === 0 || String(e.status).indexOf('5') === 0 ? 'bad' : '');
      html += '<span class="api-log-item"><span class="code">' + esc(e.method) + '</span> ' + esc(e.path)
        + ' <span class="' + cls + '">' + esc(e.status) + '</span></span>';
    }
    el('apiLogBody').innerHTML = html || '尚未发起请求。';
  }

  // 所有业务请求自动带 workspace_id（GET query；与 DataSwarm 的公共参数一致）
  function api(path, opts) {
    opts = opts || {};
    var method = opts.method || 'GET';
    var sep = path.indexOf('?') >= 0 ? '&' : '?';
    var full = path + sep + 'workspace_id=' + encodeURIComponent(state.workspaceId);
    var init = { method: method, headers: { Accept: 'application/json' } };
    if (method !== 'GET') {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body || {});
    }
    logApi(method, path, '…');
    return fetch(full, init).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        logApi(method, path, r.status);
        if (!r.ok) throw new Error(path + ' -> ' + r.status + ' ' + (d.error || ''));
        return d;
      });
    });
  }

  function pickList(d, keys) {
    if (Array.isArray(d)) return d;
    for (var k = 0; k < keys.length; k++) if (Array.isArray(d[keys[k]])) return d[keys[k]];
    if (d.data && Array.isArray(d.data)) return d.data;
    return [];
  }

  function cell(row, key) {
    var v = row[key];
    if (v === undefined || v === null) {
      // 语义浏览器的 row_count 藏在 profile 里
      if (key === 'row_count' && row.profile) v = row.profile.row_count;
      else if (key === 'columns' && Array.isArray(row.columns)) v = row.columns.length;
      else v = '';
    }
    if (typeof v === 'object') v = JSON.stringify(v);
    return esc(v);
  }

  function renderTable(columns, rows) {
    if (!rows.length) return '<div class="empty">暂无数据（独立服务已返回结构一致的空集合）。</div>';
    var h = '<table class="grid"><thead><tr>';
    for (var c = 0; c < columns.length; c++) h += '<th>' + esc(columns[c][1]) + '</th>';
    h += '</tr></thead><tbody>';
    for (var r = 0; r < rows.length; r++) {
      h += '<tr>';
      for (var c2 = 0; c2 < columns.length; c2++) {
        var key = columns[c2][0];
        var raw = rows[r][key];
        if (key === 'status' && typeof raw === 'string') {
          h += '<td><span class="tag ' + (raw === 'success' || raw === 'published' || raw === 'connected' || raw === 'enabled' || raw === 'completed' ? 'ok' : 'warn') + '">' + esc(raw) + '</span></td>';
        } else {
          h += '<td>' + cell(rows[r], key) + '</td>';
        }
      }
      h += '</tr>';
    }
    return h + '</tbody></table>';
  }

  function renderRail() {
    var h = '';
    for (var i = 0; i < PAGES.length; i++) {
      var p = PAGES[i];
      h += '<button class="rail-item' + (p.id === state.page ? ' active' : '') + '" data-page="' + esc(p.id) + '">'
        + '<span class="dot"></span><span>' + esc(p.label) + '</span></button>';
    }
    el('railNav').innerHTML = h;
    var items = el('railNav').querySelectorAll('.rail-item');
    for (var j = 0; j < items.length; j++) {
      items[j].addEventListener('click', function () { navigate(this.getAttribute('data-page')); });
    }
  }

  function renderPage() {
    var p = PAGE_MAP[state.page];
    el('pageTitle').textContent = p.title;
    el('wsid').textContent = state.workspaceId;
    renderRail();

    var h = '<div class="page-head"><h1>' + esc(p.title) + '</h1><p>' + esc(p.desc) + '</p></div>';
    h += '<div class="toolbar"><button class="btn ghost" id="btnRefresh">刷新数据</button>';
    for (var a = 0; a < p.actions.length; a++) {
      h += '<button class="btn ghost" data-action="' + a + '">' + esc(p.actions[a].label) + '</button>';
    }
    h += '</div>';

    h += '<div class="stats" id="stats"></div>';
    h += '<div class="card"><h2>' + esc(p.title) + '列表</h2><div id="tableWrap"><div class="empty">加载中…</div></div></div>';
    h += '<div class="card"><h2>API 返回</h2><pre class="result" id="actionResult">' + esc(state.result) + '</pre></div>';
    h += '<div class="card"><h2>本页 API 契约（DataSwarm develop_oss）</h2><div class="api-log-body" style="max-height:none;display:block;line-height:1.8">';
    for (var k = 0; k < p.apiList.length; k++) {
      h += '<div class="api-log-item">' + esc(p.apiList[k]) + '</div>';
    }
    h += '</div></div>';
    el('content').innerHTML = h;

    el('btnRefresh').addEventListener('click', loadPrimary);
    var btns = el('content').querySelectorAll('[data-action]');
    for (var b = 0; b < btns.length; b++) {
      btns[b].addEventListener('click', function () {
        var act = p.actions[Number(this.getAttribute('data-action'))];
        runAction(act);
      });
    }
    renderStats();
  }

  function renderStats() {
    var p = PAGE_MAP[state.page];
    var h = '';
    for (var s = 0; s < p.stats.length; s++) {
      var key = p.stats[s].key;
      h += '<div class="stat"><div class="k">' + esc(p.stats[s].label) + '</div><div class="v" id="stat_' + esc(key) + '">-</div></div>';
    }
    h += '<div class="stat"><div class="k">workspace_id</div><div class="v" style="font-size:14px">' + esc(state.workspaceId) + '</div></div>';
    el('stats').innerHTML = h;
  }

  function updateStats(d) {
    var p = PAGE_MAP[state.page];
    for (var s = 0; s < p.stats.length; s++) {
      var key = p.stats[s].key;
      var node = el('stat_' + key);
      if (node) {
        var arr = Array.isArray(d[key]) ? d[key] : [];
        node.textContent = arr.length ? String(arr.length) : '0';
      }
    }
  }

  function loadPrimary() {
    var p = PAGE_MAP[state.page];
    el('tableWrap').innerHTML = '<div class="empty">加载中…</div>';
    api(p.primary).then(function (d) {
      state.rows = pickList(d, p.listKeys);
      el('tableWrap').innerHTML = renderTable(p.columns, state.rows);
      updateStats(d);
      var probe = el('wsProbe');
      if (d.workspace_id && probe) {
        probe.textContent = d.workspace_id === state.workspaceId
          ? '服务 workspace_id 一致 ✓'
          : '服务 workspace_id 不一致：' + d.workspace_id;
        probe.className = d.workspace_id === state.workspaceId ? 'ok' : 'bad';
      }
      // 契约自检：把本页其余只读端点也实际调用一遍（与 DataSwarm 页面调用的 API 一致）
      for (var c = 0; c < p.checks.length; c++) {
        api(p.checks[c]).catch(function () {});
      }
    }).catch(function (e) {
      el('tableWrap').innerHTML = '<div class="empty bad">' + esc(e.message) + '</div>';
    });
  }

  function runAction(act) {
    var out = el('actionResult');
    out.textContent = '请求中：' + (act.method || 'GET') + ' ' + act.path;
    api(act.path, { method: act.method || 'GET', body: act.body }).then(function (d) {
      out.textContent = JSON.stringify(d, null, 2);
    }).catch(function (e) {
      out.textContent = '失败：' + e.message;
      out.className = 'result bad';
    });
  }

  function navigate(pageId) {
    if (!PAGE_MAP[pageId]) return;
    state.page = pageId;
    state.result = '点击工具栏按钮查看 API 返回。';
    try {
      var u = new URL(location.href);
      u.searchParams.set('page', pageId);
      history.pushState(null, '', u);
    } catch (e) { /* opaque origin 下 history 不可用，忽略 */ }
    renderPage();
    loadPrimary();
  }

  window.addEventListener('popstate', function () {
    var id = new URLSearchParams(location.search).get('page');
    if (PAGE_MAP[id]) { state.page = id; renderPage(); loadPrimary(); }
  });

  // 启动：workspace_id 一致性核对 + localStorage 持久化探针（沿用 demo 验收形态）
  function boot() {
    fetch('/api/workspace/current').then(function (r) { return r.json(); }).then(function (d) {
      state.serviceWorkspaceId = d.workspace_id || '';
      var meta = el('wsName');
      if (meta) {
        meta.textContent = state.serviceWorkspaceId && state.serviceWorkspaceId !== state.workspaceId
          ? '（服务 current=' + state.serviceWorkspaceId + '，与 iframe URL 不一致）'
          : '（服务 current 一致 ✓）';
        meta.className = state.serviceWorkspaceId && state.serviceWorkspaceId !== state.workspaceId ? 'bad' : 'ok';
      }
    }).catch(function () {});

    try {
      var key = 'dsiframe.visits.' + state.workspaceId;
      var n = (Number(localStorage.getItem(key)) || 0) + 1;
      localStorage.setItem(key, String(n));
      el('lsProbe').innerHTML = '<span class="ok">localStorage 可用</span>';
      el('visitCount').textContent = '本空间打开 ' + n + ' 次';
    } catch (e) {
      el('lsProbe').innerHTML = '<span class="bad">localStorage 不可用（opaque origin）</span>';
    }

    renderPage();
    loadPrimary();
  }

  boot();
})();
