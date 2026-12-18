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
        // Leaves the article; when "Exit when done" or "Repeat" is ticked.
        { text: 'Done', when: ['exitWhenDone', 'repeat'], exits: true },
      ],
    },
  };

  const KEY = 'oracleAutomator.run';
  const SETTINGS_KEY = 'oracleAutomator.settings';
  const SETTINGS = [
    { key: 'suppress', label: 'Suppress notifications', position: 'above', redWhenOn: true },
    // Greyed out while Repeat is on: Repeat always ends with "Done".
    { key: 'exitWhenDone', label: 'Exit when done', position: 'below', mutedBy: 'repeat' },
    { key: 'repeat', label: 'Batch translations', position: 'below', redWhenOn: true },
  ];
  const OPENED_KEY = 'oracleAutomator.opened';
  const MAX_REPEATS = 25;      // safety limit on translations in one repeat run
  const ID_RE = /\b(?:AR|DO)\d{3,}\b/g;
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

  // ---- Task list (the page "Done" returns to) ----------------------------
  // A row reads e.g. "… | AR12345 - Some article title | Translation | None".
  // There is one Translation task per language; all share the article's ID.
  function taskOf(row) {
    const cells = [...(row.cells || [])];
    const details = cells.find((c) => /^\s*(AR|DO)\d+\s+-/.test(c.textContent));
    const link = details?.querySelector('a');
    if (!link) return null;
    return {
      id: details.textContent.trim().match(/^(AR|DO)\d+/)[0],
      // Only the Type column counts, and only an exact "Translation".
      translation: norm(typeCell(row)?.textContent) === 'translation',
      link,
    };
  }

  // The row's cell under the "Type" heading of its section's header row.
  // No header or no Type column means no match.
  function typeCell(row) {
    let h = row.previousElementSibling;
    while (h && !h.classList.contains('header')) h = h.previousElementSibling;
    if (!h) return null;
    const i = [...h.cells].findIndex((c) => norm(c.textContent) === 'type');
    return i >= 0 ? row.cells[i] : null;
  }

  function translationTasks(id) {
    return [...document.querySelectorAll('[id=listbox] tr')]
      .map(taskOf)
      .filter((t) => t && t.id === id && t.translation && t.link.getClientRects().length);
  }

  // Which article is open: its ID on the page, or the task last opened from the
  // list in this frame.
  function lastOpened() {
    try {
      const o = JSON.parse(sessionStorage.getItem(OPENED_KEY));
      if (o && o.frame === window.name && Date.now() - o.t < 60 * 60 * 1000) return o;
    } catch {}
    return null;
  }

  // Page text skips form fields, and the article's own ID may sit in one.
  function idsOnPage() {
    const fields = [...document.querySelectorAll('input, textarea')].map((f) => f.value).join(' ');
    return new Set(`${document.title} ${document.body?.innerText || ''} ${fields}`.match(ID_RE) || []);
  }

  const RECENT = 10 * 60 * 1000;
  function articleIdOnPage() {
    const ids = idsOnPage();
    const last = lastOpened();
    if (last && (ids.size === 0 || ids.has(last.id))) return last.id;
    // The page can list related documents too, so a task opened from the list
    // in this frame a moment ago is trusted even if its ID isn't spotted here.
    if (last && Date.now() - last.t < RECENT) return last.id;
    if (ids.size === 1) return [...ids][0];
    return null;
  }

  // Remember which task gets opened from the list, and how many of its
  // translation tasks there were at that moment.
  document.addEventListener('click', (e) => {
    const row = e.target.closest?.('a')?.closest('tr');
    const task = row && taskOf(row);
    // Any task row with an ID counts, not only Translation ones: the article is
    // the same, and this is how a run knows which article is open.
    if (!task) return;
    sessionStorage.setItem(OPENED_KEY, JSON.stringify({
      id: task.id, count: translationTasks(task.id).length, frame: frameId(), t: Date.now(),
    }));
  }, true);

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
    const settings = getSettings();
    let repeat = null;
    if (settings.repeat) {
      const id = articleIdOnPage();
      if (!id) {
        const seen = [...idsOnPage()];
        const why = (seen.length ? `I see ${seen.slice(0, 5).join(', ')} on the page` : 'I see no AR/DO number on the page')
          + `; no task opened from the task list in the last 10 minutes`;
        ui.toast(`Batch translations is ticked, but I couldn’t tell which article this is (${why}). Open the task from the task list, or untick Batch translations.`, true);
        return;
      }
      const opened = lastOpened();
      repeat = { id, done: 0, lastCount: opened?.id === id ? opened.count : null };
    }
    save({ flow: flowKey, step: 0, frame: frameId(), settings, repeat });
    run();
  }

  function fail(msg) {
    clear();
    ui.status(null);
    ui.toast(`Stopped: ${msg}`, true);
  }

  // Every recorded step reloads the frame. If it doesn't, stop rather than
  // risk clicking the same "Approve" twice on a page that hasn't changed.
  async function expectReload(after) {
    const end = Date.now() + NAV_TIMEOUT;
    while (Date.now() < end) {
      if (leaving) return;
      await sleep(250);
    }
    fail(`the page didn't reload after ${after}. Check it by hand.`);
  }

  // Back on the task list after "Done": open the article's next translation task.
  async function openNext(s) {
    const r = s.repeat;
    ui.status(`Batch ${r.id}: looking for the next translation`);
    const list = await waitFor(() => document.querySelector('[id=listbox]'), STEP_TIMEOUT);
    if (!load()) return ui.status(null); // cancelled meanwhile
    if (!list) return fail(`“Done” didn't lead back to the task list. ${r.done} translated.`);
    await sleep(500); // let the rest of the list render
    const tasks = translationTasks(r.id);
    if (!tasks.length) {
      clear();
      ui.status(null);
      ui.toast(`${r.id}: all done ✓ (${r.done} translated)`);
      return;
    }
    // A finished task should leave the list. If it didn't, stop instead of
    // opening the same one again.
    if (r.lastCount != null && tasks.length >= r.lastCount) {
      return fail(`${r.id} still has ${tasks.length} translation task(s) after the last one was finished, so I stopped rather than redo it. ${r.done} translated.`);
    }
    if (r.done >= MAX_REPEATS) return fail(`reached the limit of ${MAX_REPEATS} translations in one go.`);
    save({ ...s, flow: 'TRANSLATE', step: 0, repeat: { ...r, lastCount: tasks.length } });
    clickInPage(tasks[0].link);
    return expectReload('opening the next task');
  }

  async function run() {
    const s = load();
    if (!s || s.frame !== window.name) return;
    if (s.flow === 'NEXT') return openNext(s);
    const flow = FLOWS[s.flow];
    if (!flow) return clear();

    if (s.step >= flow.steps.length) {
      clear();
      ui.status(null);
      ui.toast(`${flow.label}: done ✓`);
      return;
    }

    const step = flow.steps[s.step];
    const r = s.repeat;
    const progress = `${flow.label}${r ? ` · ${r.id} #${r.done + 1}` : ''} · step ${s.step + 1}/${flow.steps.length}`;

    if (step.when && ![].concat(step.when).some((k) => s.settings?.[k])) {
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

    if (step.exits && r) {
      // Repeat: "Done" returns this frame to the task list; carry on there.
      save({ ...s, flow: 'NEXT', step: 0, repeat: { ...r, done: r.done + 1 } });
      clickInPage(el);
      return expectReload(`“${step.text}”`);
    }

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
    return expectReload(`“${step.text}”`);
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
          .setting.muted{opacity:.45;cursor:default}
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
      const painters = [];
      const paintAll = () => painters.forEach((p) => p());
      const setting = ({ key, label, redWhenOn, mutedBy }) => {
        const row = document.createElement('label');
        row.className = 'setting';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = !!getSettings()[key];
        painters.push(() => {
          // A muted box keeps its own saved value for when it's enabled again.
          const muted = !!mutedBy && !!getSettings()[mutedBy];
          cb.disabled = muted;
          row.classList.toggle('muted', muted);
          row.classList.toggle('red', !!redWhenOn && cb.checked);
        });
        cb.onchange = () => { setSetting(key, cb.checked); paintAll(); };
        row.append(cb, label);
        return row;
      };
      const at = (pos) => (want.length ? SETTINGS.filter((x) => x.position === pos).map(setting) : []);
      buttons.replaceChildren(...at('above'), ...flowButtons, ...at('below'));
      paintAll();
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
  // Loaded at document_start so the task-list click listener is in place before
  // the list can be clicked; the rest waits for the page.
  function boot() {
    run();
    ui.refreshButtons();
    setInterval(ui.refreshButtons, 1000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
