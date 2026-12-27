'use strict';

const { EventEmitter } = require('node:events');

function response(url, body, status = 200) {
  return {
    url: () => url,
    status: () => status,
    text: async () => JSON.stringify(body),
  };
}

function unreadableResponse(url, status = 200) {
  return {
    url: () => url,
    status: () => status,
    text: async () => {
      throw new Error('Protocol error (Network.getResponseBody): No resource with given identifier found');
    },
  };
}

function fakeBrowser(script, sink = {}) {
  const browser = {
    sink,
    active: 0,
    maxActive: 0,
    async newContext() {
      browser.active++;
      browser.maxActive = Math.max(browser.maxActive, browser.active);
      let closed = false;
      const page = new EventEmitter();
      page.url = 'about:blank';
      page.fillCalls = [];
      page.typed = [];
      page.state = { href: 'about:blank', text: 'about:blank', codeInputs: 0, captcha: false };
      page.goto = async (url) => {
        page.url = url;
        page.state = { href: url, text: '', codeInputs: 0, captcha: false };
        script.goto && script.goto({ page, url, sink });
      };
      page.evaluate = async () => ({ ...page.state, href: page.state.href || page.url });
      page.locator = (selector) => ({
        selector,
        count: async () => (selector.includes('提取码') && page.state.codeInputs > 0 ? page.state.codeInputs : 0),
        first: () => ({
          count: async () => (selector.includes('提取码') && page.state.codeInputs > 0 ? page.state.codeInputs : 0),
          fill: async (value) => {
            page.fillCalls.push({ selector, value });
            page.typed.push(value);
            script.fill && script.fill({ page, value, sink });
          },
          press: async (key) => {
            if (key === 'Enter') script.submit && script.submit({ page, sink, value: page.typed[page.typed.length - 1] });
          },
        }),
      });
      const context = {
        async newPage() { return page; },
        async close() { if (!closed) { closed = true; browser.active--; sink.contextsClosed = (sink.contextsClosed || 0) + 1; } },
        page,
      };
      sink.contexts = (sink.contexts || 0) + 1;
      return context;
    },
  };
  return browser;
}

function goodScript(overrides = {}) {
  return {
    goto({ page, url }) {
      page.state = { href: url, text: '请输入提取码', codeInputs: 1, captcha: false };
      if (overrides.goto) overrides.goto({ page, url });
    },
    fill({ page }) {
      if (overrides.fill) overrides.fill({ page });
    },
    submit({ page }) {
      const value = page.typed[page.typed.length - 1];
      if (overrides.submit) return overrides.submit({ page, value });
      if (value === 'AB12') {
        page.emit('response', response('https://pan.baidu.com/share/verify?surl=x', { errno: 0 }));
        page.emit('response', response('https://pan.baidu.com/share/list?surl=x', { errno: 0, title: '/报告.pdf', list: [{ server_filename: '报告.pdf' }] }));
        page.state.text = '分享的文件：报告.pdf';
      } else {
        page.emit('response', response('https://pan.baidu.com/share/verify?surl=x', { errno: -12 }));
        page.state.text = '提取码错误，请重新输入';
      }
    },
  };
}

function opts(extra = {}) {
  let t = 0;
  return {
    timeoutMs: 300,
    pollMs: 50,
    now: () => t,
    sleep: async (ms) => { t += ms; },
    ...extra,
  };
}

module.exports = { response, unreadableResponse, fakeBrowser, goodScript, opts };
