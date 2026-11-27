#!/usr/bin/env node
'use strict';
// Offline catalog of console http.get/post/json/upload calls. No session, network, or replay.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const VERBS = {get: ['GET', 'query'], post: ['POST', 'form'], json: ['POST', 'json'], upload: ['POST', 'multipart']};
const RESERVED = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'else', 'do']);
const MAX_FILE = 2 * 1024 * 1024;
const MAX_OPS = 8000;

function digest(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function skipQuoted(text, i) {
  const quote = text[i];
  i += 1;
  while (i < text.length) {
    if (text[i] === '\\') {
      i += 2;
      continue;
    }
    if (text[i] === quote) {
      return i + 1;
    }
    i += 1;
  }
  return i;
}

function skipTemplate(text, i) {
  i += 1;
  while (i < text.length) {
    if (text[i] === '\\') {
      i += 2;
      continue;
    }
    if (text[i] === '`') {
      return i + 1;
    }
    if (text[i] === '$' && text[i + 1] === '{') {
      i += 2;
      let depth = 1;
      while (i < text.length && depth > 0) {
        const c = text[i];
        if (c === '"' || c === "'") {
          i = skipQuoted(text, i);
          continue;
        }
        if (c === '`') {
          i = skipTemplate(text, i);
          continue;
        }
        if (c === '{') {
          depth += 1;
        } else if (c === '}') {
          depth -= 1;
        }
        if (depth > 0) {
          i += 1;
        }
      }
      if (i < text.length && text[i] === '}') {
        i += 1;
      }
      continue;
    }
    i += 1;
  }
  return i;
}

function skipLineComment(text, i) {
  while (i < text.length && text[i] !== '\n') {
    i += 1;
  }
  return i;
}

function skipBlockComment(text, i) {
  i += 2;
  while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
    i += 1;
  }
  return Math.min(text.length, i + 2);
}

function matchCall(text, i) {
  let verbAt = -1;
  if (text.startsWith('$http.', i)) {
    const prev = i > 0 ? text[i - 1] : '';
    if (/[A-Za-z0-9_$]/.test(prev)) {
      return null;
    }
    verbAt = i + 6;
  } else if (text.startsWith('http.', i)) {
    const prev = i > 0 ? text[i - 1] : '';
    if (/[A-Za-z0-9_$.]/.test(prev)) {
      return null;
    }
    verbAt = i + 5;
  } else {
    return null;
  }
  const head = /^(get|post|json|upload)\s*\(/.exec(text.slice(verbAt));
  if (!head) {
    return null;
  }
  return {verb: head[1], paren: verbAt + head[0].length - 1, start: i};
}

function splitCall(text, openIndex) {
  let i = openIndex + 1;
  let paren = 1;
  let brace = 0;
  let bracket = 0;
  let cur = '';
  const args = [];
  while (i < text.length) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '/') {
      i = skipLineComment(text, i);
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      i = skipBlockComment(text, i);
      continue;
    }
    if (c === '"' || c === "'") {
      const next = skipQuoted(text, i);
      cur += text.slice(i, next);
      i = next;
      continue;
    }
    if (c === '`') {
      const next = skipTemplate(text, i);
      cur += text.slice(i, next);
      i = next;
      continue;
    }
    if (paren === 1 && brace === 0 && bracket === 0 && c === ',') {
      args.push(cur.trim());
      cur = '';
      i += 1;
      continue;
    }
    if (c === '(') {
      paren += 1;
    } else if (c === ')') {
      paren -= 1;
      if (paren === 0) {
        args.push(cur.trim());
        return {args: args.filter(item => item !== ''), end: i + 1};
      }
    } else if (c === '{') {
      brace += 1;
    } else if (c === '}') {
      brace = Math.max(0, brace - 1);
    } else if (c === '[') {
      bracket += 1;
    } else if (c === ']') {
      bracket = Math.max(0, bracket - 1);
    }
    cur += c;
    i += 1;
  }
  return null;
}

function scanCalls(text) {
  const calls = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '/') {
      i = skipLineComment(text, i);
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      i = skipBlockComment(text, i);
      continue;
    }
    if (c === '"' || c === "'") {
      i = skipQuoted(text, i);
      continue;
    }
    if (c === '`') {
      i = skipTemplate(text, i);
      continue;
    }
    const found = (c === 'h' || c === '$') ? matchCall(text, i) : null;
    if (found) {
      const body = splitCall(text, found.paren);
      if (body) {
        calls.push({
          verb: found.verb,
          start: found.start,
          end: body.end,
          args: body.args,
          line: text.slice(0, found.start).split('\n').length
        });
        i = body.end;
        continue;
      }
    }
    i += 1;
  }
  return calls;
}

function depthSplit(expr, marker) {
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  let i = 0;
  while (i < expr.length) {
    const c = expr[i];
    if (c === '"' || c === "'") {
      i = skipQuoted(expr, i);
      continue;
    }
    if (c === '`') {
      i = skipTemplate(expr, i);
      continue;
    }
    if (c === '(') {
      paren += 1;
    } else if (c === ')') {
      paren -= 1;
    } else if (c === '{') {
      brace += 1;
    } else if (c === '}') {
      brace -= 1;
    } else if (c === '[') {
      bracket += 1;
    } else if (c === ']') {
      bracket -= 1;
    } else if (paren === 0 && brace === 0 && bracket === 0 && expr.startsWith(marker, i)) {
      return [expr.slice(0, i), expr.slice(i + marker.length)];
    }
    i += 1;
  }
  return null;
}

function unwrapParens(expr) {
  let value = expr.trim();
  while (value.startsWith('(') && value.endsWith(')')) {
    const inner = value.slice(1, -1);
    const closed = splitCall('(' + inner + ')', 0);
    if (!closed || closed.end !== value.length) {
      break;
    }
    value = inner.trim();
  }
  return value;
}

function parseStringLiteral(expr) {
  if (expr[0] !== '"' && expr[0] !== "'") {
    return null;
  }
  let out = '';
  for (let i = 1; i < expr.length; i += 1) {
    if (expr[i] === '\\') {
      out += expr[i + 1] === 'n' ? '\n' : (expr[i + 1] || '');
      i += 1;
      continue;
    }
    if (expr[i] === expr[0]) {
      return out;
    }
    out += expr[i];
  }
  return null;
}

function parseTemplateLiteral(expr) {
  if (expr[0] !== '`') {
    return null;
  }
  let out = '';
  let dynamic = false;
  for (let i = 1; i < expr.length; i += 1) {
    if (expr[i] === '\\') {
      out += expr[i + 1] || '';
      i += 1;
      continue;
    }
    if (expr[i] === '`') {
      return {text: out, dynamic};
    }
    if (expr[i] === '$' && expr[i + 1] === '{') {
      const close = expr.indexOf('}', i + 2);
      const name = close > i ? expr.slice(i + 2, close).trim() : '';
      out += pathToken(name);
      dynamic = true;
      i = close > i ? close : i + 1;
      continue;
    }
    out += expr[i];
  }
  return null;
}

function pathToken(name) {
  if (name.startsWith('process.env.')) {
    return '{env}';
  }
  if (/^[A-Za-z_$][\w$]*$/.test(name)) {
    return '{' + name + '}';
  }
  if (/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(name)) {
    return '{' + name.split('.').pop() + '}';
  }
  return '{expr}';
}

function parsePathExpr(expr) {
  const value = unwrapParens(expr);
  if (!value) {
    return {pathKind: 'dynamic'};
  }
  const ternary = depthSplit(value, '?');
  if (ternary) {
    const colon = depthSplit(ternary[1], ':');
    if (colon) {
      const left = parsePathExpr(colon[0]);
      const right = parsePathExpr(colon[1]);
      const leftPaths = left.paths || (left.path ? [left.path] : []);
      const rightPaths = right.paths || (right.path ? [right.path] : []);
      if (leftPaths.length && rightPaths.length) {
        return {pathKind: 'alternative', paths: [...leftPaths, ...rightPaths], service: left.service || right.service || 'admin'};
      }
      return {pathKind: 'dynamic'};
    }
  }
  const plus = depthSplit(value, '+');
  if (plus) {
    const parts = [];
    let rest = value;
    while (rest) {
      const next = depthSplit(rest, '+');
      if (!next) {
        parts.push(rest.trim());
        break;
      }
      parts.push(next[0].trim());
      rest = next[1].trim();
    }
    let service = null;
    let built = '';
    let dynamic = false;
    for (const part of parts) {
      if (part === 'config.resource_url' || part === 'resource_url') {
        service = 'resource';
        continue;
      }
      const literal = parseStringLiteral(part) ?? parseTemplateLiteral(part)?.text;
      const template = parseTemplateLiteral(part);
      if (typeof literal === 'string') {
        built += literal;
        if (template?.dynamic) {
          dynamic = true;
        }
        continue;
      }
      if (/^[A-Za-z_$][\w$]*$/.test(part) || /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(part)) {
        built += pathToken(part);
        dynamic = true;
        continue;
      }
      return {pathKind: 'dynamic', service};
    }
    return finishPath(built, {pathKind: dynamic ? 'template' : 'static', service});
  }
  const call = /^([A-Za-z_$][\w$]*)\s*\(([\s\S]*)\)$/.exec(value);
  if (call && call[1] === 'certAutoForNodeApiUrl') {
    const inner = splitCall('(' + call[2] + ')', 0);
    const first = inner?.args?.[0];
    const parsed = first ? parsePathExpr(first) : {pathKind: 'dynamic'};
    parsed.service = 'cert-auto-node';
    return parsed;
  }
  const literal = parseStringLiteral(value);
  if (literal !== null) {
    return finishPath(literal, {pathKind: 'static', service: 'admin'});
  }
  const template = parseTemplateLiteral(value);
  if (template) {
    return finishPath(template.text, {pathKind: template.dynamic ? 'template' : 'static', service: 'admin'});
  }
  if (/^[A-Za-z_$][\w$]*$/.test(value)) {
    return {pathKind: 'ref', name: value};
  }
  return {pathKind: 'dynamic'};
}

function finishPath(raw, meta) {
  if (typeof raw !== 'string') {
    return {pathKind: 'dynamic', service: meta.service};
  }
  let service = meta.service || 'admin';
  let pathText = raw.trim();
  if (/^https?:\/\//i.test(pathText)) {
    try {
      const url = new URL(pathText);
      if (/^(localhost|127\.0\.0\.1|\d+\.\d+\.\d+\.\d+)$/.test(url.hostname)) {
        service = service === 'admin' ? 'unknown' : service;
      } else if (url.pathname.startsWith('/resource/') || url.pathname === '/resource') {
        service = 'resource';
      }
      pathText = url.pathname;
    } catch {
      return {pathKind: 'dynamic', service};
    }
  }
  const queryAt = pathText.indexOf('?');
  const queryKeys = [];
  if (queryAt >= 0) {
    for (const pair of pathText.slice(queryAt + 1).split('&')) {
      const key = pair.split('#')[0].split('=')[0];
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
        queryKeys.push(key);
      }
    }
    pathText = pathText.slice(0, queryAt);
  }
  pathText = pathText.split('#')[0];
  if (pathText.startsWith('{env}/')) {
    service = 'external';
    pathText = pathText.slice('{env}'.length);
  }
  if (!pathText.startsWith('/') && /^[A-Za-z][A-Za-z0-9_./{}-]*$/.test(pathText)) {
    pathText = '/' + pathText;
  }
  if (pathText.length > 1 && pathText.endsWith('/')) {
    pathText = pathText.slice(0, -1);
  }
  const segments = pathText.split('/');
  if (!pathText.startsWith('/') || segments.some(seg => seg !== '' && !/^[A-Za-z0-9_.{}-]+$/.test(seg))) {
    return {pathKind: 'dynamic', service, queryKeys};
  }
  const normalized = segments.map(seg => {
    if (!seg || seg.startsWith('{')) {
      return seg;
    }
    if (/^\d+$/.test(seg) || seg.length > 40 || /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(seg)) {
      return '{value}';
    }
    return seg;
  }).join('/');
  const pathKind = normalized.includes('{') ? 'template' : (meta.pathKind === 'template' ? 'static' : meta.pathKind);
  return {path: normalized, pathKind, service, queryKeys};
}

function objectKeys(expr) {
  const value = unwrapParens(expr || '');
  if (!value.startsWith('{')) {
    return [];
  }
  const body = splitCall('(' + value + ')', 0);
  if (!body) {
    return [];
  }
  const keys = [];
  let i = 1;
  let brace = 1;
  let paren = 0;
  let bracket = 0;
  while (i < value.length && brace > 0) {
    const c = value[i];
    if (c === '"' || c === "'") {
      i = skipQuoted(value, i);
      continue;
    }
    if (c === '`') {
      i = skipTemplate(value, i);
      continue;
    }
    if (c === '{') {
      brace += 1;
      i += 1;
      continue;
    }
    if (c === '}') {
      brace -= 1;
      i += 1;
      continue;
    }
    if (c === '(') {
      paren += 1;
    } else if (c === ')') {
      paren -= 1;
    } else if (c === '[') {
      bracket += 1;
    } else if (c === ']') {
      bracket -= 1;
    }
    if (brace === 1 && paren === 0 && bracket === 0) {
      while (i < value.length && /\s/.test(value[i])) {
        i += 1;
      }
      if (value.startsWith('...', i)) {
        while (i < value.length && value[i] !== ',' && value[i] !== '}') {
          i += 1;
        }
        continue;
      }
      let key = '';
      if (value[i] === '"' || value[i] === "'") {
        const end = skipQuoted(value, i);
        key = value.slice(i + 1, end - 1);
        i = end;
      } else {
        const start = i;
        while (i < value.length && /[A-Za-z0-9_$]/.test(value[i])) {
          i += 1;
        }
        key = value.slice(start, i);
      }
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
        keys.push(key);
      }
      while (i < value.length && brace === 1) {
        if (value[i] === '"' || value[i] === "'") {
          i = skipQuoted(value, i);
          continue;
        }
        if (value[i] === '`') {
          i = skipTemplate(value, i);
          continue;
        }
        if (value[i] === '{') {
          brace += 1;
        } else if (value[i] === '}') {
          break;
        } else if (value[i] === '(') {
          paren += 1;
        } else if (value[i] === ')') {
          paren -= 1;
        } else if (value[i] === '[') {
          bracket += 1;
        } else if (value[i] === ']') {
          bracket -= 1;
        } else if (value[i] === ',' && paren === 0 && bracket === 0 && brace === 1) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    i += 1;
  }
  return keys;
}

function lastAssignment(window, name) {
  const re = new RegExp('(?:^|[^\\w$])(?:let|const|var)?\\s*' + name + '\\s*=\\s*', 'g');
  let match = null;
  let found;
  while ((found = re.exec(window))) {
    match = found;
  }
  if (!match) {
    return null;
  }
  const start = match.index + match[0].length;
  let i = start;
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  while (i < window.length) {
    const c = window[i];
    if (c === '"' || c === "'") {
      i = skipQuoted(window, i);
      continue;
    }
    if (c === '`') {
      i = skipTemplate(window, i);
      continue;
    }
    if (c === '(') {
      paren += 1;
    } else if (c === ')') {
      paren -= 1;
    } else if (c === '{') {
      brace += 1;
    } else if (c === '}') {
      brace -= 1;
    } else if (c === '[') {
      bracket += 1;
    } else if (c === ']') {
      bracket -= 1;
    } else if (paren === 0 && brace === 0 && bracket === 0 && (c === ';' || c === '\n')) {
      break;
    }
    i += 1;
  }
  return window.slice(start, i).trim();
}

function enclosing(text, index) {
  const window = text.slice(Math.max(0, index - 8000), index);
  let name = null;
  let at = -1;
  const re = /(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(|(?:^|\n)[ \t]*(?:async\s+)?([A-Za-z_$][\w$]*)\s*\([^;\n]*\)\s*\{/g;
  let match;
  while ((match = re.exec(window))) {
    const candidate = match[1] || match[2];
    if (!candidate || RESERVED.has(candidate)) {
      continue;
    }
    name = candidate;
    at = match.index;
  }
  return {name, window, at};
}

function cleanSummary(text) {
  const line = text.replace(/\s+/g, ' ').replace(/^\*\s?/, '').trim();
  if (!line || line.startsWith('@') || line.length > 80 || /:\/\/|\\|TOPSECRET|\b(?:token|password|secret)\b/i.test(line)) {
    return null;
  }
  return line;
}

function docsBefore(text, index) {
  const info = enclosing(text, index);
  if (info.at < 0) {
    return {name: info.name, summary: null, paramNames: []};
  }
  const before = info.window.slice(0, info.at).replace(/\s+$/, '');
  const paramNames = [];
  let summary = null;
  const block = before.match(/\/\*\*([\s\S]*?)\*\/$/);
  if (block) {
    for (const raw of block[1].split('\n')) {
      const line = raw.replace(/^\s*\*\s?/, '').trim();
      const param = /@param\s+(?:\{[^}]*\}\s*)?(?:params\.)?([A-Za-z_][A-Za-z0-9_]*)/.exec(line);
      if (param && param[1] !== 'params') {
        paramNames.push(param[1]);
        continue;
      }
      if (!summary) {
        summary = cleanSummary(line);
      }
    }
  } else {
    const lines = before.split('\n');
    const comments = [];
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const trimmed = lines[i].trim();
      if (trimmed.startsWith('//')) {
        comments.push(trimmed.replace(/^\/\/\s?/, ''));
        continue;
      }
      if (trimmed === '') {
        continue;
      }
      break;
    }
    summary = cleanSummary(comments.reverse().join(' '));
  }
  return {name: info.name, summary, paramNames, assignWindow: info.window.slice(info.at)};
}

function resolveExpr(expr, assignWindow, depth) {
  const parsed = parsePathExpr(expr);
  if (parsed.pathKind !== 'ref' || depth > 0) {
    return parsed;
  }
  const assigned = lastAssignment(assignWindow, parsed.name);
  if (!assigned) {
    return {pathKind: 'dynamic'};
  }
  return resolveExpr(assigned, assignWindow, depth + 1);
}

function extractText(text, source) {
  const operations = [];
  for (const call of scanCalls(text)) {
    if (operations.length >= MAX_OPS) {
      break;
    }
    const [method, encoding] = VERBS[call.verb];
    const meta = docsBefore(text, call.start);
    const resolved = resolveExpr(call.args[0] || '', meta.assignWindow || '', 0);
    let service = resolved.service || 'admin';
    if (/baseURL\s*:\s*config\.inner_root_url/.test(call.args.slice(2).join(','))) {
      service = 'inner-admin';
    }
    const paramNames = [...new Set([...(meta.paramNames || []), ...objectKeys(call.args[1] || ''), ...(resolved.queryKeys || [])])].sort().slice(0, 30);
    const before = text.slice(Math.max(0, call.start - 30), call.start);
    const operation = {
      name: meta.name,
      method,
      encoding,
      service,
      path: resolved.path || null,
      pathKind: resolved.paths ? 'alternative' : (resolved.path ? resolved.pathKind : 'dynamic'),
      effect: 'unknown',
      source,
      line: call.line
    };
    if (meta.summary) {
      operation.summary = meta.summary;
    }
    if (resolved.paths) {
      operation.paths = resolved.paths;
    }
    if (paramNames.length) {
      operation.paramNames = paramNames;
    }
    if (/http\.resFn\s*\(\s*$/.test(before)) {
      operation.callerUnwrap = 'resFn';
    }
    operations.push(operation);
  }
  return operations;
}

function readVersion(srcDir) {
  const file = path.join(srcDir, 'version.json');
  if (!fs.existsSync(file)) {
    return null;
  }
  try {
    const version = JSON.parse(fs.readFileSync(file, 'utf8')).version;
    return typeof version === 'string' && /^[0-9]+(?:\.[0-9]+){0,3}$/.test(version) ? version : null;
  } catch {
    return null;
  }
}

function locateSrc(input) {
  const root = path.resolve(input);
  if (fs.existsSync(path.join(root, 'src', 'plugins', 'axios.js'))) {
    return path.join(root, 'src');
  }
  if (fs.existsSync(path.join(root, 'plugins', 'axios.js'))) {
    return root;
  }
  throw Error('需要 console 源码目录，且包含 src/plugins/axios.js');
}

function walkFiles(dir, acc) {
  for (const entry of fs.readdirSync(dir, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, acc);
      continue;
    }
    if (/\.(js|vue)$/.test(entry.name)) {
      acc.push(full);
    }
  }
}

function extractTree(input, observedAt) {
  const src = locateSrc(input);
  const files = [];
  walkFiles(src, files);
  const operations = [];
  const warnings = [];
  const hashes = [];
  for (const file of files) {
    const rel = 'src/' + path.relative(src, file).split(path.sep).join('/');
    if (rel === 'src/plugins/axios.js') {
      continue;
    }
    const stat = fs.statSync(file);
    if (stat.size > MAX_FILE) {
      warnings.push(rel + ' 超过2MiB，已跳过');
      continue;
    }
    const text = fs.readFileSync(file, 'utf8');
    hashes.push(rel + ' ' + digest(text));
    operations.push(...extractText(text, rel));
    if (operations.length >= MAX_OPS) {
      warnings.push('达到操作上限，结果可能不完整');
      break;
    }
  }
  operations.sort((a, b) => a.source.localeCompare(b.source) || a.line - b.line || (a.path || '').localeCompare(b.path || ''));
  const counts = {query: 0, form: 0, json: 0, multipart: 0, dynamic: 0};
  for (const item of operations) {
    counts[item.encoding] += 1;
    if (item.pathKind === 'dynamic') {
      counts.dynamic += 1;
    }
  }
  const catalog = {
    schemaVersion: 1,
    kind: 'console-admin-static-catalog',
    evidence: 'static-source',
    effect: 'unknown',
    observedAt: observedAt || null,
    frontend: {name: 'console', version: readVersion(src)},
    conventions: {
      adminBase: 'https://www.shanghuiyi.com/admin',
      resourceBase: 'https://www.shanghuiyi.com/resource',
      pathNote: '相对路径不含 /admin；axios baseURL 已包含 /admin，缺前导斜杠的相对路径已补上。resource、inner-admin、cert-auto-node、external 不是这条 base。external 的主机来自环境变量，目录只保留路径。占位符使用源码里的变量名，例如 /album/{id}/detail 与已登记契约里的 {albumId} 是同一路径。',
      encodingNote: 'get=GET query，post=POST form，json=POST json，upload=POST multipart。对应 shy-api request 的 get/form/json；multipart 没有通用 method。',
      commonParams: ['shId', 'branchId'],
      commonParamsNote: '对象入参缺少 shId、branchId 时，控制台拦截器可能注入当前会话值。目录不因此证明二者总是必填。',
      effectNote: '全部 effect 为 unknown。GET 也不能当成只读，例如 /form/delete。'
    },
    stats: {
      files: hashes.length,
      operations: operations.length,
      dynamic: counts.dynamic,
      encoding: {query: counts.query, form: counts.form, json: counts.json, multipart: counts.multipart}
    },
    sourceTreeSha256: digest(hashes.sort().join('\n')),
    warnings,
    operations
  };
  if (!observedAt) {
    delete catalog.observedAt;
  }
  return catalog;
}

function assertNoLeak(catalog, input) {
  const raw = JSON.stringify(catalog);
  const banned = [path.resolve(input), path.resolve(input).replace(/\\/g, '/')];
  if (banned.some(item => item && raw.includes(item)) || /TOPSECRET|BEGIN (?:RSA |OPENSSH )?PRIVATE KEY/.test(raw)) {
    throw Error('目录含来源绝对路径或敏感字面量，已拒绝写出');
  }
}

function lookup(catalog, query) {
  const matches = catalog.operations.filter(item => {
    if (query.name && item.name !== query.name) {
      return false;
    }
    if (!query.path) {
      return true;
    }
    return item.path === query.path || (item.paths || []).includes(query.path);
  });
  return {schemaVersion: 1, evidence: 'static-source', effect: 'unknown', matched: matches.length, operations: matches.slice(0, 50), truncated: matches.length > 50};
}

function readCatalog(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function main(argv) {
  if (argv.length === 0 || argv[0] === 'help') {
    return {help: 'node console-api-index.cjs extract --input console源码目录 --out 新目录.json [--observed-at YYYY-MM-DD]；lookup --path /相对路径 [--name 函数名] [--catalog 目录.json]。只读本地源码，不联网。'};
  }
  const command = argv.shift();
  const opts = {};
  while (argv.length) {
    const key = argv.shift();
    if (!key.startsWith('--') || opts[key] || !argv.length || argv[0].startsWith('--')) {
      throw Error('参数无效');
    }
    opts[key] = argv.shift();
  }
  if (command === 'extract') {
    if (!opts['--input'] || !opts['--out']) {
      throw Error('需要 --input 与 --out');
    }
    if (opts['--observed-at'] && !/^\d{4}-\d{2}-\d{2}$/.test(opts['--observed-at'])) {
      throw Error('observed-at 须为 YYYY-MM-DD');
    }
    const out = path.resolve(opts['--out']);
    const parent = path.dirname(out);
    if ([out, parent].some(item => item.split(/[\\/]/).some(seg => ['.git', '.private'].includes(seg.toLowerCase())))) {
      throw Error('禁止输出到 Git 或凭证目录');
    }
    const catalog = extractTree(opts['--input'], opts['--observed-at'] || null);
    assertNoLeak(catalog, opts['--input']);
    const fd = fs.openSync(out, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(catalog, null, 2) + '\n');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    return {status: 'extracted', mode: 'offline', out, operations: catalog.stats.operations, dynamic: catalog.stats.dynamic, requestsSent: 0};
  }
  if (command === 'lookup') {
    if (!opts['--path'] && !opts['--name']) {
      throw Error('lookup 需要 --path 或 --name');
    }
    const catalogFile = path.resolve(opts['--catalog'] || path.join(__dirname, 'skills/interface-maintenance/references/console-admin-api.json'));
    return lookup(readCatalog(catalogFile), {path: opts['--path'] || null, name: opts['--name'] || null});
  }
  throw Error('仅支持 extract、lookup、help');
}

if (require.main === module) {
  try {
    console.log(JSON.stringify(main(process.argv.slice(2)), null, 2));
  } catch (error) {
    console.error(JSON.stringify({status: 'failed', code: 'CONSOLE_API_INDEX_ERROR', message: error.message || '检查输入目录、参数与新输出路径；未发送请求。'}));
    process.exitCode = 1;
  }
}

module.exports = {extractText, extractTree, lookup, main};
