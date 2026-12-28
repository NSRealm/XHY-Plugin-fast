// C4, C13: infer object ownership only where creation and removal agree on both name and storage.
export function buildObjectIndex(entries, sources) {
  const names = new Map();
  for (const [i, { profile, family, headline }] of sources.entries()) {
    if (!profile) continue;
    const match = headline.match(/^(?:批量)?(新增|新建|创建|添加|删除)([一-龥]{4,10}?)(?:[并及与]|$)/);
    if (!match) continue;
    const [, verb, name] = match;
    if (!names.has(name)) names.set(name, new Map());
    const families = names.get(name);
    if (!families.has(family)) families.set(family, { create: new Set(), remove: new Set() });
    const tables = families.get(family)[verb === '删除' ? 'remove' : 'create'];
    for (const table of entries[i].evidence.writes || []) tables.add(table);
  }
  const owners = [];
  for (const [name, families] of names) {
    if (families.size !== 1) continue;
    const [[family, { create, remove }]] = families;
    const tables = [...create].filter(table => remove.has(table));
    if (tables.length) owners.push({ name, family, tables });
  }
  return text => {
    const matches = owners.filter(owner => text.includes(owner.name));
    const roots = matches.filter(a => !matches.some(b => b !== a && b.name.includes(a.name)));
    if (roots.length !== 1) return null;
    const { family, tables, name } = roots[0];
    return { name, matches(i, read) {
      const source = sources[i];
      if (!source.profile || source.family !== family) return false;
      const evidence = entries[i].evidence;
      return tables.some(table => (read ? evidence.reads : evidence.writes)?.includes(table));
    } };
  };
}

// C1, C13: build the semantic space from the installed, source-checked operations only.
function features(text) {
  const words = new Set();
  const normalized = text.toLowerCase()
    .replace(/类别|分类|种类/g, '类型')
    .replace(/可用|能用|可供选择|候选/g, '可选')
    .replace(/截止|截至/g, '结束')
    .replace(/我的|我自己|我之前|我以前|当前用户/g, '本人')
    .replace(/本协会|当前协会|协会|管理端|管理员|工作台|分页|查询|查看|获取|列表|信息|详情|记录|清单|哪些|现在|一下|提交的|帮我|[这那该][条项笔个份场次]|的(?![人群])/g, ' ');
  for (const [run] of normalized.matchAll(/[a-z]{2,}|[一-龥]{2,}/g)) {
    if (run[0] <= 'z') words.add(run);
    else for (let k = 0; k + 1 < run.length; k++) words.add(run.slice(k, k + 2));
  }
  return words;
}

// C13: project alternative descriptions onto the same operation. Secondary terms only come from
// verified behaviours and actions, never from raw comments, negative clauses or other variants.
export function buildBehaviorIndex(sources) {
  const postings = new Map();
  const vectors = new Map(), confirmed = new Map();
  for (const [i, { profile, headline }] of sources.entries()) {
    if (!profile) continue;
    const vector = new Map();
    for (const [text, weight] of [[profile.behavior, 0.22], [profile.subject, 0.55],
      [profile.actions.join(' '), 0.7]]) {
      for (const term of features(text)) vector.set(term, weight);
    }
    const title = features(headline);
    const sentence = features(profile.behavior.split(/[。；]/, 1)[0]);
    confirmed.set(i, [...title].filter(term => vector.get(term) >= 0.55 || sentence.has(term)));
    for (const term of title) vector.set(term, 1);
    for (const term of vector.keys()) {
      if (!postings.has(term)) postings.set(term, []);
      postings.get(term).push(i);
    }
    vectors.set(i, vector);
  }
  const idf = new Map();
  for (const [term, docs] of postings) idf.set(term, Math.log1p(vectors.size / docs.length));
  const norms = new Float64Array(sources.length);
  for (const [i, vector] of vectors) {
    let sum = 0;
    for (const [term, weight] of vector) sum += (idf.get(term) * weight) ** 2;
    norms[i] = Math.sqrt(sum) || 1;
  }

  // C13: use operation co-occurrence to link how the page describes a task to how the server performs it.
  function retrieve(text) {
    const query = new Map();
    for (const term of features(text)) if (postings.has(term)) query.set(term, 1);
    // C4: an existing relationship qualifies the objects preceding it. It cannot replace those objects.
    const subject = text.match(/(?:哪几[个份项条位名家]|哪些)([^，。]+?)(?:已|还没|尚未)/)?.[1];
    const requested = subject && features(subject);
    const focus = text.split(/有哪些|有哪几种|都有谁|想要查|帮我查|看看|调一下|查一下|列一下|找一下/).at(-1);
    if (focus && focus !== text) {
      for (const term of features(focus)) if (query.has(term)) query.set(term, 2);
    }
    // C13: category, eligibility and ownership distinguish a subset from its parent collection.
    for (const term of ['类型', '可选', '本人']) if (query.has(term)) query.set(term, 2.5);
    const related = new Map();
    for (const term of query.keys()) {
      const docs = postings.get(term);
      if (docs.length > 60) continue;
      for (const i of docs) {
        for (const [other, weight] of vectors.get(i)) {
          if (weight < 0.7 || query.has(other)) continue;
          related.set(other, (related.get(other) || 0) + weight / Math.sqrt(docs.length * postings.get(other).length));
        }
      }
    }
    for (const [word, similarity] of related) {
      if (similarity >= 0.3) query.set(word, Math.min(0.35, similarity * 0.25));
    }
    const scores = new Map(), covered = new Map();
    let norm = 0, mass = 0;
    for (const [term, weight] of query) {
      const square = idf.get(term) ** 2;
      norm += square * weight ** 2;
      if (weight >= 1) mass += weight;
      for (const i of postings.get(term)) {
        const field = vectors.get(i).get(term);
        scores.set(i, (scores.get(i) || 0) + square * weight * field);
        if (weight >= 1) covered.set(i, (covered.get(i) || 0) + field * weight);
      }
    }
    for (const [i, dot] of scores) {
      const similarity = dot / (norms[i] * Math.sqrt(norm));
      const coverage = (covered.get(i) || 0) / mass;
      scores.set(i, similarity * (0.5 + coverage));
    }
    // C13: a shorter neighbouring title is often closer by cosine alone. Promote only for an
    // additional concept present in both the headline and the primary behaviour or audited action.
    function addsEvidence(i, leader, summary) {
      const previous = vectors.get(leader);
      if (requested && [...requested].some(term => previous?.get(term) === 1 && vectors.get(i).get(term) !== 1)) return false;
      const full = summary.toLowerCase().replace(/的/g, '');
      return confirmed.get(i)?.some(term => query.get(term) >= 1 && !(previous?.get(term) >= 0.55) && !full.includes(term));
    }
    return { scores, addsEvidence };
  }
  return { retrieve };
}
