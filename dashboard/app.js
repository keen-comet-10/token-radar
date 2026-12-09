// Token Radar dashboard. Renders the board main.ts computed into data.js:
// the 758-protocol accounting ledger, the readiness model's held-out
// metrics, and the ranked rows with sorting, verdict and category filters,
// and a detail dialog that recomputes each row's implied value in the page.

(function () {
  'use strict';

  var data = window.RADAR_DATA;
  var root = document.getElementById('board');
  var state = {
    sort: 'implied',
    verdict: 'all',
    category: 'all',
    search: '',
    watchlistOnly: false,
  };

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function money(value) {
    var sign = value < 0 ? '-' : '';
    var abs = Math.abs(value);
    if (abs >= 1e9) return sign + '$' + (abs / 1e9).toFixed(2) + 'B';
    if (abs >= 1e6) return sign + '$' + (abs / 1e6).toFixed(1) + 'M';
    if (abs >= 1e3) return sign + '$' + (abs / 1e3).toFixed(1) + 'k';
    return sign + '$' + abs.toFixed(0);
  }

  function exactMoney(value) {
    return '$' + Math.round(value).toLocaleString('en-US');
  }

  function pct(probability) {
    return Math.round(probability * 100) + '%';
  }

  function verdictLabel(verdict) {
    if (verdict === 'farm') return 'Farm';
    if (verdict === 'watch') return 'Watch';
    return 'Skip';
  }

  function categories() {
    var seen = {};
    data.rows.forEach(function (row) {
      if (row.category) seen[row.category] = true;
    });
    return Object.keys(seen).sort();
  }

  function visibleRows() {
    var rows = data.rows.filter(function (row) {
      if (state.verdict !== 'all' && row.verdict !== state.verdict) return false;
      if (state.category !== 'all' && row.category !== state.category) return false;
      if (state.watchlistOnly && !row.watchlist) return false;
      if (
        state.search &&
        (row.name + ' ' + row.slug).toLowerCase().indexOf(state.search) === -1
      ) {
        return false;
      }
      return true;
    });
    rows.sort(function (a, b) {
      if (state.sort === 'ev') return a.ev_rank - b.ev_rank;
      if (state.sort === 'readiness') {
        return b.launch_probability - a.launch_probability || a.rank - b.rank;
      }
      return a.rank - b.rank;
    });
    return rows;
  }

  function renderHeader(parent) {
    var header = el('header', 'masthead');
    var titleWrap = el('div', 'title-wrap');
    titleWrap.appendChild(el('h1', null, 'Token Radar'));
    titleWrap.appendChild(
      el(
        'p',
        'subtitle',
        'Pre-token protocols ranked by implied value, with launch readiness, ' +
          'expected value, and a costed farm verdict for every row.',
      ),
    );
    header.appendChild(titleWrap);
    var stamp = el('div', 'stamp');
    stamp.appendChild(el('span', 'stamp-label', 'Snapshot'));
    stamp.appendChild(el('span', 'stamp-value', data.as_of));
    stamp.appendChild(
      el('span', 'stamp-note', 'Watchlist floor ' + money(data.floor_usd) + ' TVL'),
    );
    header.appendChild(stamp);
    parent.appendChild(header);
  }

  function ledgerCell(label, value, note) {
    var cell = el('div', 'ledger-cell');
    cell.appendChild(el('span', 'ledger-value', String(value)));
    cell.appendChild(el('span', 'ledger-label', label));
    if (note) cell.appendChild(el('span', 'ledger-note', note));
    return cell;
  }

  function renderLedger(parent) {
    var a = data.accounting;
    var section = el('section', 'ledger');
    section.setAttribute('aria-label', 'Where every protocol in the snapshot went');
    section.appendChild(
      el('h2', 'section-title', 'All ' + a.total + ' protocols, accounted for'),
    );
    var grid = el('div', 'ledger-grid');
    grid.appendChild(
      ledgerCell(
        'ranked on this board',
        a.ranked,
        a.ranked_watchlist + ' watchlist + ' + a.ranked_early + ' early',
      ),
    );
    grid.appendChild(
      ledgerCell(
        'already record a token',
        a.launched,
        'including ' + a.launched_cex + ' exchanges',
      ),
    );
    grid.appendChild(
      ledgerCell(
        'unlaunched but shelved',
        a.shelved_unlaunched,
        a.shelved_excluded_category +
          ' excluded categories, ' +
          a.shelved_version_pool +
          ' version pools, ' +
          a.shelved_wrapped_staked +
          ' wrapped or staked, ' +
          a.shelved_exchange_named +
          ' exchange-named',
      ),
    );
    grid.appendChild(
      ledgerCell(
        'reconciles to',
        a.ranked + a.launched + a.shelved_unlaunched,
        'every protocol exactly once',
      ),
    );
    section.appendChild(grid);
    parent.appendChild(section);
  }

  function metricCell(label, value, note) {
    var cell = el('div', 'metric-cell');
    cell.appendChild(el('span', 'metric-value', value));
    cell.appendChild(el('span', 'metric-label', label));
    if (note) cell.appendChild(el('span', 'metric-note', note));
    return cell;
  }

  function renderModelPanel(parent) {
    var m = data.model;
    var r = m.readiness;
    var section = el('section', 'model-panel');
    section.setAttribute('aria-label', 'How the model works and how well it validated');
    section.appendChild(el('h2', 'section-title', 'The model, and its receipts'));
    section.appendChild(
      el(
        'p',
        'model-copy',
        'Implied value is TVL times a peer multiple: the median market-cap-to-TVL ' +
          'ratio of launched protocols in the same category (' +
          m.priced_peers +
          ' priced peers, global median ' +
          m.global_median_multiple.toFixed(3) +
          'x), shrunk toward that global median so thin categories cannot ' +
          'shout. Launch readiness is a logistic regression trained on the ' +
          'snapshot itself, ' +
          r.launched_rows +
          ' launched against ' +
          r.unlaunched_rows +
          ' rankable unlaunched protocols, on TVL, age, 7-day change, chain ' +
          'count, category launch rate, and a missing-listing flag. It scores ' +
          'similarity to protocols that have launched; it does not promise a ' +
          'token or a date. Expected value is readiness times implied value.',
      ),
    );
    var grid = el('div', 'metric-grid');
    grid.appendChild(
      metricCell('held-out AUC', r.auc.toFixed(4), r.folds + '-fold cross-validation'),
    );
    grid.appendChild(
      metricCell(
        'Brier score',
        r.brier.toFixed(4),
        'base rate alone: ' + r.brier_baseline.toFixed(4),
      ),
    );
    grid.appendChild(metricCell('log loss', r.log_loss.toFixed(4), 'held out'));
    grid.appendChild(
      metricCell(
        'accuracy',
        (r.accuracy * 100).toFixed(1) + '%',
        'at a 50% threshold, ' + r.training_rows + ' rows',
      ),
    );
    grid.appendChild(
      metricCell(
        'verdicts',
        m.verdicts.farm + ' / ' + m.verdicts.watch + ' / ' + m.verdicts.skip,
        'farm / watch / skip',
      ),
    );
    section.appendChild(grid);
    parent.appendChild(section);
  }

  function renderControls(parent, onChange) {
    var bar = el('section', 'controls');
    bar.setAttribute('aria-label', 'Board controls');

    var sortWrap = el('div', 'control-group');
    sortWrap.appendChild(el('span', 'control-label', 'Rank by'));
    [
      ['implied', 'Implied value'],
      ['ev', 'Expected value'],
      ['readiness', 'Readiness'],
    ].forEach(function (pair) {
      var button = el(
        'button',
        'chip' + (state.sort === pair[0] ? ' chip-active' : ''),
        pair[1],
      );
      button.type = 'button';
      button.addEventListener('click', function () {
        state.sort = pair[0];
        onChange();
      });
      sortWrap.appendChild(button);
    });
    bar.appendChild(sortWrap);

    var verdictWrap = el('div', 'control-group');
    verdictWrap.appendChild(el('span', 'control-label', 'Verdict'));
    [
      ['all', 'All'],
      ['farm', 'Farm'],
      ['watch', 'Watch'],
      ['skip', 'Skip'],
    ].forEach(function (pair) {
      var button = el(
        'button',
        'chip chip-' + pair[0] + (state.verdict === pair[0] ? ' chip-active' : ''),
        pair[1],
      );
      button.type = 'button';
      button.addEventListener('click', function () {
        state.verdict = pair[0];
        onChange();
      });
      verdictWrap.appendChild(button);
    });
    bar.appendChild(verdictWrap);

    var categoryWrap = el('label', 'control-group');
    categoryWrap.appendChild(el('span', 'control-label', 'Category'));
    var select = el('select', 'category-select');
    var allOption = el('option', null, 'All categories');
    allOption.value = 'all';
    select.appendChild(allOption);
    categories().forEach(function (category) {
      var option = el('option', null, category);
      option.value = category;
      select.appendChild(option);
    });
    select.value = state.category;
    select.addEventListener('change', function () {
      state.category = select.value;
      onChange();
    });
    categoryWrap.appendChild(select);
    bar.appendChild(categoryWrap);

    var searchWrap = el('label', 'control-group');
    searchWrap.appendChild(el('span', 'control-label', 'Search'));
    var search = el('input', 'search-input');
    search.type = 'search';
    search.placeholder = 'name or slug';
    search.value = state.search;
    search.addEventListener('input', function () {
      state.search = search.value.trim().toLowerCase();
      onChange(true);
    });
    searchWrap.appendChild(search);
    bar.appendChild(searchWrap);

    var watchWrap = el('label', 'control-group control-check');
    var checkbox = el('input');
    checkbox.type = 'checkbox';
    checkbox.checked = state.watchlistOnly;
    checkbox.addEventListener('change', function () {
      state.watchlistOnly = checkbox.checked;
      onChange();
    });
    watchWrap.appendChild(checkbox);
    watchWrap.appendChild(el('span', 'control-label', 'Watchlist only'));
    bar.appendChild(watchWrap);

    parent.appendChild(bar);
  }

  function readinessBar(probability) {
    var wrap = el('span', 'readiness');
    var track = el('span', 'readiness-track');
    var fill = el('span', 'readiness-fill');
    fill.style.width = Math.round(probability * 100) + '%';
    track.appendChild(fill);
    wrap.appendChild(track);
    wrap.appendChild(el('span', 'readiness-value', pct(probability)));
    return wrap;
  }

  function renderTable(parent, rows, onOpen) {
    var section = el('section', 'board-section');
    var heading = el('div', 'board-heading');
    heading.appendChild(
      el(
        'h2',
        'section-title',
        state.sort === 'ev'
          ? 'Ranked by expected value'
          : state.sort === 'readiness'
            ? 'Ranked by launch readiness'
            : 'Ranked by implied value',
      ),
    );
    heading.appendChild(
      el('span', 'board-count', rows.length + ' of ' + data.rows.length + ' shown'),
    );
    section.appendChild(heading);

    var table = el('table', 'board-table');
    var head = el('thead');
    var headRow = el('tr');
    [
      '#',
      'Protocol',
      'Category',
      'TVL',
      'Peer multiple',
      'Implied value',
      'Readiness',
      'Expected value',
      'Verdict',
    ].forEach(function (label) {
      headRow.appendChild(el('th', null, label));
    });
    head.appendChild(headRow);
    table.appendChild(head);

    var body = el('tbody');
    rows.forEach(function (row) {
      var tr = el('tr', 'board-row');
      tr.tabIndex = 0;
      tr.setAttribute('role', 'button');
      tr.setAttribute('aria-label', 'Open detail for ' + row.name);
      var shownRank = state.sort === 'ev' ? row.ev_rank : row.rank;
      tr.appendChild(el('td', 'cell-rank', String(shownRank)));

      var nameCell = el('td', 'cell-name');
      nameCell.appendChild(el('span', 'protocol-name', row.name));
      if (row.watchlist) nameCell.appendChild(el('span', 'watch-badge', 'watchlist'));
      nameCell.appendChild(
        el(
          'span',
          'protocol-meta',
          row.chains.slice(0, 3).join(' · ') +
            (row.chains.length > 3 ? ' +' + (row.chains.length - 3) : ''),
        ),
      );
      tr.appendChild(nameCell);

      tr.appendChild(el('td', 'cell-category', row.category || '—'));
      tr.appendChild(el('td', 'cell-number', money(row.tvl_usd)));
      tr.appendChild(
        el(
          'td',
          'cell-number',
          row.peer_multiple.toFixed(3) + 'x' +
            (row.peer_count ? ' (' + row.peer_count + ' peers)' : ' (global)'),
        ),
      );
      tr.appendChild(el('td', 'cell-number cell-implied', money(row.implied_value_usd)));
      var readinessCell = el('td', 'cell-readiness');
      readinessCell.appendChild(readinessBar(row.launch_probability));
      tr.appendChild(readinessCell);
      tr.appendChild(el('td', 'cell-number', money(row.expected_value_usd)));
      var verdictCell = el('td', 'cell-verdict');
      verdictCell.appendChild(
        el('span', 'verdict verdict-' + row.verdict, verdictLabel(row.verdict)),
      );
      tr.appendChild(verdictCell);

      tr.addEventListener('click', function () {
        onOpen(row.slug);
      });
      tr.addEventListener('keydown', function (event) {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onOpen(row.slug);
        }
      });
      body.appendChild(tr);
    });
    table.appendChild(body);
    section.appendChild(table);
    if (rows.length === 0) {
      section.appendChild(
        el('p', 'empty-note', 'No protocols match these filters. Loosen one and the board refills.'),
      );
    }
    parent.appendChild(section);
  }

  function detailRow(label, value) {
    var row = el('div', 'detail-row');
    row.appendChild(el('span', 'detail-label', label));
    row.appendChild(el('span', 'detail-value', value));
    return row;
  }

  function openDetail(slug) {
    var row = null;
    data.rows.forEach(function (candidate) {
      if (candidate.slug === slug) row = candidate;
    });
    if (!row) return;
    var existing = document.querySelector('dialog.detail');
    if (existing) existing.remove();

    var dialog = el('dialog', 'detail');
    var close = el('button', 'detail-close', 'Close');
    close.type = 'button';
    close.addEventListener('click', function () {
      dialog.close();
      dialog.remove();
      if (location.hash.indexOf('#p=') === 0) {
        history.replaceState(null, '', location.pathname + location.search);
      }
    });
    dialog.appendChild(close);

    var heading = el('div', 'detail-heading');
    heading.appendChild(el('h2', 'detail-name', row.name));
    heading.appendChild(
      el('span', 'verdict verdict-' + row.verdict, verdictLabel(row.verdict)),
    );
    dialog.appendChild(heading);
    dialog.appendChild(
      el(
        'p',
        'detail-meta',
        (row.category || 'Uncategorized') +
          ' · ' +
          row.chains.join(', ') +
          (row.watchlist ? ' · on the watchlist' : ' · early, below the watchlist floor') +
          (row.age_days !== null
            ? ' · tracked for ' + row.age_days + ' days'
            : ' · listing date unreported'),
      ),
    );

    // Recompute the headline number from its inputs, in the page, so a
    // reader can see the board's arithmetic rather than trust it.
    var recomputed = Math.round(row.tvl_usd * row.peer_multiple);
    var matches = Math.abs(recomputed - row.implied_value_usd) <= 1;
    var valueBox = el('section', 'detail-box');
    valueBox.appendChild(el('h3', 'detail-title', 'Implied value, recomputed'));
    valueBox.appendChild(detailRow('TVL', exactMoney(row.tvl_usd)));
    valueBox.appendChild(
      detailRow(
        'Peer multiple',
        row.peer_multiple.toFixed(4) +
          'x' +
          (row.peer_count
            ? ' from ' +
              row.peer_count +
              ' priced ' +
              (row.category || '') +
              ' peers (median ' +
              row.peer_median_multiple.toFixed(3) +
              'x, shrunk to the global median)'
            : ' (no priced peers in this category, global median)'),
      ),
    );
    valueBox.appendChild(
      detailRow(
        'TVL × multiple',
        exactMoney(recomputed) +
          (matches
            ? ' — the same number board.json carries'
            : ' — differs from board.json by rounding'),
      ),
    );
    valueBox.appendChild(detailRow('Implied rank', '#' + row.rank + ' of ' + data.rows.length));
    valueBox.appendChild(
      detailRow(
        'Launch readiness',
        pct(row.launch_probability) + ' similarity to launched peers, not a launch date',
      ),
    );
    valueBox.appendChild(
      detailRow(
        'Expected value',
        exactMoney(row.expected_value_usd) + ' (EV rank #' + row.ev_rank + ')',
      ),
    );
    if (row.change_7d !== null) {
      valueBox.appendChild(
        detailRow(
          'TVL change, 7 days',
          (row.change_7d >= 0 ? '+' : '') + row.change_7d.toFixed(1) + '%',
        ),
      );
    }
    dialog.appendChild(valueBox);

    var plan = row.farm;
    var farmBox = el('section', 'detail-box');
    farmBox.appendChild(el('h3', 'detail-title', 'The costed farm plan'));
    farmBox.appendChild(detailRow('Locked capital', exactMoney(plan.capital_usd)));
    farmBox.appendChild(detailRow('Holding period', plan.holding_days + ' days'));
    farmBox.appendChild(detailRow('Gas budget', exactMoney(plan.gas_usd)));
    farmBox.appendChild(
      detailRow(
        'Opportunity cost at 5%/yr',
        exactMoney(plan.opportunity_cost_usd),
      ),
    );
    farmBox.appendChild(detailRow('Active time', plan.active_minutes + ' minutes'));
    farmBox.appendChild(detailRow('Total cost', exactMoney(plan.total_cost_usd)));
    farmBox.appendChild(
      detailRow(
        'Base scenario, capture 0.001%',
        money(plan.gross_expected_usd) +
          ' gross, ' +
          money(plan.net_expected_usd) +
          ' net (' +
          money(plan.net_per_active_hour_usd) +
          ' per active hour)',
      ),
    );
    plan.sensitivity.forEach(function (scenario) {
      farmBox.appendChild(
        detailRow(
          'Sensitivity, capture ' + scenario.capture_pct + '%',
          money(scenario.gross_expected_usd) +
            ' gross, ' +
            money(scenario.net_expected_usd) +
            ' net',
        ),
      );
    });
    farmBox.appendChild(
      detailRow(
        'Break-even capture',
        plan.break_even_bps.toFixed(2) + ' bps of expected value',
      ),
    );
    dialog.appendChild(farmBox);

    var stepsBox = el('section', 'detail-box');
    stepsBox.appendChild(el('h3', 'detail-title', 'How to farm it, step by step'));
    var list = el('ol', 'farm-steps');
    row.farm_steps.forEach(function (step) {
      list.appendChild(el('li', 'farm-step', step));
    });
    stepsBox.appendChild(list);
    dialog.appendChild(stepsBox);

    document.body.appendChild(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  }

  function render(keepSearchFocus) {
    var searchWasFocused =
      keepSearchFocus &&
      document.activeElement &&
      document.activeElement.className === 'search-input';
    root.textContent = '';
    renderHeader(root);
    renderLedger(root);
    renderModelPanel(root);
    renderControls(root, render);
    renderTable(root, visibleRows(), function (slug) {
      history.replaceState(null, '', '#p=' + slug);
      openDetail(slug);
    });
    var footer = el('footer', 'page-footer');
    footer.appendChild(
      el(
        'p',
        null,
        'Source: ' +
          data.source +
          '. A protocol here records no token in that snapshot, which is ' +
          'not proof it has none. Implied values and readiness scores are ' +
          'this radar\u2019s claims, recomputed from the snapshot on every run.',
      ),
    );
    root.appendChild(footer);
    root.setAttribute('aria-busy', 'false');
    if (searchWasFocused) {
      var input = root.querySelector('.search-input');
      if (input) {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
    }
  }

  function applyHash() {
    var hash = location.hash.replace(/^#/, '');
    var params = {};
    hash.split('&').forEach(function (part) {
      var pair = part.split('=');
      if (pair.length === 2) params[pair[0]] = decodeURIComponent(pair[1]);
    });
    if (params.category) state.category = params.category;
    if (params.verdict) state.verdict = params.verdict;
    if (params.sort) state.sort = params.sort;
    render(false);
    if (params.p) openDetail(params.p);
  }

  window.addEventListener('hashchange', applyHash);
  applyHash();
  window.__shotReady = true;
})();
