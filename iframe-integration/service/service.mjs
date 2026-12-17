// DataSwarm 业务页面 iframe 插件的独立服务（:8399）。
//
// 职责：
//   1) 托管 DataSwarm develop_oss 前端的真实构建产物 ds-dist/（Vite SPA + SPA fallback）；
//   2) 提供工作空间 API（供系统插件 Handler 取 workspace_id、切换空间）；
//   3) 提供与 DataSwarm develop_oss 一致路径 / 参数 / 返回结构的业务 API。
//
// 业务 API 有两种数据源模式（「未来和 DataSwarm 独立后端合在一起通信」的开关）：
//   - 默认：内置**有状态** mock。按 workspace_id 分桶持久化到 iframe-db.json，
//     写操作真的改数据（增删改 / 发布 / 导入 / 执行 / 状态流转），读操作读到最新状态，
//     因此页面里的功能可复现，而不是只有静态渲染。所有响应形状对齐前端
//     features/*/api/*.ts 与 features/*/types/*.ts 的真实类型。
//   - 设置 DS_BACKEND_BASE=http://<dataswarm-backend> 后，所有 /api/dataagent/* 与
//     /api/inspection/* 请求原样反向代理（method / query / body / workspace_id 全保留），
//     无需改任何页面代码即可切到真实后端；此时内置 mock 完全不参与。
//
// 运行：node service.mjs
// 环境变量：DS_IFRAME_PORT(8399)、DS_BACKEND_BASE、GATEWAY_BASE、JIUWEN_INTERNAL_TOKEN

import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.DS_IFRAME_PORT || 8399);
const GATEWAY_BASE = process.env.GATEWAY_BASE || 'http://127.0.0.1:19000';
const BACKEND_BASE = (process.env.DS_BACKEND_BASE || '').replace(/\/+$/, '');
const DB_PATH = path.join(__dirname, 'iframe-db.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
// DataSwarm develop_oss 前端的真实构建产物（npm ci && npm run build），像素级 1:1 页面来源。
// 只在目标仓内托管静态文件，运行时不依赖 DataSwarm 仓库或其后端。
const DS_DIST_DIR = path.join(__dirname, 'ds-dist');
const INTERNAL_TOKEN_PATH = process.env.JIUWEN_INTERNAL_TOKEN
  || path.join(os.homedir(), '.jiuwenswarm', 'config', 'internal-struct-change.token');

// ── 工作空间库（宿主工作空间 -> 插件的 workspace_id） ────────────────────────────
const db = fs.existsSync(DB_PATH)
  ? JSON.parse(fs.readFileSync(DB_PATH, 'utf8'))
  : {
      workspaces: [{ workspace_id: 'default', name: '默认空间', created_at: new Date().toISOString() }],
      current: 'default',
    };
if (!db.data) db.data = {};   // workspace_id -> 该空间的业务数据
const save = () => fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2));
const wsName = (id) => db.workspaces.find((w) => w.workspace_id === id)?.name ?? '';
const newId = (prefix) => `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
const now = () => new Date().toISOString();
const clone = (o) => JSON.parse(JSON.stringify(o));

// ── 宿主通知（沿用 workspace-demo 已实测链路；token 缺失时安全跳过） ─────────────
const NOTIFY_URL = `${GATEWAY_BASE}/internal/struct-change/notify`;

function notifyWorkspaceChange(sessionId, payload) {
  if (!sessionId) return Promise.resolve({ skipped: 'no_session_id' });
  if (!fs.existsSync(INTERNAL_TOKEN_PATH)) return Promise.resolve({ skipped: 'no_internal_token' });
  let token;
  try {
    token = fs.readFileSync(INTERNAL_TOKEN_PATH, 'utf8').trim();
  } catch {
    return Promise.resolve({ skipped: 'token_unreadable' });
  }
  const body = JSON.stringify({
    session_id: sessionId,
    kind: 'workspace_change',
    type: 'workspace.changed',
    source: 'dataswarm-iframe',
    ...payload,
  });
  return new Promise((resolve) => {
    const req = http.request(NOTIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Jiuwen-Struct-Change-Token': token },
    }, (r) => {
      let b = '';
      r.on('data', (c) => (b += c));
      r.on('end', () => resolve({ status: r.statusCode, body: b.slice(0, 200) }));
    });
    req.on('error', (e) => resolve({ status: 0, error: String(e).slice(0, 150) }));
    req.end(body);
  });
}

// ── 有状态 mock 的种子数据 ─────────────────────────────────────────────────────
// 每份数据严格按前端真实类型构造（清单见各 features/*/types/*.ts 与 api/*.ts）：
//   datasource/types/dataSource.ts、dashboard/types/dashboard.ts、
//   dataAsset/types/orchestration.ts、governance/types/inspection.ts、
//   data-management/types/metadata.ts、metricsV2/api.ts、semanticBrowser/api.ts。
const TS = '2026-12-09T09:12:00.000Z';

function seed(wsId) {
  const sources = [
    { ref: 'dw_prod', source_id: 'src_dw_prod', managed: true, bound: true, read_only: false,
      config_source: 'ui', workspace_id: wsId, workspace_name: wsName(wsId) || '默认空间',
      role: 'business', type: 'mysql', database: 'dw_prod', host: '127.0.0.1', port: 3306,
      user: 'root', created_at: TS, updated_at: TS, auto_enrich: true, auto_publish: true,
      knowledge_derivation: { status: 'complete', tables_done: 24, tables_total: 24, enriched: 18 } },
    { ref: 'ods_csv', source_id: 'src_ods_csv', managed: true, bound: true, read_only: false,
      config_source: 'ui', workspace_id: wsId, workspace_name: wsName(wsId) || '默认空间',
      role: 'source', type: 'csv', path: '/data/ods.csv', format: 'csv',
      created_at: TS, updated_at: TS, auto_enrich: true, auto_publish: true },
  ];
  const tables = [
    { name: 'ods_order_raw',  rows: 512000, columns: 22, row_count: 512000, column_count: 22, layer: 'ODS',   last_modified: '2026-12-09 01:30', comment: '订单原始日志' },
    { name: 'dwd_order',      rows: 128430, columns: 18, row_count: 128430, column_count: 18, layer: 'DWD',   last_modified: '2026-12-09 09:12', comment: '订单明细' },
    { name: 'dws_user_daily', rows: 42310,  columns: 12, row_count: 42310,  column_count: 12, layer: 'DWS',   last_modified: '2026-12-09 02:00', comment: '用户日汇总' },
    { name: 'ads_gmv_daily',  rows: 365,    columns: 6,  row_count: 365,    column_count: 6,  layer: 'ADS',   last_modified: '2026-12-09 08:00', comment: 'GMV 日汇总' },
    { name: 'dim_product',    rows: 860,    columns: 9,  row_count: 860,    column_count: 9,  layer: 'OTHER', last_modified: '2026-12-08 18:40', comment: '商品维表' },
  ];
  const dimensions = [
    { dimension_id: 'dim_region',  name: '区域', label: '区域', description: '销售区域', dim_type: 'region',  value_source: 'manual', value_sql: null, value_list: ['华东', '华南', '华北'], datasource_ref: null, source_id: null, created_at: TS, updated_at: TS },
    { dimension_id: 'dim_channel', name: '渠道', label: '渠道', description: '销售渠道', dim_type: 'category', value_source: 'manual', value_sql: null, value_list: ['线上', '线下'], datasource_ref: null, source_id: null, created_at: TS, updated_at: TS },
    { dimension_id: 'dim_date',    name: '日期', label: '日期', description: '统计日期', dim_type: 'time',    value_source: 'sql',    value_sql: 'select distinct dt from dwd_order', value_list: null, datasource_ref: 'dw_prod', source_id: 'src_dw_prod', created_at: TS, updated_at: TS },
  ];
  const dashboards = [
    { dashboard_id: 'dbd_sales',  name: '销售总览',     description: '经营日报', owner: '经营分析', layout_json: {}, filter_defaults: null, status: 'active',   source_type: 'manual', source_ref: null, created_at: TS, updated_at: TS },
    { dashboard_id: 'dbd_supply', name: '供应链健康度', description: null,       owner: '供应链',   layout_json: {}, filter_defaults: null, status: 'archived', source_type: 'manual', source_ref: null, created_at: TS, updated_at: TS },
  ];
  const cards = [
    { card_id: 'card_gmv',     dashboard_id: 'dbd_sales',  metric_id: null, title: 'GMV 趋势',   card_type: 'chart', chart_spec: { type: 'line', x: 'date', y: 'gmv' }, echarts_option: null, sql_query: 'select dt, sum(amount) from dwd_order group by dt', datasource_ref: 'dw_prod', source_id: 'src_dw_prod', sparkline_sql: null, grid_pos: { row: 0, col: 0, w: 6, h: 4 }, display_format: null, trend_direction: 'up', order_index: 0, created_at: TS, updated_at: TS },
    { card_id: 'card_orders',  dashboard_id: 'dbd_sales',  metric_id: null, title: '订单量',     card_type: 'metric', chart_spec: null, echarts_option: null, sql_query: 'select count(1) from dwd_order', datasource_ref: 'dw_prod', source_id: 'src_dw_prod', sparkline_sql: null, grid_pos: { row: 0, col: 6, w: 6, h: 4 }, display_format: null, trend_direction: 'flat', order_index: 1, created_at: TS, updated_at: TS },
    { card_id: 'card_supply',  dashboard_id: 'dbd_supply', metric_id: null, title: '缺货率',     card_type: 'kpi', chart_spec: null, echarts_option: null, sql_query: 'select 1', datasource_ref: 'dw_prod', source_id: 'src_dw_prod', sparkline_sql: null, grid_pos: { row: 0, col: 0, w: 12, h: 4 }, display_format: null, trend_direction: 'down', order_index: 0, created_at: TS, updated_at: TS },
  ];
  const terms = [
    { term_id: 'term_gmv',         name: 'GMV',   definition: '成交总额，含已支付订单', synonyms: '成交额,GMV', synonyms_list: ['成交额', 'GMV'], status: 'active', owner: '经营分析', source: 'manual', tags: '交易', fingerprint: 'fp_gmv', created_at: TS, updated_at: TS },
    { term_id: 'term_dau',         name: 'DAU',   definition: '日活跃用户数',           synonyms: '日活',       synonyms_list: ['日活'],           status: 'active', owner: '增长',     source: 'manual', tags: '用户', fingerprint: 'fp_dau', created_at: TS, updated_at: TS },
    { term_id: 'term_repurchase',  name: '复购率', definition: '周期内重复购买用户占比', synonyms: '',           synonyms_list: [],                 status: 'inactive', owner: '增长',   source: 'manual', tags: '用户', fingerprint: 'fp_rp', created_at: TS, updated_at: TS },
  ];
  const knowledgeAssets = [
    { asset_id: 'ka_001', asset_type: 'document', title: 'Q4 经营口径说明', content: 'GMV 统计口径以支付成功时间为准。', status: 'published', revision: 1, version_no: 1, source: { origin: 'manual' } },
    { asset_id: 'ka_002', asset_type: 'document', title: '渠道定义 v2',     content: '线上渠道含自营商城与第三方平台。', status: 'draft',     revision: 1, version_no: 1, source: { origin: 'manual' } },
  ];
  const documents = [
    { version_id: 'doc_001', document_id: 'doc_g', source_id: 'src_dw_prod', name: '经营口径.pdf', sha256: 'a1b2c3', status: 'extracted', created_at: TS, updated_at: TS, chunk_count: 12, character_count: 8600, extraction_status: 'done' },
  ];
  const taskEntity = (id, name, status, cron) => ({
    task_id: id, name, description: null, executor_type: 'sql', code: 'select 1', params_json: null,
    datasource_ref: 'dw_prod', source_id: 'src_dw_prod', timeout_s: 600, retry_count: 0,
    retry_interval_s: 60, status, schedule_type: cron ? 'cron' : 'none', schedule_cron: cron || null,
    schedule_once_at: null, owner: '数据开发', created_at: TS, updated_at: TS, instance_count: 1,
  });
  const tasks = [
    taskEntity('task_sync_order', '订单增量同步', 'published', '0 */1 * * *'),
    taskEntity('task_agg_user',   '用户日汇总',   'draft',     '0 2 * * *'),
  ];
  const workflowEntity = (id, name, status, enabled) => ({
    workflow_id: id, name, description: null, status, enabled, schedule_type: 'cron',
    schedule_cron: '0 2 * * *', schedule_once_at: null, owner: '数据开发',
    created_at: TS, updated_at: TS, nodes: [], instance_count: 1,
  });
  const workflows = [
    workflowEntity('wf_daily',    '每日数仓流水线', 'published', 1),
    workflowEntity('wf_backfill', '历史回刷',       'draft',     0),
  ];
  const instances = [
    { instance_id: 'inst_001', ref_type: 'workflow', ref_id: 'wf_daily', ref_name: '每日数仓流水线',
      trigger_type: 'cron', status: 'success', started_at: '2026-12-09T02:00:00.000Z',
      finished_at: '2026-12-09T02:04:00.000Z', artifact_dir: null, error_message: null,
      created_at: '2026-12-09T02:00:00.000Z', task_runs: [] },
  ];
  const taskRuns = [
    { run_id: 'tr_001', instance_id: 'inst_001', task_id: 'task_sync_order', node_id: null,
      node_name: null, status: 'success', exit_code: 0, started_at: '2026-12-09T02:00:00.000Z',
      finished_at: '2026-12-09T02:00:04.000Z', stdout_path: null, stderr_path: null,
      error_message: null, result_summary: 'ok' },
  ];
  const metricEntity = (key, name, status) => ({
    metric_id: 'met_' + key, metric_key: key, name, description: name + ' 定义', owner: '经营分析',
    status, current_revision: { status: 'published', display_name: name, unit: 'CNY', metric_type: 'sum', time_dimension: 'day' },
    latest_revision: { display_name: name, unit: 'CNY', metric_type: 'sum', time_dimension: 'day', revision_no: 1, status: 'published' },
    revision_count: 1, has_published: true, updated_at: TS,
  });
  const metrics = [
    metricEntity('gmv', 'GMV', 'published'),
    metricEntity('order_cnt', '订单量', 'published'),
    metricEntity('active_user', '活跃用户数', 'draft'),
  ];
  const releases = [
    { release_id: 'rel_001', label: 'v2.3', status: 'published', projection_status: 'ready',
      error_code: '', error_message: '', published_at: TS, created_at: TS,
      effective_member_count: 3, outdated_member_count: 0, availability_status: 'available' },
  ];
  const inspectionRuns = [
    { run_id: 'run_20261209_01', status: 'success', db: 'dw_prod',     started_at: '2026-12-09T09:12:00.000Z', finished_at: '2026-12-09T09:18:00.000Z' },
    { run_id: 'run_20261208_03', status: 'success', db: 'ods_staging', started_at: '2026-12-08T18:40:00.000Z', finished_at: '2026-12-08T18:47:00.000Z' },
  ];
  const semanticRuns = [
    { run_id: 'sem_001', source_id: 'src_dw_prod', trigger_type: 'manual', status: 'success',
      error_json: null, started_at: TS, finished_at: TS },
  ];
  const analysisSessions = [
    { analysis_id: 'ana_20261209_01', title: 'Q4 销售归因分析', status: 'completed', created_at: '2026-12-09 11:02', trace_count: 12 },
    { analysis_id: 'ana_20261208_04', title: '渠道转化漏斗',   status: 'completed', created_at: '2026-12-08 15:31', trace_count: 8 },
  ];
  return {
    sources, databases: [{ name: 'dw_prod', table_count: tables.length }, { name: 'ods_staging', table_count: 3 }],
    tables, dimensions, dashboards, cards, terms, knowledgeAssets, documents,
    tasks, workflows, workflowNodes: [], instances, taskRuns, metrics, releases,
    inspectionRuns, inspectionSummaries: {}, dimensionArtifacts: {}, fixPlans: {},
    semanticRuns, analysisSessions, queryLogs: [
      { query_id: 'q_001', metric_key: 'gmv', created_at: TS, sql: 'select 1', status: 'ok' },
    ],
    enrichment: { status: 'idle' },
  };
}

function wsData(id) {
  if (!db.data[id]) db.data[id] = seed(id);
  return db.data[id];
}

// ── API 路由表：每个 handler 真的读写 ws（该工作空间的数据） ─────────────────────
// handleApi 会在非 GET 请求后统一持久化，所以 handler 只需改 ctx.ws 即可。
// 返回 { status, payload } 可自定 HTTP 状态；返回普通对象则按 200 并补 workspace_id。
const API_ROUTES = [];
function route(method, re, handler) { API_ROUTES.push({ method, re, handler }); }
const enc = encodeURIComponent;
const find = (arr, key, val) => arr.find((x) => x[key] === val);
const pageOf = (items, query, extra = {}) => {
  const page = Number(query.get('page') || 1);
  const pageSize = Number(query.get('page_size') || query.get('limit') || 20);
  return { ...extra, page, page_size: pageSize, total: items.length };
};
const ok = (extra = {}) => ({ ok: true, ...extra });
const notFound = (what) => ({ status: 404, payload: { error: `${what}_not_found` } });

// ── 数据源 ────────────────────────────────────────────────────────────────────
// DataSourceListResult = { ok, datasources: DataSourceEntry[], yaml_workspace?, error? }
route('GET', /^\/api\/dataagent\/datasource\/list$/, ({ ws, query }) =>
  ok({ datasources: ws.sources, yaml_workspace: false }));
route('GET', /^\/api\/dataagent\/datasource\/types$/, () =>
  ok({ types: [
    { type_id: 'mysql', label: 'MySQL', category: 'relational', engine: 'sqlalchemy', available: true,
      fields: [
        { key: 'host', label: '主机', required: true, secret: false, placeholder: '127.0.0.1', input_type: 'text' },
        { key: 'port', label: '端口', required: true, secret: false, placeholder: '3306', input_type: 'number' },
        { key: 'user', label: '用户', required: true, secret: false, placeholder: 'root', input_type: 'text' },
        { key: 'password', label: '密码', required: false, secret: true, placeholder: '', input_type: 'password' },
        { key: 'database', label: '数据库', required: true, secret: false, placeholder: 'dw_prod', input_type: 'text' },
      ] },
    { type_id: 'postgresql', label: 'PostgreSQL', category: 'relational', engine: 'sqlalchemy', available: true, fields: [] },
    { type_id: 'csv', label: 'CSV 文件', category: 'file', engine: 'duckdb', available: true, fields: [
      { key: 'path', label: '文件路径', required: true, secret: false, placeholder: '/data/a.csv', input_type: 'text' },
    ] },
    { type_id: 'sqlite', label: 'SQLite', category: 'relational', engine: 'sqlalchemy', available: true, fields: [] },
  ] }));
route('GET', /^\/api\/dataagent\/datasource\/probe$/, ({ query, ws }) => {
  const dbRef = query.get('db_ref') || '';
  const src = query.get('source_id') ? find(ws.sources, 'source_id', query.get('source_id')) : null;
  return ok({ db_ref: dbRef || src?.ref || '', source_id: query.get('source_id') || '' });
});
route('GET', /^\/api\/dataagent\/datasource\/catalog$/, ({ query, ws }) => ok({
  source_id: query.get('source_id') || '', engine: 'sqlalchemy',
  schemas: [{ name: 'public', tables: ws.tables.map((t) => ({ name: t.name, type: 'table' })) }],
  datasets: ws.tables.map((t) => ({ name: t.name, type: 'table', format: 'table' })),
}));
route('GET', /^\/api\/dataagent\/datasource\/schema$/, ({ query, ws }) => {
  const t = find(ws.tables, 'name', query.get('dataset')) || ws.tables[0];
  return ok({ source_id: query.get('source_id') || '', dataset: query.get('dataset') || t.name,
    columns: [
      { name: 'id', type: 'BIGINT', nullable: false, default: null },
      { name: 'amount', type: 'DECIMAL(18,2)', nullable: true, default: null },
      { name: 'created_at', type: 'DATETIME', nullable: true, default: null },
    ] });
});
route('GET', /^\/api\/dataagent\/datasource\/preview$/, ({ query, ws }) => ok({
  source_id: query.get('source_id') || '', engine: 'sqlalchemy',
  columns: ['id', 'amount', 'created_at'],
  rows: [[1, 128.5, '2026-12-09'], [2, 99.0, '2026-12-09']],
  row_count: 2, truncated: false, elapsed_ms: 12,
}));
// 注意：/datasource/query 是 POST，且返回 SourceQueryResult
route('POST', /^\/api\/dataagent\/datasource\/query$/, ({ body, ws }) => ok({
  source_id: body.source_id || '', engine: 'sqlalchemy',
  columns: ['id', 'amount', 'created_at'],
  rows: [[1, 128.5, '2026-12-09'], [2, 99.0, '2026-12-09']],
  row_count: 2, truncated: false, elapsed_ms: 8, sql: body.sql || '',
}));
route('POST', /^\/api\/dataagent\/datasource\/test$/, ({ body }) =>
  ok({ message: '连接成功', type: body.type || '' }));
route('POST', /^\/api\/dataagent\/datasource\/create-database$/, ({ body, ws, wsId }) => {
  const name = body.database || body.db_ref || 'new_db';
  if (!find(ws.databases, 'name', name)) ws.databases.push({ name, table_count: 0 });
  return ok({ database: name, workspace_id: wsId });
});
route('POST', /^\/api\/dataagent\/datasource\/create$/, ({ body, ws, wsId }) => {
  // 业务失败（400/409 + {ok:false,error}）是 createSource 的 acceptBusinessFailure 分支
  if (!body.type) return { status: 400, payload: { ok: false, error: 'type is required' } };
  const source_id = newId('src');
  const ref = body.database || body.db_ref || body.name || source_id;
  if (find(ws.sources, 'ref', ref) && !body.rebind) {
    return { status: 409, payload: { ok: false, error: '数据源已绑定', error_code: 'ALREADY_BOUND',
      detail: { workspace_id: wsId, current_ref: ref, new_ref: ref, source_id } } };
  }
  ws.sources.push({
    ref, source_id, managed: true, bound: true, read_only: false, config_source: 'ui',
    workspace_id: wsId, workspace_name: wsName(wsId), role: 'business',
    type: body.type, database: body.database, host: body.host, port: body.port,
    user: body.user, path: body.path, format: body.format,
    created_at: now(), updated_at: now(), auto_enrich: true, auto_publish: true,
  });
  return ok({ source_id, db_ref: ref, bound: true, workspace_id: wsId,
    schema_derivation: { status: 'queued' } });
});
route('POST', /^\/api\/dataagent\/datasource\/update$/, ({ body, ws }) => {
  const s = find(ws.sources, 'source_id', body.source_id);
  if (!s) return { status: 404, payload: { ok: false, error: 'source_not_found' } };
  Object.assign(s, body, { source_id: s.source_id, updated_at: now() });
  if (body.database) s.ref = body.database;
  return ok({ source_id: s.source_id, db_ref: s.ref, bound: s.bound, workspace_id: s.workspace_id });
});
route('POST', /^\/api\/dataagent\/datasource\/delete$/, ({ body, ws }) => {
  const i = ws.sources.findIndex((s) => s.source_id === body.source_id);
  if (i < 0) return { status: 404, payload: { ok: false, error: 'source_not_found' } };
  const [gone] = ws.sources.splice(i, 1);
  return ok({ source_id: gone.source_id, db_ref: gone.ref });
});
route('POST', /^\/api\/dataagent\/datasource\/infer$/, ({ body }) => ok({
  file: body.path, path: body.path,
  columns: [{ name: 'id', type: 'bigint' }, { name: 'amount', type: 'decimal' }],
  row_count: 2, preview: [['1', '128.5'], ['2', '99.0']],
}));
route('POST', /^\/api\/dataagent\/knowledge\/schema-enrichment\/(run|cancel)$/, ({ m, ws }) => {
  ws.enrichment = { status: m[1] === 'run' ? 'running' : 'cancelled', phase: 'schema', tables_done: 0, tables_total: 24 };
  return { status: m[1] === 'run' ? 'started' : 'cancelled', knowledge_derivation: ws.enrichment };
});

// ── 数据管理（只读元数据视图，来自当前工作空间的表清单） ───────────────────────
route('GET', /^\/api\/dataagent\/databases$/, ({ ws }) => ({ databases: ws.databases }));
route('GET', /^\/api\/dataagent\/databases\/([^/]+)\/tables$/, ({ ws }) => ({ tables: ws.tables }));
route('GET', /^\/api\/dataagent\/databases\/([^/]+)\/tables\/([^/]+)\/preview$/, ({ query }) => ({
  columns: ['id', 'amount', 'created_at'],
  rows: [[1, 128.5, '2026-12-09'], [2, 99.0, '2026-12-09']],
  total: 2, has_more: false,
  offset: Number(query.get('offset') || 0), limit: Number(query.get('limit') || 100),
}));
route('GET', /^\/api\/dataagent\/databases\/([^/]+)\/tables\/([^/]+)$/, ({ m, ws }) => {
  const t = find(ws.tables, 'name', decodeURIComponent(m[2])) || ws.tables[0];
  return {
    name: t.name,
    ddl: `CREATE TABLE ${t.name} (\n  id BIGINT PRIMARY KEY,\n  amount DECIMAL(18,2),\n  created_at DATETIME\n);`,
    columns: [
      { name: 'id', type: 'BIGINT', nullable: false, primary_key: true, default_value: null },
      { name: 'amount', type: 'DECIMAL(18,2)', nullable: true, primary_key: false, default_value: null },
      { name: 'created_at', type: 'DATETIME', nullable: true, primary_key: false, default_value: null },
    ],
    indexes: [{ name: 'pk_' + t.name, columns: ['id'], sql: 'PRIMARY KEY (id)', unique: true }],
    foreign_keys: [], row_count: t.row_count, comment: t.comment,
    preview_supported: true, indexes_supported: true, foreign_keys_supported: true, ddl_supported: true,
  };
});
route('GET', /^\/api\/dataagent\/lineage\/([^/]+)\/tables\/.*\/columns$/, () => ({
  graph: { nodes: [{ id: 'ods_order_raw.id', table: 'ods_order_raw' }], edges: [{ from: 'ods_order_raw.id', to: 'dwd_order.id' }] },
  columns: [{ name: 'id', upstream: ['ods_order_raw.id'] }], findings: [],
}));
route('GET', /^\/api\/dataagent\/lineage\/([^/]+)$/, ({ ws }) => ({
  graph: {
    nodes: ws.tables.map((t) => ({ table: t.name, layer: t.layer, rowcount: t.row_count })),
    edges: [
      { from: 'ods_order_raw', to: 'dwd_order' },
      { from: 'dwd_order', to: 'dws_user_daily' },
      { from: 'dws_user_daily', to: 'ads_gmv_daily' },
    ],
  }, findings: [],
}));

// ── 任务编排 ──────────────────────────────────────────────────────────────────
route('GET', /^\/api\/dataagent\/orchestration\/tasks$/, ({ ws, query }) => ({
  tasks: ws.tasks, total: ws.tasks.length,
  limit: Number(query.get('limit') || 20), offset: Number(query.get('offset') || 0),
}));
route('GET', /^\/api\/dataagent\/orchestration\/workflows$/, ({ ws, query }) => ({
  workflows: ws.workflows, total: ws.workflows.length,
  limit: Number(query.get('limit') || 20), offset: Number(query.get('offset') || 0),
}));
route('GET', /^\/api\/dataagent\/orchestration\/instances$/, ({ ws, query }) => ({
  instances: ws.instances, status_counts: { success: ws.instances.filter((i) => i.status === 'success').length },
  total: ws.instances.length,
  limit: Number(query.get('limit') || 20), offset: Number(query.get('offset') || 0),
}));
const newTask = (body, id) => ({
  task_id: id, name: body.name || id, description: body.description ?? null,
  executor_type: body.executor_type || 'sql', code: body.code || 'select 1', params_json: body.params_json ?? null,
  datasource_ref: body.datasource_ref ?? null, source_id: body.source_id ?? null,
  timeout_s: body.timeout_s ?? 600, retry_count: body.retry_count ?? 0, retry_interval_s: body.retry_interval_s ?? 60,
  status: 'draft', schedule_type: body.schedule_type || 'none', schedule_cron: body.schedule_cron ?? null,
  schedule_once_at: body.schedule_once_at ?? null, owner: body.owner || '数据开发',
  created_at: now(), updated_at: now(), instance_count: 0,
});
const newWorkflow = (body, id) => ({
  workflow_id: id, name: body.name || id, description: body.description ?? null,
  status: 'draft', enabled: 0, schedule_type: body.schedule_type || 'none',
  schedule_cron: body.schedule_cron ?? null, schedule_once_at: body.schedule_once_at ?? null,
  owner: body.owner || '数据开发', created_at: now(), updated_at: now(), nodes: [], instance_count: 0,
});
const newInstance = (refType, refId, refName, trigger) => ({
  instance_id: newId('inst'), ref_type: refType, ref_id: refId, ref_name: refName,
  trigger_type: trigger || 'debug', status: 'queued', started_at: now(), finished_at: null,
  artifact_dir: null, error_message: null, created_at: now(), task_runs: [],
});
route('POST', /^\/api\/dataagent\/orchestration\/tasks\/preview-lineage$/, ({ body }) => ({
  is_write: true, target: { db: 'dw_prod', table: body.target_table || 'dwd_order' },
  table_edges: [{ source_db: 'ods_staging', source_table: 'ods_order_raw', target_db: 'dw_prod', target_table: 'dwd_order', join_key: 'id' }],
  column_edges: [{ source_db: 'ods_staging', source_table: 'ods_order_raw', source_column: 'id', target_db: 'dw_prod', target_table: 'dwd_order', target_column: 'id' }],
}));
route('POST', /^\/api\/dataagent\/orchestration\/(tasks|workflows)$/, ({ m, body, ws }) => {
  if (m[1] === 'tasks') {
    const t = newTask(body, newId('task')); ws.tasks.push(t); return t;
  }
  const w = newWorkflow(body, newId('wf')); ws.workflows.push(w); return w;
});
route('GET', /^\/api\/dataagent\/orchestration\/(tasks|workflows|instances)\/([^/]+)$/, ({ m, ws }) => {
  const id = decodeURIComponent(m[2]);
  const arr = m[1] === 'tasks' ? ws.tasks : m[1] === 'workflows' ? ws.workflows : ws.instances;
  const key = m[1] === 'tasks' ? 'task_id' : m[1] === 'workflows' ? 'workflow_id' : 'instance_id';
  const found = find(arr, key, id);
  return found || notFound(m[1].slice(0, -1));
});
route('POST', /^\/api\/dataagent\/orchestration\/(tasks|workflows)\/([^/]+)\/(update|delete|publish|unpublish|enable|disable|pause|debug|nodes)$/, ({ m, body, ws }) => {
  const kind = m[1], id = decodeURIComponent(m[2]), action = m[3];
  const arr = kind === 'tasks' ? ws.tasks : ws.workflows;
  const key = kind === 'tasks' ? 'task_id' : 'workflow_id';
  const idx = arr.findIndex((x) => x[key] === id);
  if (idx < 0) return notFound(kind.slice(0, -1));
  const item = arr[idx];
  if (action === 'delete') { arr.splice(idx, 1); return ok(); }
  if (action === 'update') { Object.assign(item, body, { [key]: id, updated_at: now() }); return item; }
  if (action === 'publish') { item.status = 'published'; item.updated_at = now(); return item; }
  if (action === 'unpublish') { item.status = 'draft'; item.updated_at = now(); return item; }
  if (action === 'enable') { item.enabled = 1; item.updated_at = now(); return item; }
  if (action === 'disable' || action === 'pause') { item.enabled = 0; item.updated_at = now(); return item; }
  if (action === 'nodes') {
    const nodes = (body.nodes || []).map((n, i) => ({
      node_id: n.node_id || newId('node'), workflow_id: id, task_id: n.task_id,
      group_name: n.group_name ?? null, node_name: n.node_name ?? null,
      upstream_nodes: n.upstream_nodes || '', wait_review: n.wait_review ? 1 : 0,
      order_index: n.order_index ?? i, created_at: now(),
    }));
    item.nodes = nodes; ws.workflowNodes = nodes; return { nodes };
  }
  // debug：真的产生一条运行实例，实例页可见
  const inst = newInstance(kind === 'tasks' ? 'task' : 'workflow', id, item.name, 'debug');
  item.instance_count = (item.instance_count || 0) + 1;
  ws.instances.unshift(inst);
  return inst;
});
route('GET', /^\/api\/dataagent\/orchestration\/instances\/([^/]+)\/task-runs$/, ({ ws }) => ({ task_runs: ws.taskRuns }));
route('GET', /^\/api\/dataagent\/orchestration\/task-runs\/([^/]+)\/logs$/, () =>
  ({ logs: '[2026-12-09 02:00:01] task started\n[2026-12-09 02:00:05] task finished' }));
route('POST', /^\/api\/dataagent\/orchestration\/instances\/([^/]+)\/(approve|resume|cancel)$/, ({ m, ws }) => {
  const inst = find(ws.instances, 'instance_id', decodeURIComponent(m[1]));
  if (!inst) return notFound('instance');
  inst.status = m[2] === 'cancel' ? 'cancelled' : m[2] === 'approve' ? 'running' : 'running';
  if (m[2] === 'cancel') inst.finished_at = now();
  return inst;
});

// ── 数仓治理 / 巡检 ───────────────────────────────────────────────────────────
const summaryFor = (ws, runId) => {
  if (!ws.inspectionSummaries[runId]) {
    const run = find(ws.inspectionRuns, 'run_id', runId) || ws.inspectionRuns[0];
    ws.inspectionSummaries[runId] = {
      status: 'success',
      meta: { run_id: runId, db: run.db, run_at: run.started_at, artifact_dir: `/tmp/inspection/${runId}` },
      errors: [], ai_degraded: false,
      health_scores: {
        schema: { high: 1, medium: 1, low: 0, info: 0, total: 2, score: 88 },
        quality: { high: 1, medium: 0, low: 1, info: 0, total: 2, score: 91 },
      },
      schema_summary: { count: 24, high: 2 }, data_summary: { count: 24, high: 1 },
      lineage_summary: { nodes: ws.tables.length, edges: 3, findings: 0 },
      metric_summary: { count: ws.metrics.length, high: 0, metrics: ws.metrics.length },
      task_summary: { count: ws.tasks.length, high: 0 },
    };
  }
  return ws.inspectionSummaries[runId];
};
const artifactFor = (ws, runId, dim) => {
  const k = `${runId}/${dim}`;
  if (!ws.dimensionArtifacts[k]) {
    const base = {
      meta: { run_id: runId, inspected_tables: ws.tables.map((t) => t.name) },
      findings: [{ id: 'f_001', finding_uid: 'f_001', severity: 'medium', category: '完整性',
        summary: '空值率超阈值', fixable: true, fix_hint: { strategy: 'fill_default', risk: 'low' } }],
      graph: { nodes: ws.tables.map((t) => ({ table: t.name, layer: t.layer })),
        edges: [{ from: 'ods_order_raw', to: 'dwd_order' }] },
    };
    const extra = dim === 'task' ? {
      runs: [], summary: { task_count: ws.tasks.length, run_count: 1, sla_total: 1, sla_met: 1 },
    } : dim === 'metric' ? { metric_values: ws.metrics.map((x) => ({ metric: x.name, business_meaning: x.description, caliber_values: [] })) }
      : dim === 'column-lineage' ? { graph: { nodes: [], edges: [] } }
        : dim === 'zscore' ? { anomalies: [], baselines: [] }
          : dim === 'root-cause' ? { hypotheses: [] } : {};
    ws.dimensionArtifacts[k] = { ...base, ...extra };
  }
  return ws.dimensionArtifacts[k];
};
route('GET', /^\/api\/inspection\/runs$/, ({ ws }) => ({ runs: ws.inspectionRuns }));
route('POST', /^\/api\/inspection\/runs$/, ({ body, ws }) => {
  const run = { run_id: newId('run'), status: 'running', db: body.db || 'dw_prod',
    started_at: now(), finished_at: null, baseline_source_db: body.baseline_db ?? null,
    session_id: body.session_id ?? null };
  ws.inspectionRuns.unshift(run);
  // 模拟巡检完成：状态流转 success，summary / 各维度产物随之可读
  run.status = 'success'; run.finished_at = now();
  summaryFor(ws, run.run_id);
  return { run_id: run.run_id, status: 'success' };
});
route('GET', /^\/api\/inspection\/runs\/([^/]+)\/manifest$/, ({ m, ws }) => {
  const run = find(ws.inspectionRuns, 'run_id', decodeURIComponent(m[1]));
  return run ? { ...run, dimensions: ['schema', 'data', 'zscore', 'lineage', 'column-lineage', 'root-cause', 'metric', 'task'],
    tables: ws.tables.map((t) => t.name) } : notFound('run');
});
route('POST', /^\/api\/inspection\/runs\/([^/]+)\/bind-session$/, ({ m, body, ws }) => {
  const run = find(ws.inspectionRuns, 'run_id', decodeURIComponent(m[1]));
  if (run) run.session_id = body.session_id || null;
  return { run_id: decodeURIComponent(m[1]), session_id: body.session_id || null };
});
route('GET', /^\/api\/inspection\/runs\/([^/]+)$/, ({ m, ws }) => summaryFor(ws, decodeURIComponent(m[1])));
route('POST', /^\/api\/inspection\/fix\/plan$/, ({ body, ws }) => {
  const runId = body.run_id || '';
  const art = artifactFor(ws, runId, 'schema');
  const items = (body.finding_uids?.length ? body.finding_uids : art.findings.map((f) => f.finding_uid))
    .map((uid) => ({ item_id: uid, finding_uid: uid, category: '完整性', risk: 'low',
      needs_confirm: true, summary: '空值率超阈值', object: {}, fix_sql: 'UPDATE ...', rollback_sql: '' }));
  const planId = newId('plan');
  const plan = { meta: { skill: 'dw-anomaly-fixer', db: body.db || 'dw_prod', run_at: now(),
    stage: 'planned', source_findings: [], run_id: runId, plan_id: planId, plan_digest: 'mock-digest' },
    items, skipped: [] };
  ws.fixPlans[runId] = plan;
  return { fix_plan_path: `/tmp/fix/${planId}.json`, fix_plan_md_path: `/tmp/fix/${planId}.md`,
    plan_id: planId, plan_digest: 'mock-digest', db_identity: body.db || 'dw_prod', db_type: 'mysql',
    item_count: items.length, skipped_count: 0, high_risk_count: 0 };
});
route('GET', /^\/api\/inspection\/fix\/plan$/, ({ query, ws }) =>
  ws.fixPlans[query.get('run_id') || ''] || { meta: { skill: '', run_at: now(), stage: 'none', source_findings: [] }, items: [], skipped: [] });
route('POST', /^\/api\/inspection\/fix\/context$/, ({ body, ws }) => {
  const art = artifactFor(ws, body.run_id || '', 'schema');
  const uids = body.finding_uids || [];
  return { run_id: body.run_id || '', db_type: 'mysql', db_identity: 'dw_prod',
    tables: [{ name: 'dwd_order', ops: {} }],
    items: uids.map((u) => ({ finding_uid: u, dimension: 'schema', severity: 'medium', category: '完整性', summary: '空值率超阈值' })),
    missing_uids: uids.filter((u) => !art.findings.some((f) => f.finding_uid === u)) };
});
route('POST', /^\/api\/inspection\/fix\/execute$/, ({ body, ws }) => {
  const runId = body.run_id || '';
  const plan = ws.fixPlans[runId];
  const uids = body.confirm_item_uids || [];
  if (plan) plan.items = plan.items.filter((it) => !uids.includes(it.item_id));
  return { fix_execution_path: `/tmp/fix/${newId('exec')}.json`, execution_id: newId('exec'),
    executed_count: uids.length, rejected_count: 0, failed_count: 0,
    verification_failed: 0, plan_path: body.plan_path || '', plan_digest: body.plan_digest || '' };
});
route('GET', /^\/api\/inspection\/findings\/([^/]+)$/, ({ m, ws, query }) => {
  const art = artifactFor(ws, query.get('run_id') || '', 'schema');
  return { run_id: query.get('run_id') || '', source: 'artifact', dimension: 'schema',
    finding: art.findings.find((f) => f.finding_uid === decodeURIComponent(m[1])) || art.findings[0] };
});
route('GET', /^\/api\/inspection\/([a-z-]+)$/, ({ m, ws, query }) => artifactFor(ws, query.get('run_id') || '', m[1]));

// ── BI 看板 ───────────────────────────────────────────────────────────────────
route('GET', /^\/api\/dataagent\/dashboard\/dimensions$/, ({ ws }) => ({ dimensions: ws.dimensions }));
route('GET', /^\/api\/dataagent\/dashboard\/dimensions\/([^/]+)\/values$/, ({ m, ws }) => {
  const d = find(ws.dimensions, 'dimension_id', decodeURIComponent(m[1]));
  return { values: d?.value_list || [] };
});
route('GET', /^\/api\/dataagent\/dashboard\/dimensions\/([^/]+)$/, ({ m, ws }) =>
  find(ws.dimensions, 'dimension_id', decodeURIComponent(m[1])) || notFound('dimension'));
route('POST', /^\/api\/dataagent\/dashboard\/dimensions\/([^/]+)\/(update|delete)$/, ({ m, body, ws }) => {
  const id = decodeURIComponent(m[1]), i = ws.dimensions.findIndex((d) => d.dimension_id === id);
  if (i < 0) return notFound('dimension');
  if (m[2] === 'delete') { ws.dimensions.splice(i, 1); return ok(); }
  Object.assign(ws.dimensions[i], body, { dimension_id: id, updated_at: now() });
  return ws.dimensions[i];
});
route('POST', /^\/api\/dataagent\/dashboard\/dimensions$/, ({ body, ws }) => {
  const d = { dimension_id: newId('dim'), name: body.name || '新维度', label: body.label ?? null,
    description: body.description ?? null, dim_type: body.dim_type || 'category',
    value_source: body.value_source || 'manual', value_sql: body.value_sql ?? null,
    value_list: body.value_list ?? null, datasource_ref: body.datasource_ref ?? null,
    source_id: body.source_id ?? null, created_at: now(), updated_at: now() };
  ws.dimensions.push(d); return d;
});
route('GET', /^\/api\/dataagent\/dashboard\/dashboards$/, ({ ws, query }) => {
  let items = ws.dashboards;
  if (query.get('status')) items = items.filter((d) => d.status === query.get('status'));
  if (query.get('owner')) items = items.filter((d) => d.owner === query.get('owner'));
  return { dashboards: items, total: items.length };
});
route('GET', /^\/api\/dataagent\/dashboard\/dashboards\/([^/]+)\/cards$/, ({ m, ws }) =>
  ({ cards: ws.cards.filter((c) => c.dashboard_id === decodeURIComponent(m[1])) }));
route('POST', /^\/api\/dataagent\/dashboard\/dashboards\/([^/]+)\/reorder$/, ({ m, body, ws }) => {
  const ids = body.card_ids || [];
  ids.forEach((id, i) => { const c = find(ws.cards, 'card_id', id); if (c) c.order_index = i; });
  return ok();
});
route('POST', /^\/api\/dataagent\/dashboard\/dashboards\/([^/]+)\/render$/, ({ m, ws }) => {
  const id = decodeURIComponent(m[1]);
  const d = find(ws.dashboards, 'dashboard_id', id) || ws.dashboards[0];
  return { dashboard_id: id, name: d.name, description: d.description,
    layout_json: d.layout_json, filter_defaults: d.filter_defaults,
    cards: ws.cards.filter((c) => c.dashboard_id === id).sort((a, b) => a.order_index - b.order_index)
      .map((c) => ({ card_id: c.card_id, title: c.title, card_type: c.card_type, metric_id: c.metric_id,
        grid_pos: c.grid_pos, echarts_option: c.echarts_option, current_value: 128430 })) };
});
route('POST', /^\/api\/dataagent\/dashboard\/cards\/([^/]+)\/render$/, ({ m, ws }) => {
  const c = find(ws.cards, 'card_id', decodeURIComponent(m[1])) || ws.cards[0];
  return { card_id: c.card_id, title: c.title, card_type: c.card_type, metric_id: c.metric_id,
    grid_pos: c.grid_pos, echarts_option: c.echarts_option, current_value: 128430 };
});
route('POST', /^\/api\/dataagent\/dashboard\/dashboards\/([^/]+)\/cards\/([^/]+)\/(update|delete)$/, ({ m, body, ws }) => {
  const i = ws.cards.findIndex((c) => c.card_id === decodeURIComponent(m[2]));
  if (i < 0) return notFound('card');
  if (m[3] === 'delete') { ws.cards.splice(i, 1); return ok(); }
  Object.assign(ws.cards[i], body, { card_id: ws.cards[i].card_id, dashboard_id: decodeURIComponent(m[1]), updated_at: now() });
  return ws.cards[i];
});
route('POST', /^\/api\/dataagent\/dashboard\/dashboards\/([^/]+)\/cards$/, ({ m, body, ws }) => {
  const c = { card_id: newId('card'), dashboard_id: decodeURIComponent(m[1]),
    metric_id: body.metric_id ?? null, title: body.title || '新卡片',
    card_type: body.card_type || 'chart', chart_spec: body.chart_spec ?? null,
    echarts_option: body.echarts_option ?? null, sql_query: body.sql_query ?? null,
    datasource_ref: body.datasource_ref ?? null, source_id: body.source_id ?? null,
    sparkline_sql: body.sparkline_sql ?? null,
    grid_pos: body.grid_pos || { row: 0, col: 0, w: 6, h: 4 },
    display_format: body.display_format ?? null, trend_direction: body.trend_direction ?? null,
    order_index: ws.cards.filter((x) => x.dashboard_id === decodeURIComponent(m[1])).length,
    created_at: now(), updated_at: now() };
  ws.cards.push(c); return c;
});
route('POST', /^\/api\/dataagent\/dashboard\/dashboards\/([^/]+)\/(update|delete)$/, ({ m, body, ws }) => {
  const id = decodeURIComponent(m[1]), i = ws.dashboards.findIndex((d) => d.dashboard_id === id);
  if (i < 0) return notFound('dashboard');
  if (m[2] === 'delete') { ws.cards = ws.cards.filter((c) => c.dashboard_id !== id); ws.dashboards.splice(i, 1); return ok(); }
  Object.assign(ws.dashboards[i], body, { dashboard_id: id, updated_at: now() });
  return ws.dashboards[i];
});
route('GET', /^\/api\/dataagent\/dashboard\/dashboards\/([^/]+)$/, ({ m, ws }) =>
  find(ws.dashboards, 'dashboard_id', decodeURIComponent(m[1])) || notFound('dashboard'));
route('POST', /^\/api\/dataagent\/dashboard\/dashboards$/, ({ body, ws }) => {
  const d = { dashboard_id: newId('dbd'), name: body.name || '新看板', description: body.description ?? null,
    owner: body.owner || '经营分析', layout_json: body.layout_json || {}, filter_defaults: body.filter_defaults ?? null,
    status: 'active', source_type: 'manual', source_ref: null, created_at: now(), updated_at: now() };
  ws.dashboards.push(d); return d;
});
route('POST', /^\/api\/dataagent\/dashboard\/import-from-report$/, ({ body, ws }) => {
  const d = { dashboard_id: newId('dbd'), name: body.dashboard_name || '导入看板', description: null,
    owner: '经营分析', layout_json: {}, filter_defaults: null, status: 'active',
    source_type: 'dw-report', source_ref: body.spec_path || null, created_at: now(), updated_at: now() };
  ws.dashboards.push(d); return d;
});

// ── 指标 V2 ───────────────────────────────────────────────────────────────────
route('GET', /^\/api\/dataagent\/metrics\/v2\/health$/, () => ({
  enabled: true,
  semantic: { available: true, mode: 'builtin-mock', detail: '内置有状态 mock 语义层', error_code: null },
  capabilities: { named_graphs: false, sparql: false, rdf_import: false, shacl: false, provenance: false, multi_instance: false },
  semantic_refs: [], projection_status: null, status: 'ok', version: 'v2',
}));
route('GET', /^\/api\/dataagent\/metrics\/v2\/metrics$/, ({ ws, query }) => {
  let items = ws.metrics;
  if (query.get('status')) items = items.filter((m) => m.status === query.get('status'));
  if (query.get('keyword')) items = items.filter((m) => m.name.includes(query.get('keyword')));
  return { metrics: items, total: items.length };
});
route('GET', /^\/api\/dataagent\/metrics\/v2\/metrics\/([^/]+)\/context$/, ({ m, ws }) => {
  const x = find(ws.metrics, 'metric_key', decodeURIComponent(m[1])) || ws.metrics[0];
  return { metric_key: x.metric_key, status: 'ready', recall: { entries: [] }, schema_subgraph: { nodes: [], edges: [] } };
});
route('GET', /^\/api\/dataagent\/metrics\/v2\/metrics\/([^/]+)\/terms$/, ({ m, ws }) => {
  const x = find(ws.metrics, 'metric_key', decodeURIComponent(m[1])) || ws.metrics[0];
  return { metric_key: x.metric_key, terms: [], bound_term_ids: [] };
});
route('POST', /^\/api\/dataagent\/metrics\/v2\/metrics\/([^/]+)\/terms$/, ({ m, body }) => ({
  metric_key: decodeURIComponent(m[1]), bound: true, term_id: body.term_id || '', status: 'ok', ok: true,
}));
route('GET', /^\/api\/dataagent\/metrics\/v2\/metrics\/([^/]+)$/, ({ m, ws }) => {
  const x = find(ws.metrics, 'metric_key', decodeURIComponent(m[1]));
  return x ? { ...x, binding: null, revisions: [], terms: [] } : notFound('metric');
});
route('POST', /^\/api\/dataagent\/metrics\/v2\/metrics\/([^/]+)\/(update|revisions|delete)$/, ({ m, body, ws }) => {
  const key = decodeURIComponent(m[1]), i = ws.metrics.findIndex((x) => x.metric_key === key);
  if (i < 0) return notFound('metric');
  const action = m[2];
  if (action === 'delete') {
    ws.metrics.splice(i, 1);
    return { deleted: true, metric_key: key, revisions: 1, bindings: 0, mappings: 0,
      projection: { status: 'ok', detail: 'mock' } };
  }
  if (action === 'revisions') {
    ws.metrics[i].latest_revision = { ...ws.metrics[i].latest_revision,
      display_name: body.display_name || ws.metrics[i].name, revision_no: (ws.metrics[i].latest_revision?.revision_no || 1) + 1,
      status: 'candidate' };
    ws.metrics[i].revision_count += 1;
    return { revision: { revision_no: ws.metrics[i].revision_count, status: 'candidate', display_name: ws.metrics[i].name },
      carried_term_maps: [], candidate_mappings: [] };
  }
  Object.assign(ws.metrics[i], body, { metric_key: key, updated_at: now() });
  return ws.metrics[i];
});
route('POST', /^\/api\/dataagent\/metrics\/v2\/metrics$/, ({ body, ws }) => {
  const key = body.metric_key || newId('metric');
  const x = { metric_id: newId('met'), metric_key: key, name: body.name || key,
    description: body.description || '', owner: body.owner || '经营分析', status: 'draft',
    current_revision: null,
    latest_revision: { display_name: body.display_name || body.name || key, unit: body.unit || 'CNY',
      metric_type: body.metric_type || 'sum', time_dimension: body.time_dimension || 'day', revision_no: 1, status: 'candidate' },
    revision_count: 1, has_published: false, updated_at: now() };
  ws.metrics.push(x);
  return { metric: x, revision: { revision_no: 1, status: 'candidate', display_name: x.name }, candidate_mappings: [] };
});
route('GET', /^\/api\/dataagent\/metrics\/v2\/releases$/, ({ ws }) => ({ releases: ws.releases }));
route('POST', /^\/api\/dataagent\/metrics\/v2\/releases\/publish$/, ({ body, ws }) => {
  const r = { release_id: newId('rel'), label: body.label || 'v2.' + (ws.releases.length + 3),
    status: 'published', projection_status: 'ready', error_code: '', error_message: '',
    published_at: now(), created_at: now(), effective_member_count: ws.metrics.length, outdated_member_count: 0 };
  ws.releases.unshift(r);
  ws.metrics.forEach((m) => { m.status = 'published'; m.has_published = true;
    if (m.current_revision) m.current_revision.status = 'published'; });
  return { release: r, projection: { projection_status: 'ready' } };
});
route('POST', /^\/api\/dataagent\/metrics\/v2\/ossie\/import$/, ({ body }) =>
  ({ revisions: [], bindings: [], candidate_mappings: [], created: Boolean(body) }));
route('POST', /^\/api\/dataagent\/metrics\/v2\/concept-map\/([^/]+)\/confirm$/, ({ m }) =>
  ({ mapping_id: decodeURIComponent(m[1]), status: 'confirmed', ok: true }));
route('POST', /^\/api\/dataagent\/metrics\/v2\/query$/, ({ body, ws }) => {
  const q = { query_id: newId('q'), metric_key: body.metric_key || '', created_at: now(),
    sql: body.sql || '', status: 'ok' };
  ws.queryLogs.unshift(q);
  return { rows: [{ date: '2026-12-09', gmv: 143500 }], columns: ['date', 'gmv'],
    row_count: 1, elapsed_ms: 9, query_id: q.query_id, path: '/tmp/mock', authoritative: true,
    degraded_reason: '', stale: false, sql: body.sql || 'select 1', dialect: 'mysql',
    release_id: ws.releases[0]?.release_id || '', metric_keys: body.metric_keys || [], warnings: [] };
});
route('POST', /^\/api\/dataagent\/metrics\/v2\/query-log\/([^/]+)\/feedback$/, ({ m, body, ws }) => {
  const q = find(ws.queryLogs, 'query_id', decodeURIComponent(m[1]));
  if (q) q.feedback = body.feedback || '';
  return { status: 'ok', ok: true, query_id: decodeURIComponent(m[1]) };
});
route('GET', /^\/api\/dataagent\/metrics\/v2\/query-log$/, ({ ws }) => ({ logs: ws.queryLogs }));

// ── 术语库 ────────────────────────────────────────────────────────────────────
const termSync = () => ({ status: 'idle' });
const termEntity = (body, id) => ({
  term_id: id, name: body.name || id, definition: body.definition || '',
  synonyms: Array.isArray(body.synonyms) ? body.synonyms.join(',') : (body.synonyms || ''),
  synonyms_list: Array.isArray(body.synonyms) ? body.synonyms : String(body.synonyms || '').split(',').filter(Boolean),
  status: 'active', owner: body.owner || '经营分析', source: 'manual',
  tags: body.tags || '', fingerprint: newId('fp'), created_at: now(), updated_at: now(),
});
route('GET', /^\/api\/dataagent\/glossary\/terms$/, ({ ws, query }) => {
  let items = ws.terms;
  const kw = query.get('keyword');
  if (kw) items = items.filter((t) => t.name.includes(kw) || t.definition.includes(kw));
  return { terms: items, ...pageOf(items, query) };
});
route('GET', /^\/api\/dataagent\/glossary\/terms\/([^/]+)$/, ({ m, ws }) =>
  find(ws.terms, 'term_id', decodeURIComponent(m[1])) || notFound('term'));
route('POST', /^\/api\/dataagent\/glossary\/terms\/import$/, ({ body, ws }) => {
  let imported = 0, updated = 0;
  (body.items || []).forEach((it, i) => {
    const ex = find(ws.terms, 'name', it.name);
    if (ex) { Object.assign(ex, it, { updated_at: now() }); updated += 1; }
    else { ws.terms.push(termEntity(it, newId('term'))); imported += 1; }
  });
  return { imported, updated, failed: [], sync: termSync() };
});
route('POST', /^\/api\/dataagent\/glossary\/terms\/([^/]+)\/(update|delete)$/, ({ m, body, ws }) => {
  const id = decodeURIComponent(m[1]), i = ws.terms.findIndex((t) => t.term_id === id);
  if (i < 0) return notFound('term');
  if (m[2] === 'delete') { ws.terms.splice(i, 1); return { term: { term_id: id }, sync: termSync() }; }
  Object.assign(ws.terms[i], body, { term_id: id, updated_at: now() });
  return { term: ws.terms[i], sync: termSync() };
});
route('POST', /^\/api\/dataagent\/glossary\/terms$/, ({ body, ws }) => {
  // createDetailed 会保留 409 suggestions；同名给业务失败，前端据此走消歧
  if (find(ws.terms, 'name', body.name)) {
    return { status: 409, payload: { ok: false, error: '术语名称已存在',
      suggestions: ws.terms.filter((t) => t.name.includes(body.name)).map((t) => ({ term_id: t.term_id, name: t.name })) } };
  }
  const t = termEntity(body, newId('term'));
  ws.terms.push(t);
  return { term: t, sync: termSync() };
});
route('POST', /^\/api\/dataagent\/glossary\/reindex$/, ({ ws, wsId }) =>
  ({ workspace: wsId, terms: ws.terms.length, graph: { status: 'ok' }, vector: { status: 'ok', rebuilt: 0 } }));

// ── 业务知识 ──────────────────────────────────────────────────────────────────
route('GET', /^\/api\/dataagent\/knowledge\/assets$/, ({ ws, query }) => {
  let items = ws.knowledgeAssets;
  if (query.get('status')) items = items.filter((a) => a.status === query.get('status'));
  return { assets: items, total: items.length, ...pageOf(items, query),
    status_counts: { published: ws.knowledgeAssets.filter((a) => a.status === 'published').length,
      draft: ws.knowledgeAssets.filter((a) => a.status === 'draft').length },
    pending_count: 0 };
});
route('GET', /^\/api\/dataagent\/knowledge\/documents$/, ({ ws, query }) =>
  ({ documents: ws.documents, total: ws.documents.length, ...pageOf(ws.documents, query) }));
route('GET', /^\/api\/dataagent\/knowledge\/retired\/sources$/, () => ({ sources: [] }));
route('POST', /^\/api\/dataagent\/knowledge\/retired\/purge$/, ({ body, ws }) => {
  const ids = body.asset_ids || [];
  ws.knowledgeAssets = ws.knowledgeAssets.filter((a) => !ids.includes(a.asset_id));
  return { deleted: ids.length, asset_ids: ids };
});
route('GET', /^\/api\/dataagent\/knowledge\/extraction-config$/, () => ({ enabled: true, mode: 'auto' }));
route('POST', /^\/api\/dataagent\/knowledge\/extraction-config$/, ({ body }) => ({ enabled: true, mode: body.mode || 'auto' }));
route('DELETE', /^\/api\/dataagent\/knowledge\/extraction-config$/, () => ({ enabled: false }));
route('POST', /^\/api\/dataagent\/knowledge\/documents\/upload$/, ({ body, ws }) => {
  const d = { version_id: newId('doc'), document_id: newId('docg'), source_id: body.source_id || '',
    name: body.file_name || 'upload.txt', sha256: 'mock', status: 'uploaded',
    created_at: now(), updated_at: now(), extraction_status: 'pending' };
  ws.documents.unshift(d);
  return { version_id: d.version_id, document_id: d.document_id, name: d.name, status: d.status };
});
route('POST', /^\/api\/dataagent\/knowledge\/documents\/extract$/, ({ body, ws }) => {
  (body.version_ids || []).forEach((id) => {
    const d = find(ws.documents, 'version_id', id);
    if (d) { d.status = 'extracted'; d.extraction_status = 'done'; }
  });
  return { status: 'ok', version_ids: body.version_ids || [] };
});
route('POST', /^\/api\/dataagent\/knowledge\/documents\/([^/]+)\/candidates\/extract$/, ({ m, ws }) => {
  const a = { asset_id: newId('ka'), asset_type: 'document', title: '文档候选知识', content: '',
    status: 'draft', revision: 1, version_no: 1, source: { origin: 'document', version_id: decodeURIComponent(m[1]) } };
  ws.knowledgeAssets.push(a);
  return { asset: a, candidates: [a.asset_id] };
});
route('DELETE', /^\/api\/dataagent\/knowledge\/documents\/([^/]+)$/, ({ m, ws }) => {
  const i = ws.documents.findIndex((d) => d.version_id === decodeURIComponent(m[1]));
  if (i < 0) return notFound('document');
  ws.documents.splice(i, 1); return ok();
});
route('POST', /^\/api\/dataagent\/knowledge\/assets\/([^/]+)\/clone-candidate$/, ({ m, ws }) => {
  const src = find(ws.knowledgeAssets, 'asset_id', decodeURIComponent(m[1]));
  const a = { ...clone(src || {}), asset_id: newId('ka'), status: 'draft', revision: 1,
    supersedes_asset_id: decodeURIComponent(m[1]) };
  ws.knowledgeAssets.push(a); return { asset: a };
});
route('POST', /^\/api\/dataagent\/knowledge\/assets\/([^/]+)\/(update|transition)$/, ({ m, body, ws }) => {
  const id = decodeURIComponent(m[1]), a = find(ws.knowledgeAssets, 'asset_id', id);
  if (!a) return notFound('asset');
  if (m[2] === 'transition') a.status = body.action === 'publish' ? 'published' : (body.action || a.status);
  else Object.assign(a, body, { asset_id: id });
  a.revision = (a.revision || 1) + 1;
  return { asset: a };
});
route('POST', /^\/api\/dataagent\/knowledge\/assets$/, ({ body, ws }) => {
  const a = { asset_id: newId('ka'), asset_type: body.asset_type || 'document',
    title: body.title || '新知识资产', content: body.content || '', status: 'draft',
    revision: 1, version_no: 1, source: body.source || { origin: 'manual' } };
  ws.knowledgeAssets.push(a); return { asset: a };
});
route('GET', /^\/api\/dataagent\/knowledge\/schema$/, ({ ws }) => ({ status: ws.enrichment.status, tables: ws.tables.map((t) => t.name) }));

// ── 分析追踪 ──────────────────────────────────────────────────────────────────
route('GET', /^\/api\/dataagent\/analysis\/sessions$/, ({ ws }) => ({ sessions: ws.analysisSessions }));
route('GET', /^\/api\/dataagent\/analysis\/sessions\/([^/]+)$/, ({ m, ws }) => {
  const s = find(ws.analysisSessions, 'analysis_id', decodeURIComponent(m[1]));
  return s ? { ...s, traces: [{ step: 1, name: '意图识别', status: 'ok' }, { step: 2, name: 'SQL 生成', status: 'ok' }] } : notFound('session');
});

// ── 语义浏览器 ────────────────────────────────────────────────────────────────
route('GET', /^\/api\/dataagent\/semantic\/browse$/, ({ ws, query }) => {
  const items = [
    { id: 'tbl_dwd_order', kind: 'table', kind_label: '表', label: 'dwd_order', description: '订单明细', details: { row_count: 128430, columns: 18 } },
    { id: 'm_gmv', kind: 'metric', kind_label: '指标', label: 'GMV', description: '成交总额', details: { unit: 'CNY' } },
    { id: 'f_amount', kind: 'field', kind_label: '字段', label: 'amount', description: '订单金额', details: { data_type: 'decimal' } },
  ].concat(ws.metrics.map((m) => ({ id: 'm_' + m.metric_key, kind: 'metric', kind_label: '指标',
    label: m.name, description: m.description, details: { unit: m.latest_revision?.unit || '' } })));
  const q = query.get('q') || query.get('keyword');
  const shown = q ? items.filter((x) => x.label.includes(q)) : items;
  return { items: shown, total: shown.length, page: Number(query.get('page') || 1),
    page_size: Number(query.get('page_size') || 20),
    edges: [{ id: 'e_gmv', source: 'tbl_dwd_order', target: 'm_gmv', label: '派生', basis: 'semantic' }],
    neighborhood_total: shown.length,
    sources: ws.sources.map((s) => ({ id: s.source_id, name: s.name || s.ref })),
    warnings: [],
    tables: ws.tables.map((t) => ({ name: t.name, columns: t.column_count, profile: { row_count: t.row_count } })),
    nodes: ws.tables.map((t) => ({ id: t.name, type: 'table' })),
  };
});
route('GET', /^\/api\/dataagent\/semantic\/runs$/, ({ ws, query }) => {
  let runs = ws.semanticRuns;
  if (query.get('source_id')) runs = runs.filter((r) => r.source_id === query.get('source_id'));
  return { runs, total: runs.length };
});
route('POST', /^\/api\/dataagent\/semantic\/runs$/, ({ body, ws }) => {
  const r = { run_id: newId('sem'), source_id: body.source_id || '', trigger_type: body.trigger_type || 'manual',
    status: 'success', error_json: null, started_at: now(), finished_at: now() };
  ws.semanticRuns.unshift(r); return r;
});

// ── 工作空间管理（datasourceWorkspaceStore 的 create/update/delete） ───────────
route('POST', /^\/api\/dataagent\/workspaces$/, ({ body, wsId }) => {
  const id = newId('ws');
  db.workspaces.push({ workspace_id: id, name: body.name || id, created_at: now() });
  db.data[id] = seed(id);
  return { workspace_id: id, name: body.name || id, description: body.description || '', origin: 'ui', sources: [], metadata: {} };
});
route('POST', /^\/api\/dataagent\/workspaces\/([^/]+)\/update$/, ({ m, body }) => {
  const id = decodeURIComponent(m[1]), w = find(db.workspaces, 'workspace_id', id);
  if (!w) return notFound('workspace');
  if (body.name) w.name = body.name;
  return { workspace_id: id, name: w.name, description: body.description || '', origin: 'ui', sources: [], metadata: {} };
});
route('POST', /^\/api\/dataagent\/workspaces\/([^/]+)\/delete$/, ({ m }) => {
  const id = decodeURIComponent(m[1]);
  if (db.workspaces.length <= 1) {
    return { status: 400, payload: { ok: false, error: 'cannot_delete_last_workspace' } };
  }
  db.workspaces = db.workspaces.filter((w) => w.workspace_id !== id);
  delete db.data[id];
  if (db.current === id) db.current = db.workspaces[0]?.workspace_id || 'default';
  return ok({ workspace_id: id });
});

/** 分发一个业务 API 请求；非 GET 统一持久化，保证写→读一致。 */
function handleApi(method, pathname, query, body) {
  const wsId = query.get('workspace_id') || body?.workspace_id || db.current;
  const ws = wsData(wsId);
  const echo = { workspace_id: wsId };
  const ctx = { method, pathname, query, body, ws, wsId, echo, db, save, newId, now };
  for (const r of API_ROUTES) {
    if (r.method !== '*' && r.method !== method) continue;
    const match = r.re.exec(pathname);
    if (!match) continue;
    const out = r.handler({ ...ctx, m: match });
    if (out && typeof out === 'object' && 'status' in out && 'payload' in out) {
      if (method !== 'GET') save();
      return { status: out.status, payload: { ...echo, ...out.payload } };
    }
    if (method !== 'GET') save();
    return { status: 200, payload: { ...echo, ...(out || {}) } };
  }
  // 未覆盖的端点（多为宿主外壳 / 其他模块）保持可用，但明确标记以便盘点覆盖率。
  return { status: 200, payload: { ...echo, status: 'ok', ok: true,
    path: pathname, items: [], request: body || {}, _mock_unimplemented: true } };
}

// ── 反向代理（DS_BACKEND_BASE 存在时，直接对接 DataSwarm 独立后端） ──────────────
// 从真后端取工作空间列表，归一成插件 Handler 期望的 {workspace_id, name} 形状。
// DataSwarm 重构版的 /api/dataagent/workspaces 返回 {workspaces:[{workspace_id,name,...}]}；
// 旧版可能直接返回数组，两种都兼容。失败返回 null 让调用方明确报 502，不静默回落 mock，
// 避免 iframe src 注入后端不存在的 workspace_id。
function backendWorkspaces() {
  return new Promise((resolve) => {
    const target = new URL('/api/dataagent/workspaces', BACKEND_BASE);
    const mod = target.protocol === 'https:' ? https : http;
    const req = mod.get(target, { headers: { host: target.host } }, (r) => {
      let raw = '';
      r.on('data', (c) => { raw += c; });
      r.on('end', () => {
        try {
          if (r.statusCode !== 200) return resolve(null);
          const data = JSON.parse(raw);
          const list = Array.isArray(data) ? data : (data.workspaces || []);
          resolve(list.map((w) => ({
            workspace_id: w.workspace_id || w.id || w.name,
            name: w.name || w.workspace_id || w.id || '',
          })).filter((w) => w.workspace_id));
        } catch { resolve(null); }
      });
    });
    req.on('error', () => resolve(null));
    req.setTimeout(8000, () => { req.destroy(); resolve(null); });
  });
}

function proxyRequest(req, res, url) {
  const target = new URL(url.pathname + url.search, BACKEND_BASE);
  const mod = target.protocol === 'https:' ? https : http;
  const headers = { ...req.headers, host: target.host };
  delete headers['accept-encoding'];
  const upstream = mod.request(target, { method: req.method, headers }, (r) => {
    res.writeHead(r.statusCode || 502, r.headers);
    r.pipe(res);
  });
  upstream.on('error', (e) => json(res, 502, { error: `backend_unreachable: ${e.message}`, backend: BACKEND_BASE }));
  req.pipe(upstream);
}

// ── HTTP 工具 ──────────────────────────────────────────────────────────────────
function json(res, code, body) {
  const payload = JSON.stringify(body);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

async function readBody(req) {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { return { _raw: raw }; }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.icns': 'image/icns',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.map': 'application/json; charset=utf-8',
};

function serveFile(res, full, type) {
  res.writeHead(200, {
    'Content-Type': type || 'application/octet-stream',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
  });
  res.end(fs.readFileSync(full));
}

// 真实 Vite SPA：命中静态文件则直出，其余路径（/data-management、/embed 等）回 index.html。
function serveDist(res, p) {
  const rel = p.replace(/^\/+/, '');
  const full = path.resolve(DS_DIST_DIR, rel);
  const root = path.resolve(DS_DIST_DIR) + path.sep;
  if (rel && full.startsWith(root) && fs.existsSync(full) && fs.statSync(full).isFile()) {
    serveFile(res, full, MIME[path.extname(full).toLowerCase()]);
    return true;
  }
  const idx = path.join(DS_DIST_DIR, 'index.html');
  if (fs.existsSync(idx)) {
    serveFile(res, idx, MIME['.html']);
    return true;
  }
  return false;
}

// ── 路由 ───────────────────────────────────────────────────────────────────────
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  let p;
  try { p = decodeURIComponent(url.pathname); } catch { p = url.pathname; }

  if (req.method === 'OPTIONS') return json(res, 204, {});

  try {
    // 真实前端静态资源 + SPA fallback（iframe src 指向这里，cross-origin 于宿主 Web UI）。
    // /legacy 保留上一版手写 mock 页，便于对照；/app.js、/styles.css 仍由 public/ 提供。
    if (req.method === 'GET' && !p.startsWith('/api/') && !p.startsWith('/auth-api/')
        && !p.startsWith('/share-api/') && !p.startsWith('/internal/')) {
      if (p === '/app.js' || p === '/styles.css' || p === '/preview.html' || p === '/legacy' || p.startsWith('/legacy/')) {
        const file = p.startsWith('/legacy/') ? p.slice('/legacy/'.length)
          : (p === '/legacy' ? 'index.html' : p.slice(1));
        const full = path.join(PUBLIC_DIR, file);
        if (fs.existsSync(full) && fs.statSync(full).isFile()) {
          return serveFile(res, full, MIME[path.extname(full).toLowerCase()]);
        }
        return json(res, 404, { error: 'missing_asset', file });
      }
      if (serveDist(res, p)) return;
      return json(res, 404, { error: 'missing_asset', path: p });
    }

    // 插件 Handler 使用的工作空间 API（workspace_id 的唯一来源）
    // 对接真后端（DS_BACKEND_BASE）时，工作空间必须来自后端，否则 iframe src 注入的
    // workspace_id 在后端不存在（DataSwarm 重构版默认空间为 default-ws，而非 mock 的 default）。
    if (p === '/api/workspace/current' && req.method === 'GET') {
      if (BACKEND_BASE) {
        const ws = await backendWorkspaces();
        if (!ws) return json(res, 502, { error: 'backend_workspaces_unreachable', backend: BACKEND_BASE });
        const current = ws.find((w) => w.workspace_id === db.current) || ws[0];
        if (current) db.current = current.workspace_id;
        return json(res, 200, { workspace_id: current?.workspace_id || db.current, name: current?.name || '' });
      }
      return json(res, 200, { workspace_id: db.current, name: wsName(db.current) });
    }
    if (p === '/api/workspace/list' && req.method === 'GET') {
      if (BACKEND_BASE) {
        const ws = await backendWorkspaces();
        if (!ws) return json(res, 502, { error: 'backend_workspaces_unreachable', backend: BACKEND_BASE });
        if (!ws.some((w) => w.workspace_id === db.current)) db.current = ws[0]?.workspace_id || db.current;
        return json(res, 200, { workspaces: ws, current: db.current });
      }
      return json(res, 200, { workspaces: db.workspaces, current: db.current });
    }
    if (p === '/api/workspace/current' && req.method === 'POST') {
      const body = await readBody(req);
      const known = BACKEND_BASE
        ? (await backendWorkspaces())?.some((w) => w.workspace_id === body.workspace_id)
        : db.workspaces.some((w) => w.workspace_id === body.workspace_id);
      if (!known) {
        return json(res, 404, { error: 'not_found', workspace_id: body.workspace_id });
      }
      db.current = body.workspace_id;
      save();
      const fwd = notifyWorkspaceChange(body.session_id, { workspace_id: db.current, action: 'select' });
      json(res, 200, { status: 'ok', workspace_id: db.current, notify_forwarded: Boolean(body.session_id) });
      fwd.then((r) => console.log(`[notify] select=${db.current} -> ${JSON.stringify(r)}`));
      return;
    }
    if (p === '/api/workspace' && req.method === 'POST') {
      const body = await readBody(req);
      const workspace_id = newId('ws');
      const name = body.name || workspace_id;
      db.workspaces.push({ workspace_id, name, created_at: new Date().toISOString() });
      db.data[workspace_id] = seed(workspace_id);
      save();
      const fwd = notifyWorkspaceChange(body.session_id, { workspace_id, name, action: 'create' });
      json(res, 200, { status: 'ok', workspace_id, name, notify_forwarded: Boolean(body.session_id) });
      fwd.then((r) => console.log(`[notify] create=${workspace_id} -> ${JSON.stringify(r)}`));
      return;
    }

    // 真实 DataSwarm 前端初始化时探测的宿主能力端点（个人版形态的最小可用响应）。
    // 这些不是业务 API，不走 DS_BACKEND_BASE 反代。
    if (p === '/api/web-config') {
      return json(res, 200, { remote: false, iam_enabled: false, edition: 'personal' });
    }
    if (p.startsWith('/auth-api/')) {
      return json(res, 200, { ok: true, is_admin: true, permissions: [] });
    }
    if (p.startsWith('/share-api/')) {
      return json(res, 200, { ok: true, snapshot: null });
    }
    // 必须限定 GET：POST /api/dataagent/workspaces 是 datasourceWorkspaceStore 的
    // createWorkspace 端点，要落到 handleApi 的路由表，不能被初始化响应吞掉。
    // 对接真实后端时，工作空间列表必须由后端提供：否则前端 store 会拿本地 mock 的
    // default 空间覆盖 iframe src 注入的 workspace_id，导致业务请求串空间。
    if (p === '/api/dataagent/workspaces' && req.method === 'GET' && !BACKEND_BASE) {
      // 自愈：工作空间被删空时保证前端 store 仍能选到 default（真实后端有系统默认空间）。
      if (!db.workspaces.length) {
        db.workspaces.push({ workspace_id: 'default', name: '默认空间', created_at: now() });
        if (!db.data.default) db.data.default = seed('default');
        db.current = 'default';
        save();
      }
      return json(res, 200, {
        workspace_id: db.current,
        current_workspace_id: db.current,
        current: db.current,
        workspaces: db.workspaces.map((w) => ({
          workspace_id: w.workspace_id,
          name: w.name,
          description: w.created_at || '',
          origin: 'ui',
          // DataManagementApp 的下拉选项来自这里；与 DatasourceWorkspaceSummary.sources 对齐。
          sources: wsData(w.workspace_id).sources.map((s) => ({ source_id: s.source_id, name: s.ref, type: s.type })),
          metadata: { type: 'mysql', database: 'dw_prod' },
        })),
        total: db.workspaces.length,
      });
    }

    // DataSwarm 业务 API：proxy 或内置有状态 mock
    if (p.startsWith('/api/dataagent/') || p.startsWith('/api/inspection/')) {
      if (BACKEND_BASE) return proxyRequest(req, res, url);
      const body = await readBody(req);
      const out = handleApi(req.method, p, url.searchParams, body);
      return json(res, out.status, out.payload);
    }

    // 宿主外壳 / 其他模块的非业务 API（connector、trajectory、rsi 等）：保持可用。
    if (p.startsWith('/api/')) {
      return json(res, 200, { status: 'ok', ok: true, path: p, items: [], request: {} });
    }

    return json(res, 404, { error: 'not_found', path: p });
  } catch (e) {
    return json(res, 500, { error: String(e).slice(0, 300) });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[dataswarm-iframe-service] http://127.0.0.1:${PORT}`);
  console.log(`[dataswarm-iframe-service] backend=${BACKEND_BASE || 'stateful built-in mock'} (set DS_BACKEND_BASE to join the real DataSwarm backend)`);
  console.log(`[dataswarm-iframe-service] workspace current=${db.current}, routes=${API_ROUTES.length}`);
});
