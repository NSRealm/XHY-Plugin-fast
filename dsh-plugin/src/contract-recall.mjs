// C1, C13: parameter names are hints for retrieval only. Keep observed result paths separate from inputs.
const labels = {
  mc: '会员证书', memberCert: '会员证书', cert: '证书', member: '会员', company: '单位',
  activity: '活动', su: '报名配置', signUpInfo: '报名配置', signUser: '报名人员',
  expertInfo: '专家', expert: '专家', user: '用户', branch: '分支机构', course: '课程',
  subject: '主体', questionnaire: '问卷', process: '流程', apply: '申请', batch: '批次',
  name: '名称', title: '标题', remark: '备注', note: '备注', tagName: '标签名称',
  changes: '变更对比', total: '总数', list: '列表', count: '数量', failCount: '失败数量',
  status: '状态', auditStatus: '审核', nameCardConfig: '胸卡配置', field: '字段', tag: '标签',
};
function describe(key) {
  const word = key.split('.').at(-1).replace(/Ids?$/, '');
  return labels[word] || word.split(/(?=[A-Z])/).map(part => labels[part.toLowerCase()] || '').join('');
}

function normalize(text) {
  return text.toLowerCase().replace(/\s|的/g, '')
    .replace(/参会人(?!员)|参会者/g, '报名人员')
    .replace(/改动前后|修改前后|变化明细|历史快照/g, '变更对比')
    .replace(/(?:这|那|上|一)批(?!次)/g, '批次')
    .replace(/单号|记录号/g, '编号')
    .replace(/轮到谁|(?:交给谁|谁来|谁在)(?:审批|处理)/g, '操作人')
    .replace(/名字|改名/g, '名称')
    .replace(/(?<!打)印(?=胸卡|名牌|证件)|打过(?=了)/g, '打印')
    .replace(/图库/g, '图片').replace(/怎么配|设置/g, '配置')
    .replace(/已经?用到|实际使用|已使用/g, '已有')
    .replace(/可以拿来|可以用来|能挑|可供选择|可以选择|能选/g, '可选');
}

function terms(text) {
  const words = new Set();
  for (const [part] of text.matchAll(/[a-z]{2,}|[一-龥]{2,}/g)) {
    if (/^[a-z]/.test(part)) words.add(part);
    else for (let i = 1; i < part.length; i++) words.add(part.slice(i - 1, i + 1));
  }
  return words;
}

// C4, C13: derive context only from related reads on the same data, not all neighbours in a menu.
export function buildContractIndex(entries, sources) {
  const positions = new Map(entries.map((entry, i) => [entry.id, i]));
  const postings = new Map();
  const docs = sources.map(({ profile, headline, pages }, i) => {
    if (!profile) return null;
    const ev = entries[i].evidence;
    const linked = [];
    for (const id of ev.relatedReads || []) {
      const j = positions.get(id);
      if (!sources[j]?.profile || entries[j].effect !== 'read') continue;
      if (entries[j].evidence.reads?.some(table => ev.writes?.includes(table))) linked.push(sources[j].headline);
    }
    const inputs = [...new Set([...profile.required, ...profile.passed])].map(describe).join(' ');
    const output = (ev.returned || []).map(describe).join(' ');
    const title = normalize(headline);
    const behavior = normalize(profile.behavior);
    const context = normalize([pages, ...linked].join('，'));
    const document = { title, behavior, context, inputs, output, profile };
    for (const word of terms([title, behavior, inputs, output].join('，'))) {
      if (!postings.has(word)) postings.set(word, []);
      postings.get(word).push(i);
    }
    return document;
  });

  function retrieve(text, action, count) {
    const q = normalize(text);
    const hits = new Map();
    for (const word of terms(q)) {
      const ids = postings.get(word);
      if (!ids || ids.length > entries.length / 6) continue;
      for (const i of ids) {
        if (!hits.has(i)) hits.set(i, []);
        hits.get(i).push(word);
      }
    }
    const read = action === 'read';
    const byId = /编号|批次|对应|关联到|变更对比|[这那该]个/.test(q);
    const selectable = /可选|能用|能挑|可用|可以用|(?:能|可)(?:打印|搜索|检索|筛选)/.test(q);
    const asksField = /字段|表单项|表里哪些项目/.test(q);
    const result = new Map();
    for (const [i, words] of hits) {
      const { title, inputs, output, behavior, context, profile } = docs[i];
      const required = profile.required;
      if (read !== (entries[i].effect === 'read')) continue;
      const anchors = words.filter(word => title.includes(word)
        && !/查询|列表|已有|状态|修改|编辑|删除|新增|查看|配置|详情|名称|可选|字段|编号|记录|信息|数量|成功|失败|备注/.test(word));
      if (!anchors.length) continue;
      const evidence = words.filter(word => inputs.includes(word) || output.includes(word)
        || behavior.includes(word) || context.includes(word));
      if (!evidence.length) continue;
      let confidence = 0;
      if (read) {
        // C13: the requested projection can differ from the object identified by the caller.
        const relation = title.match(/^按(.+?)(?:id|编号)查询(?:对应|关联)?(.+?)(?:信息|详情|列表)?$/);
        if (byId && relation && q.includes(relation[1]) && inputs.includes(relation[1])
            && q.split(relation[1]).at(-1).includes(relation[2])) confidence = 1.15;
        if (byId && !required.has('page') && /详情|明细/.test(title)) {
          const projected = output.split(' ').some(field => field.length >= 4 && q.includes(field)
            && !inputs.includes(field) && !title.includes(field));
          if (projected && anchors.length >= 2) confidence = 0.95;
          if (anchors.length >= 2 && required.has('id') && anchors.some(word => context.includes(word))
              && ['操作人', '经办人', '审批人'].some(role => q.includes(role) && title.includes(role))) confidence = 0.9;
          if (inputs.includes('批次') && q.includes('批次') && title.includes('批次')
              && anchors.some(word => word !== '批次') && /成功|失败|结果/.test(q)) confidence = 1.1;
        }
        if (asksField && selectable && /字段/.test(title) && /可选|可打印|可用|可供/.test(title)
            && /字段/.test(behavior) && anchors.some(word => word !== '表单' && behavior.includes(word))) {
          const specific = /通道|分类|类型/.test(q) && words.some(word => behavior.includes(word)
            && !title.includes(word) && /分类|类型|通道/.test(word));
          confidence = specific ? 1.15 : 1.05;
        }
        if (q.includes('已有') && title.includes('已有') && anchors.length >= 2
            && evidence.some(word => anchors.includes(word))) confidence = 0.7;
      } else {
        const batch = entries[i].evidence.scope?.cardinality === 'batch';
        if (action === 'audit' && required.has('auditStatus') && count && anchors.length >= 2
            && required.has(count === 'many' ? 'processIds' : 'processId')) confidence = 1;
        if (action === 'create' && /转正|转[成为]正式/.test(q) && /转正/.test(title)
            && batch === (count === 'many') && required.has(batch ? 'ids' : 'id')) confidence = 1;
        if (action === 'update' && /修改|编辑|更新/.test(title)) {
          const field = [...profile.fields].find(key => /(?:Name|^name|^note|^remark|^title)$/.test(key)
            && q.includes(describe(key).slice(-2)) && (required.has(key) || title.includes(describe(key))));
          const name = field && describe(field);
          const bound = name && (title.includes(name) || name.length > 2 && title.includes(name.slice(0, -2)) && q.includes(name.slice(0, -2)));
          if (bound && (anchors.some(word => context.includes(word) && behavior.includes(word))
              || evidence.some(word => word !== name && context.includes(word) && behavior.includes(word) && !/修改|编辑|更新|名称|记录/.test(word))))
            confidence = 0.85;
        }
        if (action === 'status' && /^标记/.test(title) && /记成|记为|标记|标成/.test(q)
            && anchors.some(word => behavior.includes(word)) && required.has('id')) confidence = 1;
        if (action === 'create' && /编号/.test(q) && /补号|补上|补齐|生成/.test(q)
            && /生成.*编号/.test(title) && batch === (count === 'many')
            && anchors.some(word => inputs.includes(word))) confidence = 0.9;
      }
      if (confidence) result.set(i, confidence);
    }
    return result;
  }
  return { retrieve };
}
