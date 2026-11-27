(() => {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const W = 248, H = 88, DX = 334, DY = 122;
  let serial = 0;
  const svg = (tag, attrs = {}, text) => {
    const el = document.createElementNS(NS, tag);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
    if (text !== undefined) el.textContent = text;
    return el;
  };
  const relationLabel = edge => edge.kind === 'parent' ? (edge.parentKind === 'map' ? 'Map 归属' : '原生父子') : edge.kind === 'blocks' ? '阻塞' : '关联';

  // Condense cycles before assigning ranks: cyclic and disconnected graphs remain finite.
  function layout(nodes, edges) {
    const keys = nodes.map(n => n.key).sort(), keySet = new Set(keys);
    const adj = new Map(keys.map(k => [k, []]));
    for (const e of edges) if (keySet.has(e.from) && keySet.has(e.to) && e.kind !== 'relates') adj.get(e.from).push(e.to);
    let index = 0;
    const ids = new Map(), low = new Map(), stack = [], active = new Set(), groups = [];
    function visit(key) {
      ids.set(key, index); low.set(key, index++); stack.push(key); active.add(key);
      for (const next of adj.get(key)) {
        if (!ids.has(next)) { visit(next); low.set(key, Math.min(low.get(key), low.get(next))); }
        else if (active.has(next)) low.set(key, Math.min(low.get(key), ids.get(next)));
      }
      if (low.get(key) === ids.get(key)) {
        const group = []; let child;
        do { child = stack.pop(); active.delete(child); group.push(child); } while (child !== key);
        groups.push(group.sort());
      }
    }
    for (const key of keys) if (!ids.has(key)) visit(key);
    const groupOf = new Map(); groups.forEach((g, i) => g.forEach(k => groupOf.set(k, i)));
    const nextGroups = groups.map(() => new Set()), indegree = groups.map(() => 0), ranks = groups.map(() => 0);
    for (const [from, tos] of adj) for (const to of tos) {
      const a = groupOf.get(from), b = groupOf.get(to);
      if (a !== b && !nextGroups[a].has(b)) { nextGroups[a].add(b); indegree[b]++; }
    }
    const queue = indegree.map((n, i) => n === 0 ? i : -1).filter(i => i >= 0);
    for (let cursor = 0; cursor < queue.length; cursor++) {
      const a = queue[cursor];
      for (const b of nextGroups[a]) { ranks[b] = Math.max(ranks[b], ranks[a] + 1); if (--indegree[b] === 0) queue.push(b); }
    }
    const connected = new Set(edges.flatMap(e => [e.from, e.to]));
    const layers = new Map(), isolated = [], positions = new Map(), cyclic = new Set();
    for (const key of keys) {
      const group = groupOf.get(key);
      if (groups[group].length > 1 || adj.get(key).includes(key)) cyclic.add(key);
      if (!connected.has(key)) { isolated.push(key); continue; }
      const rank = ranks[group];
      if (!layers.has(rank)) layers.set(rank, []);
      layers.get(rank).push(key);
    }
    let mainHeight = 0, mainWidth = 0;
    for (const [rank, layer] of [...layers].sort((a, b) => a[0] - b[0])) {
      // Keep each rank stable across reload; avoid force simulation and its viewport motion.
      layer.forEach((key, row) => positions.set(key, {x: rank * DX, y: row * DY}));
      mainHeight = Math.max(mainHeight, layer.length * DY); mainWidth = Math.max(mainWidth, rank * DX + W);
    }
    const columns = Math.min(6, Math.max(1, Math.ceil(Math.sqrt(isolated.length))));
    const isolatedY = layers.size ? mainHeight + 48 : 0;
    isolated.forEach((key, i) => positions.set(key, {x: (i % columns) * DX, y: isolatedY + Math.floor(i / columns) * DY}));
    const all = [...positions.values()];
    return {positions, cyclic, width: Math.max(W, mainWidth, ...all.map(p => p.x + W)), height: Math.max(H, ...all.map(p => p.y + H))};
  }

  class V3Graph {
    constructor(container, callbacks = {}) {
      this.container = container; this.callbacks = callbacks; this.id = ++serial;
      this.viewport = {x: 24, y: 24, k: 1}; this.result = null; this.nodeEls = new Map(); this.disposers = [];
      this.container.classList.add('v3-graph');
      this.root = svg('svg', {class: 'v3-graph-svg', role: 'group', 'aria-label': 'Issue 关系图。方向键选择，回车阅读，F 聚焦，Escape 返回画布。', tabindex: 0});
      const defs = svg('defs');
      for (const kind of ['parent', 'blocks', 'relates']) {
        const marker = svg('marker', {id: `v3-arrow-${this.id}-${kind}`, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse', markerUnits: 'userSpaceOnUse'});
        marker.append(svg('path', {d: 'M 1 1 L 9 5 L 1 9', fill: 'none', stroke: kind === 'blocks' ? '#d39a57' : kind === 'parent' ? '#a58bdd' : '#737780', 'stroke-width': 1.6})); defs.append(marker);
      }
      this.scene = svg('g', {class: 'v3-graph-scene'}); this.edgeLayer = svg('g'); this.nodeLayer = svg('g'); this.scene.append(this.edgeLayer, this.nodeLayer); this.root.append(defs, this.scene);
      this.status = document.createElement('div'); this.status.className = 'v3-graph-status'; this.status.setAttribute('aria-live', 'polite');
      this.help = document.createElement('div'); this.help.className = 'v3-graph-help'; this.help.textContent = '单击阅读 · 双击 / F 聚焦 · 滚轮缩放 · 拖动空白平移';
      this.detail = document.createElement('div'); this.detail.className = 'v3-graph-edge-detail'; this.detail.hidden = true;
      this.container.append(this.root, this.status, this.help, this.detail);
      this.listen(this.root, 'wheel', e => { e.preventDefault(); const p = this.point(e); this.scaleAt(Math.exp(-Math.max(-100, Math.min(100, e.deltaY)) * .004), p.x, p.y); }, {passive: false});
      this.listen(this.root, 'pointerdown', e => this.pointerDown(e));
      this.listen(this.root, 'pointermove', e => this.pointerMove(e));
      this.listen(this.root, 'pointerup', e => this.pointerUp(e));
      this.listen(this.root, 'pointercancel', e => this.pointerUp(e));
      this.listen(this.root, 'keydown', e => this.keyDown(e));
      this.listen(window, 'keyup', e => { if (e.code === 'Space') { this.space = false; this.root.classList.remove('can-pan'); } });
      this.listen(window, 'blur', () => { this.space = false; this.drag = null; this.root.classList.remove('can-pan', 'is-panning'); });
      this.resize = new ResizeObserver(() => { if (this.pendingFit && this.container.clientWidth > 0 && this.container.clientHeight > 0) { this.pendingFit = false; this.fit(); } }); this.resize.observe(container);
      this.applyViewport(false);
    }
    listen(el, event, handler, options) { el.addEventListener(event, handler, options); this.disposers.push(() => el.removeEventListener(event, handler, options)); }
    point(e) { const r = this.root.getBoundingClientRect(); return {x: e.clientX - r.left, y: e.clientY - r.top}; }
    setData(result, options = {}) {
      clearTimeout(this.clickTimer); this.result = result; this.selectedKey = options.selectedKey;
      const nodes = [...result.nodes], known = new Set(nodes.map(n => n.key));
      for (const edge of result.edges) for (const key of [edge.from, edge.to]) if (!known.has(key)) { nodes.push({key, iid: key.split('#').pop(), title: '目标不可用或尚未采集', unavailable: true, labels: []}); known.add(key); }
      this.nodes = nodes; this.layout = layout(nodes, result.edges); this.nodeEls.clear(); this.edgeLayer.replaceChildren(); this.nodeLayer.replaceChildren(); this.detail.hidden = true;
      const hits = new Set(result.matchKeys || []);
      for (const edge of result.edges) this.renderEdge(edge);
      nodes.forEach(node => this.renderNode(node, {hit: hits.has(node.key), focus: node.key === result.focusKey, context: !hits.has(node.key)}));
      this.status.textContent = `${nodes.length} 个节点 · ${result.edges.length} 条关系${result.omitted ? ` · ${result.omitted} 个未展开` : ''}${result.unknownCount ? ` · ${result.unknownCount} 个目标未采集 / 不可用` : ''}`;
      if (!nodes.length) { this.nodeLayer.append(svg('text', {x: 24, y: 38, class: 'v3-graph-empty'}, '当前范围没有匹配 Issue。清除筛选或返回项目。')); }
      if (options.viewport && Object.values(options.viewport).every(Number.isFinite)) { this.viewport = {...options.viewport, k: Math.max(.025, Math.min(3, options.viewport.k))}; this.applyViewport(false); }
      else if (!options.preserveViewport || !this.hasData) this.fit();
      else this.applyViewport(false);
      this.hasData = true;
    }
    renderEdge(edge) {
      const a = this.layout.positions.get(edge.from), b = this.layout.positions.get(edge.to); if (!a || !b) return;
      let path;
      if (edge.from === edge.to) path = `M ${a.x+W-28} ${a.y} C ${a.x+W+55} ${a.y-52}, ${a.x+W+55} ${a.y+H+52}, ${a.x+W} ${a.y+H-20}`;
      else if (b.x > a.x) { const mid = (a.x+W+b.x)/2; path = `M ${a.x+W} ${a.y+H/2} C ${mid} ${a.y+H/2}, ${mid} ${b.y+H/2}, ${b.x} ${b.y+H/2}`; }
      else { const side = Math.max(a.x,b.x)+W+28; path = `M ${a.x+W} ${a.y+H/2} C ${side+36} ${a.y+H/2}, ${side+36} ${b.y+H/2}, ${b.x+W} ${b.y+H/2}`; }
      const g = svg('g', {class: `v3-graph-edge is-${edge.kind}`, tabindex: 0, role: 'button', 'aria-label': `${relationLabel(edge)}：${edge.from.split('#').pop()} → ${edge.to.split('#').pop()}。回车查看来源。`});
      g.append(svg('title', {}, `${relationLabel(edge)} · ${edge.origin === 'native' ? '平台原生关系' : '正文解析'}\n${edge.sourceText || '未记录来源文本'}`));
      g.append(svg('path', {d: path, class: 'v3-edge-line', 'marker-end': edge.kind !== 'relates' ? `url(#v3-arrow-${this.id}-${edge.kind})` : ''}), svg('path', {d: path, class: 'v3-edge-hit'}));
      const show = event => { event.stopPropagation(); this.showEdge(edge); };
      g.addEventListener('click', show); g.addEventListener('keydown', e => { if (e.key === 'Enter') show(e); }); this.edgeLayer.append(g);
    }
    showEdge(edge) {
      this.detail.replaceChildren(); this.detail.hidden = false;
      const title = document.createElement('strong'); title.textContent = `${relationLabel(edge)} · ${edge.origin === 'native' ? '平台原生关系' : '正文解析'}`;
      const endpoints = document.createElement('p'); endpoints.textContent = `${this.nodes.find(n => n.key === edge.from)?.title || edge.from} → ${this.nodes.find(n => n.key === edge.to)?.title || edge.to}`;
      const source = document.createElement('p'); source.textContent = edge.sourceText || '当前快照未记录原始来源文本';
      const close = document.createElement('button'); close.type = 'button'; close.textContent = '关闭'; close.addEventListener('click', () => { this.detail.hidden = true; this.root.focus(); });
      this.detail.append(title, endpoints, source, close);
    }
    renderNode(node, state) {
      const p = this.layout.positions.get(node.key), unavailable = node.unavailable || node.kind === 'unavailable';
      const g = svg('g', {class: `v3-graph-node${state.focus ? ' is-focus' : ''}${state.context ? ' is-context' : ' is-hit'}${node.key === this.selectedKey ? ' is-selected' : ''}${unavailable ? ' is-unavailable' : ''}${node.state === 'closed' ? ' is-closed' : ''}`, transform: `translate(${p.x} ${p.y})`, tabindex: 0, role: 'button', 'data-key': node.key, 'aria-label': `${state.focus ? '焦点，' : state.context ? '上下文，' : '命中，'}${node.iid ? '#'+node.iid+'，' : ''}${node.title}${unavailable ? '，目标未采集或不可用' : '，回车阅读，F 聚焦'}`});
      g.append(svg('rect', {width: W, height: H, rx: 8, class: 'v3-node-card'}));
      g.append(svg('text', {x: 14, y: 21, class: 'v3-node-meta'}, `${node.iid ? '#'+node.iid : '未知目标'}${state.focus ? '  · 焦点' : state.context ? '  · 上下文' : '  · 命中'}${this.layout.cyclic.has(node.key) ? '  · 环路' : ''}`));
      const chars = [...(node.title || node.key)], lines = []; let line = '', width = 0;
      for (const char of chars) { const nextWidth = /[\u0000-\u007f]/.test(char) ? 6.5 : 12; if (width + nextWidth > W-28) { lines.push(line); line = ''; width = 0; } line += char; width += nextWidth; } if (line) lines.push(line);
      const title = svg('text', {x: 14, y: 44, class: 'v3-node-title'}); lines.slice(0, 2).forEach((l, i) => title.append(svg('tspan', {x: 14, dy: i ? 18 : 0}, i === 1 && lines.length > 2 ? l.slice(0,-1)+'…' : l))); g.append(title);
      const repo = window.V3Model?.getRepo(node.repoKey);
      const repoName = repo?.path || node.repoKey || node.key.split('#')[0];
      g.append(svg('text', {x: 14, y: 80, class: 'v3-node-repo'}, repoName.length > 35 ? '…' + repoName.slice(-34) : repoName));
      g.append(svg('title', {}, `${node.title}\n${node.key}\n${node.state === 'closed' ? '已关闭' : unavailable ? '不可用' : '进行中'}`));
      if (!unavailable) {
        const focus = svg('g', {class: 'v3-node-focus-action', role: 'button', 'aria-label': '以此 Issue 为焦点', tabindex: -1, transform: `translate(${W-30} 8)`});
        focus.append(svg('rect', {width: 22, height: 20, rx: 4}), svg('path', {d: 'M 6 3 H 3 V 7 M 16 3 H 19 V 7 M 3 13 V 17 H 6 M 19 13 V 17 H 16 M 8 10 H 14 M 11 7 V 13', fill: 'none', 'stroke-width': 1.2}));
        focus.append(svg('title', {}, '以此 Issue 为焦点 (F)'));
        focus.addEventListener('click', e => { e.stopPropagation(); clearTimeout(this.clickTimer); this.callbacks.onFocus?.(node.key); }); g.append(focus);
      }
      g.addEventListener('click', e => { if (this.suppressClick || this.space || unavailable) return; e.stopPropagation(); clearTimeout(this.clickTimer); this.clickTimer = setTimeout(() => this.callbacks.onOpen?.(node.key), 240); });
      g.addEventListener('dblclick', e => { e.preventDefault(); e.stopPropagation(); clearTimeout(this.clickTimer); if (!unavailable) this.callbacks.onFocus?.(node.key); });
      g.addEventListener('focus', () => { this.keyboardKey = node.key; this.reveal(node.key); });
      this.nodeEls.set(node.key, g); this.nodeLayer.append(g);
    }
    pointerDown(e) {
      if (e.button !== 0 && e.button !== 1) return;
      const blank = !e.target.closest('.v3-graph-node, .v3-graph-edge');
      if (!(blank || this.space || e.button === 1)) return;
      e.preventDefault(); this.root.focus({preventScroll: true}); this.detail.hidden = true;
      this.drag = {id: e.pointerId, x: e.clientX, y: e.clientY, startX: this.viewport.x, startY: this.viewport.y, moved: false}; this.root.setPointerCapture(e.pointerId); this.root.classList.add('is-panning');
    }
    pointerMove(e) { if (!this.drag || this.drag.id !== e.pointerId) return; const dx=e.clientX-this.drag.x, dy=e.clientY-this.drag.y; this.drag.moved ||= Math.abs(dx)+Math.abs(dy)>3; this.viewport.x=this.drag.startX+dx; this.viewport.y=this.drag.startY+dy; this.applyViewport(); }
    pointerUp(e) { if (!this.drag || this.drag.id !== e.pointerId) return; this.suppressClick=this.drag.moved; this.drag=null; this.root.classList.remove('is-panning'); if (this.root.hasPointerCapture(e.pointerId)) this.root.releasePointerCapture(e.pointerId); clearTimeout(this.suppressTimer); this.suppressTimer=setTimeout(() => {this.suppressClick=false;},0); }
    keyDown(e) {
      if (e.code === 'Space') { e.preventDefault(); this.space = true; this.root.classList.add('can-pan'); return; }
      if (e.key === 'Escape') { this.detail.hidden = true; this.root.focus(); this.keyboardKey=null; return; }
      const current = e.target.closest('[data-key]')?.getAttribute('data-key') || this.keyboardKey || this.selectedKey || this.result?.focusKey;
      if (e.key === 'Enter' && current && !e.target.closest('.v3-graph-edge')) { e.preventDefault(); if (!this.nodes.find(n=>n.key===current)?.unavailable) this.callbacks.onOpen?.(current); return; }
      if (e.key.toLowerCase() === 'f' && current) { e.preventDefault(); if (!this.nodes.find(n=>n.key===current)?.unavailable) this.callbacks.onFocus?.(current); return; }
      if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)) return;
      e.preventDefault(); if (!this.layout) return;
      const at=this.layout.positions.get(current); let next;
      if (!at) next=this.nodes[0]?.key;
      else {
        let score=Infinity;
        for (const [key,p] of this.layout.positions) { if(key===current) continue; const dx=p.x-at.x,dy=p.y-at.y;
          const along=e.key==='ArrowRight'?dx:e.key==='ArrowLeft'?-dx:e.key==='ArrowDown'?dy:-dy;
          const across=e.key==='ArrowRight'||e.key==='ArrowLeft'?dy:dx;
          const value=along+Math.abs(across)*2; if(along>0&&value<score){score=value;next=key;}
        }
      }
      if(next) this.nodeEls.get(next)?.focus({preventScroll:true});
    }
    reveal(key) {
      const p=this.layout?.positions.get(key); if(!p) return;
      const {k}=this.viewport, width=this.container.clientWidth,height=this.container.clientHeight, pad=32;
      let left=p.x*k+this.viewport.x,top=p.y*k+this.viewport.y;
      if(left<pad)this.viewport.x+=pad-left; else if(left+W*k>width-pad)this.viewport.x-=left+W*k-width+pad;
      if(top<pad)this.viewport.y+=pad-top; else if(top+H*k>height-60)this.viewport.y-=top+H*k-height+60;
      this.applyViewport();
    }
    locateSelected() { const key=this.selectedKey||this.result?.focusKey; if(key) { if(this.viewport.k<.6)this.viewport.k=.8; this.reveal(key); this.nodeEls.get(key)?.focus({preventScroll:true}); } }
    fit() {
      if(!this.layout)return;
      const width=this.container.clientWidth,height=this.container.clientHeight;
      if(width<1||height<1){this.pendingFit=true;return;}
      const k=Math.max(.025,Math.min(1,(width-64)/this.layout.width,(height-100)/this.layout.height));
      this.viewport={k,x:(width-this.layout.width*k)/2,y:32+(height-100-this.layout.height*k)/2};this.applyViewport();
    }
    reset() { const width=this.container.clientWidth,height=this.container.clientHeight; const old=this.viewport; this.viewport={k:1,x:width/2-(width/2-old.x)/old.k,y:height/2-(height/2-old.y)/old.k};this.applyViewport(); }
    zoomBy(factor){this.scaleAt(factor,this.container.clientWidth/2,this.container.clientHeight/2);}
    scaleAt(factor,x,y){const old=this.viewport,k=Math.max(.025,Math.min(3,old.k*factor));this.viewport={x:x-(x-old.x)*k/old.k,y:y-(y-old.y)*k/old.k,k};this.applyViewport();}
    applyViewport(notify=true){const{x,y,k}=this.viewport;this.scene.setAttribute('transform',`translate(${x} ${y}) scale(${k})`);this.root.setAttribute('aria-description',`当前缩放 ${Math.round(k*100)}%`);if(notify)this.callbacks.onViewportChange?.(this.getViewport());}
    getViewport(){return {...this.viewport};}
    destroy(){clearTimeout(this.clickTimer);clearTimeout(this.suppressTimer);this.resize.disconnect();this.disposers.forEach(fn=>fn());this.container.replaceChildren();this.container.classList.remove('v3-graph');}
  }
  V3Graph.layout=layout;
  window.V3Graph=V3Graph;
})();
