// Its-a-mOracle!: replays recorded click flows inside the Oracle Service Cloud frames.
// Every step reloads the frame, so progress is kept in sessionStorage and picked up
// again when the content script loads on the next page.
(() => {
  'use strict';

  // ---- Flows -------------------------------------------------------------
  // A `text` step clicks the first visible link/button whose name matches
  // (case and whitespace ignored) and expects the frame to reload.
  // A `checkbox` step sets that checkbox to the run's setting, on the same page.
  // The flow's button only shows in a frame where the first step's link is present.
  const FLOWS = {
    // Same recorded steps for documents (DO) and articles (AR).
    TRANSLATE: {
      label: 'Translate & approve',
      steps: [
        { text: 'Copy All from Source' },
        // Must come after the copy, or the copy resets it.
        { checkbox: 'Suppress subscription notifications', setting: 'suppress', label: 'Suppress notifications' },
        { text: 'Save Document' },
        { text: 'Approve' },
        { text: 'Approve' },
        // Leaves the article; only when "Exit when done" is ticked.
        { text: 'Done', when: 'exitWhenDone', exits: true },
      ],
    },
  };

  const KEY = 'oracleAutomator.run';
  const SETTINGS_KEY = 'oracleAutomator.settings';
  const SETTINGS = [
    { key: 'suppress', label: 'Suppress notifications', position: 'above', redWhenOn: true },
    { key: 'exitWhenDone', label: 'Exit when done', position: 'below' },
  ];
  const STEP_TIMEOUT = 20000; // ms to wait for a step's link to appear
  const NAV_TIMEOUT = 20000;  // ms to wait for the page to reload after a click
  const RUN_TTL = 3 * 60 * 1000;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // Compare labels with all whitespace removed: "Copy All from<br>Source" reads
  // as "Copy All fromSource" in textContent.
  const norm = (s) => (s || '').replace(/\s+/g, '').toLowerCase();

  // ---- Finding things ----------------------------------------------------
  function nameOf(el) {
    const aria = el.getAttribute('aria-label');
    if (aria) return norm(aria);
    if (el.tagName === 'INPUT') return norm(el.value || el.title);
    const alts = [...el.querySelectorAll('img[alt]')].map((i) => i.alt).join(' ');
    return norm(`${el.textContent} ${alts}`) || norm(el.title);
  }

  function findTarget(text) {
    const want = norm(text);
    const els = document.querySelectorAll('a, button, input[type=button], input[type=submit]');
    for (const el of els) {
      if (el.getClientRects().length && nameOf(el) === want) return el;
    }
    return null;
  }

  // Checkbox by its label, the text in its table cell, or aria-label.
  function findCheckbox(text) {
    const want = norm(text);
    for (const el of document.querySelectorAll('input[type=checkbox]')) {
      if (!el.getClientRects().length) continue;
      const names = [el.getAttribute('aria-label'), el.title,
        ...[...(el.labels || [])].map((l) => l.textContent),
        el.closest('td, label')?.textContent];
      if (names.some((n) => n && norm(n).includes(want))) return el;
    }
    return null;
  }

  function clickInPage(el) {
    el.setAttribute('data-oa-click', '');
    document.dispatchEvent(new CustomEvent('oracle-automator:click'));
  }

  async function waitFor(find, timeout) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const el = find();
      if (el) return el;
      await sleep(250);
    }
    return null;
  }

  // ---- Run state (survives frame reloads) --------------------------------
  function load() {
    try {
      const s = JSON.parse(sessionStorage.getItem(KEY));
      if (s && Date.now() - s.t < RUN_TTL) return s;
    } catch {}
    sessionStorage.removeItem(KEY);
    return null;
  }
  const save = (s) => sessionStorage.setItem(KEY, JSON.stringify({ ...s, t: Date.now() }));
  const clear = () => sessionStorage.removeItem(KEY);

  function getSettings() {
    try { return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}; } catch { return {}; }
  }
  const setSetting = (k, v) => localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...getSettings(), [k]: v }));

  // Several frames can share this origin (and so sessionStorage); tag the frame
  // that owns the run via window.name, which survives its navigations.
  function frameId() {
    if (!window.name) window.name = 'oa-' + Math.random().toString(36).slice(2);
    return window.name;
  }

  let leaving = false;
  addEventListener('beforeunload', () => { leaving = true; });
  addEventListener('pagehide', () => { leaving = true; });

  // ---- Runner ------------------------------------------------------------
  function start(flowKey) {
    // Settings are fixed for the run when it starts.
    save({ flow: flowKey, step: 0, frame: frameId(), settings: getSettings() });
    run();
  }

  async function run() {
    const s = load();
    if (!s || s.frame !== window.name) return;
    const flow = FLOWS[s.flow];
    if (!flow) return clear();

    if (s.step >= flow.steps.length) {
      clear();
      ui.status(null);
      ui.toast(`${flow.label}: done ✓`);
      return;
    }

    const step = flow.steps[s.step];
    const progress = `${flow.label} · step ${s.step + 1}/${flow.steps.length}`;
    const fail = (msg) => { clear(); ui.status(null); ui.toast(`Stopped: ${msg}`, true); };

    if (step.when && !s.settings?.[step.when]) {
      save({ ...s, step: s.step + 1 });
      return run();
    }

    if (step.checkbox) {
      const want = !!s.settings?.[step.setting];
      ui.status(`${progress}: ${step.label} ${want ? 'on' : 'off'}`);
      const box = await waitFor(() => findCheckbox(step.checkbox), STEP_TIMEOUT);
      if (!load()) return ui.status(null); // cancelled meanwhile
      if (!box) return fail(`couldn't find the “${step.label}” checkbox. Nothing was saved; finish this one by hand.`);
      save({ ...s, step: s.step + 1 });
      if (box.checked !== want) {
        clickInPage(box);
        await sleep(400);
        if (leaving) return; // it reloaded the page; the next step resumes there
      }
      if (box.checked !== want) return fail(`“${step.label}” wouldn't turn ${want ? 'on' : 'off'}. Nothing was saved; finish this one by hand.`);
      return run();
    }

    ui.status(`${progress}: ${step.text}`);

    const el = await waitFor(() => findTarget(step.text), STEP_TIMEOUT);
    if (!load()) return ui.status(null); // cancelled meanwhile
    if (!el) return fail(`couldn't find “${step.text}”. Finish this one by hand.`);

    if (step.exits) {
      // The frame goes away after this click, so finish the run first.
      clear();
      ui.status(null);
      ui.toast(`${flow.label}: done ✓`);
      clickInPage(el);
      return;
    }

    save({ ...s, step: s.step + 1 });
    clickInPage(el);

    // Every recorded step reloads the frame. If it doesn't, stop rather than
    // risk clicking the same "Approve" twice on a page that hasn't changed.
    const end = Date.now() + NAV_TIMEOUT;
    while (Date.now() < end) {
      if (leaving) return;
      await sleep(250);
    }
    fail(`the page didn't reload after “${step.text}”. Check it by hand.`);
  }

  // ---- UI (shadow DOM so the page's CSS can't touch it) ------------------
  const ui = (() => {
    let root, bar, buttons, statusEl;
    function mount() {
      if (root) return;
      const host = document.createElement('div');
      host.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:2147483647;';
      root = host.attachShadow({ mode: 'open' });
      root.innerHTML = `
        <style>
          .bar{display:flex;flex-direction:column;gap:6px;align-items:flex-end;font:13px -apple-system,system-ui,sans-serif}
          button{font:inherit;border:0;border-radius:6px;padding:7px 12px;cursor:pointer;
                 background:#1f6feb;color:#fff;box-shadow:0 2px 8px rgba(0,0,0,.25)}
          button.cancel{background:#6e7681}
          .status,.toast{background:#24292f;color:#fff;border-radius:6px;padding:7px 10px;
                 box-shadow:0 2px 8px rgba(0,0,0,.25);max-width:360px;display:flex;gap:8px;align-items:center}
          .toast.err{background:#cf222e}
          .buttons{display:flex;flex-direction:column;gap:6px;align-items:stretch}
          .setting{display:flex;gap:6px;align-items:center;cursor:pointer;background:#fff;color:#24292f;
                 border-radius:6px;padding:5px 10px;box-shadow:0 2px 8px rgba(0,0,0,.25)}
          .setting.red{background:#ff3b30;color:#fff}
        </style>
        <div class="bar"><div class="buttons"></div></div>`;
      bar = root.querySelector('.bar');
      buttons = root.querySelector('.buttons');
      (document.body || document.documentElement).appendChild(host);
    }

    function refreshButtons() {
      const running = !!load();
      const want = running ? [] : Object.entries(FLOWS)
        .filter(([, f]) => findTarget(f.steps[0].text))
        .map(([k]) => k);
      if (!want.length && !root) return;
      mount();
      if (buttons.dataset.flows === want.join()) return;
      buttons.dataset.flows = want.join();
      const flowButtons = want.map((k) => {
        const b = document.createElement('button');
        b.textContent = `⚡ ${FLOWS[k].label}`;
        b.onclick = () => start(k);
        return b;
      });
      const setting = ({ key, label, redWhenOn }) => {
        const row = document.createElement('label');
        row.className = 'setting';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = !!getSettings()[key];
        const paint = () => row.classList.toggle('red', !!redWhenOn && cb.checked);
        cb.onchange = () => { setSetting(key, cb.checked); paint(); };
        paint();
        row.append(cb, label);
        return row;
      };
      const at = (pos) => (want.length ? SETTINGS.filter((x) => x.position === pos).map(setting) : []);
      buttons.replaceChildren(...at('above'), ...flowButtons, ...at('below'));
    }

    function status(text) {
      if (text) mount();
      if (!root) return;
      statusEl?.remove();
      statusEl = null;
      if (!text) return;
      statusEl = document.createElement('div');
      statusEl.className = 'status';
      statusEl.textContent = text;
      const c = document.createElement('button');
      c.className = 'cancel';
      c.textContent = 'Cancel';
      c.onclick = () => { clear(); status(null); toast('Cancelled.'); };
      statusEl.appendChild(c);
      bar.prepend(statusEl);
    }

    function toast(text, isErr = false) {
      mount();
      const t = document.createElement('div');
      t.className = 'toast' + (isErr ? ' err' : '');
      t.textContent = text;
      bar.prepend(t);
      setTimeout(() => t.remove(), isErr ? 10000 : 4000);
    }

    return { refreshButtons, status, toast };
  })();

  // ---- Boot --------------------------------------------------------------
  run();
  ui.refreshButtons();
  setInterval(ui.refreshButtons, 1000);
})();
