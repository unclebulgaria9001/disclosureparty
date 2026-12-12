/* 2026 UFO files: search, filters, reader and connections graph (uap-files.html).
 * Data comes from dist/uap-2026/search-index/ (built by tools/build_uap_index.py):
 *   meta.json            every file's details and plain summary, no full text
 *   words/<xx>.json      full-text word index, split by the first two letters of each word
 * Text of a file: dist/uap-2026/<text_path> (fetched only for snippets and the reader).
 * Everything from the data is written with textContent, never innerHTML. */
(function () {
  'use strict';
  const BASE = 'dist/uap-2026/';
  const PAGE = 25;                                   // results shown at a time
  const GRAPH_MAX = 200;                             // files drawn in the graph at once
  const STOP = new Set(('a about above after again against all also am an and any are as at be because been before being below ' +
    'between both but by can could did do does doing down during each few for from further had has have having he her here hers ' +
    'herself him himself his how i if in into is it its itself just me more most my myself no nor not now of off on once only or ' +
    'other our ours ourselves out over own same she should so some such than that the their theirs them themselves then there these ' +
    'they this those through to too under until up very was we were what when where which while who whom why will with would you ' +
    'your yours yourself yourselves').split(' '));
  const $ = (s) => document.querySelector(s);
  const FILTERS = ['release', 'agency', 'decade', 'type', 'verdict'];

  let files = [];                                    // meta rows; index in this array = file number in the word index
  let shardNames = new Set();
  const shards = new Map();                          // shard key -> Promise of {word: [[file, page, count], ...]}
  const texts = new Map();                           // file id -> Promise of [page texts]
  let results = [], shown = 0, searchNo = 0, terms = [], view = 'list', network = null;

  // ---------- small helpers ----------
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  const status = (msg, warn) => { const s = $('#status'); s.textContent = msg; s.className = warn ? 'warn' : ''; };
  const norm = (w) => { w = w.toLowerCase().replace(/’/g, "'"); return w.endsWith("'s") ? w.slice(0, -2) : w; };
  const shardKey = (w) => { const k = w.slice(0, 2).replace(/[^a-z0-9]/g, ''); return k.length === 2 ? k : (k ? k + '_' : '__'); };
  const decadeOf = (f) => { const m = String(f.doc_date || '').match(/(1[89]\d\d|20\d\d)/); return m ? m[1].slice(0, 3) + '0s' : ''; };
  const list = (v) => Array.isArray(v) ? v.filter(Boolean).map(String) : (v ? [String(v)] : []);
  const eventsOf = (f) => list(f.events && f.events.map ? f.events.map((e) => (typeof e === 'string' ? e : e.title)) : f.events);
  const releaseDates = {};
  const releaseName = (r) => 'Release ' + r + (releaseDates[r] ? ', ' + releaseDates[r] : '');
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  // ---------- top findings: files ranked by hand ("top", "top_group", "top_reason" in files.json) ----------
  let topOnly = false;
  /** Label in the reader's language (i18n/translations.js), or the English fallback. */
  const tr = (key, fallback) => {
    if (typeof t !== 'function') return fallback;
    const v = t(key);
    return v && v !== key ? v : fallback;
  };
  // The four headings, in this order. A file's top_group is matched by its key words, so small wording changes still sort.
  const GROUPS = [
    { key: 'topGroupSensors', en: 'Unexplained, several sensors', test: /sensor/i },
    { key: 'topGroupWitnesses', en: 'Unexplained, trained witnesses', test: /witness/i },
    { key: 'topGroupVerdict', en: 'Key official verdict', test: /verdict|official/i },
    { key: 'topGroupClaim', en: 'Big claim, weak evidence', test: /claim|weak/i },
  ];
  const isTop = (f) => f.top != null && f.top !== '' && !Number.isNaN(Number(f.top));
  const groupNo = (f) => { const i = GROUPS.findIndex((g) => g.test.test(String(f.top_group || ''))); return i < 0 ? GROUPS.length : i; };
  const groupName = (f) => { const i = groupNo(f); return i < GROUPS.length ? tr(GROUPS[i].key, GROUPS[i].en) : (f.top_group || tr('topGroupOther', 'Other')); };

  /** Search words from the box: lower case, common words left out. */
  function parseQuery(q) {
    return (q.match(/[a-z0-9][a-z0-9'’-]*[a-z0-9]|[a-z0-9]/gi) || []).map(norm)
      .filter((w) => (w.length >= 2 && !STOP.has(w)));
  }

  /** Put text into `parent`, wrapping words that start with a search term in <mark>. */
  function highlight(parent, text, cls) {
    if (!terms.length || !text) { parent.append(text || ''); return 0; }
    const re = new RegExp('\\b(' + terms.map(escapeRe).join('|') + ')[\\w\'’-]*', 'gi');
    let last = 0, n = 0, m;
    while ((m = re.exec(text))) {
      parent.append(text.slice(last, m.index));
      const mk = el('mark', cls, m[0]);
      parent.append(mk);
      last = m.index + m[0].length; n++;
    }
    parent.append(text.slice(last));
    return n;
  }

  // ---------- data ----------
  async function loadMeta() {
    const r = await fetch(BASE + 'search-index/meta.json');
    if (!r.ok) throw new Error('The 2026 file list is not published yet (' + r.status + ').');
    const j = await r.json();
    files = j.files || [];
    shardNames = new Set(j.shards || []);
    files.forEach((f, i) => {
      f._n = i;
      f._decade = decadeOf(f);
      if (f.release && f.release_date && (!releaseDates[f.release] || f.release_date < releaseDates[f.release])) releaseDates[f.release] = f.release_date;
      f._hay = [f.title, f.summary, f.agency, f.release, f.type, f.verdict, ...list(f.places), ...list(f.tags), ...eventsOf(f)]
        .filter(Boolean).join(' • ').toLowerCase();
    });
  }

  function shard(key) {
    if (!shardNames.has(key)) return Promise.resolve({});
    if (!shards.has(key)) {
      shards.set(key, fetch(BASE + 'search-index/words/' + key + '.json')
        .then((r) => (r.ok ? r.json() : {})).catch(() => ({})));
    }
    return shards.get(key);
  }

  /** Full-text hits for one search term: Map(file number -> {page, count}). Words starting with the term count too. */
  async function textHits(term) {
    const part = await shard(shardKey(term));
    const out = new Map();
    for (const w in part) {
      if (w === term || (term.length >= 3 && w.startsWith(term))) {
        for (const [f, page, count] of part[w]) {
          const o = out.get(f);
          if (!o) out.set(f, { page, count });
          else { o.count += count; o.page = Math.min(o.page, page); }
        }
      }
    }
    return out;
  }

  function splitPages(text) {
    // The data's own "=== page N ===" lines win: document text also has lines like "Page 3 of 10".
    const re = /^\s*(?:[-=]{2,}\s*page\s+(\d+).*|\[\s*page\s+(\d+)\s*\]|page\s+(\d+)\s+of\s+\d+)\s*$/gim;
    let marks = [...text.matchAll(/^=== page (\d+) ===\s*$/gim)];
    if (!marks.length) marks = [...text.matchAll(re)];
    if (!marks.length) return text.includes('\f') ? text.split('\f') : [text];   // page-marker lines win
    const pages = text.slice(0, marks[0].index).trim() ? [text.slice(0, marks[0].index)] : [];
    marks.forEach((m, i) => pages.push(text.slice(m.index + m[0].length, i + 1 < marks.length ? marks[i + 1].index : text.length)));
    return pages;
  }

  function pagesOf(f) {
    if (!f.text_path) return Promise.resolve([]);
    if (!texts.has(f.id)) {
      texts.set(f.id, fetch(BASE + f.text_path).then((r) => (r.ok ? r.text() : '')).then(splitPages).catch(() => []));
    }
    return texts.get(f.id);
  }

  // ---------- filters and the address ----------
  const UNKNOWN = 'unknown';                          // decade option for files with no usable date
  const FILTER_NAMES = { release: 'Release', agency: 'Agency', decade: 'Decade', type: 'Kind of file', verdict: 'Verdict' };
  /** The value a file has for a filter ('' = none). Files with no usable date go under "date unknown". */
  const valueOf = (f, key) => (key === 'decade' ? (f._decade || UNKNOWN) : String(f[key] || ''));
  const valueName = (key, v) => (key === 'release' ? releaseName(v) : key === 'decade' && v === UNKNOWN ? 'date unknown' : v);

  function fillFilters() {
    FILTERS.forEach((key) => {
      const c = new Map();
      files.forEach((f) => { const v = valueOf(f, key); if (v) c.set(v, (c.get(v) || 0) + 1); });
      const vals = [...c].sort((a, b) => (key === 'decade' || key === 'release'
        ? (a[0] === UNKNOWN) - (b[0] === UNKNOWN) || String(a[0]).localeCompare(String(b[0]))    // "date unknown" last
        : b[1] - a[1]));
      const sel = $('#f-' + key);
      vals.forEach(([v, n]) => {
        const o = el('option', null, valueName(key, v) + ' (' + n + ')');
        o.value = v; o.dataset.label = valueName(key, v);
        sel.append(o);
      });
      sel.options[0].dataset.label = sel.options[0].textContent;
      if (key === 'verdict') $('#verdictBox').hidden = !vals.length;
    });
    const tops = files.filter(isTop).length;          // the toggle appears once the data has top findings
    $('#topToggle').hidden = !tops;
    $('#lgTop').hidden = !tops;
  }

  function setTop(on) {
    topOnly = on && !$('#topToggle').hidden;
    $('#topToggle').setAttribute('aria-pressed', String(topOnly));
  }

  function readUrl() {
    const u = new URLSearchParams(location.search);
    $('#q').value = u.get('q') || '';
    FILTERS.forEach((k) => {
      const sel = $('#f-' + k), v = u.get(k) || '';
      sel.value = [...sel.options].some((o) => o.value === v) ? v : '';
    });
    setTop(u.get('top') === '1');
    setView(u.get('view') === 'graph' ? 'graph' : 'list', false);
  }

  function writeUrl(push) {
    const u = new URLSearchParams();
    const q = $('#q').value.trim();
    if (q) u.set('q', q);
    FILTERS.forEach((k) => { const v = $('#f-' + k).value; if (v) u.set(k, v); });
    if (topOnly) u.set('top', '1');
    if (view === 'graph') u.set('view', 'graph');
    const s = u.toString();
    const url = location.pathname + (s ? '?' + s : '') + location.hash;
    if (url !== location.pathname + location.search + location.hash) history[push ? 'pushState' : 'replaceState'](null, '', url);
  }

  // ---------- search ----------
  async function search() {
    const mine = ++searchNo;
    const q = $('#q').value.trim();
    terms = parseQuery(q);
    const want = {};
    FILTERS.forEach((k) => { want[k] = $('#f-' + k).value; });

    // 1. which files match the search words (all files, so the filter counts can be worked out from it)
    const hits = new Map();                          // file number -> {score, page}
    if (terms.length) {
      status('Searching…');
      const perTerm = await Promise.all(terms.map(textHits));
      if (mine !== searchNo) return;
      for (const f of files) {
        let score = 0, page = null, ok = true;
        terms.forEach((t, i) => {
          const inTitle = (f.title || '').toLowerCase().includes(t);
          const inMeta = f._hay.includes(t);
          const th = perTerm[i].get(f._n);
          if (!inMeta && !th) { ok = false; return; }
          score += (inTitle ? 50 : 0) + (inMeta ? 20 : 0) + (th ? Math.min(th.count, 40) : 0);
          if (th) page = page == null ? th.page : Math.min(page, th.page);
        });
        if (ok) hits.set(f._n, { score, page });
      }
    }
    // 2. the files that pass the search, Top findings and every filter except `skip`
    const passes = (f, skip) => (!terms.length || hits.has(f._n)) && (!topOnly || isTop(f)) &&
      FILTERS.every((k) => k === skip || !want[k] || valueOf(f, k) === want[k]);
    let pool = files.filter((f) => passes(f, null));
    updateCounts(passes, want);
    if (terms.length) {
      pool.sort((a, b) => hits.get(b._n).score - hits.get(a._n).score);
    } else {
      pool.sort((a, b) => String(b.release_date || '').localeCompare(String(a.release_date || '')) ||
        String(a.doc_date || '').localeCompare(String(b.doc_date || '')));
    }
    if (topOnly) pool.sort((a, b) => groupNo(a) - groupNo(b) || Number(a.top) - Number(b.top));   // under each heading, by rank
    results = pool.map((f) => ({ f, page: hits.has(f._n) ? hits.get(f._n).page : null }));
    shown = 0;
    $('#results').replaceChildren();
    const filtered = FILTERS.some((k) => want[k]);
    status(results.length + (topOnly ? ' top findings' : ' of ' + files.length + ' files') +
      (terms.length ? ' match "' + q + '"' : '') + (filtered ? ' (filtered)' : '') +
      (q && !terms.length ? ' — those words are too common to search on their own' : ''));
    if (!results.length) $('#results').append(noResults(q, want));
    if (view === 'graph') drawGraph(); else showMore();
  }

  /** Each option shows how many files it would give with the search and the other filters as they are now.
   *  Options that would give nothing are greyed out and can't be picked (the one already chosen stays pickable). */
  function updateCounts(passes, want) {
    FILTERS.forEach((key) => {
      const c = new Map();
      let all = 0;
      files.forEach((f) => { if (passes(f, key)) { all++; const v = valueOf(f, key); c.set(v, (c.get(v) || 0) + 1); } });
      [...$('#f-' + key).options].forEach((o, i) => {
        const n = i === 0 ? all : (c.get(o.value) || 0);
        o.textContent = o.dataset.label + ' (' + n + ')';
        o.disabled = i > 0 && n === 0 && o.value !== want[key];
      });
    });
  }

  /** Nothing matched: say which search and filters are in use, with buttons to loosen them in one click. */
  function noResults(q, want) {
    const box = el('div', 'empty');
    const used = FILTERS.filter((k) => want[k]).map((k) => (k === 'release' ? '' : FILTER_NAMES[k] + ': ') + valueName(k, want[k]));
    if (topOnly) used.push('Top findings only');
    box.append(el('p', 'why', 'No files match' + (terms.length ? ' "' + q + '"' : '') +
      (used.length ? ' with these filters: ' + used.join(', ') + '.' : '.')));
    const row = el('div', 'fixes');
    const button = (label, fn) => { const b = el('button', 'btn', label); b.type = 'button'; b.addEventListener('click', fn); row.append(b); };
    const clearFilters = () => { FILTERS.forEach((k) => { $('#f-' + k).value = ''; }); setTop(false); };
    if (used.length && terms.length) button('Keep the search, clear the filters', () => { clearFilters(); writeUrl(true); search(); });
    if (used.length && !terms.length) button('Remove the filters', () => { clearFilters(); writeUrl(true); search(); });
    if (terms.length && !used.length) box.append(el('p', null, 'Try fewer or shorter words.'));
    if (used.length && terms.length) button('Clear everything', () => { $('#q').value = ''; clearFilters(); writeUrl(true); search(); });
    box.append(row);
    return box;
  }

  function showMore() {
    const box = $('#results');
    const next = topOnly ? results.slice(shown) : results.slice(shown, shown + PAGE);   // top findings: all at once
    next.forEach((r, i) => {
      const prev = shown + i ? results[shown + i - 1].f : null;
      if (topOnly && (!prev || groupNo(prev) !== groupNo(r.f))) {
        const h = el('h3', 'group-head', groupName(r.f));
        h.append(el('span', 'n', '(' + results.filter((x) => groupNo(x.f) === groupNo(r.f)).length + ')'));
        box.append(h);
      }
      box.append(card(r));
    });
    shown += next.length;
    $('#more').hidden = shown >= results.length;
    $('#more').textContent = 'Show ' + Math.min(PAGE, results.length - shown) + ' more';
  }

  function linkRow(f, page) {
    const links = el('div', 'links');
    if (f.original_url && /^https?:\/\//.test(f.original_url)) {
      const a = el('a', null, 'Original file (war.gov) ↗');
      a.href = f.original_url; a.target = '_blank'; a.rel = 'noopener noreferrer';
      links.append(a);
    }
    if (f.text_path) {
      const a = el('a', null, page ? 'Read the text at page ' + page : 'Read the text');
      a.href = '#read=' + encodeURIComponent(f.id) + (page ? '&page=' + page : '');
      links.append(a);
    }
    eventsOf(f).forEach((title) => {
      const a = el('a', null, '📋 Chronology: ' + title);
      a.href = 'chronology-viewer.html?search=' + encodeURIComponent(title);
      links.append(a);
    });
    return links;
  }

  /** "⭐ Top finding #3 · Unexplained, several sensors" and why it was picked. */
  function topBox(f) {
    const box = el('div', 'topbox');
    box.append(el('span', 'rank', '⭐ ' + tr('topRank', 'Top finding') + ' #' + f.top), el('span', 'group', groupName(f)));
    if (f.top_reason) {
      const why = el('span', 'why');
      why.append(el('b', null, tr('topWhy', 'Why it stands out') + ': '));
      highlight(why, String(f.top_reason));
      box.append(why);
    }
    return box;
  }

  function card(r) {
    const f = r.f;
    const div = el('article', isTop(f) ? 'result top' : 'result');
    const h = el('h2');
    highlight(h, f.title || f.id);
    div.append(h);
    if (isTop(f)) div.append(topBox(f));
    const meta = el('div', 'meta', [f.agency, f.release && releaseName(f.release), f.doc_date && 'document dated ' + f.doc_date, f.type,
      f.pages && f.pages + ' pages', f.verdict && 'verdict: ' + f.verdict].filter(Boolean).join(' · '));
    meta.append(el('br'));
    list(f.places).forEach((p) => meta.append(el('span', 'chip place', '▲ ' + p)));
    list(f.tags).forEach((t) => meta.append(el('span', 'chip tag', '#' + t)));
    div.append(meta);
    if (f.summary) {
      const s = el('div', 'summary');
      const text = f.summary.length > 600 ? f.summary.slice(0, 600) + '…' : f.summary;
      highlight(s, text);
      div.append(s);
    }
    if (terms.length && r.page) {
      const sn = el('div', 'snippet');
      sn.append(el('span', 'where', 'Page ' + r.page + ':'), 'loading…');
      div.append(sn);
      fillSnippet(sn, f, r.page);
    }
    div.append(linkRow(f, r.page));
    return div;
  }

  async function fillSnippet(box, f, page) {
    const pages = await pagesOf(f);
    const text = (pages[page - 1] || '').replace(/\s+/g, ' ');
    const re = new RegExp('\\b(' + terms.map(escapeRe).join('|') + ')', 'i');
    const m = re.exec(text);
    box.replaceChildren(el('span', 'where', 'Page ' + page + ':'));
    if (!m) { box.append('(the match is in this file\'s text; open it to see)'); return; }
    const a = Math.max(0, m.index - 140), b = Math.min(text.length, m.index + 220);
    highlight(box, (a ? '…' : '') + text.slice(a, b) + (b < text.length ? '…' : ''));
  }

  // ---------- reader: the file's text, opened at the matching page ----------
  let marks = [], markAt = -1;
  async function openReader(id, page) {
    const f = files.find((x) => String(x.id) === String(id));
    if (!f) return;
    $('#reader').classList.add('on');
    $('#readerTitle').textContent = f.title || f.id;
    const orig = $('#readerOriginal');
    orig.hidden = !f.original_url;
    if (f.original_url) orig.href = f.original_url;
    const body = $('#readerBody');
    body.replaceChildren(el('p', 'meta', 'Loading the text…'));
    const pages = await pagesOf(f);
    body.replaceChildren();
    if (!pages.length) { body.append(el('p', 'meta', 'This file has no text yet. Use the original file link.')); return; }
    pages.forEach((p, i) => {
      const sec = el('section', 'page');
      sec.id = 'pg-' + (i + 1);
      sec.append(el('h4', null, 'Page ' + (i + 1) + ' of ' + pages.length));
      highlight(sec, p.trim());
      body.append(sec);
    });
    marks = [...body.querySelectorAll('mark')];
    const target = body.querySelector('#pg-' + (page || 1));
    const first = target && (target.querySelector('mark') || target);
    markAt = first && first.tagName === 'MARK' ? marks.indexOf(first) : -1;
    showMark(first);
    $('#prevHit').hidden = $('#nextHit').hidden = !marks.length;
    $('#closeReader').focus();
  }
  function showMark(node) {
    marks.forEach((m) => m.classList.remove('current'));
    if (!node) return;
    if (node.tagName === 'MARK') node.classList.add('current');
    node.scrollIntoView({ block: 'center' });
  }
  function stepMark(d) {
    if (!marks.length) return;
    markAt = (markAt + d + marks.length) % marks.length;
    showMark(marks[markAt]);
  }
  function closeReader() {
    $('#reader').classList.remove('on');
    if (location.hash.startsWith('#read=')) history.replaceState(null, '', location.pathname + location.search);
  }
  function readHash() {
    const h = new URLSearchParams(location.hash.slice(1));
    if (h.get('read')) openReader(h.get('read'), Number(h.get('page')) || 1);
    else $('#reader').classList.remove('on');
  }

  // ---------- connections graph ----------
  const KINDS = {
    agency: { shape: 'box', color: { background: '#3b2f0b', border: '#e3b341' }, font: { color: '#e3b341' } },
    release: { shape: 'diamond', size: 16, color: { background: '#db61a2', border: '#f0a3cb' }, font: { color: '#f0a3cb' } },
    place: { shape: 'triangle', size: 13, color: { background: '#39c5cf', border: '#a5eef3' }, font: { color: '#a5eef3' } },
    event: { shape: 'star', size: 16, color: { background: '#e6edf3', border: '#ffffff' }, font: { color: '#e6edf3' } },
    file: { shape: 'dot', size: 6, color: { background: '#8b949e', border: '#c9d1d9' }, font: { color: '#8b949e', size: 10 } },
  };
  function setView(v, push) {
    view = v;
    $('#viewList').setAttribute('aria-pressed', String(v === 'list'));
    $('#viewGraph').setAttribute('aria-pressed', String(v === 'graph'));
    $('#listwrap').style.display = v === 'list' ? '' : 'none';
    $('#graphwrap').classList.toggle('on', v === 'graph');
    if (push !== false) { writeUrl(true); if (v === 'graph') drawGraph(); else if (!shown) showMore(); }
  }

  function drawGraph() {
    if (typeof vis === 'undefined') { status('The graph library did not load; check your connection.', true); return; }
    const pick = results.slice(0, GRAPH_MAX).map((r) => r.f);
    const nodes = new Map(), edges = [];
    const add = (id, label, kind, extra) => { if (!nodes.has(id)) nodes.set(id, Object.assign({ id, label, kind, ...KINDS[kind], files: [] }, extra)); return nodes.get(id); };
    pick.forEach((f) => {
      const fid = 'f:' + f.id;
      // file names show on hover, so the shapes stay readable. Top findings: bigger, thick yellow border and a "⭐ N" label.
      add(fid, isTop(f) ? '⭐ ' + f.top : '', 'file', isTop(f)
        ? { title: '⭐ #' + f.top + ' ' + (f.title || f.id), file: f, size: 13, borderWidth: 4, borderWidthSelected: 5,
            color: { background: '#8b949e', border: '#e3b341' }, font: { color: '#e3b341', size: 13, strokeWidth: 3, strokeColor: '#0d1117' } }
        : { title: f.title || f.id, file: f });
      const link = (id, label, kind) => { const n = add(id, label, kind); n.files.push(f); edges.push({ from: fid, to: id }); };
      if (f.agency) link('a:' + f.agency, f.agency, 'agency');
      if (f.release) link('r:' + f.release, releaseName(f.release), 'release');
      list(f.places).forEach((p) => link('p:' + p, p, 'place'));
      eventsOf(f).forEach((e) => link('e:' + e, e.slice(0, 50), 'event'));
    });
    nodes.forEach((n) => { if (n.kind !== 'file') { n.value = n.files.length; n.title = n.label + ': ' + n.files.length + ' file(s)'; } });
    const data = { nodes: new vis.DataSet([...nodes.values()]), edges: new vis.DataSet(edges) };
    const opts = {
      nodes: { font: { size: 13, face: 'Segoe UI, sans-serif' }, scaling: { min: 10, max: 40 } },
      edges: { color: { color: 'rgba(139,148,158,0.35)', highlight: '#39c5cf' }, width: 1, smooth: false },
      physics: { solver: 'forceAtlas2Based', stabilization: { iterations: 200 } },
      interaction: { hover: true, tooltipDelay: 150 },
    };
    if (network) network.destroy();
    network = new vis.Network($('#graph'), data, opts);
    network.on('click', (p) => { if (p.nodes.length) showNode(nodes.get(p.nodes[0])); });
    if (results.length > GRAPH_MAX) status('Showing the first ' + GRAPH_MAX + ' of ' + results.length + ' matching files in the graph. Narrow the search to see the rest.', true);
  }

  function showNode(n) {
    const side = $('#side');
    side.replaceChildren();
    if (n.kind === 'file') {
      const f = n.file;
      side.append(el('h3', null, f.title || f.id), el('p', 'meta', [f.agency, f.release && releaseName(f.release), f.doc_date].filter(Boolean).join(' · ')));
      if (isTop(f)) side.append(topBox(f));
      if (f.summary) side.append(el('p', 'summary', f.summary.slice(0, 500)));
      side.append(linkRow(f, null));
      return;
    }
    const names = { agency: 'Agency', release: 'Release', place: 'Place', event: 'Chronology event' };
    side.append(el('h3', null, names[n.kind] + ': ' + n.label), el('p', 'meta', n.files.length + ' file(s) in this view'));
    if (n.kind === 'event') {
      const a = el('a', null, 'Open this event in the chronology');
      a.href = 'chronology-viewer.html?search=' + encodeURIComponent(n.label);
      side.append(a);
    }
    n.files.forEach((f) => {
      const it = el('div', 'item');
      const a = el('a', null, f.title || f.id);
      a.href = '#read=' + encodeURIComponent(f.id);
      it.append(a, el('div', 'meta', [f.agency, f.doc_date].filter(Boolean).join(' · ')));
      side.append(it);
    });
  }

  // ---------- start ----------
  let timer = null, lastTyped = 0;
  function onType() {
    clearTimeout(timer);
    timer = setTimeout(() => { writeUrl(Date.now() - lastTyped > 2000); lastTyped = Date.now(); search(); }, 250);
  }
  async function start() {
    if (typeof createLanguageSwitcher === 'function') {
      $('#languageSwitcherContainer').innerHTML = createLanguageSwitcher();
      updatePageLanguage();
    }
    $('#q').addEventListener('input', onType);
    FILTERS.forEach((k) => $('#f-' + k).addEventListener('change', () => { writeUrl(true); search(); }));
    $('#clear').addEventListener('click', () => { $('#q').value = ''; FILTERS.forEach((k) => { $('#f-' + k).value = ''; }); setTop(false); writeUrl(true); search(); });
    $('#topToggle').addEventListener('click', () => { setTop(!topOnly); writeUrl(true); search(); });
    // The language switcher only relabels marked elements; redraw so the group headings follow the new language.
    $('#languageSwitcherContainer').addEventListener('change', () => setTimeout(() => { if (files.length) search(); }, 0));
    $('#more').addEventListener('click', showMore);
    $('#viewList').addEventListener('click', () => setView('list'));
    $('#viewGraph').addEventListener('click', () => setView('graph'));
    $('#closeReader').addEventListener('click', closeReader);
    $('#prevHit').addEventListener('click', () => stepMark(-1));
    $('#nextHit').addEventListener('click', () => stepMark(1));
    $('#reader').addEventListener('click', (e) => { if (e.target.id === 'reader') closeReader(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('#reader').classList.contains('on')) closeReader(); });
    window.addEventListener('hashchange', readHash);
    window.addEventListener('popstate', () => { readUrl(); search(); });
    try {
      await loadMeta();
    } catch (e) {
      status(e.message, true);
      return;
    }
    fillFilters();
    readUrl();
    await search();
    readHash();
  }
  start();
})();
