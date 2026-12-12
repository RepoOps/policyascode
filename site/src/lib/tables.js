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
  document.querySelectorAll('tr[data-href]').forEach(function (tr) {
    tr.addEventListener('click', function (e) {
      if (e.target.closest('a') || window.getSelection().toString()) return;
      location.href = tr.getAttribute('data-href');
    });
  });
})();
