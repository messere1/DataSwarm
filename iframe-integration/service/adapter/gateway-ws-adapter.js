/**
 * GatewayWsAdapter —— gatewayWsAdapter.ts 的浏览器版 JS 等价实现（无构建链，ES module）。
 *
 * 契约来源：设计稿《iframe 插件直连 Gateway WS 的 Adapter 方案》§3；
 * 连接/重连/pending 表语义对齐宿主 `services/webClient.ts`。
 * 与 TS 版的差异：无 `import.meta.env`（无构建链，不注入 VITE_WS_BASE），
 * ws_base 解析为 window.jiuwenDesktop?.wsBase → 同源相对路径两级。
 *
 * 关键语义：
 * - connect() 于收到首帧 connection.ack 才 resolve（onopen 不算就绪）；
 * - 重连指数退避 1s→2^n 封顶 30s，之后 2s 常驻；
 * - pending 表 + 默认 15s 超时；断连 reject 全部 pending（WS_DISCONNECTED 可重试）；
 * - 握手 URL：{ws_base}/ws?user_id=<uid>，user_id 与宿主同款解析；
 * - 不做 runtime.resume，不传 provider/api_key/api_base/model。
 */

const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_CONNECT_TIMEOUT_MS = 15000;
/** disconnect() 等 close 事件的兜底窗口（对齐 webClient.ts） */
const DISCONNECT_GRACE_MS = 800;

const USER_ID_STORAGE_KEY = 'jiuwenswarm:user_id';

/** @typedef {'idle'|'connecting'|'ready'|'reconnecting'|'closed'} GatewayAdapterState */

/**
 * @typedef {Object} GatewayResFrame
 * @property {'res'} type
 * @property {string} id
 * @property {boolean} ok
 * @property {unknown} [payload]
 * @property {string} [error]
 * @property {string} [code]
 */

/**
 * @typedef {Object} GatewayEventFrame
 * @property {'event'} type
 * @property {string} event
 * @property {Record<string, unknown>} payload
 * @property {number} [seq]
 * @property {string} [stream_id]
 */

/**
 * @typedef {GatewayResFrame|GatewayEventFrame} GatewayFrame
 */

/**
 * @typedef {Object} GatewayAdapterError
 * @property {string} [code]
 * @property {string} [requestId]
 * @property {boolean} [retriable]
 * @property {unknown} [payload]
 */

/**
 * @typedef {Object} GatewayRequestOptions
 * @property {number} [timeoutMs] 默认 15000；0 表示不超时
 * @property {AbortSignal} [signal]
 */

/**
 * @typedef {Object} GatewayFireAndForgetOptions
 * @property {boolean} [isStream] is_stream:true 的请求正常路径无 res
 */

function normalizeBase(input) {
  return input.replace(/\/+$/, '');
}

function readUserIdFromQuery() {
  if (typeof window === 'undefined' || typeof window.location === 'undefined') {
    return '';
  }
  const raw = new URLSearchParams(window.location.search).get('user_id');
  return typeof raw === 'string' ? raw.trim() : '';
}

function readUserIdFromStorage() {
  try {
    const raw = window.localStorage.getItem(USER_ID_STORAGE_KEY);
    return typeof raw === 'string' ? raw.trim() : '';
  } catch {
    // localStorage 不可用（隐私模式等）时静默降级
    return '';
  }
}

function writeUserIdToStorage(value) {
  try {
    if (value) {
      window.localStorage.setItem(USER_ID_STORAGE_KEY, value);
    } else {
      window.localStorage.removeItem(USER_ID_STORAGE_KEY);
    }
  } catch {
    // localStorage 不可用（隐私模式等）时静默降级，不影响业务连接
  }
}

/** 与宿主 utils/userId.ts 的 resolveUserId 同款：query 命中时回写 localStorage。 */
function resolveUserId() {
  const fromQuery = readUserIdFromQuery();
  if (fromQuery) {
    writeUserIdToStorage(fromQuery);
    return fromQuery;
  }
  return readUserIdFromStorage();
}

/**
 * 浏览器版 ws_base 解析：window.jiuwenDesktop?.wsBase → 同源相对路径。
 * （TS 版中间还有 VITE_WS_BASE 一级；纯静态插件无构建链，默认同源相对路径。）
 */
function resolveWsBase() {
  const desktopWsBase = typeof window !== 'undefined' ? window.jiuwenDesktop?.wsBase : undefined;
  return desktopWsBase ? normalizeBase(desktopWsBase) : '';
}

/**
 * 重连退避：attempt 1..5 → 1s·2^(n-1) 封顶 30s；之后 2s 常驻。
 * 对齐宿主 services/connectionRetry.ts 的通用分支。
 * @param {number} attempt
 * @returns {number}
 */
function gatewayReconnectDelay(attempt) {
  return attempt <= 5 ? Math.min(1000 * 2 ** (attempt - 1), 30000) : 2000;
}

class GatewayWsAdapter {
  constructor() {
    /** @type {WebSocket|null} */
    this.ws = null;
    /** @type {GatewayAdapterState} */
    this.currentState = 'idle';
    /** @type {Map<string, Set<(frame: GatewayEventFrame) => void>>} */
    this.handlers = new Map();
    /** @type {Set<(frame: GatewayFrame) => void>} */
    this.frameHandlers = new Set();
    /** @type {Set<(state: GatewayAdapterState) => void>} */
    this.stateHandlers = new Set();
    /** @type {Map<string, {resolve:(v:unknown)=>void; reject:(r?:unknown)=>void; timeoutId:number|undefined}>} */
    this.pending = new Map();
    /** @type {number|null} */
    this.reconnectTimer = null;
    this.reconnectAttempts = 0;
    this.manualClose = false;
    /** @type {Promise<void>|null} */
    this.connectPromise = null;
    /** @type {(() => void)|null} */
    this.connectResolve = null;
    this.requestSeq = 0;
  }

  /** @returns {GatewayAdapterState} */
  get state() {
    return this.currentState;
  }

  /** @param {(state: GatewayAdapterState) => void} handler @returns {() => void} */
  onStateChange(handler) {
    this.stateHandlers.add(handler);
    return () => {
      this.stateHandlers.delete(handler);
    };
  }

  /**
   * 订阅指定事件名的 event 帧，返回解订阅函数。
   * 事件按 ws_id 物理寻址，只回流本连接发起的流；多会话并存时调用方
   * 自行按 payload.session_id 过滤（设计稿 §3 关键点 5）。
   * @param {string} event
   * @param {(frame: GatewayEventFrame) => void} handler
   * @returns {() => void}
   */
  on(event, handler) {
    const set = this.handlers.get(event) ?? new Set();
    set.add(handler);
    this.handlers.set(event, set);
    return () => {
      const target = this.handlers.get(event);
      if (!target) {
        return;
      }
      target.delete(handler);
      if (target.size === 0) {
        this.handlers.delete(event);
      }
    };
  }

  /**
   * 所有入站帧（res + event）的总线，返回解订阅函数。
   * 设计稿 §3 契约之外的附加能力，供插件事件日志/验收面板使用。
   * @param {(frame: GatewayFrame) => void} handler
   * @returns {() => void}
   */
  onAny(handler) {
    this.frameHandlers.add(handler);
    return () => {
      this.frameHandlers.delete(handler);
    };
  }

  /** 建立连接并等待 connection.ack；已有就绪连接时立即返回。 @returns {Promise<void>} */
  connect() {
    if (this.ws?.readyState === WebSocket.OPEN && this.currentState === 'ready') {
      return Promise.resolve();
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }

    this.manualClose = false;
    this.updateState(this.reconnectAttempts > 0 ? 'reconnecting' : 'connecting');

    const url = this.buildWsUrl();
    const promise = new Promise((resolve, reject) => {
      /** @type {WebSocket} */
      const ws = new WebSocket(url);
      this.ws = ws;
      this.connectResolve = resolve;
      const rejectClosedConnection = () =>
        reject(this.createError('连接在就绪前关闭', 'WS_CLOSED', undefined, false));

      ws.onopen = () => {
        // onopen 不算就绪：等待首帧 connection.ack（设计稿 §3 关键点 2）。
        if (this.ws !== ws) {
          rejectClosedConnection();
        }
      };

      ws.onmessage = (event) => {
        if (this.ws !== ws) return;
        this.handleIncoming(event.data);
      };

      ws.onerror = () => {
        if (this.ws !== ws) {
          rejectClosedConnection();
          return;
        }
        if (this.currentState !== 'ready') {
          reject(this.createError('WebSocket 错误', 'WS_ERROR', undefined, true));
        }
      };

      ws.onclose = (closeEvent) => {
        if (this.ws !== ws) {
          rejectClosedConnection();
          return;
        }
        this.ws = null;
        this.connectPromise = null;
        this.connectResolve = null;
        this.rejectAllPending(
          this.createError(`连接已断开（code ${closeEvent.code}）`, 'WS_DISCONNECTED', undefined, true),
        );
        // 对已就绪的旧 promise 重复 reject 是 no-op；未就绪的 connectPromise 在此收敛。
        rejectClosedConnection();
        if (this.manualClose || closeEvent.code === 1000) {
          this.updateState('closed');
          return;
        }
        this.scheduleReconnect();
      };
    });
    this.connectPromise = promise;
    return promise;
  }

  /** 主动断开：reject 全部 pending（WS_CLOSED 不可重试），等待 close 事件收敛。 @returns {Promise<void>} */
  disconnect() {
    this.manualClose = true;
    this.clearReconnectTimer();
    this.rejectAllPending(this.createError('连接已关闭', 'WS_CLOSED', undefined, false));
    const currentWs = this.ws;
    let closedPromise = Promise.resolve();
    if (currentWs) {
      closedPromise = new Promise((resolve) => {
        let finished = false;
        const finish = () => {
          if (finished) {
            return;
          }
          finished = true;
          resolve();
        };
        const timeoutId = window.setTimeout(finish, DISCONNECT_GRACE_MS);
        currentWs.addEventListener(
          'close',
          () => {
            window.clearTimeout(timeoutId);
            finish();
          },
          { once: true },
        );
        currentWs.close(1000, 'client disconnect');
      });
    }
    this.ws = null;
    this.connectPromise = null;
    this.connectResolve = null;
    this.updateState('closed');
    return closedPromise;
  }

  /**
   * 一问一答 RPC：resolve 于对应 res 帧（ok:true → payload；ok:false → 带服务端
   * error/code 的错误）。chat.send 这类流式请求的 res 只是 ack/失败，内容从事件流读取。
   * @template T
   * @param {string} method
   * @param {Record<string, unknown>} [params]
   * @param {GatewayRequestOptions} [options]
   * @returns {Promise<T>}
   */
  async request(method, params, options = {}) {
    await this.ensureReady();

    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw this.createError('连接不可用', 'WS_NOT_READY', undefined, true);
    }

    const id = this.generateRequestId();
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const message = {
      type: 'req',
      id,
      method,
      params: params ?? {},
    };

    return new Promise((resolve, reject) => {
      const timeoutId = timeoutMs === 0
        ? undefined
        : window.setTimeout(() => {
          this.finishPending(id);
          reject(this.createError('请求超时', 'REQUEST_TIMEOUT', id, true));
        }, timeoutMs);

      this.pending.set(id, { resolve: (value) => resolve(value), reject, timeoutId });

      if (options.signal) {
        const onAbort = () => {
          if (!this.pending.has(id)) {
            return;
          }
          window.clearTimeout(timeoutId);
          this.finishPending(id);
          reject(this.createError('请求已中止', 'REQUEST_ABORTED', id, false));
        };
        if (options.signal.aborted) {
          onAbort();
          return;
        }
        options.signal.addEventListener('abort', onAbort, { once: true });
      }

      try {
        this.ws.send(JSON.stringify(message));
      } catch (error) {
        window.clearTimeout(timeoutId);
        this.finishPending(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  /**
   * 发出去就不等了——给正常路径上压根不会有 res 的 is_stream 请求用
   * （语义同 webClient.ts sendFireAndForget）。真实状态全靠调用方订阅事件拿。
   * @param {string} method
   * @param {Record<string, unknown>} [params]
   * @param {GatewayFireAndForgetOptions} [options]
   * @returns {Promise<void>}
   */
  async sendFireAndForget(method, params, options = {}) {
    await this.ensureReady();

    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw this.createError('连接不可用', 'WS_NOT_READY', undefined, true);
    }

    const message = {
      type: 'req',
      id: this.generateRequestId(),
      method,
      params: params ?? {},
      ...(options.isStream ? { is_stream: true } : {}),
    };
    this.ws.send(JSON.stringify(message));
  }

  /** @returns {Promise<void>} */
  async ensureReady() {
    if (this.ws?.readyState === WebSocket.OPEN && this.currentState === 'ready') {
      return;
    }
    let timer;
    const connecting = this.connect();
    const connectingWs = this.ws;
    try {
      await Promise.race([
        connecting,
        new Promise((_, reject) => {
          timer = window.setTimeout(() => {
            if (this.ws === connectingWs) {
              this.ws = null;
              this.connectPromise = null;
              this.connectResolve = null;
              if (connectingWs && connectingWs.readyState !== WebSocket.CLOSED) {
                connectingWs.close(4000, 'connect timeout');
              }
              this.updateState('closed');
            }
            reject(this.createError('连接建立超时', 'WS_CONNECT_TIMEOUT', undefined, true));
          }, DEFAULT_CONNECT_TIMEOUT_MS);
        }),
      ]);
    } finally {
      if (timer !== undefined) {
        window.clearTimeout(timer);
      }
    }
  }

  /** @param {unknown} rawData */
  handleIncoming(rawData) {
    let parsed;
    try {
      parsed = JSON.parse(String(rawData));
    } catch {
      return;
    }

    const frame = this.normalizeIncoming(parsed);
    if (!frame) {
      return;
    }

    this.frameHandlers.forEach((handler) => {
      handler(frame);
    });

    if (frame.type === 'res') {
      this.resolvePending(frame);
      return;
    }

    if (frame.event === 'connection.ack') {
      this.markReady();
    }
    const handlers = this.handlers.get(frame.event);
    if (handlers) {
      handlers.forEach((handler) => {
        handler(frame);
      });
    }
  }

  /** 事件帧归一化：只认现行点分事件名主路径（LEGACY_EVENT_MAP 为旧网关兼容，不保留）。 */
  normalizeIncoming(input) {
    if (!input || typeof input !== 'object') {
      return null;
    }
    const msg = /** @type {Record<string, unknown>} */ (input);
    if (msg.type === 'res') {
      if (typeof msg.id !== 'string') {
        return null;
      }
      return {
        type: 'res',
        id: msg.id,
        ok: Boolean(msg.ok),
        payload: msg.payload,
        error: typeof msg.error === 'string' ? msg.error : undefined,
        code: typeof msg.code === 'string' ? msg.code : undefined,
      };
    }
    if (msg.type === 'event') {
      const event = typeof msg.event === 'string' ? msg.event : '';
      if (!event) {
        return null;
      }
      return {
        type: 'event',
        event,
        payload: this.normalizePayload(msg.payload),
        seq: typeof msg.seq === 'number' ? msg.seq : undefined,
        stream_id: typeof msg.stream_id === 'string' ? msg.stream_id : undefined,
      };
    }
    return null;
  }

  normalizePayload(payload) {
    if (!payload || typeof payload !== 'object') {
      return {};
    }
    return /** @type {Record<string, unknown>} */ (payload);
  }

  /** 收到 connection.ack：先置 ready 再 resolve connectPromise，避免调用方在未就绪态抢跑 request。 */
  markReady() {
    if (this.currentState !== 'ready') {
      this.reconnectAttempts = 0;
      this.updateState('ready');
    }
    const resolve = this.connectResolve;
    this.connectResolve = null;
    resolve?.();
  }

  /** @param {GatewayFrame & {type:'res'}} message */
  resolvePending(message) {
    const pending = this.pending.get(message.id);
    if (!pending) {
      return;
    }
    if (pending.timeoutId !== undefined) {
      window.clearTimeout(pending.timeoutId);
    }
    this.finishPending(message.id);

    if (message.ok) {
      pending.resolve(message.payload);
      return;
    }
    pending.reject(
      this.createError(
        message.error ?? '请求失败',
        message.code,
        message.id,
        this.isRetriableCode(message.code),
        message.payload,
      ),
    );
  }

  rejectAllPending(error) {
    this.pending.forEach((pending) => {
      if (pending.timeoutId !== undefined) {
        window.clearTimeout(pending.timeoutId);
      }
      pending.reject(error);
    });
    this.pending.clear();
  }

  finishPending(id) {
    this.pending.delete(id);
  }

  scheduleReconnect() {
    this.clearReconnectTimer();
    this.reconnectAttempts += 1;
    this.updateState('reconnecting');

    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      // 失败由 onclose 继续安排下一轮；内部调用不对外抛未处理拒绝。
      this.connect().catch(() => {});
    }, gatewayReconnectDelay(this.reconnectAttempts));
  }

  clearReconnectTimer() {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  /** @param {GatewayAdapterState} state */
  updateState(state) {
    this.currentState = state;
    this.stateHandlers.forEach((handler) => {
      handler(state);
    });
  }

  buildWsUrl() {
    const wsBase = resolveWsBase();
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const base = wsBase || `${protocol}//${window.location.host}`;
    const path = base.endsWith('/ws') || base.endsWith('/ws/gateway') ? '' : '/ws';
    // 浏览器 new WebSocket 无法设置自定义 header，身份走 query（同源 cookie 自动携带认证）。
    const params = new URLSearchParams();
    const userId = resolveUserId();
    if (userId) {
      params.set('user_id', userId);
    }
    const query = params.toString();
    const target = `${base}${path}`;
    return query ? `${target}?${query}` : target;
  }

  /** 格式对齐 webClient.ts：req_<base36时间戳>_<seq> */
  generateRequestId() {
    this.requestSeq += 1;
    const stamp = Date.now().toString(36);
    return `req_${stamp}_${this.requestSeq}`;
  }

  createError(message, code, requestId, retriable = false, payload = undefined) {
    const error = /** @type {Error & GatewayAdapterError} */ (new Error(message));
    error.code = code;
    error.requestId = requestId;
    error.retriable = retriable;
    error.payload = payload;
    return error;
  }

  isRetriableCode(code) {
    return code === 'REQUEST_TIMEOUT' || code === 'WS_DISCONNECTED' || code === 'WS_NOT_READY';
  }
}

// classic-script 兼容：上游 P2 sandbox（CSP sandbox 无 allow-same-origin）使 iframe 成为 opaque origin，
// ES module 被 CORS 拦截，改挂 window 全局。

window.GatewayWS = { GatewayWsAdapter, resolveUserId, resolveWsBase, gatewayReconnectDelay };
