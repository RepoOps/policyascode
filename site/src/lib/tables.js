// Page rules (2026-12-10): every column of every table with a heading row sorts when its
// heading is clicked, and a row with data-href opens the source of its item.
(function () {
  document.querySelectorAll('table').forEach(function (table) {
    var heads = table.querySelectorAll('thead th');
    if (!heads.length || !table.tBodies[0]) return;
    table.setAttribute('data-sortable', '');
    heads.forEach(function (th, i) {
      th.setAttribute('aria-sort', 'none');
      th.setAttribute('tabindex', '0');
      if (!th.title) th.title = 'Sort by ' + th.textContent.trim();
      function sort() {
        var body = table.tBodies[0];
        var rows = [].slice.call(body.rows);
        var up = th.getAttribute('aria-sort') !== 'ascending';
        heads.forEach(function (h) { h.setAttribute('aria-sort', 'none'); });
        th.setAttribute('aria-sort', up ? 'ascending' : 'descending');
        rows.sort(function (a, b) {
          var x = a.cells[i].textContent.trim();
          var y = b.cells[i].textContent.trim();
          return (up ? 1 : -1) * x.localeCompare(y, 'en', { numeric: true });
        });
        rows.forEach(function (r) { body.appendChild(r); });
      }
      th.addEventListener('click', sort);
      th.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); sort(); } });
    });
  });
  // A tooltip on every detail: each table cell names its column and row, and each piece of
  // code says what kind of thing it is. A title written in the page wins.
  document.querySelectorAll('table').forEach(function (table) {
    var heads = [].map.call(table.querySelectorAll('thead th'), function (th) { return th.textContent.trim(); });
    [].forEach.call(table.tBodies[0] ? table.tBodies[0].rows : [], function (tr) {
      var first = tr.cells[0] ? tr.cells[0].textContent.trim() : '';
      [].forEach.call(tr.cells, function (td, i) {
        if (td.title) return;
        td.title = i === 0 || !heads[i] ? first : heads[i] + ', ' + first + ': ' + td.textContent.trim().replace(/\s+/g, ' ');
      });
    });
  });
  var GITHUB = 'https://github.com/';
  var EFFECTS = { auto_approve: 'An effect: let the action run', require_approval: 'An effect: hold the action for a person', deny: 'An effect: block the action' };
  function kind(t) {
    if (EFFECTS[t]) return EFFECTS[t];
    if (/^(npx|npm|policyascode|claude|git|gh|node|pnpm|yarn|terraform)\b/.test(t)) return 'A command you run in a terminal';
    if (/^(args|env)\./.test(t)) return 'A value a when expression reads';
    if (t.slice(0, 4) === '<!--' || t.slice(-3) === '-->') return 'A marker policyascode writes around its managed block';
    if (/\.(md|mdc|json|jsonl|ts|mjs|js|toml|ya?ml|cedar|txt)$/.test(t) || /^[.~]?\//.test(t) || /\/$/.test(t)) return 'A file or folder';
    if (/^[a-z_]+:[^\s]+$/.test(t)) return 'An approver or a setting, written as kind:name';
    if (/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_*<>-]+)+$/.test(t)) return 'An action key, a field or a file name, as written in POLICY.md';
    return 'Written exactly as you would type it';
  }
  document.querySelectorAll('code').forEach(function (c) {
    if (c.title || c.closest('pre') || c.closest('[title]')) return;
    c.title = kind(c.textContent.trim());
  });
  document.querySelectorAll('tr[data-href]').forEach(function (tr) {
    tr.addEventListener('click', function (e) {
      if (e.target.closest('a') || window.getSelection().toString()) return;
      // Rows link to source files on GitHub. Anything else is not opened.
      var href = tr.getAttribute('data-href');
      if (href.indexOf(GITHUB) === 0) location.href = 'https://github.com/' + encodeURI(href.slice(GITHUB.length));
    });
  });
})();
