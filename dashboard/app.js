// Token Launch Radar — board, filters, sorting and detail view. No network: all data
// comes from the data file this page loads beside it.
(function () {
  var R = window.RADAR;
  var rows = R.rows;
  var state = { q: '', cat: '', chain: '', wl: false, sort: 'rank', dir: 1, mode: 'board', sel: null };

  var $ = function (id) { return document.getElementById(id); };
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function fmtUSD(v) {
    if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
    if (v >= 1e6) return '$' + (v / 1e6).toFixed(1) + 'M';
    if (v >= 1e3) return '$' + (v / 1e3).toFixed(1) + 'K';
    return '$' + v;
  }
  function fmtPct(v) {
    if (v === null || v === undefined) return '—';
    return (v > 0 ? '+' : '') + v.toFixed(2) + '%';
  }
  function fmtAge(d) {
    if (d === null || d === undefined) return '—';
    if (d < 365) return d + 'd';
    return (d / 365).toFixed(1) + 'y';
  }
  function num(v, dflt) { return (v === null || v === undefined) ? dflt : v; }

  // Fill the filter dropdowns from the data.
  var cats = [], chains = [];
  rows.forEach(function (r) {
    if (r.category && cats.indexOf(r.category) < 0) cats.push(r.category);
    r.chains.forEach(function (c) { if (chains.indexOf(c) < 0) chains.push(c); });
  });
  cats.sort(); chains.sort();
  cats.forEach(function (c) { $('cat').appendChild(new Option(c, c)); });
  chains.forEach(function (c) { $('chain').appendChild(new Option(c, c)); });

  $('meta').innerHTML =
    '<b>' + rows.length + '</b> ranked &middot; <b>' + R.meta.watchlist_total + '</b> watchlist<br>' +
    '<b>' + R.meta.pre_token_total + '</b> pre-token of ' + R.meta.protocols_total + ' protocols<br>' +
    'snapshot ' + esc(R.meta.as_of);
  $('asof').textContent = R.meta.as_of;

  function filtered() {
    var q = state.q.toLowerCase();
    return rows.filter(function (r) {
      if (state.wl && !r.watchlist) return false;
      if (state.cat && r.category !== state.cat) return false;
      if (state.chain && r.chains.indexOf(state.chain) < 0) return false;
      if (q && r.name.toLowerCase().indexOf(q) < 0 && r.slug.toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
  }

  var DIRS = { rank: 1, value: -1, tvl: -1, change: -1, age: -1, name: 1, category: 1 };
  function sorted(list) {
    var k = state.sort, d = state.dir;
    return list.slice().sort(function (a, b) {
      var av, bv;
      if (k === 'rank') { av = a.rank; bv = b.rank; }
      else if (k === 'value') { av = a.implied_value_usd; bv = b.implied_value_usd; }
      else if (k === 'tvl') { av = a.tvl_usd; bv = b.tvl_usd; }
      else if (k === 'change') { av = num(a.change_7d, -Infinity); bv = num(b.change_7d, -Infinity); }
      else if (k === 'age') { av = num(a.age_days, -Infinity); bv = num(b.age_days, -Infinity); }
      else if (k === 'name') { av = a.name.toLowerCase(); bv = b.name.toLowerCase(); }
      else { av = (a.category || '').toLowerCase(); bv = (b.category || '').toLowerCase(); }
      if (av < bv) return -d;
      if (av > bv) return d;
      return a.rank - b.rank;
    });
  }

  function render() {
    var list = sorted(filtered());
    $('count').textContent = 'Showing ' + list.length + ' of ' + rows.length + ' ranked protocols' +
      (state.cat ? ' in ' + state.cat : '') + (state.wl ? ' on the watchlist' : '') + '.';
    var html = '';
    list.forEach(function (r) {
      var ch = r.chains.slice(0, 3).join(', ') + (r.chains.length > 3 ? ' +' + (r.chains.length - 3) : '');
      html += '<tr data-slug="' + esc(r.slug) + '"' + (state.sel === r.slug ? ' class="sel"' : '') + '>' +
        '<td>' + r.rank + '</td>' +
        '<td>' + esc(r.name) + (r.watchlist ? '<span class="badge wl">WATCHLIST</span>' : '') + '</td>' +
        '<td>' + esc(r.category || '—') + '</td>' +
        '<td>' + esc(ch) + '</td>' +
        '<td class="num">' + fmtUSD(r.tvl_usd) + '</td>' +
        '<td class="num ' + (r.change_7d === null ? '' : r.change_7d < 0 ? 'neg' : 'pos') + '">' + fmtPct(r.change_7d) + '</td>' +
        '<td class="num">' + fmtAge(r.age_days) + '</td>' +
        '<td class="num val">' + fmtUSD(r.implied_value_usd) + '</td></tr>';
    });
    $('rows').innerHTML = html || '<tr><td colspan="8">No protocols match these filters.</td></tr>';
    document.querySelectorAll('#rows tr[data-slug]').forEach(function (tr) {
      tr.addEventListener('click', function () { select(tr.getAttribute('data-slug')); });
    });
    var boardMode = state.mode === 'board';
    $('board').style.display = boardMode ? '' : 'none';
    document.querySelector('.controls').style.display = boardMode ? '' : 'none';
    $('count').style.display = boardMode ? '' : 'none';
    if (!boardMode) renderDetail();
  }

  function renderDetail() {
    var r = null;
    rows.forEach(function (x) { if (x.slug === state.sel) r = x; });
    var d = $('detail');
    if (!r) { d.hidden = true; return; }
    var math = fmtUSD(r.tvl_usd) + ' TVL &times; ' + r.multiple.toFixed(3) + ' multiple &times; ' +
      r.growth_mult.toFixed(3) + ' growth &times; ' + r.age_mult.toFixed(3) + ' age = <b>' + fmtUSD(r.implied_value_usd) + '</b>';
    var steps = r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('');
    d.innerHTML =
      '<h2>#' + r.rank + ' ' + esc(r.name) +
      (r.watchlist ? '<span class="badge wl">WATCHLIST</span>' : '') +
      '<span class="badge pre">RECORDS NO TOKEN</span></h2>' +
      '<div class="facts"><span>TVL <b>' + fmtUSD(r.tvl_usd) + '</b></span>' +
      '<span>7-day <b>' + fmtPct(r.change_7d) + '</b></span>' +
      '<span>Age <b>' + fmtAge(r.age_days) + '</b></span>' +
      '<span>Category <b>' + esc(r.category || '—') + '</b></span>' +
      '<span>Chains <b>' + esc(r.chains.join(', ')) + '</b></span></div>' +
      '<div class="math">' + math + '</div>' +
      '<h3>How to farm it</h3><ol>' + steps + '</ol>' +
      '<p class="note">Implied value is this radar&rsquo;s own estimate from the snapshot; it is not a prediction that a token will launch. &ldquo;Records no token&rdquo; means the snapshot carries no CoinGecko id or symbol for it — not proof it has none.</p>' +
      '<p class="note"><button id="back">Back to the board</button></p>';
    d.hidden = false;
    $('back').addEventListener('click', function () { location.hash = ''; });
  }

  function select(slug) {
    state.sel = slug;
    state.mode = 'detail';
    location.hash = 'detail/' + slug;
    render();
  }

  // Live (already trading) table, rendered once.
  (function () {
    var html = '';
    R.live.forEach(function (p) {
      html += '<tr><td>' + esc(p.name) + '</td><td>' + esc(p.category || '—') + '</td>' +
        '<td class="num">' + fmtUSD(p.tvl_usd) + '</td>' +
        '<td class="num">' + fmtUSD(p.mcap_usd) + '</td>' +
        '<td class="num">' + (p.mcap_usd / p.tvl_usd).toFixed(2) + '&times;</td></tr>';
    });
    $('liveRows').innerHTML = html;
  })();

  function setSort(k) {
    if (state.sort === k) { state.dir = -state.dir; }
    else { state.sort = k; state.dir = DIRS[k] || 1; }
    $('sort').value = ['rank', 'value', 'tvl', 'change', 'age'].indexOf(state.sort) >= 0 ? state.sort : 'rank';
    render();
  }
  document.querySelectorAll('#board th[data-sort]').forEach(function (th) {
    th.addEventListener('click', function () { setSort(th.getAttribute('data-sort')); });
  });
  $('q').addEventListener('input', function () { state.q = $('q').value; render(); });
  $('cat').addEventListener('change', function () { state.cat = $('cat').value; render(); });
  $('chain').addEventListener('change', function () { state.chain = $('chain').value; render(); });
  $('wl').addEventListener('change', function () { state.wl = $('wl').checked; render(); });
  $('sort').addEventListener('change', function () {
    state.sort = $('sort').value;
    state.dir = DIRS[state.sort] || 1;
    render();
  });

  // Hash routing: #detail/<slug> opens the detail view, #filter/<category> filters the board.
  function applyHash() {
    var h = location.hash.replace(/^#/, '');
    if (h.indexOf('detail/') === 0) {
      var slug = decodeURIComponent(h.slice(7));
      if (rows.some(function (r) { return r.slug === slug; })) {
        state.mode = 'detail';
        state.sel = slug;
        render();
        return;
      }
    }
    if (h.indexOf('filter/') === 0) {
      var cat = decodeURIComponent(h.slice(7));
      if (cats.indexOf(cat) >= 0) {
        state.cat = cat;
        $('cat').value = cat;
      }
    }
    state.mode = 'board';
    state.sel = null;
    render();
  }
  window.addEventListener('hashchange', applyHash);
  applyHash();
})();
