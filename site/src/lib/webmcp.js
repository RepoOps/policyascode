// WebMCP: read-only tools an agent in the browser can call on this site.
// https://webmachinelearning.github.io/webmcp/ . Browsers without WebMCP skip all of it.
(function () {
  var mc = (typeof document !== 'undefined' && document.modelContext) || (typeof navigator !== 'undefined' && navigator.modelContext);
  if (!mc || typeof mc.registerTool !== 'function' || !window.isSecureContext) return;

  var EXAMPLES = ['solo', 'startup-team', 'platform-team', 'regulated', 'support-agent'];
  var RAW = 'https://raw.githubusercontent.com/RepoOps/policyascode/main/examples/';

  function text(t) {
    return { content: [{ type: 'text', text: t }] };
  }
  function get(url) {
    return fetch(url, { headers: { Accept: 'text/markdown, text/plain' } }).then(function (r) {
      if (!r.ok) throw new Error('GET ' + url + ' returned ' + r.status);
      return r.text();
    });
  }
  function markdownPath(p) {
    p = String(p || '/').split('#')[0].split('?')[0].replace(/\/+$/, '');
    if (!/^(\/[a-z0-9][a-z0-9-]*)*$/.test(p)) throw new Error('path must be a page path on this site, such as /docs/quickstart');
    return p === '' ? '/index.md' : p + '.md';
  }

  var tools = [
    {
      name: 'list_pages',
      title: 'List the policyascode pages',
      description: 'Returns llms.txt: every page on policyascode.com with a one-line summary and the URL of its Markdown copy.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: function () {
        return get('/llms.txt').then(text);
      },
    },
    {
      name: 'get_page',
      title: 'Read a page as Markdown',
      description: 'Returns the Markdown copy of one page on policyascode.com, for example /docs/quickstart or /docs/cli.',
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string', description: 'Page path on this site, such as /docs/quickstart. Use / for the home page.' } },
        required: ['path'],
      },
      annotations: { readOnlyHint: true },
      execute: function (input) {
        return get(markdownPath(input && input.path)).then(text);
      },
    },
    {
      name: 'get_spec',
      title: 'Read the POLICY.md spec',
      description: 'Returns the POLICY.md format spec v0.1 as Markdown: front matter, rules and tests blocks, when expressions, merging and critical classes.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: function () {
        return get('/spec.md').then(text);
      },
    },
    {
      name: 'get_example',
      title: 'Read an example POLICY.md',
      description: 'Returns one of the example POLICY.md files from the policyascode repo. Each one passes policyascode test.',
      inputSchema: {
        type: 'object',
        properties: { name: { type: 'string', enum: EXAMPLES, description: 'Which example to return.' } },
        required: ['name'],
      },
      annotations: { readOnlyHint: true },
      execute: function (input) {
        var name = input && input.name;
        if (EXAMPLES.indexOf(name) < 0) return Promise.reject(new Error('name must be one of ' + EXAMPLES.join(', ')));
        return get(RAW + name + '/POLICY.md').then(text);
      },
    },
  ];

  tools.forEach(function (tool) {
    try {
      Promise.resolve(mc.registerTool(tool)).catch(function () {});
    } catch (e) {
      // A browser with an older or stricter WebMCP may refuse a tool; the page works without it.
    }
  });
})();
