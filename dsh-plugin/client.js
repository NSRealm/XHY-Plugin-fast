// C1: DeepSeek Harness ModuleLoader client panel for sessions, credential refresh, catalog lookup, and snapshots.
window.__ModuleLoader__.load({
  id: 'shanghuiyi-admin-tools',
  factory: require => {
    const module = { exports: {} };
    const exports = module.exports;
    const React = require('react');
    const { createElement: h, useState, useEffect, useCallback, useRef, useSyncExternalStore } = React;
    const API_BASE = '/api/xhy-admin';
    const WORKBENCH_ID = 'xhy-admin';
    const WORKBENCH_TITLE = '协会易工作台';
    const TAB_BODY_SLOT = 'sidebar.right.pane.tab';
    const WORKBENCH_SETTINGS_ROUTE = '/workbench-settings';
    const WORKBENCH_SESSION_ROUTE = '/workbench-session';
    const SESSION_PAGE_SIZE = 30;
    const VIEWS = [['sessions', '已保存会话'], ['catalog', '接口搜索'], ['snapshots', '改前快照']];
    const EMPTY_RESULTS = { items: null, pending: false, error: '' };
    const OPERATION_EFFECTS = {
      read: ['只读', 'success'],
      reversible: ['可逆修改', 'accent'],
      irreversible: ['不可逆操作', 'danger'],
      unknown: ['影响待确认', 'warning'],
    };

    async function api(route, options) {
      const res = await fetch(API_BASE + route, { credentials: 'same-origin', ...options });
      const data = await res.json().catch(() => ({ error: '非 JSON 响应' }));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      return data;
    }

    function createWorkbenchPreference() {
      let snapshot = { keepOpen: false, pending: true, error: '' };
      const listeners = new Set();
      function update(changes) {
        snapshot = { ...snapshot, ...changes };
        for (const listener of listeners) listener();
      }

      return {
        getSnapshot: () => snapshot,
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        async load(signal) {
          try {
            const { keepOpen } = await api(WORKBENCH_SETTINGS_ROUTE, { signal });
            if (!signal.aborted) update({ keepOpen, pending: false, error: '' });
          } catch {
            if (!signal.aborted) update({ pending: false, error: '读取工作台设置失败。' });
          }
        },
        async save(keepOpen) {
          if (snapshot.pending) return;
          update({ pending: true, error: '' });
          try {
            const saved = await api(WORKBENCH_SETTINGS_ROUTE, {
              method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ keepOpen }),
            });
            update({ keepOpen: saved.keepOpen, pending: false });
          } catch {
            update({ pending: false, error: '保存工作台设置失败，请重试。' });
          }
        },
      };
    }

    function WorkbenchPreferenceRow({ preference }) {
      const { keepOpen, pending, error } = useSyncExternalStore(preference.subscribe, preference.getSnapshot);
      return h('div', { className: 'xhy-workbench-setting' },
        h('label', null,
          h('span', null, '切换会话时保持协会易工作台开启'),
          h('input', {
            type: 'checkbox', role: 'switch', checked: keepOpen, disabled: pending,
            onChange: event => void preference.save(event.currentTarget.checked),
          }),
        ),
        error && h('p', { role: 'alert' }, error),
      );
    }

    function KeepWorkbenchOpen({ preference, sidebar }) {
      const keepOpen = useSyncExternalStore(preference.subscribe, () => preference.getSnapshot().keepOpen);
      const sessionId = useSyncExternalStore(sidebar.mounted.subscribe, sidebar.mounted.getSnapshot);
      const lastSession = useRef();

      useEffect(() => {
        const controller = new AbortController();
        void preference.load(controller.signal);
        return () => controller.abort();
      }, [preference]);

      useEffect(() => {
        if (!keepOpen) {
          lastSession.current = undefined;
          return;
        }
        if (!sessionId || lastSession.current === sessionId || sidebar.mounted.getSnapshot() !== sessionId) return;

        const active = sidebar.active();
        const existingId = active?.kind === WORKBENCH_ID ? active.id : sidebar.openTabs?.getSnapshot()
          .find(tab => tab.sessionId === sessionId && tab.kind === WORKBENCH_ID)?.tabId;
        if (existingId) {
          if (!sidebar.isExpanded()) sidebar.toggleExpanded();
          if (existingId !== active?.id) sidebar.focus(existingId);
        } else {
          sidebar.openTab(WORKBENCH_ID);
        }
        lastSession.current = sessionId;
      }, [keepOpen, sessionId, sidebar]);

      return null;
    }

    async function readResults(route, setResult, errorLabel) {
      setResult(current => ({ ...current, pending: true, error: '' }));
      try {
        const result = await api(route);
        setResult({ items: result.items || [], pending: false, error: '' });
      } catch (e) {
        setResult(current => ({ ...current, pending: false, error: `${errorLabel}：${e.message}` }));
      }
    }

    function Badge({ tone, children }) {
      return h('span', { className: 'xhy-workbench-badge', 'data-tone': tone }, children);
    }

    function Metric({ label, children, action }) {
      return h('div', { className: `xhy-workbench-metric${action ? ' xhy-workbench-metric-with-action' : ''}` },
        h('dt', null, label),
        h('dd', null, children),
        action && h('dd', { className: 'xhy-workbench-metric-action' }, action),
      );
    }

    function Message({ tone, children }) {
      return h('p', { className: 'xhy-workbench-message', 'data-tone': tone, role: 'status' }, children);
    }

    // C15: 首次发言前，Harness 的工作目录行固定显示「新会话」。只在该空白行展示已保存的标题。
    function AssociationDraftTitle({ sessionId, useSessions }) {
      const title = useSessions(state => {
        const row = state.byId[sessionId];
        return row?.blank ? row.title : undefined;
      });
      if (!title) return null;
      const label = `[data-row-key="session:${CSS.escape(sessionId)}"] > span:nth-child(2):last-child`;
      return h('style', null, `
        ${label} > span { display: none; }
        ${label}::before { content: "${CSS.escape(title)}"; }
      `);
    }

    function ConversationAssociation({ sessionId, useSessions }) {
      const [result, setResult] = useState(null);
      useEffect(() => {
        if (!sessionId) return;
        const controller = new AbortController();
        const query = new URLSearchParams({ sessionId });
        api(`${WORKBENCH_SESSION_ROUTE}?${query}`, { signal: controller.signal }).then(({ association }) => {
          if (!controller.signal.aborted) setResult({ sessionId, association });
        }).catch(() => {
          if (!controller.signal.aborted) setResult({ sessionId, error: true });
        });
        return () => controller.abort();
      }, [sessionId]);

      if (!result || result.sessionId !== sessionId) return null;
      if (result.error) return h('p', { className: 'xhy-conversation-association', role: 'alert' }, '无法读取本会话的默认协会。');
      if (!result.association) return null;
      const { chamberName, shId } = result.association;
      return h(React.Fragment, null,
        h(AssociationDraftTitle, { sessionId, useSessions }),
        h('p', { className: 'xhy-conversation-association' },
          chamberName ? `默认协会 ${chamberName}（${shId}）` : `默认协会 ${shId}`,
        ),
      );
    }

    // C2, C4: directory placeholders have no administrator yet. All saved cards require the full identity.
    function applyLogin(list, identity, { firstPage = false, newlyLoggedIn = false } = {}) {
      if (!list?.items) return list;
      const matches = card => card.shId === identity.shId && (card.unlogged ||
        (card.branchId === identity.branchId && card.adminId === identity.adminId));
      const items = list.items.map(card => matches(card) ? identity : card);
      if (firstPage && !items.includes(identity)) {
        items.unshift(identity);
        if (items.length > SESSION_PAGE_SIZE) items.pop();
      }
      return { ...list, items, savedTotal: list.savedTotal + (newlyLoggedIn ? 1 : 0) };
    }

    function SessionCard({ session, disabled, opening, onOpenSession, onOpenAdmin }) {
      const { chamberName, shId, adminName, expired, reauthRequired, unlogged } = session;
      const name = chamberName || `协会 ${shId}`;
      const branch = session.branchId && session.branchId !== '0' ? `分会 ${session.branchId}` : '';
      const details = [adminName, chamberName && `协会 ${shId}`, branch].filter(Boolean).join(' · ');
      const needsLogin = expired || reauthRequired;
      const canOpen = !needsLogin && !unlogged;
      const status = unlogged ? '未登录' : reauthRequired ? '需重新登录' : expired ? '已过期' : '有效';
      const action = unlogged ? '登录' : needsLogin ? '重新登录' : '打开或切回';
      const tone = unlogged ? undefined : needsLogin ? 'warning' : 'success';
      return h('li', { className: 'xhy-workbench-card xhy-workbench-row xhy-workbench-session', 'data-can-open': canOpen || undefined },
        h('span', { className: 'xhy-workbench-avatar', 'aria-hidden': true }, Array.from(name)[0]),
        h('h3', null, h('button', {
          type: 'button', className: 'xhy-workbench-session-name', disabled,
          title: `点击${action}协会后台`, 'aria-label': `${action}${name}后台${details ? `（${details}）` : ''}`,
          onClick: () => void onOpenAdmin(session),
        }, name)),
        details && h('p', { className: 'xhy-workbench-muted xhy-workbench-session-details' }, details),
        h('div', { className: 'xhy-workbench-session-actions' },
          canOpen && h('button', {
            type: 'button', className: 'xhy-workbench-button', 'data-variant': 'accent',
            disabled, onClick: () => void onOpenSession(session),
          }, opening ? '开启中…' : '开启会话'),
          h(Badge, { tone }, status),
        ),
      );
    }

    function CatalogItem({ item }) {
      const [label, tone] = OPERATION_EFFECTS[item.effect] || OPERATION_EFFECTS.unknown;
      return h('li', { className: 'xhy-workbench-card xhy-workbench-row' },
        h('div', { className: 'xhy-workbench-heading' }, h('h3', null, item.id), h(Badge, { tone }, label)),
        item.summary && h('p', null, item.summary),
        h('code', null, [item.service, item.method, item.path].filter(Boolean).join(' ')),
      );
    }

    function SnapshotItem({ item }) {
      const date = new Date(item.createdAt);
      const time = Number.isNaN(date.valueOf()) ? item.createdAt : date.toLocaleString('zh-CN', { hour12: false });
      return h('li', { className: 'xhy-workbench-card xhy-workbench-row' },
        h('div', { className: 'xhy-workbench-heading' },
          h('h3', null, item.chamberName || `协会 ${item.shId}`),
          h('time', { dateTime: item.createdAt, className: 'xhy-workbench-muted' }, time),
        ),
        h('code', null, item.routePath),
        h('span', { className: 'xhy-workbench-muted' }, item.snapshotId),
      );
    }

    function ResultList({ result, itemView, itemKey, pendingText, emptyText }) {
      if (result.pending) return h(Message, null, pendingText);
      if (result.error) return h(Message, { tone: 'danger' }, result.error);
      if (!result.items) return null;
      if (!result.items.length) return h(Message, null, emptyText);
      return h('ul', { className: 'xhy-workbench-list' }, result.items.map(item => h(itemView, { key: item[itemKey], item })));
    }

    function XhyWorkbench({ sessionId, sidebar, uiWorkspace }) {
      const [view, setView] = useState('sessions');
      const [overview, setOverview] = useState(null);
      const [refreshing, setRefreshing] = useState(true);
      const [refreshError, setRefreshError] = useState('');
      const [sessionQuery, setSessionQuery] = useState('');
      const [sessionOffset, setSessionOffset] = useState(0);
      const [sessionMatches, setSessionMatches] = useState(null);
      const [directory, setDirectory] = useState(null);
      const [query, setQuery] = useState('');
      const [search, setSearch] = useState(EMPTY_RESULTS);
      const [snapshots, setSnapshots] = useState(EMPTY_RESULTS);
      const [authStatus, setAuthStatus] = useState(null);
      const [openingSession, setOpeningSession] = useState(null);
      const [openSessionError, setOpenSessionError] = useState('');
      const authInFlight = useRef(false);
      const openSessionInFlight = useRef(false);
      const refreshVersion = useRef(0);

      const refresh = useCallback(async () => {
        const version = ++refreshVersion.current;
        setRefreshing(true);
        setRefreshError('');
        try {
          const data = await api('/overview');
          if (version === refreshVersion.current) {
            setOverview({ ...data, revision: version });
            setDirectory(data.directory);
            setSessionOffset(0);
          }
        } catch (e) {
          if (version === refreshVersion.current) setRefreshError(`读取会话失败：${e.message}`);
        } finally {
          if (version === refreshVersion.current) setRefreshing(false);
        }
      }, []);

      useEffect(() => { void refresh(); }, [refresh]);

      useEffect(() => {
        if (authStatus?.tone !== 'success') return;
        const timer = setTimeout(() => {
          setAuthStatus(current => current === authStatus ? null : current);
        }, 2000);
        return () => clearTimeout(timer);
      }, [authStatus]);

      const directoryState = directory?.state;
      useEffect(() => {
        if (directoryState !== 'syncing') return;
        const controller = new AbortController();
        let timer;
        async function poll() {
          try {
            const next = await api('/chamber-directory', { signal: controller.signal });
            if (controller.signal.aborted) return;
            if (next.state === 'syncing') {
              timer = setTimeout(poll, 500);
              return;
            }
            setDirectory(next);
            await refresh();
          } catch {
            if (!controller.signal.aborted) {
              setDirectory({ state: 'failed', error: '暂时无法读取协会名单同步状态。' });
            }
          }
        }
        timer = setTimeout(poll, 500);
        return () => {
          clearTimeout(timer);
          controller.abort();
        };
      }, [directoryState, refresh]);

      const sessionKeyword = sessionQuery.trim();
      const needsSessionPage = Boolean(sessionKeyword) || sessionOffset > 0;
      const revision = overview?.revision;
      useEffect(() => {
        if (view !== 'sessions' || !needsSessionPage) return;
        const controller = new AbortController();
        const timer = setTimeout(async () => {
          let result;
          try {
            const params = new URLSearchParams({ q: sessionKeyword, offset: String(sessionOffset) });
            result = await api(`/admin-sessions?${params}`, { signal: controller.signal });
          } catch (e) {
            result = { error: `搜索会话失败：${e.message}` };
          }
          if (!controller.signal.aborted) setSessionMatches({ keyword: sessionKeyword, offset: sessionOffset, revision, result });
        }, sessionKeyword ? 180 : 0);
        return () => {
          clearTimeout(timer);
          controller.abort();
        };
      }, [view, needsSessionPage, sessionKeyword, sessionOffset, revision]);

      function showView(next) {
        setView(next);
        if (next === 'snapshots' && !snapshots.pending) {
          void readResults('/snapshots', setSnapshots, '加载快照失败');
        }
      }

      function onSearch(event) {
        event.preventDefault();
        if (search.pending) return;
        const params = new URLSearchParams({ q: query.trim(), limit: '12' });
        void readResults(`/find?${params}`, setSearch, '搜索失败');
      }

      async function runAuth(route, options, { pending, success, failure }) {
        if (authInFlight.current) return;
        authInFlight.current = true;
        setAuthStatus({ pending: true, tone: 'accent', text: pending });
        try {
          const result = await api(route, { method: 'POST', ...options });
          if (result.identity && ['logged_in', 'opened', 'focused'].includes(result.status)) {
            const newlyLoggedIn = route === '/auth/login-directory';
            setOverview(current => current && ({
              ...current, admin: applyLogin(current.admin, result.identity, { firstPage: result.status === 'logged_in', newlyLoggedIn }),
            }));
            setSessionMatches(current => current && ({
              ...current, result: applyLogin(current.result, result.identity, { newlyLoggedIn }),
            }));
            if (result.status === 'logged_in' && (result.superSavedAt !== overview?.super?.savedAt || overview?.super?.expired)) void refresh();
          } else {
            await refresh();
          }
          setAuthStatus({ tone: 'success', text: typeof success === 'function' ? success(result) : success });
        } catch (e) {
          setAuthStatus({ tone: 'danger', text: `${failure}：${e.message}` });
          if (route === '/auth/open-admin') void refresh();
        } finally {
          authInFlight.current = false;
        }
      }

      function onPromptSuper() {
        return runAuth('/auth/prompt-super', undefined, {
          pending: '请在系统弹窗中输入超管授权凭证。',
          success: '超管凭证已更新。',
          failure: '超管更新未完成',
        });
      }

      async function retryDirectorySync() {
        try {
          const next = await api('/chamber-directory', { method: 'POST' });
          setDirectory(next);
          if (next.state === 'ready') await refresh();
        } catch {
          setDirectory({ state: 'failed', error: '暂时无法启动协会名单同步。' });
        }
      }

      function onOpenAdmin({ chamberName, shId, branchId, adminId, unlogged, expired, reauthRequired }) {
        const route = unlogged ? '/auth/login-directory' : '/auth/open-admin';
        const name = chamberName || shId;
        return runAuth(route, {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chamber: chamberName, shId, branchId, adminId }),
        }, {
          pending: unlogged || expired || reauthRequired
            ? `正在为「${name}」登录，将自动尝试滑块验证；未通过时请在浏览器中完成。`
            : `正在打开「${name}」后台。若登录已过期，将自动尝试滑块验证；未通过时请在浏览器中完成。`,
          success: result => {
            if (result.status === 'logged_in') return '协会会话已更新，后台窗口已保留。';
            return result.status === 'focused' ? '已显示原后台窗口。' : '已打开协会后台。';
          },
          failure: unlogged ? '协会登录未完成' : '打开后台失败',
        });
      }

      async function onOpenSession(session) {
        if (openSessionInFlight.current || sidebar.mounted.getSnapshot() !== sessionId) return;
        openSessionInFlight.current = true;
        setOpeningSession(session);
        setOpenSessionError('');
        const { shId, branchId, adminId } = session;
        try {
          const result = await api(WORKBENCH_SESSION_ROUTE, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sourceSessionId: sessionId, shId, branchId, adminId }),
          });
          if (sidebar.mounted.getSnapshot() === sessionId) uiWorkspace.openSession(result.sessionId);
        } catch (error) {
          setOpenSessionError(error.message || '开启会话失败，请重试。');
        } finally {
          openSessionInFlight.current = false;
          setOpeningSession(null);
        }
      }

      const matchesCurrentQuery = sessionMatches?.keyword === sessionKeyword && sessionMatches.offset === sessionOffset && sessionMatches.revision === revision;
      const savedSessions = needsSessionPage ? (matchesCurrentQuery ? sessionMatches.result : null) : overview?.admin;
      const sessions = savedSessions?.items?.slice(0, SESSION_PAGE_SIZE) || [];
      const sessionTotal = overview?.admin?.savedTotal ?? overview?.admin?.total;
      const matchingTotal = savedSessions?.total ?? 0;
      const superStatus = overview?.super;
      const superLabel = superStatus?.present ? (superStatus.expired ? '已过期' : '有效') : '未录入';
      const superTone = superStatus?.present ? (superStatus.expired ? 'warning' : 'success') : undefined;
      const authenticating = Boolean(authStatus?.pending);

      return h('div', { className: 'xhy-workbench' }, h('div', { className: 'xhy-workbench-content' },
        h('section', { className: 'xhy-workbench-card xhy-workbench-overview', 'aria-label': '会话概览' },
          h('dl', { className: 'xhy-workbench-metrics' },
            h(Metric, {
              label: '协会会话',
              action: h('button', {
                type: 'button', className: 'xhy-workbench-button', disabled: refreshing, onClick: refresh,
              }, refreshing ? '刷新中…' : '刷新会话'),
            }, h('strong', null, sessionTotal ?? '—')),
            h(Metric, {
              label: '超管凭证',
              action: h('button', {
                type: 'button', className: 'xhy-workbench-button', 'data-variant': 'accent',
                disabled: authenticating, onClick: onPromptSuper,
              }, '更新超管凭证'),
            }, overview ? h(Badge, { tone: superTone }, superLabel) : '—'),
          ),
        ),
        refreshError && h(Message, { tone: 'danger' }, refreshError),
        authStatus && h(Message, { tone: authStatus.tone }, authStatus.text),
        openSessionError && h(Message, { tone: 'danger' }, openSessionError),
        directoryState === 'syncing' && h(Message, { tone: 'accent' }, '正在同步协会名单…'),
        directoryState === 'ready' && h('p', { className: 'xhy-workbench-muted' }, `已同步 ${directory.count} 家协会`),
        directoryState === 'failed' && h('div', { className: 'xhy-workbench-heading' },
          h(Message, { tone: 'warning' }, directory.error),
          h('button', { type: 'button', className: 'xhy-workbench-button', onClick: retryDirectorySync }, '重试同步'),
        ),
        h('div', { className: 'xhy-workbench-card xhy-workbench-views', role: 'group', 'aria-label': '工作台视图' },
          VIEWS.map(([id, label]) => h('button', {
            key: id, type: 'button', 'aria-pressed': id === view, onClick: () => showView(id),
          }, label)),
        ),
        view === 'sessions' && h('section', { 'aria-label': '已保存会话', className: 'xhy-workbench-view' },
          h('div', { className: 'xhy-workbench-search', role: 'search', 'aria-label': '搜索已保存会话' },
            h('input', {
              type: 'search', 'aria-label': '按协会名称搜索', placeholder: '搜索协会名称',
              value: sessionQuery, onChange: e => { setSessionQuery(e.target.value); setSessionOffset(0); },
            }),
          ),
          !savedSessions && (needsSessionPage || refreshing) && h(Message, null, sessionKeyword ? '正在搜索会话…' : '正在读取会话…'),
          savedSessions?.error && h(Message, { tone: 'danger' }, savedSessions.error),
          savedSessions && !savedSessions.error && !sessions.length && h(Message, null,
            sessionKeyword ? '未找到匹配的协会会话。' : '暂无已保存的协会会话。',
          ),
          savedSessions && !savedSessions.error && (matchingTotal > SESSION_PAGE_SIZE || sessionOffset > 0) && h('div', {
            className: 'xhy-workbench-heading', role: 'group', 'aria-label': '会话列表分页',
          },
            h('button', {
              type: 'button', className: 'xhy-workbench-button', disabled: sessionOffset === 0,
              onClick: () => setSessionOffset(Math.max(0, sessionOffset - SESSION_PAGE_SIZE)),
            }, '上一页'),
            h('span', { className: 'xhy-workbench-muted' }, `第 ${Math.floor(sessionOffset / SESSION_PAGE_SIZE) + 1} 页，共 ${matchingTotal} 条`),
            h('button', {
              type: 'button', className: 'xhy-workbench-button', disabled: sessionOffset + SESSION_PAGE_SIZE >= matchingTotal,
              onClick: () => setSessionOffset(sessionOffset + SESSION_PAGE_SIZE),
            }, '下一页'),
          ),
          sessions.length > 0 && h('ul', { className: 'xhy-workbench-list' }, sessions.map(session =>
            h(SessionCard, {
              key: session.unlogged ? `directory-${session.shId}` : `${session.shId}_${session.branchId}_${session.adminId}`,
              session, disabled: authenticating || Boolean(openingSession), opening: openingSession === session, onOpenSession, onOpenAdmin,
            }),
          )),
        ),
        view === 'catalog' && h('section', { 'aria-label': '接口搜索', className: 'xhy-workbench-view' },
          h('form', { className: 'xhy-workbench-card xhy-workbench-overview', role: 'search', onSubmit: onSearch },
            overview && h('span', { className: 'xhy-workbench-muted' }, `接口库 ${overview.catalogRelease || 'v' + overview.frontendVersion} · ${overview.catalogTotal} 项`),
            h('div', { className: 'xhy-workbench-search' },
              h('input', {
                type: 'search', 'aria-label': '搜索协会易接口', placeholder: '如：高级会员、开票',
                value: query, onChange: e => setQuery(e.target.value),
              }),
              h('button', {
                type: 'submit', className: 'xhy-workbench-button', 'data-variant': 'primary', disabled: search.pending,
              }, '搜索接口'),
            ),
          ),
          h(ResultList, { result: search, itemView: CatalogItem, itemKey: 'id', pendingText: '正在搜索接口…', emptyText: '未找到匹配的接口。' }),
        ),
        view === 'snapshots' && h('section', { 'aria-label': '改前快照', className: 'xhy-workbench-view' },
          h(ResultList, { result: snapshots, itemView: SnapshotItem, itemKey: 'snapshotId', pendingText: '正在读取快照…', emptyText: '暂无改前快照记录。' }),
        ),
      ));
    }

    const WORKBENCH_CSS = `
      .xhy-conversation-association {
        margin: 0;
        padding: 6px 10px;
        border: 1px solid var(--dsw-alias-border-l2);
        border-radius: 8px;
        color: var(--dsw-alias-label-secondary);
        font-size: 12px;
        overflow-wrap: anywhere;
      }
      .xhy-workbench-setting {
        padding: 16px 0;
        border-bottom: .5px solid var(--dsw-alias-border-l2);
        color: var(--dsw-alias-label-primary);
        font-size: 14px;
        line-height: 20px;
      }
      .xhy-workbench-setting label { display: flex; align-items: center; justify-content: space-between; gap: 24px; }
      .xhy-workbench-setting input {
        appearance: none;
        display: flex;
        align-items: center;
        box-sizing: border-box;
        flex: 0 0 36px;
        height: 20px;
        margin: 0;
        padding: 2px;
        border-radius: 100px;
        background: var(--dsw-alias-border-l2, #9ba8be);
        cursor: pointer;
      }
      .xhy-workbench-setting input::before {
        content: '';
        width: 16px;
        height: 16px;
        border-radius: 50%;
        background: white;
        box-shadow: 0 1px 3px #0003;
      }
      .xhy-workbench-setting input:checked { justify-content: flex-end; background: var(--dsw-alias-brand-primary, #2157c4); }
      .xhy-workbench-setting input:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #2157c4); outline-offset: 2px; }
      .xhy-workbench-setting input:disabled { opacity: .55; cursor: default; }
      .xhy-workbench-setting p { margin: 4px 0 0; color: var(--dsw-alias-state-error-primary); font-size: 12px; }
      .xhy-workbench {
        --xhy-canvas: #f3f5f9;
        --xhy-card: #ffffff;
        --xhy-field: #f6f8fc;
        --xhy-line: #e0e6ef;
        --xhy-ink: #152138;
        --xhy-muted: #526179;
        --xhy-accent: #2157c4;
        --xhy-accent-bg: #eaf1ff;
        --xhy-success: #087258;
        --xhy-success-bg: #e6f7ee;
        --xhy-warning: #885008;
        --xhy-warning-bg: #fff3dc;
        --xhy-danger: #a42432;
        --xhy-danger-bg: #ffeced;
        height: 100%;
        box-sizing: border-box;
        overflow: auto;
        overflow-wrap: anywhere;
        padding: 14px;
        background: var(--xhy-canvas);
        color: var(--xhy-ink);
        font: 13px/1.5 "Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif;
        color-scheme: light;
      }
      body[data-ds-dark-theme] .xhy-workbench {
        --xhy-canvas: #0b1220;
        --xhy-card: #111c2e;
        --xhy-field: #0d1728;
        --xhy-line: #29384f;
        --xhy-ink: #e9eff9;
        --xhy-muted: #a7b6ce;
        --xhy-accent: #a2c7ff;
        --xhy-accent-bg: #192c4d;
        --xhy-success: #75dfad;
        --xhy-success-bg: #153429;
        --xhy-warning: #facc7c;
        --xhy-warning-bg: #392d1b;
        --xhy-danger: #ffadb5;
        --xhy-danger-bg: #421e28;
        color-scheme: dark;
      }
      .xhy-workbench :where(h3, p, dl, dd) { margin: 0; }
      .xhy-workbench h3 { font-size: 13px; font-weight: 650; }
      .xhy-workbench-content { max-width: 680px; margin-inline: auto; container-type: inline-size; }
      .xhy-workbench-content, .xhy-workbench-view { display: grid; gap: 10px; min-width: 0; }
      .xhy-workbench-card {
        min-width: 0;
        border: 1px solid var(--xhy-line);
        border-radius: 12px;
        background: var(--xhy-card);
        box-shadow: 0 1px 2px rgb(15 23 42 / 5%);
      }
      .xhy-workbench-overview { display: grid; gap: 10px; padding: 12px; }
      .xhy-workbench-heading {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 6px 10px;
      }
      .xhy-workbench-metrics {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 184px), 1fr));
        gap: 6px;
      }
      .xhy-workbench-metric {
        display: grid;
        align-content: start;
        gap: 4px;
        min-width: 0;
        padding: 8px;
        border-radius: 8px;
        background: var(--xhy-field);
      }
      .xhy-workbench-metric dt, .xhy-workbench-muted { color: var(--xhy-muted); font-size: 11px; }
      .xhy-workbench-metric dd { display: flex; min-height: 24px; align-items: center; }
      .xhy-workbench-metric-with-action { grid-template-columns: minmax(0, 1fr) auto; column-gap: 8px; }
      .xhy-workbench-metric-action { grid-column: 2; grid-row: 1 / span 2; align-self: center; }
      .xhy-workbench-metric strong { font-size: 18px; font-weight: 650; font-variant-numeric: tabular-nums; line-height: 1.2; }
      .xhy-workbench [data-tone="accent"] { --xhy-tone: var(--xhy-accent); --xhy-tone-bg: var(--xhy-accent-bg); }
      .xhy-workbench [data-tone="success"] { --xhy-tone: var(--xhy-success); --xhy-tone-bg: var(--xhy-success-bg); }
      .xhy-workbench [data-tone="warning"] { --xhy-tone: var(--xhy-warning); --xhy-tone-bg: var(--xhy-warning-bg); }
      .xhy-workbench [data-tone="danger"] { --xhy-tone: var(--xhy-danger); --xhy-tone-bg: var(--xhy-danger-bg); }
      .xhy-workbench-badge {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 3px 7px;
        border-radius: 20px;
        corner-shape: round;
        background: var(--xhy-tone-bg, var(--xhy-field));
        color: var(--xhy-tone, var(--xhy-muted));
        font-size: 11px;
        font-weight: 650;
        line-height: 1.25;
        white-space: nowrap;
      }
      .xhy-workbench-badge::before {
        content: '';
        width: 5px;
        height: 5px;
        flex: none;
        border-radius: 50%;
        corner-shape: round;
        background: currentColor;
      }
      .xhy-workbench-button, .xhy-workbench-views > button {
        box-sizing: border-box;
        min-height: 32px;
        font: inherit;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
      }
      .xhy-workbench-button {
        flex: none;
        padding: 5px 9px;
        border: 1px solid var(--xhy-line);
        border-radius: 7px;
        background: var(--xhy-card);
        color: var(--xhy-ink);
      }
      .xhy-workbench-button:not(:disabled):hover { background: var(--xhy-field); border-color: var(--xhy-accent); }
      .xhy-workbench-button[data-variant="accent"] { background: var(--xhy-accent-bg); border-color: transparent; color: var(--xhy-accent); }
      .xhy-workbench-button[data-variant="primary"] {
        border-color: transparent;
        background: linear-gradient(115deg, #205bd7, #4644c7);
        color: white;
      }
      .xhy-workbench-button[data-variant="primary"]:not(:disabled):hover { background: linear-gradient(115deg, #164bbd, #3834af); }
      .xhy-workbench-button:disabled { cursor: default; opacity: .55; }
      .xhy-workbench :where(button, input):focus-visible { outline: 2px solid var(--xhy-accent); outline-offset: 2px; }
      .xhy-workbench-views { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 3px; padding: 3px; }
      .xhy-workbench-views > button {
        min-width: 0;
        padding: 6px 4px;
        border: 0;
        border-radius: 8px;
        background: transparent;
        color: var(--xhy-muted);
      }
      .xhy-workbench-views > button:hover { background: var(--xhy-field); color: var(--xhy-ink); }
      .xhy-workbench-views > button[aria-pressed="true"] {
        background: var(--xhy-accent-bg);
        color: var(--xhy-accent);
        box-shadow: inset 0 -2px var(--xhy-accent);
      }
      .xhy-workbench-list { display: grid; gap: 8px; padding: 0; margin: 0; list-style: none; }
      .xhy-workbench-row { display: grid; gap: 8px; padding: 10px 12px; }
      .xhy-workbench-session {
        position: relative;
        isolation: isolate;
        grid-template-columns: auto minmax(0, 1fr) auto;
        grid-template-areas: "avatar name actions" "avatar details details";
        align-items: center;
        gap: 2px 8px;
      }
      .xhy-workbench-session h3 { grid-area: name; }
      .xhy-workbench-session-name {
        background: none;
        border: 0;
        padding: 0;
        color: inherit;
        font: inherit;
        text-align: left;
        overflow-wrap: anywhere;
      }
      .xhy-workbench-session-name::after {
        content: '';
        position: absolute;
        inset: 0;
        z-index: 1;
        border-radius: 11px;
      }
      .xhy-workbench-session-name:enabled { cursor: pointer; }
      .xhy-workbench-session-name:enabled:hover { color: var(--xhy-accent); }
      .xhy-workbench-session-name:enabled:hover::after { box-shadow: 0 0 0 1px var(--xhy-accent); }
      .xhy-workbench-session-name:focus-visible { outline: none; }
      .xhy-workbench-session-name:focus-visible::after { outline: 2px solid var(--xhy-accent); }
      .xhy-workbench-session-actions button { position: relative; z-index: 2; }
      .xhy-workbench-session-details { grid-area: details; }
      .xhy-workbench-session-actions { grid-area: actions; display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 6px; }
      @container (max-width: 280px) {
        .xhy-workbench-session[data-can-open] {
          grid-template-columns: auto minmax(0, 1fr);
          grid-template-areas: "avatar name" "avatar details" "actions actions";
        }
        .xhy-workbench-session[data-can-open] .xhy-workbench-session-actions { margin-top: 6px; }
      }
      .xhy-workbench-avatar {
        grid-area: avatar;
        align-self: start;
        display: grid;
        place-items: center;
        width: 32px;
        height: 32px;
        border-radius: 8px;
        background: var(--xhy-accent-bg);
        color: var(--xhy-accent);
        font-weight: 650;
      }
      .xhy-workbench-row code { color: var(--xhy-muted); font: 11px/1.5 Consolas, monospace; }
      .xhy-workbench-search { display: flex; flex-wrap: wrap; gap: 8px; }
      .xhy-workbench-search input {
        min-width: 0;
        min-height: 34px;
        flex: 1 1 115px;
        padding: 6px 9px;
        border: 1px solid var(--xhy-line);
        border-radius: 7px;
        background: var(--xhy-field);
        color: var(--xhy-ink);
        font: inherit;
      }
      .xhy-workbench-search input::placeholder { color: var(--xhy-muted); opacity: 1; }
      .xhy-workbench-message {
        border: 1px solid var(--xhy-line);
        border-radius: 9px;
        padding: 9px 11px;
        background: var(--xhy-tone-bg, var(--xhy-card));
        color: var(--xhy-tone, var(--xhy-muted));
        font-size: 12px;
      }
    `;

    exports.name = WORKBENCH_ID;
    exports.inject = ['slots', 'sidebarRight', 'sidebarRightTabs', 'uiWorkspace'];
    exports.apply = function apply(ctx) {
      const preference = createWorkbenchPreference();
      ctx.effect(() => {
        const style = document.createElement('style');
        style.textContent = WORKBENCH_CSS;
        document.head.appendChild(style);
        return () => style.remove();
      }, 'xhy-admin: workbench styles');

      ctx.effect(() => ctx.slots.inject(TAB_BODY_SLOT, () =>
        ctx.slots.register({
          name: TAB_BODY_SLOT,
          key: WORKBENCH_ID,
        }, ({ sessionId }) => h(XhyWorkbench, { sessionId, sidebar: ctx.sidebarRight, uiWorkspace: ctx.uiWorkspace }))
      ), 'xhy-admin: workbench tab body');

      ctx.effect(() => ctx.sidebarRightTabs.register({
        id: WORKBENCH_ID,
        kind: WORKBENCH_ID,
        title: () => WORKBENCH_TITLE,
        keepMounted: true,
        guide: [{
          id: 'workbench',
          order: 36,
          title: () => WORKBENCH_TITLE,
          description: () => '查看会话、搜索接口和改前快照',
        }],
      }), 'xhy-admin: workbench tab type');

      ctx.effect(() => ctx.slots.inject('settings.general.item', () =>
        ctx.slots.register({ name: 'settings.general.item', id: 'xhy-workbench-keep-open', order: 36 },
          () => h(WorkbenchPreferenceRow, { preference }))
      ), 'xhy-admin: workbench preference');

      ctx.effect(() => ctx.slots.inject('shell.overlay', () =>
        ctx.slots.register({ name: 'shell.overlay', id: 'xhy-workbench-auto-open' },
          () => h(KeepWorkbenchOpen, { sidebar: ctx.sidebarRight, preference }))
      ), 'xhy-admin: workbench session listener');

      ctx.effect(() => ctx.slots.inject('conversation.input.dock', () =>
        ctx.slots.register({ name: 'conversation.input.dock', id: 'xhy-workbench-association', order: 20 }, ConversationAssociation)
      ), 'xhy-admin: conversation association');
    };
    return module.exports;
  },
});
