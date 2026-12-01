// C1: DeepSeek Harness ModuleLoader client panel for sessions, credential refresh, catalog lookup, and snapshots.
window.__ModuleLoader__.load({
  id: 'shanghuiyi-admin-tools',
  factory: require => {
    const module = { exports: {} };
    const exports = module.exports;
    const React = require('react');
    const { createElement: h, useState, useEffect, useCallback } = React;
    const API_BASE = '/api/xhy-admin';
    const WORKBENCH_ID = 'xhy-admin';
    const WORKBENCH_TITLE = '协会易工作台';
    const TAB_BODY_SLOT = 'sidebar.right.pane.tab';

    async function api(route, options) {
      const res = await fetch(API_BASE + route, { credentials: 'same-origin', ...options });
      const data = await res.json().catch(() => ({ error: '非 JSON 响应' }));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      return data;
    }

    function XhyWorkbench() {
      const [overview, setOverview] = useState(null);
      const [status, setStatus] = useState('加载中...');
      const [query, setQuery] = useState('');
      const [searchItems, setSearchItems] = useState(null);
      const [snapshots, setSnapshots] = useState(null);

      const refresh = useCallback(async () => {
        try {
          const data = await api('/overview');
          setOverview(data);
          setSearchItems(null);
          setSnapshots(null);
          const sp = data.super?.present ? (data.super.expired ? '已过期' : '有效') : '未录入';
          setStatus(`接口库 v${data.frontendVersion}（${data.catalogTotal} 项） | 超管：${sp} | 协会会话：${data.admin.total} | MMS：${data.mms.total}`);
        } catch (e) {
          setStatus('加载失败：' + e.message);
        }
      }, []);

      useEffect(() => { void refresh(); }, [refresh]);

      async function onSearch() {
        try {
          const res = await api('/find?q=' + encodeURIComponent(query.trim()) + '&limit=12');
          setSnapshots(null);
          setSearchItems(res.items || []);
        } catch (e) { setStatus('搜索失败：' + e.message); }
      }

      async function onPromptSuper() {
        setStatus('已弹出超管授权凭证输入窗口...');
        try {
          await api('/auth/prompt-super', { method: 'POST' });
          await refresh();
        } catch (e) { setStatus('超管更新未完成：' + e.message); }
      }

      async function onShowSnapshots() {
        try {
          const res = await api('/snapshots');
          setSearchItems(null);
          setSnapshots(res.items || []);
        } catch (e) { setStatus('加载快照失败：' + e.message); }
      }

      async function onRelogin(s) {
        setStatus(`正在打开「${s.chamberName || s.shId}」可见登录页，请在弹窗手动完成滑块验证...`);
        try {
          await api('/auth/login-admin', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chamber: s.chamberName, shId: s.shId }),
          });
          await refresh();
        } catch (e) { setStatus('重登失败：' + e.message); }
      }

      const rowStyle = { padding: '6px 8px', borderBottom: '1px solid rgba(128,128,128,0.2)', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' };
      const rowTextStyle = { flex: '1 1 10rem', minWidth: 0 };
      const btnStyle = { padding: '5px 10px', cursor: 'pointer', flexShrink: 0, whiteSpace: 'nowrap' };

      return h('div', { style: { height: '100%', boxSizing: 'border-box', overflow: 'auto', overflowWrap: 'anywhere', padding: '12px' } },
        h('div', { role: 'status', style: { marginBottom: '10px', fontSize: '13px', opacity: 0.85 } }, status),
        h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '12px' } },
          h('button', { style: btnStyle, onClick: refresh }, '刷新会话'),
          h('button', { style: btnStyle, onClick: onPromptSuper }, '更新超管凭证'),
          h('button', { style: btnStyle, onClick: onShowSnapshots }, '改前快照'),
        ),
        h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '12px' } },
          h('input', {
            type: 'search',
            'aria-label': '搜索协会易接口',
            value: query,
            onChange: e => setQuery(e.target.value),
            onKeyDown: e => { if (e.key === 'Enter') void onSearch(); },
            placeholder: '如：高级会员、开票',
            style: { flex: '1 1 9rem', minWidth: 0, padding: '6px 8px' },
          }),
          h('button', { style: btnStyle, onClick: onSearch }, '搜索接口'),
        ),
        searchItems && h('div', null, searchItems.map(item =>
          h('div', { key: item.id, style: { padding: '6px 8px', borderBottom: '1px solid rgba(128,128,128,0.2)' } },
            h('div', { style: { fontWeight: 600 } }, `${item.id} [${item.service} ${item.method} ${item.path || ''}] (${item.effect})`),
            h('div', { style: { fontSize: '12px', opacity: 0.85 } }, item.summary || ''),
          )
        )),
        snapshots && h('div', null, snapshots.length ? snapshots.map(s =>
          h('div', { key: s.snapshotId, style: rowStyle },
            h('span', { style: rowTextStyle }, `${s.snapshotId} | ${s.chamberName || s.shId} | ${s.routePath} | ${s.createdAt}`)
          )
        ) : h('div', { style: { opacity: 0.7 } }, '暂无改前快照记录。')),
        !searchItems && !snapshots && overview && h('div', null, (overview.admin?.items || []).slice(0, 30).map(s =>
          h('div', { key: `${s.shId}_${s.branchId}_${s.adminId}`, style: rowStyle },
            h('span', { style: rowTextStyle }, `${s.chamberName || s.shId} (shId=${s.shId}, branch=${s.branchId}, ${s.adminName}) ${s.expired ? '[已过期]' : '[有效]'}`),
            h('button', { style: btnStyle, onClick: () => void onRelogin(s) }, s.expired ? '重新登录' : '刷新登录'),
          )
        ))
      );
    }

    exports.name = WORKBENCH_ID;
    exports.inject = ['slots', 'sidebarRightTabs'];
    exports.apply = function apply(ctx) {
      ctx.effect(() => ctx.slots.inject(TAB_BODY_SLOT, () =>
        ctx.slots.register({
          name: TAB_BODY_SLOT,
          key: WORKBENCH_ID,
        }, XhyWorkbench)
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
    };
    return module.exports;
  },
});
