(() => {
  const STORAGE_KEY = 'fv84k2_key';
  const THEME_KEY = 'fv84k2_theme';

  const STATUS_META = {
    doc:  { label: 'Документ', cls: 'status-doc',  badge: 'badge-doc',  color: 'var(--doc)',   dash: '' },
    prob: { label: 'Імовірно', cls: 'status-prob', badge: 'badge-prob', color: 'var(--prob)',  dash: '' },
    mem:  { label: 'Спогад',   cls: 'status-mem',  badge: 'badge-mem',  color: 'var(--mem)',   dash: '6 4' },
    hyp:  { label: 'Гіпотеза', cls: 'status-hyp',  badge: 'badge-hyp',  color: 'var(--hyp)',   dash: '4 4' },
    unk:  { label: 'Невідомо', cls: 'status-unk',  badge: 'badge-unk',  color: 'var(--muted)', dash: '3 4' }
  };

  let DATA = null;
  let PEOPLE = {};
  let BRANCHES = [];
  let GEN_LABELS = {};

  let currentBranch = 'all';
  let viewMode = 'tree';
  let showHyp = true;
  let showSiblings = true;
  let searchTerm = '';
  let selectedId = null;
  let zoom = window.innerWidth < 600 ? 0.72 : 0.88;
  let lastPlaced = {};
  let didDrag = false;

  const DIRECT_W = 176;
  const SIB_W = 152;
  const CARD_H = 82;
  const SIB_GAP = 12;
  const COUPLE_GAP = 26;
  const BRANCH_GAP = 32;
  const Y_STEP = 138;
  const LEFT_GUTTER = 28;
  const TOP_PAD = 34;

  // Theme initialization
  const savedTheme = localStorage.getItem(THEME_KEY);
  if (savedTheme === 'light' || savedTheme === 'dark') {
    document.documentElement.setAttribute('data-theme', savedTheme);
  }

  function b64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function decryptVault(vaultObj, passphrase) {
    const enc = new TextEncoder();
    const keyMaterial = await crypto.subtle.importKey(
      'raw', enc.encode(passphrase), { name: 'PBKDF2' }, false, ['deriveKey']
    );
    const aesKey = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: b64ToBytes(vaultObj.salt), iterations: vaultObj.iterations || 600000, hash: 'SHA-256' },
      keyMaterial,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt']
    );
    const plainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: b64ToBytes(vaultObj.iv) },
      aesKey,
      b64ToBytes(vaultObj.ciphertext)
    );
    return JSON.parse(new TextDecoder().decode(plainBuf));
  }

  let cachedVault = null;
  async function loadVault() {
    if (cachedVault) return cachedVault;
    const res = await fetch('./vault.enc.json', { cache: 'no-store' });
    if (!res.ok) throw new Error('Не вдалося завантажити зашифрований файл.');
    cachedVault = await res.json();
    return cachedVault;
  }

  async function tryUnlock(passphrase, saveLocally) {
    const errEl = document.getElementById('lockError');
    const btn = document.getElementById('unlockBtn');
    errEl.hidden = true;
    btn.disabled = true;
    btn.textContent = 'Розшифрування...';
    try {
      const vault = await loadVault();
      const decrypted = await decryptVault(vault, passphrase.trim());
      DATA = decrypted;
      PEOPLE = DATA.people || {};
      BRANCHES = DATA.branches || [];
      GEN_LABELS = DATA.genLabels || {};
      if (saveLocally) {
        try { localStorage.setItem(STORAGE_KEY, passphrase.trim()); } catch {}
      }
      document.getElementById('lockScreen').hidden = true;
      document.getElementById('appShell').hidden = false;
      document.getElementById('zoomLabel').textContent = Math.round(zoom * 100) + '%';
      renderAll(true);
    } catch {
      try { localStorage.removeItem(STORAGE_KEY); } catch {}
      errEl.textContent = 'Невірний пароль або пошкоджені дані. Спробуйте ще раз.';
      errEl.hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Відкрити';
    }
  }

  document.getElementById('unlockForm').addEventListener('submit', e => {
    e.preventDefault();
    const pass = document.getElementById('passInput').value;
    const remember = document.getElementById('rememberCheck').checked;
    if (pass) tryUnlock(pass, remember);
  });
  document.getElementById('togglePassBtn').addEventListener('click', () => {
    const inp = document.getElementById('passInput');
    inp.type = inp.type === 'password' ? 'text' : 'password';
  });
  document.getElementById('lockBtn').addEventListener('click', () => {
    try { localStorage.removeItem(STORAGE_KEY); } catch {}
    DATA = null; PEOPLE = {};
    document.getElementById('appShell').hidden = true;
    document.getElementById('lockScreen').hidden = false;
    document.getElementById('passInput').value = '';
    document.getElementById('passInput').focus();
  });

  // -----------------------------------------------------------
  // Zero-Crossing Bottom-Up Pedigree + Siblings Layout Engine
  // -----------------------------------------------------------
  function isVisible(id) {
    const p = PEOPLE[id];
    if (!p) return false;
    if (!showHyp && p.status === 'hyp') return false;
    return true;
  }

  function cardWidth(id) {
    const p = PEOPLE[id];
    return (p && p.direct) ? DIRECT_W : SIB_W;
  }

  function shiftBlock(block, dx) {
    block.nodes.forEach(n => { n.x += dx; });
    block.edges.forEach(e => {
      if (typeof e.x1 === 'number') e.x1 += dx;
      if (typeof e.x2 === 'number') e.x2 += dx;
      if (typeof e.stemX === 'number') e.stemX += dx;
      if (Array.isArray(e.childXs)) e.childXs = e.childXs.map(v => v + dx);
    });
    if (typeof block.coupleMidX === 'number') block.coupleMidX += dx;
    if (typeof block.anchorX === 'number') block.anchorX += dx;
  }

  function layoutCoupleBlock(leftId, rightId) {
    const L = layoutPersonBlock(leftId, 'left');
    const R = layoutPersonBlock(rightId, 'right');
    const offsetR = L.width + COUPLE_GAP;
    shiftBlock(R, offsetR);

    const pL = PEOPLE[leftId];
    const coupleMidX = L.width + COUPLE_GAP / 2;
    const coupleGen = pL.gen;

    const edges = [
      ...L.edges,
      ...R.edges,
      {
        kind: 'couple',
        gen: coupleGen,
        x1: L.width,
        x2: offsetR,
        status: (PEOPLE[leftId].status === 'hyp' || PEOPLE[rightId].status === 'hyp') ? 'hyp' : 'direct'
      }
    ];

    return {
      width: offsetR + R.width,
      nodes: [...L.nodes, ...R.nodes],
      edges,
      coupleMidX,
      coupleGen,
      topGen: Math.max(L.topGen, R.topGen)
    };
  }

  function layoutPersonBlock(personId, side) {
    const p = PEOPLE[personId];
    const sibs = showSiblings
      ? (p.siblings || []).filter(sid => isVisible(sid))
      : [];

    // Order siblings so personId touches their spouse with ZERO crossings
    const rowIds = side === 'left' ? [...sibs, personId] : [personId, ...sibs];
    const rowWidths = rowIds.map(cardWidth);
    const rowW = rowWidths.reduce((a, b) => a + b, 0) + SIB_GAP * Math.max(0, rowIds.length - 1);

    let upper = null;
    let upperKind = null;
    let hypSubBlocks = [];

    if (p.parentCouple && isVisible(p.parentCouple[0]) && isVisible(p.parentCouple[1])) {
      upper = layoutCoupleBlock(p.parentCouple[0], p.parentCouple[1]);
      upperKind = 'couple';
    } else if (p.parentSingle && isVisible(p.parentSingle)) {
      upper = layoutPersonBlock(p.parentSingle, side);
      upperKind = 'single';
    } else if (showHyp && p.hypBranches && p.hypBranches.length) {
      const visHyps = p.hypBranches.filter(isVisible);
      if (visHyps.length) {
        let curX = 0;
        let topGen = p.gen;
        const nodes = [], edges = [];
        visHyps.forEach((hid, idx) => {
          const hb = layoutPersonBlock(hid, idx === 0 ? 'left' : 'right');
          shiftBlock(hb, curX);
          hypSubBlocks.push({ id: hid, anchorX: hb.anchorX, gen: PEOPLE[hid].gen });
          nodes.push(...hb.nodes);
          edges.push(...hb.edges);
          topGen = Math.max(topGen, hb.topGen);
          curX += hb.width + (idx < visHyps.length - 1 ? BRANCH_GAP : 0);
        });
        upper = { width: curX, nodes, edges, topGen };
        upperKind = 'hyp';
      }
    }

    const blockW = Math.max(rowW, upper ? upper.width : 0);

    // Flush row toward spouse side when upper is wider; center upper when row is wider!
    let rowStartX = 0;
    let upperOffsetX = 0;
    if (upper) {
      if (upper.width <= rowW) {
        rowStartX = 0;
        upperOffsetX = (rowW - upper.width) / 2;
      } else {
        upperOffsetX = 0;
        rowStartX = (side === 'left') ? (blockW - rowW) : 0;
      }
      if (upperOffsetX !== 0) {
        shiftBlock(upper, upperOffsetX);
        hypSubBlocks.forEach(hb => { hb.anchorX += upperOffsetX; });
      }
    }

    // Place row cards
    const rowNodes = [];
    const childXs = [];
    let rx = rowStartX;
    let anchorX = 0;
    rowIds.forEach((rid, idx) => {
      const w = rowWidths[idx];
      rowNodes.push({ id: rid, person: PEOPLE[rid], x: rx, gen: PEOPLE[rid].gen, w, h: CARD_H });
      const cx = rx + w / 2;
      childXs.push(cx);
      if (rid === personId) anchorX = cx;
      rx += w + SIB_GAP;
    });

    const edges = upper ? [...upper.edges] : [];
    const nodes = upper ? [...upper.nodes, ...rowNodes] : rowNodes;

    // Connect upper down to EVERY card in rowIds
    if (upperKind === 'couple') {
      edges.push({
        kind: 'forkDown',
        fromGen: upper.coupleGen,
        fromCoupleMid: true,
        toGen: p.gen,
        stemX: upper.coupleMidX,
        childXs,
        status: p.status === 'hyp' ? 'hyp' : (p.status === 'doc' ? 'doc' : 'prob')
      });
    } else if (upperKind === 'single') {
      edges.push({
        kind: 'forkDown',
        fromGen: PEOPLE[p.parentSingle].gen,
        fromCoupleMid: false,
        toGen: p.gen,
        stemX: upper.anchorX,
        childXs,
        status: p.status === 'hyp' ? 'hyp' : (p.status === 'doc' ? 'doc' : 'prob')
      });
    } else if (upperKind === 'hyp') {
      hypSubBlocks.forEach(hb => {
        edges.push({
          kind: 'hypLink',
          fromGen: hb.gen,
          toGen: p.gen,
          x1: hb.anchorX,
          x2: anchorX
        });
      });
    }

    return {
      width: blockW,
      nodes,
      edges,
      anchorX,
      topGen: upper ? upper.topGen : p.gen
    };
  }

  function computeLayout() {
    const branchObj = BRANCHES.find(b => b.id === currentBranch) || BRANCHES[0];
    const [leftParentId, rightParentId] = branchObj.rootCouple;
    const topBlock = layoutCoupleBlock(leftParentId, rightParentId);

    const rootKids = (branchObj.rootChildren || []).filter(isVisible);
    const kidWidths = rootKids.map(cardWidth);
    const kidsRowW = kidWidths.reduce((a, b) => a + b, 0) + SIB_GAP * Math.max(0, rootKids.length - 1);

    const stemX = topBlock.coupleMidX;
    let kx = stemX - kidsRowW / 2;
    const kidNodes = [];
    const kidXs = [];
    rootKids.forEach((kidId, idx) => {
      const w = kidWidths[idx];
      kidNodes.push({ id: kidId, person: PEOPLE[kidId], x: kx, gen: PEOPLE[kidId].gen, w, h: CARD_H });
      kidXs.push(kx + w / 2);
      kx += w + SIB_GAP;
    });

    const allNodes = [...topBlock.nodes, ...kidNodes];
    const allEdges = [
      ...topBlock.edges,
      ...(rootKids.length ? [{
        kind: 'forkDown',
        fromGen: topBlock.coupleGen,
        fromCoupleMid: true,
        toGen: PEOPLE[rootKids[0]].gen,
        stemX,
        childXs: kidXs,
        status: 'direct'
      }] : [])
    ];

    // Normalize X so minX >= LEFT_GUTTER
    const minX = Math.min(...allNodes.map(n => n.x));
    const dx = LEFT_GUTTER - minX;
    if (dx !== 0) {
      allNodes.forEach(n => { n.x += dx; });
      allEdges.forEach(e => {
        if (typeof e.x1 === 'number') e.x1 += dx;
        if (typeof e.x2 === 'number') e.x2 += dx;
        if (typeof e.stemX === 'number') e.stemX += dx;
        if (Array.isArray(e.childXs)) e.childXs = e.childXs.map(v => v + dx);
      });
    }

    // Compute Y from generations (highest gen at top, lowest gen at bottom!)
    const maxGen = Math.max(...allNodes.map(n => n.gen));
    const genToY = g => TOP_PAD + (maxGen - g) * Y_STEP;
    allNodes.forEach(n => { n.y = genToY(n.gen); });

    const placed = {};
    allNodes.forEach(n => { placed[n.id] = n; });

    const totalW = Math.max(...allNodes.map(n => n.x + n.w)) + 44;
    const totalH = Math.max(...allNodes.map(n => n.y + n.h)) + 90;
    return { placed, allNodes, allEdges, totalW, totalH, genToY };
  }

  function matchesSearch(p) {
    if (!searchTerm) return false;
    const q = searchTerm.toLowerCase();
    return [p.name, p.dates, p.place, p.role, p.notes, p.archive]
      .filter(Boolean).join(' ').toLowerCase().includes(q);
  }

  function esc(str) {
    return String(str || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function renderTabs() {
    const container = document.getElementById('branchTabs');
    const activeObj = BRANCHES.find(b => b.id === currentBranch) || BRANCHES[0];
    document.getElementById('activeBranchPill').textContent = activeObj ? activeObj.label : '';
    container.innerHTML = BRANCHES.map(b =>
      `<button type="button" data-branch="${esc(b.id)}" class="branch-tab ${b.id === currentBranch ? 'active' : ''}">${esc(b.label)}</button>`
    ).join('');
    container.querySelectorAll('button').forEach(btn => {
      btn.addEventListener('click', () => {
        currentBranch = btn.dataset.branch;
        renderAll(true);
      });
    });
  }

  function renderTree() {
    const { placed, allNodes, allEdges, totalW, totalH, genToY } = computeLayout();
    const wrapper = document.getElementById('canvasWrapper');
    const inner = document.getElementById('canvasInner');
    inner.style.width = totalW + 'px';
    inner.style.height = totalH + 'px';
    inner.style.transform = `scale(${zoom})`;
    wrapper.style.width = Math.ceil(totalW * zoom + 40) + 'px';
    wrapper.style.height = Math.ceil(totalH * zoom + 40) + 'px';

    const gensPresent = [...new Set(allNodes.map(n => n.gen))].sort((a, b) => b - a);

    const svg = document.getElementById('treeSvg');
    svg.setAttribute('width', totalW);
    svg.setAttribute('height', totalH);

    const parts = [];
    gensPresent.forEach(g => {
      const gy = genToY(g) + CARD_H / 2;
      parts.push(`<line x1="12" y1="${gy}" x2="${totalW - 12}" y2="${gy}" stroke="var(--card-border)" stroke-width="1" stroke-dasharray="2 6" opacity="0.5" />`);
    });

    allEdges.forEach(e => {
      if (e.kind === 'couple') {
        const y = genToY(e.gen) + CARD_H / 2;
        const col = e.status === 'hyp' ? 'var(--hyp)' : 'var(--primary)';
        const dash = e.status === 'hyp' ? 'stroke-dasharray="4 3"' : '';
        parts.push(`<line x1="${e.x1}" y1="${y}" x2="${e.x2}" y2="${y}" stroke="${col}" stroke-width="2.4" ${dash} opacity="0.9" />`);
        parts.push(`<circle cx="${(e.x1 + e.x2) / 2}" cy="${y}" r="4" fill="${col}" />`);
      } else if (e.kind === 'forkDown') {
        const yStart = e.fromCoupleMid ? (genToY(e.fromGen) + CARD_H / 2) : (genToY(e.fromGen) + CARD_H);
        const yChildTop = genToY(e.toGen);
        const yBar = yChildTop - 24;
        const col = e.status === 'hyp' ? 'var(--hyp)'
          : e.status === 'doc' ? 'var(--doc)'
          : e.status === 'direct' ? 'var(--primary)'
          : 'var(--prob)';
        const dash = e.status === 'hyp' ? 'stroke-dasharray="4 4"' : '';

        // Vertical trunk down from couple dot (or single parent) to sibling horizontal bar
        parts.push(`<line x1="${e.stemX}" y1="${yStart}" x2="${e.stemX}" y2="${yBar}" stroke="${col}" stroke-width="2" ${dash} opacity="0.85" />`);
        // Horizontal sibling bar
        const minCx = Math.min(e.stemX, ...e.childXs);
        const maxCx = Math.max(e.stemX, ...e.childXs);
        parts.push(`<line x1="${minCx}" y1="${yBar}" x2="${maxCx}" y2="${yBar}" stroke="${col}" stroke-width="2" ${dash} opacity="0.85" />`);
        // Vertical drop to EVERY sibling and direct ancestor
        e.childXs.forEach(cx => {
          parts.push(`<line x1="${cx}" y1="${yBar}" x2="${cx}" y2="${yChildTop}" stroke="${col}" stroke-width="2" ${dash} opacity="0.85" />`);
        });
      } else if (e.kind === 'hypLink') {
        const y1 = genToY(e.fromGen) + CARD_H;
        const y2 = genToY(e.toGen);
        const yMid = (y1 + y2) / 2;
        parts.push(`<path d="M ${e.x1} ${y1} L ${e.x1} ${yMid} L ${e.x2} ${yMid} L ${e.x2} ${y2}" fill="none" stroke="var(--hyp)" stroke-width="2" stroke-dasharray="5 4" opacity="0.9" />`);
      }
    });
    svg.innerHTML = parts.join('');

    const labelsHtml = gensPresent.map(g =>
      `<div style="left:8px; top:${genToY(g) - 22}px;" class="gen-label">${esc(GEN_LABELS[String(g)] || ('Покоління ' + g))}</div>`
    ).join('');

    const nodesHtml = allNodes.map(n => {
      const p = n.person, meta = STATUS_META[p.status] || STATUS_META.unk;
      const cls = [
        'node-card', meta.cls,
        p.direct ? 'direct-card' : 'sib-card',
        n.id === 'me' ? 'self-card' : '',
        n.id === selectedId ? 'selected' : '',
        matchesSearch(p) ? 'hit' : ''
      ].filter(Boolean).join(' ');
      return `
        <div data-id="${esc(n.id)}" style="left:${n.x}px; top:${n.y}px; width:${n.w}px; height:${n.h}px;" class="${cls}">
          <div class="node-top">
            <div class="node-name">${esc(p.name)}</div>
            <span class="badge ${meta.badge}">${esc(meta.label)}</span>
          </div>
          <div class="node-meta">
            <div class="node-line">${esc(p.dates || '')}</div>
            <div class="node-line">${esc(p.place || '')}</div>
          </div>
        </div>
      `;
    }).join('');

    document.getElementById('treeNodes').innerHTML = labelsHtml + nodesHtml;
    document.querySelectorAll('#treeNodes .node-card').forEach(el => {
      el.addEventListener('click', ev => {
        if (didDrag) return;
        ev.stopPropagation();
        openPersonDialog(el.dataset.id);
      });
    });

    return placed;
  }

  function renderListView() {
    const { allNodes } = computeLayout();
    const filtered = searchTerm ? allNodes.filter(n => matchesSearch(n.person)) : allNodes;
    const byGen = {};
    filtered.forEach(n => {
      (byGen[n.gen] = byGen[n.gen] || []).push(n.person);
    });
    const gens = Object.keys(byGen).map(Number).sort((a, b) => a - b);
    const listEl = document.getElementById('listViewport');
    if (!gens.length) {
      listEl.innerHTML = '<p style="text-align:center;color:var(--muted);padding:32px;">Нічого не знайдено.</p>';
      return;
    }
    listEl.innerHTML = gens.map(g => `
      <div class="list-gen-group">
        <h2 class="list-gen-title">${esc(GEN_LABELS[String(g)] || ('Покоління ' + g))}</h2>
        <div class="list-grid">
          ${byGen[g].map(p => {
            const meta = STATUS_META[p.status] || STATUS_META.unk;
            return `
              <button type="button" data-id="${esc(p.id)}" class="list-card ${meta.cls} ${p.direct ? 'direct-card' : 'sib-card'}">
                <div class="node-top">
                  <span class="node-name">${esc(p.name)}</span>
                  <span class="badge ${meta.badge}">${esc(meta.label)}</span>
                </div>
                <div class="node-line">${esc(p.dates || '')}</div>
                <div class="node-line">${esc(p.place || '')}</div>
              </button>
            `;
          }).join('')}
        </div>
      </div>
    `).join('');

    listEl.querySelectorAll('.list-card').forEach(btn => {
      btn.addEventListener('click', () => openPersonDialog(btn.dataset.id));
    });
  }

  // Native Dialog
  const dialog = document.getElementById('personDialog');

  function getParentIds(p) {
    const ids = [];
    if (p.parentCouple) ids.push(...p.parentCouple);
    if (p.parentSingle) ids.push(p.parentSingle);
    if (p.hypBranches) ids.push(...p.hypBranches);
    return ids.filter(id => PEOPLE[id]);
  }

  function getSiblingObjects(p) {
    // Collect siblings either from p.siblings or from shared parents
    const set = new Set(p.siblings || []);
    if (p.parentCouple) {
      const f = PEOPLE[p.parentCouple[0]];
      if (f && f.children) f.children.forEach(cid => { if (cid !== p.id) set.add(cid); });
    } else if (p.parentSingle) {
      const par = PEOPLE[p.parentSingle];
      if (par && par.children) par.children.forEach(cid => { if (cid !== p.id) set.add(cid); });
    }
    return [...set].map(id => PEOPLE[id]).filter(Boolean);
  }

  function openPersonDialog(id) {
    const p = PEOPLE[id];
    if (!p) return;
    selectedId = id;
    if (viewMode === 'tree') lastPlaced = renderTree();

    const meta = STATUS_META[p.status] || STATUS_META.unk;
    document.getElementById('modalHeaderBadges').innerHTML = `
      <span class="badge ${meta.badge}">${esc(meta.label)}</span>
      <span>${esc(GEN_LABELS[String(p.gen)] || ('Покоління ' + p.gen))}</span>
    `;

    const parents = getParentIds(p).map(pid => PEOPLE[pid]);
    const children = (p.children || []).map(cid => PEOPLE[cid]).filter(Boolean);
    const sibs = getSiblingObjects(p);

    document.getElementById('modalBody').innerHTML = `
      <div>
        <h2 id="dialogTitle" class="d-name">${esc(p.name)}</h2>
        ${p.role ? `<p class="d-role">${esc(p.role)}</p>` : ''}
      </div>
      <div class="d-box">
        <div><span class="d-label">Дати:</span> <strong>${esc(p.dates || 'не встановлено')}</strong></div>
        <div><span class="d-label">Локація:</span> ${esc(p.place || 'не встановлено')}</div>
        ${p.archive ? `<div><span class="d-label">Архів:</span> <span class="d-mono">${esc(p.archive)}</span></div>` : ''}
      </div>
      ${p.notes ? `<div><h3 class="d-sec-title">Факти й пояснення</h3><p class="d-notes">${esc(p.notes)}</p></div>` : ''}
      ${parents.length ? `
        <div>
          <h3 class="d-sec-title">Батьки / кандидати (вище на дереві)</h3>
          <div class="d-jumps">
            ${parents.map(par => {
              const pm = STATUS_META[par.status] || STATUS_META.unk;
              return `<button type="button" data-jump="${esc(par.id)}" class="jump-btn"><span>↑ ${esc(par.name)}</span><span class="badge ${pm.badge}">${esc(pm.label)}</span></button>`;
            }).join('')}
          </div>
        </div>` : ''}
      ${sibs.length ? `
        <div>
          <h3 class="d-sec-title">Брати та сестри (${sibs.length})</h3>
          <div class="d-jumps">
            ${sibs.map(s => {
              const sm = STATUS_META[s.status] || STATUS_META.unk;
              return `<button type="button" data-jump="${esc(s.id)}" class="jump-btn"><span>↔ ${esc(s.name)}</span><span class="badge ${sm.badge}">${esc(sm.label)}</span></button>`;
            }).join('')}
          </div>
        </div>` : ''}
      ${children.length ? `
        <div>
          <h3 class="d-sec-title">Діти (нижче на дереві)</h3>
          <div class="d-jumps">
            ${children.map(ch => {
              const cm = STATUS_META[ch.status] || STATUS_META.unk;
              return `<button type="button" data-jump="${esc(ch.id)}" class="jump-btn"><span>↓ ${esc(ch.name)}</span><span class="badge ${cm.badge}">${esc(cm.label)}</span></button>`;
            }).join('')}
          </div>
        </div>` : ''}
      ${(p.sources && p.sources.length) ? `
        <div>
          <h3 class="d-sec-title">Джерела та скани</h3>
          <div class="d-links">
            ${p.sources.map(s => `<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer" class="ext-link"><span>↗</span><span>${esc(s.label)}</span></a>`).join('')}
          </div>
        </div>` : ''}
    `;

    document.getElementById('modalBody').querySelectorAll('[data-jump]').forEach(btn => {
      btn.addEventListener('click', () => openPersonDialog(btn.dataset.jump));
    });

    if (!dialog.open) dialog.showModal();
  }

  if (!('closedBy' in HTMLDialogElement.prototype)) {
    dialog.addEventListener('click', event => {
      if (event.target !== dialog) return;
      const r = dialog.getBoundingClientRect();
      const inside = r.top <= event.clientY && event.clientY <= r.top + r.height &&
                     r.left <= event.clientX && event.clientX <= r.left + r.width;
      if (!inside) dialog.close();
    });
  }
  document.getElementById('closeModalBtn').addEventListener('click', () => dialog.close());

  function scrollToRoot(placed) {
    const vp = document.getElementById('treeViewport');
    const branchObj = BRANCHES.find(b => b.id === currentBranch) || BRANCHES[0];
    const targetId = (branchObj.rootChildren && branchObj.rootChildren[0]) || branchObj.rootCouple[0];
    const node = placed[targetId];
    if (!node) return;
    vp.scrollTo({
      left: Math.max(0, (node.x + node.w / 2) * zoom + 20 - vp.clientWidth / 2),
      top: Math.max(0, (node.y + node.h) * zoom + 40 - vp.clientHeight + 70),
      behavior: 'smooth'
    });
  }

  function renderAll(autoScroll = false) {
    if (!DATA) return;
    renderTabs();
    const isTree = viewMode === 'tree';
    document.getElementById('treeViewport').hidden = !isTree;
    document.getElementById('floatControls').hidden = !isTree;
    document.getElementById('listViewport').hidden = isTree;
    document.getElementById('viewModeBtn').textContent = isTree ? '☰ Список' : '🌳 Дерево';

    if (isTree) {
      lastPlaced = renderTree();
      if (autoScroll) requestAnimationFrame(() => scrollToRoot(lastPlaced));
    } else {
      renderListView();
    }
  }

  // Header & controls
  const topHeader = document.getElementById('topHeader');
  const filtersDrawer = document.getElementById('filtersDrawer');
  const filtersBtn = document.getElementById('toggleFiltersBtn');
  const filtersArrow = document.getElementById('filtersArrow');
  const showHeaderBtn = document.getElementById('showHeaderBtn');

  filtersBtn.addEventListener('click', () => {
    const nowHidden = !filtersDrawer.hidden;
    filtersDrawer.hidden = nowHidden;
    filtersBtn.setAttribute('aria-expanded', String(!nowHidden));
    filtersArrow.textContent = nowHidden ? '▾' : '▴';
  });
  document.getElementById('hideHeaderBtn').addEventListener('click', () => {
    topHeader.hidden = true; showHeaderBtn.hidden = false;
  });
  showHeaderBtn.addEventListener('click', () => {
    topHeader.hidden = false; showHeaderBtn.hidden = true;
  });
  document.getElementById('viewModeBtn').addEventListener('click', () => {
    viewMode = viewMode === 'tree' ? 'list' : 'tree';
    renderAll(true);
  });
  document.getElementById('themeBtn').addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme');
    const isDark = cur ? cur === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
    const next = isDark ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem(THEME_KEY, next); } catch {}
  });

  document.getElementById('toggleHyp').addEventListener('change', e => { showHyp = e.target.checked; renderAll(false); });
  document.getElementById('toggleSibHints').addEventListener('change', e => { showSiblings = e.target.checked; renderAll(false); });
  document.getElementById('searchInput').addEventListener('input', e => { searchTerm = e.target.value.trim(); renderAll(false); });

  document.getElementById('zoomIn').addEventListener('click', () => {
    zoom = Math.min(1.4, Math.round((zoom + 0.1) * 10) / 10);
    document.getElementById('zoomLabel').textContent = Math.round(zoom * 100) + '%';
    lastPlaced = renderTree();
  });
  document.getElementById('zoomOut').addEventListener('click', () => {
    zoom = Math.max(0.35, Math.round((zoom - 0.1) * 10) / 10);
    document.getElementById('zoomLabel').textContent = Math.round(zoom * 100) + '%';
    lastPlaced = renderTree();
  });
  document.getElementById('centerMeBtn').addEventListener('click', () => scrollToRoot(lastPlaced));

  // Mouse drag-to-pan on desktop (touch devices use native smooth scrolling!)
  const vp = document.getElementById('treeViewport');
  let isDown = false, sx = 0, sy = 0, sl = 0, st = 0;
  vp.addEventListener('pointerdown', e => {
    if (e.pointerType === 'touch') return;
    if (e.target.closest('button, input, a')) return;
    isDown = true; didDrag = false;
    sx = e.clientX; sy = e.clientY; sl = vp.scrollLeft; st = vp.scrollTop;
  });
  window.addEventListener('pointermove', e => {
    if (!isDown) return;
    const dx = e.clientX - sx, dy = e.clientY - sy;
    if (Math.abs(dx) > 6 || Math.abs(dy) > 6) {
      didDrag = true; vp.classList.add('dragging');
      vp.scrollLeft = sl - dx; vp.scrollTop = st - dy;
    }
  });
  window.addEventListener('pointerup', () => {
    isDown = false; vp.classList.remove('dragging');
    setTimeout(() => { didDrag = false; }, 0);
  });

  // Auto-unlock if saved locally
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved) tryUnlock(saved, true);
})();
