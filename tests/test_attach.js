/* Saathi — attachments: pick a file, read it, send it, render it. */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..', 'app', 'src', 'main', 'assets');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

let ok = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { ok++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra === undefined ? '' : '  -> ' + JSON.stringify(extra))); }
}
function eq(name, a, b) { check(name, a === b, { got: a, want: b }); }

const stored = {
  settings: JSON.stringify({
    theme: 'light', accent: '#0E6B5B', fontSize: 15, language: 'en',
    providers: [{
      id: 'p1', type: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test', protocol: 'openai', models: ['deepseek-chat', 'gpt-4o']
    }],
    activeProviderId: 'p1', activeModel: 'deepseek-chat', systemPrompt: ''
  })
};
const calls = [];

const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost/' });
const { window } = dom;
const doc = window.document;
window.Android = {
  systemLocale: () => 'en-IN',
  readStore: (k) => stored[k] || '',
  writeStore: (k, v) => { stored[k] = v; },
  deleteStore: (k) => { delete stored[k]; },
  httpStart: (id, method, url, headers, body, stream) => { calls.push({ id, method, url, headers, body, stream }); },
  httpCancel: () => { }, copyText: () => { }, shareText: () => { }, toast: () => { }
};
if (!window.matchMedia) window.matchMedia = () => ({ matches: false, addEventListener() { }, addListener() { } });

for (const f of ['js/i18n-data.js', 'js/i18n.js', 'js/markdown.js', 'js/icons.js',
                 'js/providers.js', 'js/tree.js', 'js/app.js']) {
  window.eval(fs.readFileSync(path.join(ROOT, f), 'utf8'));
}
window.document.dispatchEvent(new window.Event('DOMContentLoaded'));

const $ = (s) => doc.querySelector(s);
const $$ = (s) => Array.from(doc.querySelectorAll(s));
const tick = (ms = 60) => new Promise((r) => setTimeout(r, ms));

function attach(file) {
  const input = doc.getElementById('fileInput');
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new window.Event('change'));
}

(async () => {
  console.log('--- text attachment ---');
  const txt = new window.File(['SELECT 1;\nSELECT 2;'], 'query.sql', { type: 'text/plain' });
  attach(txt);
  await tick();

  eq('one attachment chip', $$('#attachBar .attach-chip').length, 1);
  check('chip shows the filename', ($('#attachBar .ac-name') || {}).textContent === 'query.sql');
  check('no vision warning for a text file', $('#attachHint').classList.contains('hidden'));

  console.log('--- image attachment + vision hint ---');
  const png = new window.File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'shot.png', { type: 'image/png' });
  attach(png);
  await tick();

  eq('two attachment chips', $$('#attachBar .attach-chip').length, 2);
  check('image chip previews the file', !!$('#attachBar .attach-chip img'));
  check('vision warning shown for a non-vision model', !$('#attachHint').classList.contains('hidden'));
  check('vision warning is marked as a warning', $('#attachHint').classList.contains('warn'));

  console.log('--- unsupported file ---');
  const bin = new window.File([new Uint8Array([1, 2, 3])], 'thing.bin', { type: 'application/octet-stream' });
  attach(bin);
  await tick();
  eq('binary file rejected', $$('#attachBar .attach-chip').length, 2);
  check('rejection is surfaced', $('#toast').textContent.length > 0, $('#toast').textContent);

  console.log('--- send with attachments ---');
  const input = $('#input');
  input.value = 'What is wrong with this query?';
  $('#sendBtn').click();
  eq('request issued', calls.length, 1);

  const body = JSON.parse(calls[0].body);
  const content = body.messages[body.messages.length - 1].content;
  check('message content is multimodal', Array.isArray(content), typeof content);
  if (Array.isArray(content)) {
    const textPart = content.find((p) => p.type === 'text');
    const imgPart = content.find((p) => p.type === 'image_url');
    check('text part carries the question', textPart && textPart.text.includes('What is wrong'), textPart && textPart.text);
    check('text file inlined as a fenced block', textPart && textPart.text.includes('query.sql') && textPart.text.includes('SELECT 1;'), textPart && textPart.text);
    check('image part sent as image_url', !!imgPart && imgPart.image_url.url.startsWith('data:image/png;base64,'), imgPart && imgPart.image_url && imgPart.image_url.url.slice(0, 30));
  }

  eq('attach bar cleared after send', $$('#attachBar .attach-chip').length, 0);

  console.log('--- attachment rendered on the message ---');
  check('sent message shows the image', !!$('.msg-user .atts img'));
  check('sent message shows the file', !!$('.msg-user .att-file'));

  console.log('--- reply renders ---');
  window.__saathiHttpChunk(calls[0].id, 'data: {"choices":[{"delta":{"content":"Your index is unused."}}]}\n\n');
  window.__saathiHttpDone(calls[0].id);
  check('assistant reply rendered', ($('.msg-ai .prose') || {}).textContent.includes('index is unused'), ($('.msg-ai .prose') || {}).textContent);

  console.log('\n' + ok + ' passed, ' + fail + ' failed');
  process.exit(fail === 0 ? 0 : 1);
})();
