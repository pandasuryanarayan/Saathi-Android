/* Compact, dependency-free Markdown renderer + DOM syntax highlighter.
   Escapes HTML first, protects inline code spans from formatting rules,
   and renders headings, lists, task lists, fenced code, scrollable tables,
   blockquotes, links, and emphasis. */
(function () {
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function unesc(s) {
    return String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  }

  function escAttr(s) {
    return esc(s).replace(/"/g, '&quot;');
  }

  function inline(s) {
    // Extract inline code spans first so _, *, ~~, and URLs inside them stay untouched.
    var codes = [];
    s = s.replace(/`([^`\n]+)`/g, function (_, c) {
      var id = codes.length;
      codes.push('<code>' + c + '</code>');
      return '\u0000C' + id + '\u0000';
    });

    // Links [text](https://...)
    var links = [];
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, function (_, label, url) {
      var id = links.length;
      links.push('<a href="' + escAttr(unesc(url)) + '" target="_blank" rel="noopener noreferrer">' + label + '</a>');
      return '\u0000L' + id + '\u0000';
    });

    // Bare URLs (avoid swallowing trailing sentence punctuation)
    s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, function (_, pre, rawUrl) {
      var clean = rawUrl;
      var trail = '';
      while (/[.,;:!?]$/.test(clean)) {
        trail = clean.slice(-1) + trail;
        clean = clean.slice(0, -1);
      }
      var id = links.length;
      links.push('<a href="' + escAttr(unesc(clean)) + '" target="_blank" rel="noopener noreferrer">' + clean + '</a>');
      return pre + '\u0000L' + id + '\u0000' + trail;
    });

    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    s = s.replace(/(^|[^\w_])_([^_\n]+)_(?=[^\w_]|$)/g, '$1<em>$2</em>');
    s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');

    s = s.replace(/\u0000L(\d+)\u0000/g, function (_, idx) { return links[+idx]; });
    s = s.replace(/\u0000C(\d+)\u0000/g, function (_, idx) { return codes[+idx]; });
    return s;
  }

  function isTableSep(line) {
    return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(line || '') ||
           /^\s*\|[\s:|-]+\|[\s:|-]*$/.test(line || '');
  }

  function splitTableRow(line) {
    var cells = line.split('|').map(function (c) { return c.trim(); });
    if (cells.length && cells[0] === '') cells.shift();
    if (cells.length && cells[cells.length - 1] === '') cells.pop();
    return cells;
  }

  function render(src) {
    if (!src) return '';
    var text = esc(String(src).replace(/\r\n/g, '\n'));
    var lines = text.split('\n');
    var out = [];
    var i = 0;
    var inList = null;

    function closeList() {
      if (inList) { out.push('</' + inList + '>'); inList = null; }
    }

    while (i < lines.length) {
      var line = lines[i];

      // fenced code block
      var fence = line.match(/^\s*```([\w+#.-]*)/);
      if (fence) {
        closeList();
        var lang = fence[1] || '';
        var buf = [];
        i++;
        while (i < lines.length && !/^\s*```/.test(lines[i])) { buf.push(lines[i]); i++; }
        i++; // skip closing fence
        var code = buf.join('\n');
        var rawCode = unesc(code);
        var safeLang = escAttr(lang);
        var copyLabel = (typeof window !== 'undefined' && window.SaathiI18n) ? esc(window.SaathiI18n.t('chat.copy')) : 'Copy';
        out.push(
          '<div class="code">' +
            '<div class="code-bar">' +
              '<span class="code-lang">' + (safeLang || 'code') + '</span>' +
              '<button type="button" class="code-copy" data-code="' + encodeURIComponent(rawCode) + '">' +
                '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>' +
                '<span>' + copyLabel + '</span>' +
              '</button>' +
            '</div>' +
            '<pre><code class="lang-' + safeLang + '">' + code + '</code></pre>' +
          '</div>'
        );
        continue;
      }

      // table (only when followed by a valid delimiter line)
      if (/\|/.test(line) && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        closeList();
        var head = splitTableRow(line);
        i += 2;
        var rows = [];
        while (i < lines.length && /\|/.test(lines[i]) && lines[i].trim() !== '') {
          rows.push(splitTableRow(lines[i]));
          i++;
        }
        var t = '<div class="table-wrap"><table><thead><tr>' +
          head.map(function (h) { return '<th>' + inline(h) + '</th>'; }).join('') +
          '</tr></thead><tbody>';
        rows.forEach(function (r) {
          t += '<tr>' + r.map(function (c) { return '<td>' + inline(c) + '</td>'; }).join('') + '</tr>';
        });
        t += '</tbody></table></div>';
        out.push(t);
        continue;
      }

      // headings
      var h = line.match(/^(#{1,6})\s+(.*)$/);
      if (h) {
        closeList();
        out.push('<h' + h[1].length + '>' + inline(h[2]) + '</h' + h[1].length + '>');
        i++;
        continue;
      }

      // horizontal rule
      if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
        closeList();
        out.push('<hr>');
        i++;
        continue;
      }

      // blockquote
      if (/^\s*&gt;\s?/.test(line)) {
        closeList();
        var q = [];
        while (i < lines.length && /^\s*&gt;\s?/.test(lines[i])) {
          q.push(lines[i].replace(/^\s*&gt;\s?/, ''));
          i++;
        }
        out.push('<blockquote>' + inline(q.join('<br>')) + '</blockquote>');
        continue;
      }

      // task / unordered / ordered lists
      var ul = line.match(/^\s*[-*+]\s+(.*)$/);
      var ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
      if (ul || ol) {
        var want = ul ? 'ul' : 'ol';
        if (inList !== want) { closeList(); out.push('<' + want + '>'); inList = want; }
        var itemText = ul ? ul[1] : ol[1];
        var task = ul && itemText.match(/^\[([ xX])\]\s+(.*)$/);
        if (task) {
          var checked = task[1].toLowerCase() === 'x';
          out.push('<li class="task-li"><span class="task-box' + (checked ? ' on' : '') + '" aria-hidden="true">' + (checked ? '&#10003;' : '') + '</span><span>' + inline(task[2]) + '</span></li>');
        } else {
          out.push('<li>' + inline(itemText) + '</li>');
        }
        i++;
        continue;
      }

      // blank line
      if (line.trim() === '') {
        closeList();
        i++;
        continue;
      }

      // paragraph
      closeList();
      var para = [line];
      i++;
      while (
        i < lines.length &&
        lines[i].trim() !== '' &&
        !/^\s*(#{1,6}\s|&gt;|[-*+]\s|\d+[.)]\s|```|(-{3,}|\*{3,}|_{3,})\s*$)/.test(lines[i]) &&
        !(/\|/.test(lines[i]) && i + 1 < lines.length && isTableSep(lines[i + 1]))
      ) {
        para.push(lines[i]);
        i++;
      }
      out.push('<p>' + inline(para.join('<br>')) + '</p>');
    }
    closeList();
    return out.join('');
  }

  /* ---- lightweight safe syntax highlighter (runs in DOM post-render) ---- */
  var KW = {
    js: /\b(?:const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|new|this|class|extends|super|import|export|from|default|try|catch|finally|throw|async|await|typeof|instanceof|in|of|true|false|null|undefined|void|yield)\b/,
    py: /\b(?:def|class|return|if|elif|else|for|while|break|continue|import|from|as|try|except|finally|raise|with|pass|lambda|yield|async|await|and|or|not|in|is|True|False|None|global|nonlocal)\b/,
    sql: /\b(?:SELECT|FROM|WHERE|JOIN|LEFT|RIGHT|INNER|OUTER|ON|GROUP|BY|ORDER|ASC|DESC|LIMIT|OFFSET|INSERT|INTO|VALUES|UPDATE|SET|DELETE|CREATE|TABLE|INDEX|DROP|ALTER|AS|AND|OR|NOT|NULL|IS|IN|EXISTS|DISTINCT|COUNT|SUM|AVG|MAX|MIN|HAVING|UNION|CASE|WHEN|THEN|ELSE|END)\b/i,
    sh: /\b(?:if|then|elif|else|fi|for|do|done|while|case|esac|function|return|export|local|echo|cd|ls|mkdir|rm|cp|mv|cat|grep|sed|awk|curl|git|npm|node|python3|sudo|exit|true|false)\b/,
    generic: /\b(?:const|let|var|fn|func|def|class|struct|enum|interface|type|public|private|protected|static|return|if|else|elif|for|while|switch|match|case|break|continue|import|export|from|package|use|try|catch|finally|throw|async|await|new|true|false|null|nil|None|void|int|float|double|string|bool|boolean)\b/
  };

  function langGroup(lang) {
    lang = (lang || '').toLowerCase();
    if (/^(js|jsx|ts|tsx|mjs|cjs|javascript|typescript)$/.test(lang)) return 'js';
    if (/^(py|python|python3)$/.test(lang)) return 'py';
    if (/^(sql|postgres|postgresql|mysql|sqlite)$/.test(lang)) return 'sql';
    if (/^(sh|bash|zsh|shell|console)$/.test(lang)) return 'sh';
    if (/^(json|jsonc)$/.test(lang)) return 'json';
    if (/^(html|xml|svg)$/.test(lang)) return 'xml';
    if (/^(text|txt|plain|md|markdown|log|csv)$/.test(lang)) return 'plain';
    return 'generic';
  }

  function highlightCode(text, lang) {
    var group = langGroup(lang);
    if (group === 'plain') return esc(text);

    var kwSrc = (KW[group] || KW.generic).source;
    var flags = group === 'sql' ? 'gi' : 'g';
    var tokenRe;

    if (group === 'py' || group === 'sh') {
      tokenRe = new RegExp('(#[^\\n]*)|("(?:\\\\.|[^"\\\\])*"|\'(?:\\\\.|[^\'\\\\])*\')|(' + kwSrc + ')|(\\b\\d+(?:\\.\\d+)?\\b)|(\\b[A-Za-z_][A-Za-z0-9_]*(?=\\s*\\())', flags);
    } else if (group === 'sql') {
      tokenRe = new RegExp('(--[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/)|(\'(?:\'\'|[^\'])*\'|"(?:\\\\.|[^"\\\\])*")|(' + kwSrc + ')|(\\b\\d+(?:\\.\\d+)?\\b)|(\\b[A-Za-z_][A-Za-z0-9_]*(?=\\s*\\())', flags);
    } else if (group === 'json') {
      tokenRe = /("(?:\\.|[^"\\])*"(?=\s*:))|("(?:\\.|[^"\\])*")|(\b(?:true|false|null)\b)|(-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)/g;
      return esc(text).replace(tokenRe, function (m, key, str, kw, num) {
        if (key) return '<span class="fn">' + key + '</span>';
        if (str) return '<span class="str">' + str + '</span>';
        if (kw) return '<span class="kw">' + kw + '</span>';
        if (num) return '<span class="num">' + num + '</span>';
        return m;
      });
    } else if (group === 'xml') {
      return esc(text)
        .replace(/(&lt;!--[\s\S]*?--&gt;)/g, '<span class="cm">$1</span>')
        .replace(/(&lt;\/?)([\w:-]+)/g, '$1<span class="kw">$2</span>')
        .replace(/("(?:\\.|[^"\\])*")/g, '<span class="str">$1</span>');
    } else {
      tokenRe = new RegExp('(\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/)|(`(?:\\\\.|[^`\\\\])*`|"(?:\\\\.|[^"\\\\])*"|\'(?:\\\\.|[^\'\\\\])*\')|(' + kwSrc + ')|(\\b\\d+(?:\\.\\d+)?\\b)|(\\b[A-Za-z_][A-Za-z0-9_]*(?=\\s*\\())', flags);
    }

    // Operate on raw text and escape each matched/unmatched segment safely.
    var out = '';
    var last = 0;
    var match;
    while ((match = tokenRe.exec(text)) !== null) {
      if (match.index > last) out += esc(text.slice(last, match.index));
      var tok = esc(match[0]);
      if (match[1]) out += '<span class="cm">' + tok + '</span>';
      else if (match[2]) out += '<span class="str">' + tok + '</span>';
      else if (match[3]) out += '<span class="kw">' + tok + '</span>';
      else if (match[4]) out += '<span class="num">' + tok + '</span>';
      else if (match[5]) out += '<span class="fn">' + tok + '</span>';
      else out += tok;
      last = tokenRe.lastIndex;
    }
    if (last < text.length) out += esc(text.slice(last));
    return out;
  }

  function highlightElement(root) {
    if (!root || !root.querySelectorAll) return;
    var nodes = root.querySelectorAll('pre code');
    for (var i = 0; i < nodes.length; i++) {
      var codeEl = nodes[i];
      if (codeEl.getAttribute('data-hl') === '1') continue;
      var cls = codeEl.className || '';
      var m = cls.match(/lang-([\w+#.-]+)/);
      var lang = m ? m[1] : '';
      var raw = codeEl.textContent || '';
      if (raw.length > 25000) continue; // skip massive pastes for instant performance
      codeEl.innerHTML = highlightCode(raw, lang);
      codeEl.setAttribute('data-hl', '1');
    }
  }

  window.SaathiMarkdown = {
    render: render,
    highlightCode: highlightCode,
    highlightElement: highlightElement
  };
})();
