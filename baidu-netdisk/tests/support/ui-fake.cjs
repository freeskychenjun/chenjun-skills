'use strict';

// 仅模拟浏览器对象；frame.evaluate 中的生产回调原样执行，不替换待测服务方法。
// 页面按百度网盘真实层级建模：常驻 div.wp-s-pan-list.s-pan-list-loading、
// 侧栏 .wp-s-aside-nav__list-shortcut-empty(-img)、主表行与真实主表空态。
const fs = require('node:fs');
const vm = require('node:vm');

function clone(value) { return JSON.parse(JSON.stringify(value)); }

function routeKey(url) {
  try {
    const u = new URL(url);
    if (u.origin !== 'https://pan.baidu.com' || u.pathname !== '/disk/main') return `other:${url}`;
    if (!u.hash.startsWith('#/index')) return `route:${u.hash}`;
    const query = new URLSearchParams(u.hash.includes('?') ? u.hash.slice(u.hash.indexOf('?') + 1) : '');
    return `${query.get('category') || 'all'}|${query.get('path') || '/'}`;
  } catch (_) { return `invalid:${url}`; }
}

function splitSelectorList(selector) {
  const out = [];
  const s = String(selector || '');
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quote) { if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '[' || ch === '(') depth += 1;
    else if (ch === ']' || ch === ')') depth -= 1;
    else if (ch === ',' && depth === 0) { out.push(s.slice(start, i).trim()); start = i + 1; }
  }
  out.push(s.slice(start).trim());
  return out.filter(Boolean);
}

function splitCompounds(group) {
  const out = [];
  const s = String(group || '');
  let depth = 0;
  let quote = null;
  let start = -1;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quote) { if (ch === quote) quote = null; if (start < 0) start = i; continue; }
    if (ch === '"' || ch === "'") { quote = ch; if (start < 0) start = i; continue; }
    if (ch === '[' || ch === '(') depth += 1;
    else if (ch === ']' || ch === ')') depth -= 1;
    if (/\s/.test(ch) && depth === 0) {
      if (start >= 0) { out.push(s.slice(start, i).trim()); start = -1; }
      continue;
    }
    if (start < 0) start = i;
  }
  if (start >= 0) out.push(s.slice(start).trim());
  return out.filter(Boolean);
}

function parseAttribute(inner) {
  const text = String(inner).trim();
  const nameMatch = text.match(/^([\w:-]+)/);
  if (!nameMatch) return null;
  const name = nameMatch[1];
  const rest = text.slice(name.length).trim();
  if (!rest) return { name, op: null, value: null };
  const opMatch = rest.match(/^([*^$~|]?=)/);
  if (!opMatch) return { name, op: null, value: null };
  let raw = rest.slice(opMatch[1].length).trim();
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) raw = raw.slice(1, -1);
  return { name, op: opMatch[1], value: raw };
}

function parseCompound(compound) {
  const result = { tag: null, id: null, classes: [], attrs: [], nots: [] };
  const s = String(compound || '');
  let i = 0;
  if (s[i] === '*') i += 1;
  else if (/[A-Za-z]/.test(s[i] || '')) {
    let j = i;
    while (j < s.length && /[\w-]/.test(s[j])) j += 1;
    result.tag = s.slice(i, j).toLowerCase();
    i = j;
  }
  while (i < s.length) {
    const ch = s[i];
    if (ch === '.') {
      let j = i + 1;
      while (j < s.length && /[\w-]/.test(s[j])) j += 1;
      if (j > i + 1) result.classes.push(s.slice(i + 1, j));
      i = j;
    } else if (ch === '#') {
      let j = i + 1;
      while (j < s.length && /[\w-]/.test(s[j])) j += 1;
      result.id = s.slice(i + 1, j);
      i = j;
    } else if (ch === '[') {
      let depth = 0;
      let quote = null;
      let j = i;
      for (; j < s.length; j += 1) {
        const c = s[j];
        if (quote) { if (c === quote) quote = null; continue; }
        if (c === '"' || c === "'") { quote = c; continue; }
        if (c === '[') depth += 1;
        else if (c === ']') { depth -= 1; if (depth === 0) break; }
      }
      const attr = parseAttribute(s.slice(i + 1, j));
      if (attr) result.attrs.push(attr);
      i = j + 1;
    } else if (ch === ':') {
      let j = i + 1;
      while (j < s.length && /[\w-]/.test(s[j])) j += 1;
      const name = s.slice(i + 1, j);
      if (name === 'not' && s[j] === '(') {
        let depth = 0;
        let quote = null;
        let k = j;
        for (; k < s.length; k += 1) {
          const c = s[k];
          if (quote) { if (c === quote) quote = null; continue; }
          if (c === '"' || c === "'") { quote = c; continue; }
          if (c === '(') depth += 1;
          else if (c === ')') { depth -= 1; if (depth === 0) break; }
        }
        result.nots.push(s.slice(j + 1, k));
        i = k + 1;
      } else {
        i = j;
      }
    } else {
      i += 1;
    }
  }
  return result;
}

function getAttr(el, name) {
  if (name === 'class') return el.className;
  if (name === 'id') return el.id || (el.attrs && el.attrs.id) || null;
  if (name === 'hidden') return (el.hidden || (el.attrs && Object.prototype.hasOwnProperty.call(el.attrs, 'hidden'))) ? '' : null;
  if (el.attrs && Object.prototype.hasOwnProperty.call(el.attrs, name)) return el.attrs[name];
  return null;
}

function matchCompound(el, comp) {
  if (!el || el.nodeType !== 1) return false;
  if (comp.tag && comp.tag !== el.tagName.toLowerCase()) return false;
  if (comp.id && String(el.id || (el.attrs && el.attrs.id) || '') !== comp.id) return false;
  const classes = String(el.className || '').split(/\s+/).filter(Boolean);
  for (const cls of comp.classes) if (!classes.includes(cls)) return false;
  for (const attr of comp.attrs) {
    const actual = getAttr(el, attr.name);
    if (actual == null) return false;
    if (attr.op == null) continue;
    const value = String(actual);
    if (attr.op === '=') { if (value !== attr.value) return false; }
    else if (attr.op === '*=') { if (!value.includes(attr.value)) return false; }
    else if (attr.op === '^=') { if (!value.startsWith(attr.value)) return false; }
    else if (attr.op === '$=') { if (!value.endsWith(attr.value)) return false; }
    else if (attr.op === '~=') { if (!value.split(/\s+/).includes(attr.value)) return false; }
  }
  for (const inner of comp.nots) {
    if (matchCompound(el, parseCompound(inner))) return false;
  }
  return true;
}

function matchesSelector(el, selector) {
  for (const group of splitSelectorList(selector)) {
    const compounds = splitCompounds(group).map(parseCompound);
    if (!compounds.length) continue;
    if (!matchCompound(el, compounds[compounds.length - 1])) continue;
    let node = el.parentElement;
    let index = compounds.length - 2;
    while (index >= 0 && node) {
      if (matchCompound(node, compounds[index])) index -= 1;
      node = node.parentElement;
    }
    if (index < 0) return true;
  }
  return false;
}

function nodeList(root, includeSelf) {
  const out = [];
  const walk = (el) => {
    for (const child of el.children) {
      out.push(child);
      walk(child);
    }
  };
  if (includeSelf) out.push(root);
  walk(root);
  return out;
}

function makeElement(tag, opts = {}) {
  const hidden = !!opts.hidden;
  const el = {
    nodeType: 1,
    tagName: String(tag || 'div').toUpperCase(),
    className: opts.className || '',
    id: opts.id || '',
    attrs: { ...(opts.attrs || {}) },
    hidden,
    style: {
      display: hidden ? 'none' : 'block',
      visibility: opts.visibility || 'visible',
      opacity: opts.opacity == null ? '1' : String(opts.opacity),
    },
    innerText: opts.innerText == null ? '' : String(opts.innerText),
    textContent: opts.textContent == null ? (opts.innerText == null ? '' : String(opts.innerText)) : String(opts.textContent),
    parentElement: null,
    children: [],
    getBoundingClientRect() {
      if (this.hidden) return { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 };
      const w = opts.width == null ? 100 : Number(opts.width);
      const h = opts.height == null ? 24 : Number(opts.height);
      return { width: w, height: h, top: 0, left: 0, right: w, bottom: h };
    },
    getAttribute(name) {
      if (String(name).toLowerCase() === 'class') return this.className || null;
      if (String(name).toLowerCase() === 'id') return this.id || null;
      if (String(name).toLowerCase() === 'hidden') return this.hidden ? '' : null;
      return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
    },
    hasAttribute(name) {
      return this.getAttribute(name) != null;
    },
    append(child) {
      child.parentElement = this;
      this.children.push(child);
      return child;
    },
    querySelectorAll(selector) {
      return nodeList(this, false).filter((el) => matchesSelector(el, selector));
    },
    querySelector(selector) {
      return nodeList(this, false).find((el) => matchesSelector(el, selector)) || null;
    },
  };
  return el;
}

function buildDocument(doc) {
  const view = doc || {};
  const html = makeElement('html');
  const body = html.append(makeElement('body'));
  const sidebar = body.append(makeElement('div', { className: 'wp-s-aside-nav' }));
  // 真实页面的侧栏空态是常驻且与文件列表无关的；默认渲染，便于发现全局模糊匹配误判。
  if (view.sidebarEmpty !== false) {
    sidebar.append(makeElement('div', { className: 'wp-s-aside-nav__list-shortcut-empty', width: 16, height: 16 }));
    sidebar.append(makeElement('img', { className: 'wp-s-aside-nav__list-shortcut-empty-img', width: 16, height: 16 }));
  }
  // 兼容旧用例的“残留 loading 标志”：它属于页面其他区域，不是列表的加载遮罩。
  if (view.loading) {
    sidebar.append(makeElement('div', { className: 'legacy-loading-residue', width: 16, height: 16 }));
  }
  const main = body.append(makeElement('div', { className: 'wp-s-main' }));
  const listClass = 'wp-s-pan-list' + (view.persistentLoading === false ? '' : ' s-pan-list-loading');
  const list = main.append(makeElement('div', { className: listClass }));
  const contain = list.append(makeElement('div', { className: 'wp-s-pan-list__contain' }));
  const table = contain.append(makeElement('div', {
    className: 'wp-s-pan-table',
    attrs: view.ariaBusy ? { 'aria-busy': 'true' } : {},
  }));
  const tableBody = table.append(makeElement('div', { className: 'wp-s-pan-table__body' }));
  for (const name of Array.isArray(view.names) ? view.names : []) {
    const row = tableBody.append(makeElement('div', { className: 'wp-s-pan-table__body-row' }));
    row.append(makeElement('span', { className: 'wp-s-pan-list__file-name cursor-p', innerText: String(name) }));
  }
  for (const name of Array.isArray(view.hiddenNames) ? view.hiddenNames : []) {
    const row = tableBody.append(makeElement('div', { className: 'wp-s-pan-table__body-row', hidden: true }));
    row.append(makeElement('span', { className: 'wp-s-pan-list__file-name cursor-p', innerText: String(name), hidden: true }));
  }
  if (view.empty || view.hiddenEmpty) {
    const empty = table.append(makeElement('div', { className: 'wp-s-pan-table__empty', hidden: !!view.hiddenEmpty }));
    const mainEmpty = empty.append(makeElement('div', { className: 'wp-s-main__empty', hidden: !!view.hiddenEmpty }));
    mainEmpty.append(makeElement('div', { className: 'u-empty', hidden: !!view.hiddenEmpty }));
  }
  if (view.emptyOnlySidebar) {
    sidebar.append(makeElement('div', { className: 'wp-s-main__empty', width: 16, height: 16 }));
  }
  // 真正活动中的列表遮罩 / skeleton / aria-busy。
  if (view.activeLoading) list.append(makeElement('div', { className: 'wp-s-pan-list__loading-mask' }));
  if (view.skeleton) list.append(makeElement('div', { className: 'wp-s-pan-list__skeleton' }));
  if (view.hiddenLoading) list.append(makeElement('div', { className: 'wp-s-pan-list__loading', hidden: true }));
  // 表格/主列表之外的 file-name 相似元素不得计入文件列表。
  if (Array.isArray(view.orphanNames) && view.orphanNames.length) {
    const other = main.append(makeElement('div', { className: 'wp-s-pan-other' }));
    for (const name of view.orphanNames) {
      other.append(makeElement('div', { className: 'wp-s-pan-list__file-name cursor-p', innerText: String(name) }));
    }
  }
  if (view.upload) {
    body.append(makeElement('input', { attrs: { type: 'file', name: 'html5uploader' } }));
  }
  return { documentElement: html, body, html };
}

function makeUiPage(options = {}) {
  const views = options.views || {};
  const page = {
    views,
    currentUrl: options.initialUrl || 'about:blank',
    doc: { names: [], upload: false },
    gotoCalls: [],
    reloadCalls: [],
    uploads: [],
    clickOptions: [],
    reloadStillStale: false,
    redirect: null,
    listeners: new Map(),
    downloadEvents: 0,
    downloadSaves: 0,
    onUploadInput: null,
    pendingRender: null,
    evaluateCalls: 0,
    timeline: null,
    apiSchedule: [],
  };
  page.viewFor = (url) => clone(views[routeKey(url)] || { names: [], upload: true });
  page.apiSpecsFor = (view) => {
    const raw = view.categoryApi == null ? [] : (Array.isArray(view.categoryApi) ? view.categoryApi : [view.categoryApi]);
    return raw.map((spec) => {
      const value = Number(spec.infoCount);
      const infoCount = Number.isFinite(value) ? Math.max(0, Math.floor(value)) :
        (Array.isArray(spec.info) ? spec.info.length : 0);
      return {
        afterPolls: Number(spec.afterPolls) > 0 ? Math.floor(Number(spec.afterPolls)) : 0,
        infoCount,
        errno: spec.errno == null ? 0 : Number(spec.errno),
        httpStatus: spec.httpStatus == null ? 200 : Number(spec.httpStatus),
        category: spec.category == null ? null : String(spec.category),
        emitted: false,
      };
    });
  };
  page.setDocFromView = (url) => {
    const view = page.viewFor(url);
    page.timeline = null;
    page.evaluateCalls = 0;
    page.apiSchedule = page.apiSpecsFor(view);
    const delay = Number(view.readyAfter) || 0;
    if (Array.isArray(view.timeline) && view.timeline.length) {
      const base = { ...view };
      delete base.timeline;
      delete base.categoryApi;
      delete base.readyAfter;
      page.timeline = view.timeline.map((stage) => clone({ ...base, ...stage }));
      page.doc = clone(page.timeline[0]);
      page.pendingRender = null;
    } else if (delay > 0) {
      const { timeline, categoryApi, ...base } = view;
      page.doc = { ...clone(base), names: [], upload: false, empty: false, activeLoading: true };
      page.pendingRender = { remaining: delay, view };
    } else {
      page.doc = view;
      page.pendingRender = null;
    }
  };
  page.emitApiResponse = (spec) => {
    const current = new URL(page.currentUrl);
    const query = new URLSearchParams(current.hash.includes('?') ? current.hash.slice(current.hash.indexOf('?') + 1) : '');
    const category = spec.category == null ? (query.get('category') || '') : spec.category;
    const response = {
      url: () => 'https://pan.baidu.com/api/categorylist?category=' + encodeURIComponent(category) +
        '&num=100&page=1&order=time&desc=1&clienttype=0&app_id=250528',
      status: () => spec.httpStatus,
      ok: () => spec.httpStatus >= 200 && spec.httpStatus < 300,
      json: async () => ({
        errno: spec.errno,
        info: Array.from({ length: spec.infoCount }, (_, index) => ({ server_filename: 'api-' + String(index + 1) + '.dat' })),
      }),
    };
    for (const listener of Array.from(page.listeners.get('response') || [])) listener(response);
  };
  page.emitApiResponses = (initial) => {
    for (const spec of page.apiSchedule) {
      if (spec.emitted) continue;
      const due = initial ? spec.afterPolls === 0 : (spec.afterPolls > 0 && page.evaluateCalls >= spec.afterPolls);
      if (!due) continue;
      spec.emitted = true;
      page.emitApiResponse(spec);
    }
  };
  page.doc = { names: [], upload: false };
  if (page.currentUrl !== 'about:blank') page.setDocFromView(page.currentUrl);
  page.on = (name, fn) => {
    if (!page.listeners.has(name)) page.listeners.set(name, new Set());
    page.listeners.get(name).add(fn);
  };
  page.removeListener = (name, fn) => {
    if (page.listeners.has(name)) page.listeners.get(name).delete(fn);
  };
  page.emitDownload = () => {
    page.downloadEvents += 1;
    const download = {
      failure: async () => null,
      saveAs: async (dest) => {
        page.downloadSaves += 1;
        fs.mkdirSync(require('node:path').dirname(dest), { recursive: true });
        fs.writeFileSync(dest, 'fake-downloaded-content', 'utf8');
      },
    };
    for (const listener of Array.from(page.listeners.get('download') || [])) listener(download);
  };
  page.goto = async (url) => {
    const before = new URL(page.currentUrl === 'about:blank' ? 'https://pan.baidu.com/' : page.currentUrl);
    const raw = String(url);
    const landed = page.redirect ? String(page.redirect(raw)) : raw;
    const target = new URL(landed);
    page.currentUrl = landed;
    page.gotoCalls.push(landed);
    const sameDocument = before.protocol === 'https:' && before.origin === target.origin && before.pathname === target.pathname;
    if (!sameDocument) {
      page.setDocFromView(landed);
      page.emitApiResponses(true);
    }
    return null;
  };
  page.reload = async () => {
    page.reloadCalls.push(page.currentUrl);
    page.pendingRender = null;
    if (!page.reloadStillStale) {
      page.setDocFromView(page.currentUrl);
      page.emitApiResponses(true);
    }
    return null;
  };
  page.frame = {
    url: () => page.currentUrl,
    evaluate: async (fn, arg) => {
      if (page.timeline) {
        const index = Math.min(page.evaluateCalls, page.timeline.length - 1);
        page.doc = clone(page.timeline[index]);
      } else if (page.pendingRender) {
        page.pendingRender.remaining -= 1;
        if (page.pendingRender.remaining <= 0) {
          page.doc = clone(page.pendingRender.view);
          page.pendingRender = null;
        }
      }
      const u = new URL(page.currentUrl);
      const location = {
        href: page.currentUrl, protocol: u.protocol, hostname: u.hostname, host: u.host,
        origin: u.origin, pathname: u.pathname, search: u.search, hash: u.hash,
      };
      const dom = buildDocument(page.doc);
      const document = {
        documentElement: dom.documentElement,
        body: dom.body,
        querySelectorAll(selector) {
          return dom.documentElement.querySelectorAll(selector);
        },
        querySelector(selector) {
          return dom.documentElement.querySelector(selector);
        },
      };
      const context = vm.createContext({
        location, document, URLSearchParams, Array, Set, String, Number, Boolean, RegExp, JSON, Math, Object,
        getComputedStyle: (el) => (el && el.style ? el.style : { display: 'block', visibility: 'visible', opacity: '1' }),
      });
      const result = vm.runInContext(`(${fn.toString()})(${arg === undefined ? 'undefined' : JSON.stringify(arg)})`, context);
      page.evaluateCalls += 1;
      page.emitApiResponses(false);
      return result;
    },
  };
  page.mainFrame = () => page.frame;
  page.frames = () => [page.frame];
  page.locator = (selector) => {
    const s = String(selector);
    const isUpload = s.includes('html5uploader');
    const isMenu = s.includes('wp-s-ctx-menu');
    const isRows = s.includes('file-name');
    const visibleNames = () => (Array.isArray(page.doc.names) ? page.doc.names : []);
    return {
      first() { return this; },
      filter() { return this; },
      async count() {
        if (isUpload) return page.doc.upload ? 1 : 0;
        if (isMenu) return page.menuOpen ? 1 : 0;
        if (isRows) return visibleNames().length;
        return 0;
      },
      async evaluateAll(fn, wanted) {
        const elements = visibleNames().map((name) => ({
          innerText: name, textContent: name,
          getBoundingClientRect: () => ({ width: 100, height: 24 }),
        }));
        return vm.runInNewContext(`(${fn.toString()})(elements, wanted)`, {
          elements, wanted, getComputedStyle: () => ({ visibility: 'visible' }),
        });
      },
      nth(index) {
        return {
          click: async (opts = {}) => {
            page.clickOptions.push({ ...opts, target: 'row', index });
            if (opts.button === 'right') page.menuOpen = true;
          },
        };
      },
      async click(opts = {}) {
        page.clickOptions.push({ ...opts, target: isMenu ? 'menu' : 'other' });
        if (isMenu && page.menuOpen) page.emitDownload();
      },
      async setInputFiles(file) {
        page.uploads.push({ file, url: page.currentUrl });
        if (typeof page.onUploadInput === 'function') await page.onUploadInput(file);
      },
    };
  };
  return page;
}

module.exports = { makeUiPage, routeKey };
