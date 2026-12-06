// Token Radar dashboard, model radar-2.
//
// Reads window.RADAR (written beside dashboard/ by main.ts) and renders the
// ranked board, a filterable table, and a per-protocol detail drawer carrying
// the model's own inputs and the protocol's farm plan. No network: every
// byte shown is already in data.js.
//
// The page recomputes each row from the snapshot figures and checks the
// number board.json carries, so the page's code and the board's data are
// visibly the same arithmetic.
(() => {
  'use strict';

  const DATA = window.RADAR;
  if (!DATA) return;

  const root = document.getElementById('board');
  const watchlist = new Set(DATA.watchlist_slugs || []);
  const view = {
    q: '',
    category: 'all',
    chain: 'all',
    watchOnly: false,
    tab: 'pre-token',
    sort: 'implied',
    dir: -1,
    selected: null,
  };
  const model = DATA.model;

  const usdFmt = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

  /** A dollar amount, shortened past thousands. */
  const money = (n) => {
    if (n === null || n === undefined || !Number.isFinite(n)) return 'n/a';
    const abs = Math.abs(n);
    if (abs >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
    if (abs >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
    if (abs >= 1e3) return `$${Math.round(n / 1e3)}K`;
    return usdFmt.format(n);
  };

  /** A percent with an explicit sign. */
  const pct = (n) => {
    if (n === null || n === undefined || !Number.isFinite(n)) return 'n/a';
    return `${n > 0 ? '+' : ''}${n.toFixed(2)}%`;
  };

  /** An age in days, as years past a year. */
  const ageLabel = (days) => {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return `${(days / 365).toFixed(1)}y`;
    return `${Math.max(0, Math.round(days))}d`;
  };

  /** Recompute one row's implied value from its snapshot figures and rounded multiple. */
  const impliedOf = (row) => {
    const change = row.change_7d ?? 0;
    const growth = Math.min(model.growth_cap, Math.max(model.growth_floor, change));
    const growthMult = 1 + (growth / 100) * model.growth_weight;
    const age = row.age_days ?? model.unknown_age_days;
    const maturity = model.maturity_floor + (Math.min(Math.max(age, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
    const chains = Math.min(Math.max((row.chains || []).length, 1), model.chain_max);
    const chainMult = 1 + model.chain_step * (chains - 1);
    return Math.max(1, Math.round(row.tvl_usd * row.multiple * growthMult * maturity * chainMult));
  };

  /** Build an element: attrs map class/text/html/on* handlers and attributes; kids are nodes, strings or arrays. */
  const el = (tag, attrs, ...kids) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value === null || value === undefined) continue;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key === 'html') node.innerHTML = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value);
    }
    const append = (child) => {
      if (child === null || child === undefined || child === false) return;
      if (Array.isArray(child)) child.forEach(append);
      else if (typeof child === 'string') node.appendChild(document.createTextNode(child));
      else node.appendChild(child);
    };
    kids.forEach(append);
    return node;
  };

  // The farm plan is the same derivation main.ts writes to board.json: the
  // category, the chains, the TVL and the age decide the action, the
  // capital, the hold and every cost and time. No name is special-cased.
  const firstChain = (p) => (p.chains && p.chains.length > 0 ? p.chains[0] : 'its main chain');

  const capitalFor = (p) => {
    if (p.tvl_usd >= 5e9) return 250;
    if (p.tvl_usd >= 1e9) return 150;
    if (p.tvl_usd >= 1e8) return 100;
    return 50;
  };

  const holdFor = (age) => {
    if (age === null || age === undefined) return 30;
    if (age < 180) return 60;
    if (age < 365) return 45;
    return 30;
  };

  /** Category words matched in order, and the step each writes. */
  const ACTION_RULES = [
    { keys: ['lend', 'cdp', 'collateral'], write: (n, c, ch) => `Supply $${c} of USDC to ${n} on ${ch} and keep the position open.` },
    { keys: ['dex', 'yield', 'leveraged farm'], write: (n, c, ch) => `Provide $${c} of liquidity to ${n}'s main pool on ${ch} and keep the position open.` },
    { keys: ['bridge'], write: (n, c, ch) => `Bridge $${c} of USDC to ${ch} through ${n} and use the bridged funds in its app.` },
    { keys: ['staking', 'restak'], write: (n, c, ch) => `Stake $${c} of the chain's staking asset through ${n} and keep the receipt.` },
    { keys: ['perpetual', 'derivative'], write: (n, c, ch) => `Deposit $${c} of USDC as margin on ${n} and open one small hedge.` },
    { keys: ['prediction'], write: (n, c, ch) => `Fund $${c} and place one market position on ${n}.` },
    { keys: ['curator', 'allocator'], write: (n, c, ch) => `Deposit $${c} into a ${n} vault on ${ch} and keep the shares.` },
    { keys: ['stable'], write: (n, c, ch) => `Mint or deposit $${c} of the stable asset through ${n} on ${ch}.` },
    { keys: ['rwa'], write: (n, c, ch) => `Mint $${c} of the protocol's yield asset on ${ch} and hold it.` },
    { keys: ['insurance'], write: (n, c, ch) => `Buy $${c} of cover from ${n} on ${ch} and keep the policy.` },
    { keys: ['launchpad'], write: (n, c, ch) => `Join ${n}'s next launch allocation on ${ch} with $${c} and complete its tasks.` },
    { keys: ['farm'], write: (n, c, ch) => `Stake $${c} into ${n}'s farm on ${ch} and claim only from its own page.` },
    { keys: [], write: (n, c, ch) => `Deposit $${c} of USDC into ${n} on ${ch} and keep the position open.` },
  ];

  const actionFor = (p, capital, chain) => {
    const category = (p.category || '').toLowerCase();
    for (const rule of ACTION_RULES) {
      if (rule.keys.length === 0) return rule.write(p.name, capital, chain);
      if (rule.keys.some((k) => category.includes(k))) return rule.write(p.name, capital, chain);
    }
    return `Deposit $${capital} of USDC into ${p.name} on ${chain} and keep the position open.`;
  };

  const formatStep = (step) => {
    let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
    if (s.length > 600) s = `${s.slice(0, 596)}...`;
    if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
    return s;
  };

  const farmSteps = (p) => {
    const chain = firstChain(p);
    const capital = capitalFor(p);
    const hold = holdFor(p.age_days);
    const gas = capital >= 150 ? 8 : 4;
    return [
      { text: 'Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.', cost: 'under $3 of gas for the first transaction', time: '5 minutes' },
      { text: actionFor(p, capital, chain), cost: `$${capital} of capital and about $${gas} of gas`, time: '15 minutes to set up' },
      { text: 'Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote.', cost: 'about $2 of gas a week', time: '10 minutes a week' },
      { text: `Hold the position for at least ${hold} days so the activity is counted in more than one snapshot.`, cost: `the $${capital} stays in the position`, time: `${hold} days` },
      { text: "Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.", cost: 'no fee to check, and never pay to claim', time: '10 minutes' },
      { text: 'Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.', cost: 'nothing but the log', time: '5 minutes' },
    ].map(formatStep);
  };

  /** Restore the view from the location hash, so a link opens one row, filter or tab. */
  const readHash = () => {
    const params = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    if (params.get('q')) view.q = params.get('q');
    if (params.get('p')) view.selected = params.get('p');
    if (params.get('category')) view.category = params.get('category');
    if (params.get('chain')) view.chain = params.get('chain');
    if (params.get('watch') === '1') view.watchOnly = true;
    if (params.get('tab')) view.tab = params.get('tab');
  };

  /** Write the view back to the hash, so the board is linkable. */
  const writeHash = () => {
    const params = new URLSearchParams();
    if (view.q) params.set('q', view.q);
    if (view.category !== 'all') params.set('category', view.category);
    if (view.chain !== 'all') params.set('chain', view.chain);
    if (view.watchOnly) params.set('watch', '1');
    if (view.tab !== 'pre-token') params.set('tab', view.tab);
    if (view.selected) params.set('p', view.selected);
    const next = params.toString();
    const target = next ? `#${next}` : window.location.pathname + window.location.search;
    window.history.replaceState(null, '', target);
  };

  /** The board rows the current filters leave. */
  const filteredRows = () => {
    const q = view.q.trim().toLowerCase();
    return DATA.rows.filter((r) => {
      if (view.category !== 'all' && (r.category || 'Other') !== view.category) return false;
      if (view.chain !== 'all' && !(r.chains || []).includes(view.chain)) return false;
      if (view.watchOnly && !watchlist.has(r.slug)) return false;
      if (!q) return true;
      const hay = [r.name, r.slug, r.category, (r.chains || []).join(' ')].join(' ').toLowerCase();
      return hay.includes(q);
    });
  };

  /** Sort a row list by the active key and direction, slug as the tiebreak. */
  const sortedRows = (list) => [...list].sort((a, b) => {
    let av;
    let bv;
    if (view.sort === 'name') { av = a.name.toLowerCase(); bv = b.name.toLowerCase(); }
    else if (view.sort === 'tvl') { av = a.tvl_usd; bv = b.tvl_usd; }
    else if (view.sort === 'growth') { av = a.change_7d ?? -Infinity; bv = b.change_7d ?? -Infinity; }
    else if (view.sort === 'age') { av = a.age_days ?? Infinity; bv = b.age_days ?? Infinity; }
    else { av = a.implied_value_usd; bv = b.implied_value_usd; }
    if (av < bv) return -view.dir;
    if (av > bv) return view.dir;
    return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
  });

  /** The page header: the brand and the snapshot's own facts. */
  const header = () => el('header', { class: 'top' },
    el('div', { class: 'brand' },
      el('span', { class: 'mark' }),
      el('span', { class: 'brand-name', text: 'Token Radar' })),
    el('div', { class: 'top-meta' },
      el('span', { text: `Snapshot ${DATA.as_of}` }),
      el('span', { text: 'DefiLlama protocol index' }),
      el('span', { text: `${DATA.model_version} model` })));

  /** The lede: what the board is, and four counts that say how complete it is. */
  const lede = () => el('section', { class: 'lede' },
    el('div', null,
      el('h1', { text: `${DATA.watchlist_size} watchlist protocols, ranked by implied value` }),
      el('p', { text: `The watchlist is the floor: every protocol with at least $${Math.round(DATA.floor_usd / 1e6)}M of TVL and no token on record. The early radar adds ${DATA.early_size} pre-token protocols below that floor. Implied value is a model, not a promise.` })),
    el('div', { class: 'facts' },
      el('div', { class: 'fact' }, el('span', { text: 'Watchlist covered' }), el('b', { text: `${DATA.watchlist_size} / ${DATA.watchlist_size}` })),
      el('div', { class: 'fact' }, el('span', { text: 'Pre-token rows scored' }), el('b', { text: String(DATA.board_size) })),
      el('div', { class: 'fact' }, el('span', { text: 'Early rows below the floor' }), el('b', { text: String(DATA.early_size) })),
      el('div', { class: 'fact' }, el('span', { text: 'Live-token protocols set aside' }), el('b', { text: String(DATA.live_size) }))));

  /** The three strongest rows, as cards. */
  const topPicks = () => el('section', { class: 'top3' },
    DATA.rows.slice(0, 3).map((r) => el('div', { class: 'pick' },
      el('span', { class: 'rank', text: `Rank ${r.rank}` }),
      el('b', { text: r.name }),
      el('span', { class: 'sub', text: `${r.category || 'Other'} on ${r.chains && r.chains.length ? r.chains[0] : 'an unnamed chain'}` }),
      el('span', { class: 'num', text: `${money(r.implied_value_usd)} implied` }),
      el('span', { class: 'sub', text: `TVL ${money(r.tvl_usd)} · 7d ${pct(r.change_7d)}` }))));

  /** A labelled select that re-renders the board on change. */
  const selectField = (id, label, allLabel, values, current, onChange) => {
    const select = el('select', { id, 'aria-label': label },
      el('option', { value: 'all', text: allLabel }),
      values.map((v) => el('option', { value: v, text: v, selected: v === current ? 'selected' : null })));
    select.addEventListener('change', () => { onChange(select.value); writeHash(); render(); });
    return el('div', { class: 'field' }, el('label', { for: id, text: label }), select);
  };

  /** Search, filters, the watchlist toggle, the tabs and the row count. */
  const controls = () => {
    const categories = [...new Set(DATA.rows.map((r) => r.category || 'Other'))].sort();
    const chains = [...new Set(DATA.rows.flatMap((r) => r.chains || []))].sort();
    const search = el('input', { type: 'search', id: 'q', placeholder: 'Search name, category or chain', value: view.q, 'aria-label': 'Search the board' });
    search.addEventListener('input', () => { view.q = search.value; writeHash(); render(); });
    const watch = el('input', { type: 'checkbox', id: 'watch', checked: view.watchOnly ? 'checked' : null });
    watch.addEventListener('change', () => { view.watchOnly = watch.checked; writeHash(); render(); });
    const pre = el('button', { type: 'button', 'aria-pressed': view.tab === 'pre-token' ? 'true' : 'false', text: 'Pre-token', onclick: () => { view.tab = 'pre-token'; render(); } });
    const live = el('button', { type: 'button', 'aria-pressed': view.tab === 'live' ? 'true' : 'false', text: 'Live token', onclick: () => { view.tab = 'live'; render(); } });
    const count = view.tab === 'pre-token' ? `${filteredRows().length} rows shown` : `${DATA.live.length} live-token protocols`;
    return el('div', { class: 'controls' },
      el('div', { class: 'field' }, el('label', { for: 'q', text: 'Search' }), search),
      selectField('category', 'Category', 'All categories', categories, view.category, (v) => { view.category = v; }),
      selectField('chain', 'Chain', 'All chains', chains, view.chain, (v) => { view.chain = v; }),
      el('label', { class: 'check', for: 'watch' }, watch, 'Watchlist only'),
      el('div', { class: 'field' },
        el('span', { class: 'sub', text: 'Token status' }),
        el('div', { class: 'tabs' }, pre, live)),
      el('span', { class: 'count', text: count }));
  };

  /** A sortable column header: a second click flips the direction. */
  const sortHeader = (key, label) => el('th', { scope: 'col' },
    el('button', { type: 'button', onclick: () => {
      if (view.sort === key) view.dir = -view.dir;
      else { view.sort = key; view.dir = -1; }
      render();
    } }, label, view.sort === key ? el('span', { 'aria-hidden': 'true', text: view.dir < 0 ? ' v' : ' ^' }) : null));

  /** The ranked table, or an empty state when no row matches the filters. */
  const boardTable = () => {
    const list = sortedRows(filteredRows());
    if (list.length === 0) {
      return el('div', { class: 'panel' }, el('div', { class: 'empty' },
        el('h2', { text: 'No protocol matches that filter' }),
        el('p', { text: 'Clear the search or pick another category to see the board again.' }),
        el('button', { class: 'button primary', type: 'button', text: 'Clear filters', onclick: () => { view.q = ''; view.category = 'all'; view.chain = 'all'; view.watchOnly = false; writeHash(); render(); } })));
    }
    const max = list[0].implied_value_usd || 1;
    const tbody = el('tbody');
    for (const r of list) {
      const growth = r.change_7d === null ? 'n/a' : pct(r.change_7d);
      const growthClass = r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg';
      const chains = r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain';
      const row = el('tr', {
        'data-selected': view.selected === r.slug ? 'true' : 'false',
        tabindex: '0',
        onclick: () => openDetail(r.slug),
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } },
      },
        el('td', { class: 'num', text: String(r.rank) }),
        el('td', null, el('div', { class: 'name' },
          el('b', { text: r.name }),
          el('span', { class: 'sub', text: `${r.category || 'Other'} on ${chains}` }))),
        el('td', { class: 'num', text: money(r.tvl_usd) }),
        el('td', { class: `num ${growthClass}`, text: growth }),
        el('td', { class: 'num', text: ageLabel(r.age_days) }),
        el('td', null, el('div', { class: 'implied' },
          el('div', { class: 'bar', 'aria-hidden': 'true' },
            el('i', { style: `width:${Math.max(3, Math.round((r.implied_value_usd / max) * 100))}%` })),
          el('span', { class: 'num', text: money(r.implied_value_usd) }))),
        el('td', null, watchlist.has(r.slug)
          ? el('span', { class: 'badge', text: 'watchlist' })
          : el('span', { class: 'status', text: 'no token' })));
      tbody.appendChild(row);
    }
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Pre-token protocols, strongest implied value first. Select a row for its model and farm plan.' }),
          el('thead', null, el('tr', null,
            sortHeader('implied', 'Rank'),
            sortHeader('name', 'Protocol'),
            sortHeader('tvl', 'TVL'),
            sortHeader('growth', '7d'),
            sortHeader('age', 'Age'),
            sortHeader('implied', 'Implied value'),
            el('th', { scope: 'col', text: 'Token' }))),
          tbody)));
  };

  /** The live-token table: market caps as facts, never a model. */
  const liveTable = () => {
    const tbody = el('tbody');
    for (const r of DATA.live) {
      const chains = r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain';
      const trend = r.change_7d !== null && r.change_7d >= 0 ? 'pos' : 'neg';
      tbody.appendChild(el('tr', null,
        el('td', { class: 'num', text: 'live' }),
        el('td', null, el('div', { class: 'name' },
          el('b', { text: r.name }),
          el('span', { class: 'sub', text: `${r.category || 'Other'} on ${chains}` }))),
        el('td', { class: 'num', text: money(r.tvl_usd) }),
        el('td', { class: `num ${trend}`, text: pct(r.change_7d) }),
        el('td', { class: 'num', text: money(r.mcap_usd) }),
        el('td', null, el('span', { class: 'status', text: 'already trades' }))));
    }
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Token live: these protocols already trade, so their market cap is a fact, not a model. They are set aside from the pre-token ranking.' }),
          el('thead', null, el('tr', null,
            el('th', { scope: 'col', text: 'Status' }),
            el('th', { scope: 'col', text: 'Protocol' }),
            el('th', { scope: 'col', text: 'TVL' }),
            el('th', { scope: 'col', text: '7d' }),
            el('th', { scope: 'col', text: 'Market cap' }),
            el('th', { scope: 'col', text: 'Token' }))),
          tbody)));
  };

  /** The model, stated in full, so a reader can check any row by hand. */
  const modelPanel = () => {
    const m = DATA.model;
    const formula = `implied = round( tvl_usd x multiple x (1 + clamp(change_7d, ${m.growth_floor}, ${m.growth_cap}) / 100 x ${m.growth_weight}) x (${m.maturity_floor} + min(age_days, ${m.maturity_days}) / ${m.maturity_days} x ${m.maturity_range}) x (1 + ${m.chain_step} x (min(chains, ${m.chain_max}) - 1)) )`;
    const note = `The multiple is the category comparables: the median market-cap/TVL ratio of live-token protocols in the same category (at least ${m.min_peers} peers, otherwise the global median ${DATA.global_multiple}), clamped to ${m.multiple_floor}–${m.multiple_cap}. Age is the time since the protocol was first listed, the best record of how long it has run with no token; an unlisted age uses ${m.unknown_age_days} days. The early radar is every pre-token protocol below the watchlist floor, by TVL, and the live-token protocols are set aside with their market caps shown.`;
    return el('section', { class: 'panel model' },
      el('h2', { text: 'How implied value is computed' }),
      el('p', { class: 'sub', text: 'Every row is scored by one function of the snapshot figures. No protocol name is special-cased, and no row is hand-picked.' }),
      el('div', { class: 'formula' }, formula),
      el('p', { class: 'sub', text: note }));
  };

  const dialog = el('dialog', { class: 'detail', id: 'detail', 'aria-labelledby': 'detail-title' });
  dialog.addEventListener('close', () => { view.selected = null; writeHash(); });

  /** Open one protocol's detail drawer: its model inputs and its farm plan. */
  const openDetail = (slug) => {
    const row = DATA.rows.find((r) => r.slug === slug);
    if (!row) return;
    view.selected = slug;
    writeHash();
    dialog.textContent = '';
    const steps = farmSteps(row);
    const peerNote = row.peers > 0 ? `${row.peers} peers` : 'global median';
    const recomputed = impliedOf(row);
    const verdict = recomputed === row.implied_value_usd
      ? ', the same number board.json carries.'
      : ', which differs from the board: the data would be stale.';
    dialog.appendChild(el('div', { class: 'detail-head' },
      el('div', null,
        el('span', { class: 'brand-name', text: `Rank ${row.rank} of ${DATA.board_size}${watchlist.has(row.slug) ? ' · watchlist' : ' · early radar'}` }),
        el('h2', { id: 'detail-title', text: row.name }),
        el('p', { class: 'sub', text: `${row.category || 'Other'} on ${row.chains && row.chains.length ? row.chains.join(', ') : 'an unnamed chain'}` })),
      el('button', { class: 'close', type: 'button', 'aria-label': 'Close details', text: 'Close', onclick: () => dialog.close() })));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Implied value' }),
      el('div', { class: 'equation' },
        el('div', null, el('span', { text: 'TVL' }), el('b', { class: 'num', text: money(row.tvl_usd) })),
        el('div', null, el('span', { text: `Comparables multiple (${row.category || 'Other'}, ${peerNote})` }), el('b', { class: 'num', text: `${row.multiple}x` })),
        el('div', null, el('span', { text: 'Seven-day growth' }), el('b', { class: 'num', text: pct(row.change_7d) })),
        el('div', null, el('span', { text: 'Age with no token' }), el('b', { class: 'num', text: ageLabel(row.age_days) })),
        el('div', null, el('span', { text: 'Growth multiplier' }), el('b', { class: 'num', text: String(row.growth_multiplier) })),
        el('div', null, el('span', { text: 'Maturity multiplier' }), el('b', { class: 'num', text: String(row.maturity_multiplier) })),
        el('div', null, el('span', { text: 'Chain multiplier' }), el('b', { class: 'num', text: String(row.chain_multiplier) })),
        el('div', null, el('span', { text: 'Implied value' }), el('b', { class: 'num', text: money(row.implied_value_usd) }))),
      el('p', { class: 'sub', text: `Model ${DATA.model_version}: the same function scores every protocol. The page recomputes this row as ${money(recomputed)}${verdict} This is an estimate, not a price.` })));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Farm plan' }),
      el('ol', { class: 'steps' }, steps.map((s) => {
        const at = s.indexOf(' Cost: ');
        const action = at >= 0 ? s.slice(0, at) : s;
        const tail = at >= 0 ? s.slice(at + 1) : '';
        return el('li', null, el('b', { text: action }), el('span', { class: 'cost', text: tail }));
      }))));
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  };

  /** Render the whole page from the current view. */
  const render = () => {
    root.textContent = '';
    const shell = el('div', { class: 'shell' });
    shell.appendChild(header());
    shell.appendChild(lede());
    shell.appendChild(topPicks());
    shell.appendChild(controls());
    shell.appendChild(view.tab === 'pre-token' ? boardTable() : liveTable());
    if (view.tab === 'pre-token') shell.appendChild(modelPanel());
    root.appendChild(shell);
    root.setAttribute('aria-busy', 'false');
    if (!dialog.isConnected) root.appendChild(dialog);
    if (view.selected) openDetail(view.selected);
  };

  readHash();
  render();
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && dialog.open) dialog.close();
  });
})();
