(() => {
  'use strict';
  const data = JSON.parse(document.getElementById('v3-data').textContent);
  const reposByKey = new Map(data.repos.map(repo => [repo.key, repo]));
  const issuesByKey = new Map(data.issues.map(issue => [issue.key, issue]));
  const repoIssues = new Map(data.repos.map(repo => [repo.key, []]));
  const incoming = new Map(), outgoing = new Map();
  for (const issue of data.issues) repoIssues.get(issue.repoKey)?.push(issue);
  for (const edge of data.edges) {
    if (!incoming.has(edge.to)) incoming.set(edge.to, []);
    if (!outgoing.has(edge.from)) outgoing.set(edge.from, []);
    incoming.get(edge.to).push(edge); outgoing.get(edge.from).push(edge);
  }
  const adjacent = key => [...(incoming.get(key) || []), ...(outgoing.get(key) || [])];
  const getIssue = key => issuesByKey.get(key) || null;
  const getRepo = key => reposByKey.get(key) || null;
  const text = value => String(value ?? '').toLocaleLowerCase();
  const isBlocked = key => (incoming.get(key) || []).some(edge => edge.kind === 'blocks' && getIssue(edge.from)?.state !== 'closed');

  function query(repoKey, filters = {}) {
    const { q = '', state = 'all', owner = 'all', kind = 'all', tags = [], tagMatch = 'all', blockedOnly = false, sort = 'updated' } = filters;
    const terms = text(q).trim().split(/\s+/).filter(Boolean);
    const exactIid = /^#?\d+$/.test(text(q).trim()) ? Number(text(q).trim().replace(/^#/, '')) : null;
    const rows = (repoIssues.get(repoKey) || []).filter(issue => {
      if (state !== 'all' && issue.state !== (state === 'open' ? 'opened' : state)) return false;
      if (owner === 'unassigned' ? issue.assignees.length > 0 : owner !== 'all' && !issue.assignees.includes(owner)) return false;
      if (kind !== 'all' && issue.kind !== kind) return false;
      if (blockedOnly && !isBlocked(issue.key)) return false;
      if (exactIid !== null && issue.iid !== exactIid) return false;
      if (tags.length && !(tagMatch === 'any' || tagMatch === 'or' ? tags.some(tag => issue.labels.includes(tag)) : tags.every(tag => issue.labels.includes(tag)))) return false;
      const haystack = text([issue.title, `#${issue.iid}`, issue.iid, ...issue.labels, ...issue.assignees].join(' '));
      return exactIid !== null || terms.every(term => haystack.includes(term));
    });
    return rows.sort((a, b) => sort === 'iid' ? a.iid - b.iid : sort === 'title' ? a.title.localeCompare(b.title, 'zh-CN') : (b.updatedAt || '').localeCompare(a.updatedAt || '') || a.iid - b.iid);
  }

  function relationships(issueKey) {
    return adjacent(issueKey).map(edge => {
      const direction = edge.to === issueKey ? 'in' : 'out';
      const key = direction === 'in' ? edge.from : edge.to;
      const label = edge.kind === 'parent' ? (direction === 'in' ? '所属父项' : '子项') : edge.kind === 'blocks' ? (direction === 'in' ? '被其阻塞' : '阻塞此项') : '关联';
      return { edge, issue: getIssue(key), key, direction, label };
    });
  }

  // Include ancestors of every match. Global visited and active ancestry bound malformed cycles.
  function tree(repoKey, options = {}) {
    const match = new Set(options.matchKeys ?? (repoIssues.get(repoKey) || []).map(issue => issue.key));
    const parentKind = options.parentKind || 'all';
    const parentEdges = data.edges.filter(edge => edge.kind === 'parent' && (parentKind === 'all' || edge.parentKind === parentKind));
    const parents = new Map(), children = new Map();
    for (const edge of parentEdges) {
      if (!parents.has(edge.to)) parents.set(edge.to, []);
      if (!children.has(edge.from)) children.set(edge.from, []);
      parents.get(edge.to).push(edge.from); children.get(edge.from).push(edge.to);
    }
    const included = new Set([...match].filter(key => getIssue(key)?.repoKey === repoKey));
    const queue = [...included];
    for (let i = 0; i < queue.length; i++) for (const key of parents.get(queue[i]) || []) {
      if (getIssue(key) && !included.has(key)) { included.add(key); queue.push(key); }
    }
    const rows = [], visited = new Set();
    const compare = (a, b) => getIssue(a).iid - getIssue(b).iid;
    function visit(key, depth, parentKey, ancestors) {
      if (ancestors.has(key)) { rows.push({ issue: getIssue(key), depth, context: !match.has(key), cycle: true, parentKey }); return; }
      if (visited.has(key)) return;
      visited.add(key);
      rows.push({ issue: getIssue(key), depth, context: !match.has(key), cycle: false, parentKey });
      const next = new Set(ancestors); next.add(key);
      for (const child of (children.get(key) || []).filter(k => included.has(k)).sort(compare)) visit(child, depth + 1, key, next);
    }
    const ordered = [...included].sort(compare);
    for (const key of ordered) if (!(parents.get(key) || []).some(parent => included.has(parent))) visit(key, 0, null, new Set());
    for (const key of ordered) if (!visited.has(key)) visit(key, 0, null, new Set());
    return rows;
  }

  // Scope adds only ancestors and blockers as necessary context, not arbitrary outgoing matches.
  // Focus navigation instead follows the requested direction for the specified hop count.
  function graph(repoKey, options = {}) {
    const { focusKey = null, mode = 'scope', depth = 2, relationKinds = ['parent', 'blocks', 'relates'], limit = 500 } = options;
    const match = new Set(options.matchKeys ?? (repoIssues.get(repoKey) || []).map(issue => issue.key));
    const kinds = new Set(relationKinds);
    const included = new Set(), distance = new Map();
    const seed = key => { if (key && !included.has(key)) { included.add(key); distance.set(key, 0); } };
    if (focusKey) seed(focusKey);
    else for (const key of match) if (getIssue(key)?.repoKey === repoKey) seed(key);
    const queue = [...included];
    if (focusKey) {
      const hops = Math.max(0, Math.min(20, Number(depth) || 0));
      for (let i = 0; i < queue.length; i++) {
        const key = queue[i], d = distance.get(key);
        if (d >= hops) continue;
        const edges = mode === 'upstream' ? incoming.get(key) || [] : mode === 'downstream' ? outgoing.get(key) || [] : adjacent(key);
        for (const edge of edges) if (kinds.has(edge.kind)) {
          const next = edge.from === key ? edge.to : edge.from;
          if (!included.has(next)) { included.add(next); distance.set(next, d + 1); queue.push(next); }
        }
      }
    } else {
      for (let i = 0; i < queue.length; i++) for (const edge of incoming.get(queue[i]) || []) {
        if (kinds.has(edge.kind) && edge.kind !== 'relates' && !included.has(edge.from)) { included.add(edge.from); queue.push(edge.from); }
      }
    }
    const ordered = [...included].sort((a, b) => (a === focusKey ? -1 : b === focusKey ? 1 : 0) || (distance.get(a) || 0) - (distance.get(b) || 0) || Number(match.has(b)) - Number(match.has(a)) || (getIssue(a)?.iid || 0) - (getIssue(b)?.iid || 0));
    const totalNodes = ordered.length;
    const visible = ordered.slice(0, Math.max(1, Math.min(500, Number(limit) || 500)));
    const visibleKeys = new Set(visible);
    const nodes = visible.map(key => getIssue(key) || {
      key, repoKey: key.slice(0, key.lastIndexOf('#')), iid: Number(key.slice(key.lastIndexOf('#') + 1)),
      title: '关系目标未载入或无权访问', bodyMd: '', state: 'opened', labels: ['不可用目标'], assignees: [],
      updatedAt: '', sourceUrl: '', comments: null, commentsComplete: false, kind: 'unavailable', unavailable: true
    });
    return {
      nodes, edges: data.edges.filter(edge => kinds.has(edge.kind) && visibleKeys.has(edge.from) && visibleKeys.has(edge.to)),
      focusKey, matchKeys: visible.filter(key => match.has(key)), totalNodes, omitted: totalNodes - visible.length,
      unknownCount: ordered.filter(key => !issuesByKey.has(key)).length
    };
  }
  window.V3Model = { data, repos: data.repos, getRepo, getIssue, query, relationships, tree, graph };
})();
