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
  let viewMode = 'tree'; // 'tree' | 'list'
  let showHyp = true;
  let showSibHints = true;
  let searchTerm = '';
  let selectedId = null;
  let zoom = window.innerWidth < 600 ? 0.75 : 0.9;
  let lastPlaced = {};
  let didDrag = false;

  const CARD_W = 186, CARD_H = 88, X_GAP = 18, Y_GAP = 54, LEFT_GUTTER = 28, TOP_PAD = 26;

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
      'raw',
      enc.encode(passphrase),
      { name: 'PBKDF2' },
      false,
      ['deriveKey']
    );
    const aesKey = await crypto.subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: b64ToBytes(vaultObj.salt),
        iterations: vaultObj.iterations || 600000,
        hash: 'SHA-256'
      },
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

  // Lock screen wiring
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

  // Tree Layout
  function getVisibleParents(id) {
    const p = PEOPLE[id];
    if (!p || !p.parents) return [];
    return p.parents.filter(pid => PEOPLE[pid] && (showHyp || PEOPLE[pid].status !== 'hyp'));
  }

  function computeLayout() {
    const placed = {}, edges = [];

    function measureSubtree(id) {
      const pIds = getVisibleParents(id);
      if (!pIds.length) return CARD_W;
      return Math.max(CARD_W, pIds.reduce((acc, pid, i) => acc + measureSubtree(pid) + (i ? X_GAP : 0), 0));
    }

    function placeAncestors(id, leftX, maxGen) {
      const p = PEOPLE[id], pIds = getVisibleParents(id), subW = measureSubtree(id);
      let centerX;
      if (!pIds.length) {
        centerX = leftX + subW / 2;
      } else {
        const widths = pIds.map(measureSubtree);
        const totalW = widths.reduce((a, b) => a + b, 0) + X_GAP * (pIds.length - 1);
        let curX = leftX + (subW - totalW) / 2;
        const centers = pIds.map((pid, i) => {
          const c = placeAncestors(pid, curX, maxGen);
          curX += widths[i] + X_GAP;
          return c;
        });
        centerX = (Math.min(...centers) + Math.max(...centers)) / 2;
      }
      const y = TOP_PAD + (maxGen - p.gen) * (CARD_H + Y_GAP);
      placed[id] = { id, person: p, x: centerX - CARD_W / 2, y, w: CARD_W, h: CARD_H };
      pIds.forEach(pid => edges.push({ kind: 'childToParent', child: id, parent: pid, status: PEOPLE[pid].status }));
      return centerX;
    }

    const branchObj = BRANCHES.find(b => b.id === currentBranch) || BRANCHES[0];

    if (branchObj.mode === 'full') {
      const maxGen = 7;
      const wMatGf = measureSubtree('mat_gf'), wMatGm = measureSubtree('mat_gm');
      const wPatGf = measureSubtree('pat_gf'), wPatGm = measureSubtree('pat_gm');
      const matGap = 24, patGap = 24, halfGap = 64;
      const matTopW = wMatGf + matGap + wMatGm, patTopW = wPatGf + patGap + wPatGm;
      const minHalfW = CARD_W * 2 + 28;
      const leftHalfW = Math.max(matTopW, minHalfW), rightHalfW = Math.max(patTopW, minHalfW);

      const startX = LEFT_GUTTER;
      const matOffset = startX + (leftHalfW - matTopW) / 2;
      placeAncestors('mat_gf', matOffset, maxGen);
      placeAncestors('mat_gm', matOffset + wMatGf + matGap, maxGen);

      const patStart = startX + leftHalfW + halfGap;
      const patOffset = patStart + (rightHalfW - patTopW) / 2;
      placeAncestors('pat_gf', patOffset, maxGen);
      placeAncestors('pat_gm', patOffset + wPatGf + patGap, maxGen);

      edges.push({ kind: 'couple', a: 'mat_gf', b: 'mat_gm' });
      edges.push({ kind: 'couple', a: 'pat_gf', b: 'pat_gm' });

      const yGen2 = TOP_PAD + (maxGen - 2) * (CARD_H + Y_GAP);
      const centerSeam = startX + leftHalfW + halfGap / 2;

      const motherX = centerSeam - 16 - CARD_W;
      const uncleX = motherX - 20 - CARD_W;
      const fatherX = centerSeam + 16;
      const auntX = fatherX + CARD_W + 20;

      placed.uncle_mat = { id: 'uncle_mat', person: PEOPLE.uncle_mat, x: uncleX,  y: yGen2, w: CARD_W, h: CARD_H };
      placed.mother    = { id: 'mother',    person: PEOPLE.mother,    x: motherX, y: yGen2, w: CARD_W, h: CARD_H };
      placed.father    = { id: 'father',    person: PEOPLE.father,    x: fatherX, y: yGen2, w: CARD_W, h: CARD_H };
      placed.aunt_pat  = { id: 'aunt_pat',  person: PEOPLE.aunt_pat,  x: auntX,   y: yGen2, w: CARD_W, h: CARD_H };

      edges.push({ kind: 'couple', a: 'mother', b: 'father' });
      edges.push({ kind: 'coupleToChildren', pA: 'mat_gf', pB: 'mat_gm', children: ['uncle_mat', 'mother'] });
      edges.push({ kind: 'coupleToChildren', pA: 'pat_gf', pB: 'pat_gm', children: ['father', 'aunt_pat'] });

      const yGen1 = TOP_PAD + (maxGen - 1) * (CARD_H + Y_GAP);
      placed.me     = { id: 'me',     person: PEOPLE.me,     x: centerSeam - 12 - CARD_W, y: yGen1, w: CARD_W, h: CARD_H };
      placed.sister = { id: 'sister', person: PEOPLE.sister, x: centerSeam + 12,          y: yGen1, w: CARD_W, h: CARD_H };
      edges.push({ kind: 'coupleToChildren', pA: 'mother', pB: 'father', children: ['me', 'sister'] });
    } else {
      const rootId = branchObj.root;
      let maxGen = PEOPLE[rootId].gen;
      (function walk(id) { maxGen = Math.max(maxGen, PEOPLE[id].gen); getVisibleParents(id).forEach(walk); })(rootId);
      placeAncestors(rootId, LEFT_GUTTER, maxGen);

      if (rootId === 'mother' && placed.mother) {
        const m = placed.mother;
        placed.uncle_mat = { id: 'uncle_mat', person: PEOPLE.uncle_mat, x: m.x - CARD_W - 22, y: m.y, w: CARD_W, h: CARD_H };
        edges.push({ kind: 'couple', a: 'mat_gf', b: 'mat_gm' });
        edges.push({ kind: 'coupleToChildren', pA: 'mat_gf', pB: 'mat_gm', children: ['uncle_mat', 'mother'] });
        for (let i = edges.length - 1; i >= 0; i--) {
          if (edges[i].kind === 'childToParent' && edges[i].child === 'mother') edges.splice(i, 1);
        }
      }
      if (rootId === 'father' && placed.father) {
        const f = placed.father;
        placed.aunt_pat = { id: 'aunt_pat', person: PEOPLE.aunt_pat, x: f.x + CARD_W + 22, y: f.y, w: CARD_W, h: CARD_H };
        edges.push({ kind: 'couple', a: 'pat_gf', b: 'pat_gm' });
        edges.push({ kind: 'coupleToChildren', pA: 'pat_gf', pB: 'pat_gm', children: ['father', 'aunt_pat'] });
        for (let i = edges.length - 1; i >= 0; i--) {
          if (edges[i].kind === 'childToParent' && edges[i].child === 'father') edges.splice(i, 1);
        }
      }
    }

    const allNodes = Object.values(placed);
    const minX = Math.min(...allNodes.map(n => n.x));
    if (minX < LEFT_GUTTER) {
      const dx = LEFT_GUTTER - minX;
      allNodes.forEach(n => { n.x += dx; });
    }
    const totalW = Math.max(...allNodes.map(n => n.x + n.w)) + 40;
    const totalH = Math.max(...allNodes.map(n => n.y + n.h)) + 80;
    return { placed, allNodes, edges, totalW, totalH };
  }

  function matchesSearch(p) {
    if (!searchTerm) return false;
    const q = searchTerm.toLowerCase();
    return [p.name, p.dates, p.place, p.role, p.notes, p.sibShort, ...(p.siblings || [])]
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
    const { placed, allNodes, edges, totalW, totalH } = computeLayout();
    const wrapper = document.getElementById('canvasWrapper');
    const inner = document.getElementById('canvasInner');
    inner.style.width = totalW + 'px';
    inner.style.height = totalH + 'px';
    inner.style.transform = `scale(${zoom})`;
    wrapper.style.width = Math.ceil(totalW * zoom + 40) + 'px';
    wrapper.style.height = Math.ceil(totalH * zoom + 40) + 'px';

    const gensPresent = [...new Set(allNodes.map(n => n.person.gen))].sort((a, b) => b - a);
    const genYMap = {};
    allNodes.forEach(n => { genYMap[n.person.gen] = n.y; });

    const svg = document.getElementById('treeSvg');
    svg.setAttribute('width', totalW);
    svg.setAttribute('height', totalH);

    const parts = [];
    gensPresent.forEach(g => {
      const gy = genYMap[g] + CARD_H / 2;
      parts.push(`<line x1="12" y1="${gy}" x2="${totalW - 12}" y2="${gy}" stroke="var(--card-border)" stroke-width="1" stroke-dasharray="2 6" opacity="0.65" />`);
    });

    edges.forEach(e => {
      if (e.kind === 'couple') {
        const a = placed[e.a], b = placed[e.b];
        if (!a || !b) return;
        const x1 = a.x + a.w, y1 = a.y + a.h / 2, x2 = b.x;
        parts.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y1}" stroke="var(--primary)" stroke-width="2.2" opacity="0.85" />`);
        parts.push(`<circle cx="${(x1 + x2) / 2}" cy="${y1}" r="3.5" fill="var(--primary)" />`);
      } else if (e.kind === 'coupleToChildren') {
        const a = placed[e.pA], b = placed[e.pB];
        const kids = e.children.map(cid => placed[cid]).filter(Boolean);
        if (!a || !b || !kids.length) return;
        const ux = (a.x + a.w + b.x) / 2, uy = a.y + a.h / 2;
        const midY = a.y + a.h + (kids[0].y - (a.y + a.h)) * 0.5;
        const xs = kids.map(k => k.x + k.w / 2);
        parts.push(`<line x1="${ux}" y1="${uy}" x2="${ux}" y2="${midY}" stroke="var(--primary)" stroke-width="2" opacity="0.85" />`);
        parts.push(`<line x1="${Math.min(...xs, ux)}" y1="${midY}" x2="${Math.max(...xs, ux)}" y2="${midY}" stroke="var(--primary)" stroke-width="2" opacity="0.85" />`);
        kids.forEach(k => parts.push(`<line x1="${k.x + k.w / 2}" y1="${midY}" x2="${k.x + k.w / 2}" y2="${k.y}" stroke="var(--primary)" stroke-width="2" opacity="0.85" />`));
      } else if (e.kind === 'childToParent') {
        const ch = placed[e.child], pa = placed[e.parent];
        if (!ch || !pa) return;
        const meta = STATUS_META[e.status] || STATUS_META.unk;
        const x1 = ch.x + ch.w / 2, y1 = ch.y, x2 = pa.x + pa.w / 2, y2 = pa.y + pa.h, midY = (y1 + y2) / 2;
        parts.push(`<path d="M ${x1} ${y1} L ${x1} ${midY} L ${x2} ${midY} L ${x2} ${y2}" fill="none" stroke="${meta.color}" stroke-width="1.9" ${meta.dash ? `stroke-dasharray="${meta.dash}"` : ''} opacity="0.85" />`);
      }
    });
    svg.innerHTML = parts.join('');

    const labelsHtml = gensPresent.map(g =>
      `<div style="left:8px; top:${genYMap[g] - 20}px;" class="gen-label">${esc(GEN_LABELS[String(g)] || ('Покоління ' + g))}</div>`
    ).join('');

    const nodesHtml = allNodes.map(n => {
      const p = n.person, meta = STATUS_META[p.status] || STATUS_META.unk;
      const cls = [
        'node-card', meta.cls,
        n.id === 'me' ? 'self-card' : '',
        n.id === selectedId ? 'selected' : '',
        matchesSearch(p) ? 'hit' : ''
      ].filter(Boolean).join(' ');
      const subLine = (showSibHints && p.sibShort)
        ? `<div class="node-sib">${esc(p.sibShort)}</div>`
        : `<div class="node-line">${esc(p.place || '')}</div>`;
      return `
        <div data-id="${esc(n.id)}" style="left:${n.x}px; top:${n.y}px; width:${n.w}px; height:${n.h}px;" class="${cls}">
          <div class="node-top">
            <div class="node-name">${esc(p.name)}</div>
            <span class="badge ${meta.badge}">${esc(meta.label)}</span>
          </div>
          <div class="node-meta">
            <div class="node-line">${esc(p.dates || '')}</div>
            ${subLine}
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
    const filtered = searchTerm
      ? allNodes.filter(n => matchesSearch(n.person))
      : allNodes;
    const byGen = {};
    filtered.forEach(n => {
      const g = n.person.gen;
      (byGen[g] = byGen[g] || []).push(n.person);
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
              <button type="button" data-id="${esc(p.id)}" class="list-card ${meta.cls}">
                <div class="node-top">
                  <span class="node-name">${esc(p.name)}</span>
                  <span class="badge ${meta.badge}">${esc(meta.label)}</span>
                </div>
                <div class="node-line">${esc(p.dates || '')}</div>
                <div class="node-line">${esc(p.place || '')}</div>
                ${(showSibHints && p.sibShort) ? `<div class="node-sib">${esc(p.sibShort)}</div>` : ''}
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

    const parents = (p.parents || []).map(pid => PEOPLE[pid]).filter(Boolean);
    const children = (p.children || []).map(cid => PEOPLE[cid]).filter(Boolean);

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
      ${(p.siblings && p.siblings.length) ? `
        <div>
          <h3 class="d-sec-title">Брати та сестри (${p.siblings.length})</h3>
          <ul class="d-list">${p.siblings.map(s => `<li>${esc(s)}</li>`).join('')}</ul>
        </div>` : ''}
      ${parents.length ? `
        <div>
          <h3 class="d-sec-title">Батьки / кандидати</h3>
          <div class="d-jumps">
            ${parents.map(par => {
              const pm = STATUS_META[par.status] || STATUS_META.unk;
              return `<button type="button" data-jump="${esc(par.id)}" class="jump-btn"><span>↑ ${esc(par.name)}</span><span class="badge ${pm.badge}">${esc(pm.label)}</span></button>`;
            }).join('')}
          </div>
        </div>` : ''}
      ${children.length ? `
        <div>
          <h3 class="d-sec-title">Діти</h3>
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

  // Safari fallback for closedby="any"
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
    const node = placed[branchObj.mode === 'full' ? 'me' : branchObj.root];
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

  // Header & controls wiring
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
    topHeader.hidden = true;
    showHeaderBtn.hidden = false;
  });
  showHeaderBtn.addEventListener('click', () => {
    topHeader.hidden = false;
    showHeaderBtn.hidden = true;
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
  document.getElementById('toggleSibHints').addEventListener('change', e => { showSibHints = e.target.checked; renderAll(false); });
  document.getElementById('searchInput').addEventListener('input', e => { searchTerm = e.target.value.trim(); renderAll(false); });

  document.getElementById('zoomIn').addEventListener('click', () => {
    zoom = Math.min(1.4, Math.round((zoom + 0.1) * 10) / 10);
    document.getElementById('zoomLabel').textContent = Math.round(zoom * 100) + '%';
    lastPlaced = renderTree();
  });
  document.getElementById('zoomOut').addEventListener('click', () => {
    zoom = Math.max(0.4, Math.round((zoom - 0.1) * 10) / 10);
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

  // Auto-unlock if saved on this device
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved) {
    tryUnlock(saved, true);
  }
})();
