/* Provider catalogue + validation + request building + streaming parsers + error classification.
   All provider-specific knowledge lives here; the app core deals with
   {url, headers, body}, structured errors, and streams of {text, reasoning, done, error, finishReason}. */
(function () {
  var TYPES = [
    { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', protocol: 'openai', models: [] },
    { id: 'anthropic', name: 'Anthropic', baseUrl: 'https://api.anthropic.com', protocol: 'anthropic', models: [] },
    { id: 'gemini', name: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com', protocol: 'google', models: [] },
    { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', protocol: 'openai', models: [] },
    { id: 'groq', name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', protocol: 'openai', models: [] },
    { id: 'openrouter', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', protocol: 'openai', models: [] },
    { id: 'qwen', name: 'Qwen (DashScope)', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', protocol: 'openai', models: [] },
    { id: 'ollama', name: 'Ollama', baseUrl: 'http://localhost:11434/v1', protocol: 'openai', models: [] },
    { id: 'custom', name: 'Custom', baseUrl: '', protocol: 'openai', models: [] }
  ];

  function typeById(id) {
    for (var i = 0; i < TYPES.length; i++) if (TYPES[i].id === id) return TYPES[i];
    return TYPES[TYPES.length - 1];
  }

  function trimSlash(u) { return (u || '').trim().replace(/\/+$/, ''); }

  function friendlyUrlHost(url) {
    try {
      return new URL(url).host;
    } catch (e) {
      return url || '';
    }
  }

  function validateProvider(provider, options) {
    options = options || {};
    var errors = [];
    var warnings = [];
    if (!provider) {
      return { ok: false, errors: ['No provider selected.'], warnings: warnings };
    }
    var base = trimSlash(provider.baseUrl);
    if (!base) {
      errors.push('Base URL is required.');
    } else if (!/^https?:\/\/.+/i.test(base)) {
      errors.push('Base URL must start with http:// or https://.');
    } else {
      try {
        new URL(base);
      } catch (e) {
        errors.push('Base URL is not a valid web address.');
      }
      if (typeof window !== 'undefined' && window.location &&
          window.location.protocol === 'https:' && /^http:\/\//i.test(base)) {
        warnings.push('This page is served over HTTPS, so browsers will block plain HTTP endpoints as mixed content.');
      }
    }
    if (options.requireKey !== false && provider.type !== 'ollama' && !(provider.apiKey || '').trim()) {
      errors.push('API key is required for this provider.');
    }
    if (provider.type === 'ollama' && /localhost|127\.0\.0\.1/.test(base)) {
      warnings.push('Local Ollama requires CORS enabled: OLLAMA_ORIGINS=* ollama serve');
    }
    return { ok: errors.length === 0, errors: errors, warnings: warnings };
  }

  /* ---- attachments: images become multimodal blocks, text files are inlined ---- */
  function textOf(m) {
    var out = m.content || '';
    (m.attachments || []).forEach(function (a) {
      if (a.kind === 'text') {
        out += '\n\n' + (a.name || 'file') + ':\n```\n' + (a.text || '') + '\n```';
      }
    });
    return out;
  }

  function imagesOf(m) {
    return (m.attachments || []).filter(function (a) { return a.kind === 'image'; });
  }

  function dataUrlParts(dataUrl) {
    var i = (dataUrl || '').indexOf(',');
    if (i < 0) return { mime: 'image/png', data: '' };
    var meta = dataUrl.substring(0, i);
    var data = dataUrl.substring(i + 1);
    var semi = meta.indexOf(';');
    var mime = meta.substring(meta.indexOf(':') + 1, semi >= 0 ? semi : meta.length);
    return { mime: mime || 'image/png', data: data };
  }

  function openAiContent(m) {
    var imgs = imagesOf(m), text = textOf(m);
    if (!imgs.length) return text;
    var arr = [];
    if (text) arr.push({ type: 'text', text: text });
    imgs.forEach(function (a) { arr.push({ type: 'image_url', image_url: { url: a.dataUrl } }); });
    return arr;
  }

  function anthropicContent(m) {
    var imgs = imagesOf(m), text = textOf(m);
    if (!imgs.length) return text;
    var arr = [];
    imgs.forEach(function (a) {
      var q = dataUrlParts(a.dataUrl);
      arr.push({ type: 'image', source: { type: 'base64', media_type: q.mime, data: q.data } });
    });
    if (text) arr.push({ type: 'text', text: text });
    return arr;
  }

  function googleParts(m) {
    var parts = [], text = textOf(m);
    if (text) parts.push({ text: text });
    imagesOf(m).forEach(function (a) {
      var q = dataUrlParts(a.dataUrl);
      parts.push({ inlineData: { mimeType: q.mime, data: q.data } });
    });
    if (!parts.length) parts.push({ text: '' });
    return parts;
  }

  var VISION_RE = /gpt-4o|gpt-4\.1|gpt-4-turbo|gpt-4-vision|gpt-5|(^|[-_\/])o[134]([-_.]|$)|claude|gemini|llava|vision|pixtral|internvl|minicpm|moondream|smolvlm|gemma-?3|llama-?4|[-_]vl([-_.]|$)|vl[-_.]|deepseek[-\w]*vl|glm-?4v/i;
  function isVisionModel(model) { return VISION_RE.test(model || ''); }

  function buildChat(provider, model, messages, systemPrompt, stream, options) {
    options = options || {};
    var proto = provider.protocol || 'openai';
    var base = trimSlash(provider.baseUrl);
    var key = (provider.apiKey || '').trim();
    var temp = typeof options.temperature === 'number' && !isNaN(options.temperature) ? options.temperature : null;
    var maxTok = typeof options.maxTokens === 'number' && options.maxTokens > 0 ? Math.floor(options.maxTokens) : null;

    if (proto === 'anthropic') {
      var body = {
        model: model,
        max_tokens: maxTok || 4096,
        messages: messages.map(function (m) { return { role: m.role, content: anthropicContent(m) }; }),
        stream: !!stream
      };
      if (systemPrompt) body.system = systemPrompt;
      if (temp !== null) body.temperature = temp;
      return {
        url: base + '/v1/messages',
        headers: {
          'x-api-key': key,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json'
        },
        body: JSON.stringify(body)
      };
    }

    if (proto === 'google') {
      var contents = messages.map(function (m) {
        return { role: m.role === 'assistant' ? 'model' : 'user', parts: googleParts(m) };
      });
      var gbody = { contents: contents };
      if (systemPrompt) gbody.systemInstruction = { parts: [{ text: systemPrompt }] };
      if (temp !== null || maxTok !== null) {
        gbody.generationConfig = {};
        if (temp !== null) gbody.generationConfig.temperature = temp;
        if (maxTok !== null) gbody.generationConfig.maxOutputTokens = maxTok;
      }
      var url = base + '/v1beta/models/' + encodeURIComponent(model) +
        ':streamGenerateContent?alt=sse&key=' + encodeURIComponent(key);
      return { url: url, headers: { 'content-type': 'application/json' }, body: JSON.stringify(gbody) };
    }

    // OpenAI-compatible
    var msgs = [];
    if (systemPrompt) msgs.push({ role: 'system', content: systemPrompt });
    messages.forEach(function (m) { msgs.push({ role: m.role, content: openAiContent(m) }); });
    var headers = { 'Content-Type': 'application/json' };
    if (key) headers['Authorization'] = 'Bearer ' + key;
    if (provider.id === 'openrouter' || provider.type === 'openrouter') {
      headers['HTTP-Referer'] = 'https://saathi.app';
      headers['X-Title'] = 'Saathi';
    }
    var obody = { model: model, messages: msgs, stream: !!stream };
    if (temp !== null) obody.temperature = temp;
    if (maxTok !== null) obody.max_tokens = maxTok;
    return {
      url: base + '/chat/completions',
      headers: headers,
      body: JSON.stringify(obody)
    };
  }

  function buildModels(provider) {
    var proto = provider.protocol || 'openai';
    var base = trimSlash(provider.baseUrl);
    var key = (provider.apiKey || '').trim();
    if (proto === 'anthropic') {
      return { url: base + '/v1/models?limit=100', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' } };
    }
    if (proto === 'google') {
      return { url: base + '/v1beta/models?key=' + encodeURIComponent(key), headers: {} };
    }
    var headers = {};
    if (key) headers['Authorization'] = 'Bearer ' + key;
    return { url: base + '/models', headers: headers };
  }

  function parseModels(provider, body) {
    var proto = provider.protocol || 'openai';
    var json;
    try { json = JSON.parse(body); } catch (e) { return []; }
    if (proto === 'google') {
      return (json.models || []).map(function (m) {
        return (m.name || '').replace(/^models\//, '');
      }).filter(function (n) { return n; });
    }
    var list = json.data || json.models || [];
    return list.map(function (m) {
      return typeof m === 'string' ? m : (m.id || m.name || '');
    }).filter(function (n) { return n; });
  }

  function stripHtml(raw) {
    return String(raw || '')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function formatHttpStatus(status) {
    var labels = {
      400: 'Bad Request',
      401: 'Unauthorized',
      403: 'Forbidden',
      404: 'Not Found',
      408: 'Timeout',
      413: 'Request Too Large',
      422: 'Invalid Request',
      429: 'Rate Limited',
      500: 'Server Error',
      502: 'Bad Gateway',
      503: 'Unavailable',
      504: 'Gateway Timeout'
    };
    return labels[status] ? (status + ' ' + labels[status]) : (status ? 'HTTP ' + status : 'Network Error');
  }

  function parseError(status, body) {
    var msg = '';
    var raw = String(body || '');
    try {
      var j = JSON.parse(raw);
      if (Array.isArray(j) && j[0] && j[0].error) {
        msg = j[0].error.message || j[0].error.status || '';
      } else if (typeof j.error === 'string') {
        msg = j.error;
      } else if (j.error && typeof j.error === 'object') {
        msg = j.error.message || j.error.status || j.error.type || '';
      } else if (j.message) {
        msg = j.message;
      } else if (j.detail) {
        msg = typeof j.detail === 'string' ? j.detail : JSON.stringify(j.detail);
      }
    } catch (e) {
      msg = /<[a-z][\s\S]*>/i.test(raw) ? stripHtml(raw).slice(0, 220) : raw.trim().slice(0, 300);
    }
    if (!msg) msg = formatHttpStatus(status);
    return msg;
  }

  /* Actionable error classification for inline UI recovery cards. */
  function classifyError(status, message, provider) {
    var raw = String(message || '');
    var low = raw.toLowerCase();
    var pName = (provider && provider.name) || 'the provider';
    var isOllama = provider && provider.type === 'ollama';

    if (status === 401 || /invalid.*api.?key|incorrect api key|unauthorized|authentication|api_key_invalid/i.test(low)) {
      return {
        kind: 'auth',
        title: 'Authentication failed',
        message: 'Your API key for ' + pName + ' was rejected.',
        hint: 'Double-check the key in Provider settings and ensure it has not expired or been revoked.',
        detail: raw,
        status: status || 401,
        retryable: false,
        needsSettings: true
      };
    }
    if (status === 403 || /permission|forbidden|access denied|not allowed/i.test(low)) {
      return {
        kind: 'permission',
        title: 'Access denied',
        message: pName + ' denied access to this resource or model.',
        hint: 'Verify billing status, region availability, or key permissions for the selected model.',
        detail: raw,
        status: status || 403,
        retryable: false,
        needsSettings: true
      };
    }
    if (status === 404 || /model.*not found|does not exist|unknown model|endpoint.*not found/i.test(low)) {
      return {
        kind: 'not_found',
        title: 'Model or endpoint not found',
        message: 'The requested model or base URL could not be found on ' + pName + '.',
        hint: 'Try fetching models again or checking the Base URL in Provider settings.',
        detail: raw,
        status: status || 404,
        retryable: false,
        needsSettings: true
      };
    }
    if (status === 429 || /rate limit|quota|too many requests|exceeded your current quota|insufficient_quota/i.test(low)) {
      return {
        kind: 'rate_limit',
        title: 'Rate limit or quota reached',
        message: pName + ' temporarily refused this request.',
        hint: 'Wait a moment and retry, or check your provider usage and billing limits.',
        detail: raw,
        status: status || 429,
        retryable: true,
        needsSettings: false
      };
    }
    if (status === 413 || /context length|maximum context|too many tokens|payload too large|token limit/i.test(low)) {
      return {
        kind: 'context',
        title: 'Message is too long',
        message: 'This conversation or attachment exceeds the model context limit.',
        hint: 'Remove large attachments, shorten your prompt, or start a new chat.',
        detail: raw,
        status: status || 413,
        retryable: false,
        needsSettings: false
      };
    }
    if (status === 408 || /timed? ?out/i.test(low)) {
      return {
        kind: 'timeout',
        title: 'Request timed out',
        message: pName + ' did not respond in time.',
        hint: 'The server may be overloaded or a local model may still be loading. Retry when ready.',
        detail: raw,
        status: 408,
        retryable: true,
        needsSettings: false
      };
    }
    if (status >= 500) {
      return {
        kind: 'server',
        title: 'Provider service error',
        message: pName + ' returned a server error (' + formatHttpStatus(status) + ').',
        hint: 'This is usually temporary on the provider side. Wait a few seconds and retry.',
        detail: raw,
        status: status,
        retryable: true,
        needsSettings: false
      };
    }
    if (/offline|internet connection/i.test(low)) {
      return {
        kind: 'offline',
        title: 'You are offline',
        message: 'No internet connection is available right now.',
        hint: 'Reconnect to the network and click Retry.',
        detail: raw,
        status: 0,
        retryable: true,
        needsSettings: false
      };
    }
    if (/mixed content/i.test(low)) {
      return {
        kind: 'mixed_content',
        title: 'Blocked by browser security',
        message: 'An HTTPS page cannot call an unencrypted HTTP endpoint.',
        hint: 'Serve Saathi over http://localhost for local endpoints, or use an HTTPS URL.',
        detail: raw,
        status: 0,
        retryable: false,
        needsSettings: true
      };
    }
    if (/cors|could not reach/i.test(low) || status === 0) {
      return {
        kind: 'network',
        title: 'Could not reach endpoint',
        message: 'The browser could not connect to ' + pName + '.',
        hint: isOllama
          ? 'Make sure Ollama is running with CORS enabled: OLLAMA_ORIGINS=* ollama serve'
          : 'This can happen due to CORS restrictions, an incorrect Base URL, a firewall, or a bad API key.',
        detail: raw,
        status: status || 0,
        retryable: true,
        needsSettings: true
      };
    }
    if (/safety|blocked|recitation/i.test(low)) {
      return {
        kind: 'safety',
        title: 'Response blocked',
        message: raw || 'The provider blocked this response under its safety policy.',
        hint: 'Try rephrasing your prompt or adjusting the context.',
        detail: raw,
        status: status || 0,
        retryable: true,
        needsSettings: false
      };
    }
    return {
      kind: 'generic',
      title: 'Request failed',
      message: raw || 'Something went wrong while contacting ' + pName + '.',
      hint: 'Check the details below or retry the request.',
      detail: raw,
      status: status || 0,
      retryable: true,
      needsSettings: false
    };
  }

  /* Incremental SSE / NDJSON parser. push() and flush() return arrays of events. */
  function createStreamParser(provider) {
    var proto = provider.protocol || 'openai';
    var buffer = '';
    var anthropicEvent = '';

    function handleData(data) {
      if (data === '[DONE]') return { done: true };
      var json;
      try { json = JSON.parse(data); } catch (e) { return null; }

      if (json.error) {
        var emsg = typeof json.error === 'string'
          ? json.error
          : (json.error.message || json.error.type || 'provider error');
        return { error: emsg };
      }

      if (proto === 'anthropic') {
        if (json.type === 'error' && json.error) {
          return { error: json.error.message || json.error.type || 'Anthropic stream error' };
        }
        if (json.type === 'content_block_delta' && json.delta) {
          if (json.delta.type === 'text_delta') return { text: json.delta.text || '' };
          if (json.delta.type === 'thinking_delta') return { reasoning: json.delta.thinking || '' };
        }
        if (json.type === 'message_delta' && json.delta && json.delta.stop_reason === 'max_tokens') {
          return { finishReason: 'length' };
        }
        if (json.type === 'message_stop') return { done: true };
        return null;
      }

      if (proto === 'google') {
        if (json.promptFeedback && json.promptFeedback.blockReason) {
          return { error: 'Prompt blocked by safety filter (' + json.promptFeedback.blockReason + ').' };
        }
        var cand = (json.candidates || [])[0];
        if (!cand) return null;
        var parts = (cand.content && cand.content.parts) || [];
        var txt = '';
        var reasoning = '';
        for (var i = 0; i < parts.length; i++) {
          if (parts[i].thought && parts[i].text) reasoning += parts[i].text;
          else if (parts[i].text) txt += parts[i].text;
        }
        var out = {};
        if (txt) out.text = txt;
        if (reasoning) out.reasoning = reasoning;
        if (cand.finishReason) {
          out.done = true;
          if (cand.finishReason === 'MAX_TOKENS') out.finishReason = 'length';
          else if (cand.finishReason === 'SAFETY' || cand.finishReason === 'RECITATION') {
            out.error = 'Response stopped (' + cand.finishReason.toLowerCase() + ' filter).';
          }
        }
        return (out.text || out.reasoning || out.done || out.error) ? out : null;
      }

      // OpenAI-compatible (and Ollama native NDJSON fallback)
      if (json.message && typeof json.message.content === 'string') {
        var oev = {};
        if (json.message.content) oev.text = json.message.content;
        if (json.done) oev.done = true;
        return (oev.text || oev.done) ? oev : null;
      }
      var choice = (json.choices || [])[0];
      if (!choice) return null;
      var d = choice.delta || {};
      var ev = {};
      if (d.content) ev.text = d.content;
      if (d.reasoning_content) ev.reasoning = d.reasoning_content;
      else if (d.reasoning) ev.reasoning = d.reasoning;
      if (choice.finish_reason) {
        ev.done = true;
        if (choice.finish_reason === 'length') ev.finishReason = 'length';
      }
      return (ev.text || ev.reasoning || ev.done) ? ev : null;
    }

    function processLine(rawLine, events) {
      var line = rawLine.replace(/\r$/, '');
      if (line === '') return;
      if (line.indexOf(':') === 0) return;
      if (line.indexOf('event:') === 0) { anthropicEvent = line.slice(6).trim(); return; }
      var dataLine = null;
      if (line.indexOf('data:') === 0) dataLine = line.slice(5).trim();
      else if (proto === 'openai' && line.charAt(0) === '{') dataLine = line;
      else if (anthropicEvent === 'error' && line.charAt(0) === '{') dataLine = line;
      if (dataLine === null) return;
      var ev = handleData(dataLine);
      if (ev) events.push(ev);
    }

    return {
      push: function (chunk) {
        buffer += chunk;
        var events = [];
        var idx;
        while ((idx = buffer.indexOf('\n')) >= 0) {
          var line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 1);
          processLine(line, events);
        }
        return events;
      },
      flush: function () {
        var events = [];
        if (buffer.trim()) processLine(buffer, events);
        buffer = '';
        return events;
      }
    };
  }

  window.SaathiProviders = {
    TYPES: TYPES,
    typeById: typeById,
    validateProvider: validateProvider,
    friendlyUrlHost: friendlyUrlHost,
    formatHttpStatus: formatHttpStatus,
    buildChat: buildChat,
    buildModels: buildModels,
    parseModels: parseModels,
    parseError: parseError,
    classifyError: classifyError,
    isVisionModel: isVisionModel,
    createStreamParser: createStreamParser
  };
})();
