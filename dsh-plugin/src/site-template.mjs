import jsep from 'jsep';
import { parseFragment, serialize } from 'parse5';

// C6, C10: interpret the template's read-only expressions without executing draft code.
function evaluate(node, scope) {
  const read = child => evaluate(child, scope);
  switch (node.type) {
    case 'Literal': return node.value;
    case 'Identifier':
      if (Object.hasOwn(scope, node.name)) return scope[node.name];
      if (node.name === 'undefined') return undefined;
      break;
    case 'MemberExpression': {
      const obj = read(node.object);
      const key = node.computed ? read(node.property) : node.property.name;
      return obj != null && Object.hasOwn(obj, key) ? obj[key] : undefined;
    }
    case 'ConditionalExpression': return read(node.test) ? read(node.consequent) : read(node.alternate);
    case 'UnaryExpression':
      if (node.operator === '!') return !read(node.argument);
      if (node.operator === '-') return -read(node.argument);
      break;
    case 'BinaryExpression': {
      const a = read(node.left);
      const b = () => read(node.right);
      switch (node.operator) {
        case '||': return a || b();
        case '&&': return a && b();
        case '??': return a ?? b();
        case '==': return a == b();
        case '!=': return a != b();
        case '===': return a === b();
        case '!==': return a !== b();
        case '<': return a < b();
        case '<=': return a <= b();
        case '>': return a > b();
        case '>=': return a >= b();
        case '+': return a + b();
        case '-': return a - b();
        case '*': return a * b();
        case '/': return a / b();
        case '%': return a % b();
      }
      break;
    }
    case 'CallExpression': {
      const args = node.arguments.map(read);
      const callee = node.callee;
      if (callee.type === 'Identifier') {
        if (callee.name === 'xhy$thumb') return args[0] || '';
        if (callee.name === 'xhy$formatTime') {
          if (!args[0]) return '';
          const dt = new Date(/^\d{10,13}$/.test(args[0]) ? Number(args[0]) * (String(args[0]).length === 10 ? 1000 : 1) : args[0]);
          if (!Number.isFinite(dt.getTime())) return '';
          const parts = { y: dt.getFullYear(), m: dt.getMonth() + 1, d: dt.getDate(), h: dt.getHours(), i: dt.getMinutes(), s: dt.getSeconds() };
          return String(args[1] || '{y}-{m}-{d}').replace(/\{([ymdhis])\}/g, (_, k) => String(parts[k]).padStart(2, '0'));
        }
      }
      if (callee.type === 'MemberExpression' && !callee.computed) {
        const value = read(callee.object);
        const method = callee.property.name;
        if (method === 'slice' && (Array.isArray(value) || typeof value === 'string')) return value.slice(...args);
        if (typeof value === 'string' && ['substring', 'substr', 'trim', 'includes'].includes(method)) return value[method](...args);
      }
    }
  }
  throw new Error('本地无法解析此表达式');
}

export function renderTemplate(html, sources, { footer = false } = {}) {
  const parsed = new Map();
  function expr(raw, scope) {
    const key = raw.trim();
    try {
      if (!parsed.has(key)) parsed.set(key, jsep(key));
      return evaluate(parsed.get(key), scope);
    } catch {
      throw new Error(`本地预览无法解析表达式「${key.slice(0, 80)}」，请简化为字段、条件、slice、xhy$formatTime 或 xhy$thumb。`);
    }
  }
  const interpolate = (text, scope) => text.replace(/\{\{([\s\S]+?)\}\}/g, (_, code) => String(expr(code, scope) ?? ''));
  function children(parent, nodes, scope) {
    return nodes.flatMap(n => {
      if (n.nodeName === '#text') return [{ ...n, parentNode: parent, value: interpolate(n.value, scope) }];
      if (!n.tagName || /^(script|iframe|frame|object|embed|base|meta|link|form|foreignobject|noscript)$/i.test(n.tagName)) return [];
      const loop = n.attrs.find(a => a.name === 'x-for');
      if (loop) {
        const match = /^\s*\(?\s*([\w$]+)(?:\s*,\s*([\w$]+))?\s*\)?\s+in\s+(.+)$/s.exec(loop.value);
        if (!match) throw new Error('x-for 循环格式不完整。');
        const [, item, index, code] = match;
        const list = expr(code, scope);
        if (!Array.isArray(list)) throw new Error(`x-for 的 ${code} 不是数组，请直接使用 dataSources.<key>。`);
        const clone = { ...n, attrs: n.attrs.filter(a => a !== loop) };
        return list.flatMap((row, i) => children(parent, [clone], { ...scope, [item]: row, ...(index ? { [index]: i } : {}) }));
      }
      const condition = n.attrs.find(a => a.name === 'x-if');
      if (condition && !expr(condition.value, scope)) return [];
      if (n.tagName === 'template') return children(parent, n.content.childNodes, scope);
      const copy = { ...n, parentNode: parent, attrs: [] };
      for (const a of n.attrs) {
        if (a === condition || /^(on|srcdoc|srcset|loading|ping|action|formaction)/i.test(a.name)) continue;
        const value = interpolate(a.value, scope);
        if (a.name === 'href' && !value.startsWith('#') &&
            !(footer && n.tagName === 'a' && value === 'https://www.xiehuiyi.com/')) continue;
        if (a.name === 'src' && !value) continue;
        copy.attrs.push({ ...a, value });
      }
      copy.childNodes = children(copy, n.childNodes, scope);
      return [copy];
    });
  }
  const fragment = parseFragment(html);
  fragment.childNodes = children(fragment, fragment.childNodes, { dataSources: sources, xhyDataSources: sources });
  return serialize(fragment);
}
