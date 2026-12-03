// Page-side checks around acting on an element, run with the element as `this`. The Rust
// build (browser/) uses the same scripts: browser/build.rs copies each `let …JS = #"""` raw
// string here into `crate::page_js`, so both tools judge a page the same way.

import Foundation

/// Where a press on the element lands, or what is in its way. Scrolls it into view (at once,
/// then until it stops moving), then hit-tests its own root (a shadow root asks itself):
///   - the box centre when the element or a descendant is there;
///   - else a point on one of its own line boxes, the element itself first, then a
///     descendant with no separate control (link, button, …) between it and the element;
///   - a hidden input (tiny or transparent) is pressed on its face: a label of its own, or
///     the label around it / the element right after it when that is what covers it;
///   - a fixed or sticky box over part of the window: scroll the element clear of it;
///   - an open <details> menu's full-window catcher: `catcher` (pressing it only closes it);
///   - anything else in the way is a `cover`; one over (nearly) the whole window names the
///     dialog behind it and its buttons.
/// An <option> of a closed <select> answers `option` (a pick, not a press).
let locateJS = #"""
async function (o) {
  o = o || {};
  const el = this;
  if (!el.isConnected) return { gone: true };
  const doc = el.ownerDocument, win = doc.defaultView;
  if (el.tagName === 'OPTION') {
    const s = el.closest('select');
    if (s && !s.multiple && !(s.size > 1)) return { option: true };
  }
  const vw = win.innerWidth, vh = win.innerHeight;
  const root = el.getRootNode();
  const at = (x, y) => (root.elementFromPoint ? root.elementFromPoint(x, y) : doc.elementFromPoint(x, y));
  const up = (n) => n.parentElement || (n.parentNode && n.parentNode.host) || null;
  const within = (n, top) => { for (; n; n = up(n)) if (n === top) return true; return false; };
  const CONTROL = 'a[href],button,input,select,textarea,summary,[tabindex]:not([tabindex="-1"]),[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=combobox],[role=textbox],[role=slider],[contenteditable=""],[contenteditable=true]';
  const control = (n) => n.nodeType === 1 && (n.matches(CONTROL) || typeof n.onclick === 'function');
  // a control of its own between the hit `h` and `top` (neither `top` nor `except` counts)
  const separate = (h, top, except) => { for (let n = h; n && n !== top; n = up(n)) if (n !== except && control(n)) return true; return false; };
  const seen = (x, y) => x >= 0 && y >= 0 && x < vw && y < vh;
  const pointsOf = (n) => {
    const out = [];
    for (const r of n.getClientRects()) {
      if (r.width < 1 || r.height < 1) continue;
      for (const fy of [0.5, 0.25, 0.75]) for (const fx of [0.5, 0.25, 0.75, 0.1, 0.9]) {
        const x = r.left + r.width * fx, y = r.top + r.height * fy;
        if (seen(x, y)) out.push([x, y]);
      }
    }
    return out;
  };
  const inView = (r) => r.top >= 0 && r.left >= 0 && r.bottom <= vh && r.right <= vw;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const box = () => el.getBoundingClientRect();
  let b = box();
  if (!o.stay && (b.width || b.height) && !inView(b)) {
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    b = box();
    for (const ms of [50, 100, 200]) {
      await wait(ms);
      const n = box();
      const still = Math.abs(n.left - b.left) < 1 && Math.abs(n.top - b.top) < 1;
      b = n;
      if (still) break;
    }
  }
  const tiny = b.width < 4 || b.height < 4 || getComputedStyle(el).opacity === '0';
  const hidden = tiny && el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio');
  let ox = 0, oy = 0, crossFrame = false;
  for (let w = win; w !== w.top; w = w.parent) {
    const fe = w.frameElement;
    if (!fe) { crossFrame = true; break; }
    const q = fe.getBoundingClientRect(), s = getComputedStyle(fe);
    ox += q.left + parseFloat(s.borderLeftWidth) + parseFloat(s.paddingLeft);
    oy += q.top + parseFloat(s.borderTopWidth) + parseFloat(s.paddingTop);
  }
  const done = (p) => ({ x: p.x + ox, y: p.y + oy, how: p.how, crossFrame, checked: hidden && !(el.type === 'radio' && el.checked) ? el.checked : null });
  const centre = () => {
    const x = b.left + b.width / 2, y = b.top + b.height / 2;
    return { x, y, hit: b.width && b.height && seen(x, y) ? at(x, y) : null };
  };
  const find = () => {
    b = box();
    const c = centre();
    if (c.hit && within(c.hit, el)) return { x: c.x, y: c.y, how: 'centre' };
    let inside = null;
    for (const [x, y] of pointsOf(el)) {
      const h = at(x, y);
      if (h === el) return { x, y, how: 'self' };
      if (!inside && h && within(h, el) && !separate(h, el)) inside = { x, y, how: 'inside' };
    }
    return inside;
  };
  // a hidden input's face: a label of its own, or what covers it when that is its own drawing
  const face = () => {
    for (const lab of el.labels || []) {
      let q = lab.getBoundingClientRect();
      if (!q.width || !q.height) continue;
      if (!inView(q)) lab.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      for (const [x, y] of pointsOf(lab)) {
        const h = at(x, y);
        if (h === el || (h && within(h, lab) && !separate(h, lab, el))) return { x, y, how: 'label' };
      }
    }
    b = box();
    const c = centre();
    const wrap = el.closest('label'), next = el.nextElementSibling;
    if (c.hit && ((wrap && within(c.hit, wrap) && !separate(c.hit, wrap, el)) || (next && within(c.hit, next) && !separate(c.hit, next)))) return { x: c.x, y: c.y, how: 'face' };
    if (!c.hit && next && !(b.width && b.height)) {
      for (const [x, y] of pointsOf(next)) {
        const h = at(x, y);
        if (h && within(h, next) && !separate(h, next)) return { x, y, how: 'face' };
      }
    }
    return null;
  };
  const layerOf = (n) => { for (; n && n.nodeType === 1; n = up(n)) { const p = getComputedStyle(n).position; if (p === 'fixed' || p === 'sticky') return n; } return null; };
  const area = (q) => Math.max(0, Math.min(q.right, vw) - Math.max(q.left, 0)) * Math.max(0, Math.min(q.bottom, vh) - Math.max(q.top, 0));
  const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  const words = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const said = (n) => words((n.getAttribute && n.getAttribute('aria-label')) || n.innerText || n.value || n.title || '');
  const desc = (n) => {
    let s = n.tagName.toLowerCase();
    const role = n.getAttribute('role');
    if (role) s += '[role=' + role + ']';
    if (n.id) s += '#' + n.id;
    else if (typeof n.className === 'string' && n.className.trim()) s += '.' + n.className.trim().split(/\s+/).slice(0, 2).join('.');
    const t = clip(said(n), 60);
    return t ? s + ' "' + t + '"' : s;
  };
  const dialogOver = (h) => {
    const all = [...doc.querySelectorAll('dialog[open],[role=dialog],[role=alertdialog],[aria-modal="true"]')].filter((d) => {
      const q = d.getBoundingClientRect();
      return q.width > 0 && q.height > 0 && getComputedStyle(d).visibility !== 'hidden' && !within(el, d);
    });
    const d = all.find((x) => within(h, x)) || all[all.length - 1];
    if (!d) return null;
    let name = d.getAttribute('aria-label') || '';
    const by = d.getAttribute('aria-labelledby');
    if (!name && by) name = by.split(/\s+/).map((id) => (doc.getElementById(id) || {}).innerText || '').join(' ');
    if (!words(name)) { const hd = d.querySelector('h1,h2,h3,h4,h5,h6,[role=heading]'); if (hd) name = hd.innerText; }
    if (!words(name)) name = d.innerText;
    const buttons = [];
    for (const x of d.querySelectorAll('button,[role=button],a[href],input[type=button],input[type=submit]')) {
      const q = x.getBoundingClientRect();
      if (!q.width || !q.height) continue;
      const t = clip(said(x), 40);
      if (t && !buttons.includes(t)) buttons.push(t);
      if (buttons.length >= 6) break;
    }
    return { name: clip(words(name), 60), buttons };
  };

  for (let scrolled = 0; ; scrolled++) {
    const p = find() || (tiny ? face() : null);
    if (p) return done(p);
    const c = centre();
    const h = c.hit;
    if (!h) {
      if (!(b.width && b.height) || !pointsOf(el).length) return { none: true };
      return done({ x: c.x, y: c.y, how: 'centre' });
    }
    // an ancestor takes the press as it always did (an icon that lets clicks through)
    if (within(el, h)) return done({ x: c.x, y: c.y, how: 'through' });
    const q = h.getBoundingClientRect();
    const outside = c.x < q.left || c.x > q.right || c.y < q.top || c.y > q.bottom;
    if (outside && ['::before', '::after'].some((ps) => getComputedStyle(h, ps).position === 'fixed')) {
      // an open menu's click-outside catcher: only a native <summary>'s is safe to press
      if (h.tagName === 'SUMMARY' && h.parentElement && h.parentElement.open) return { catcher: { x: c.x + ox, y: c.y + oy, menu: clip(said(h), 40) } };
    }
    const layer = layerOf(h);
    const page = layer && area(layer.getBoundingClientRect()) >= 0.85 * vw * vh;
    if (layer && !page && !within(el, layer) && scrolled < 2) {
      // a box pinned over part of the window: put the element in the larger free band
      const l = layer.getBoundingClientRect();
      const above = Math.max(0, l.top), below = Math.max(0, vh - l.bottom);
      const mid = above >= below ? above / 2 : l.bottom + below / 2;
      win.scrollBy({ top: b.top + b.height / 2 - mid, behavior: 'instant' });
      await wait(50);
      continue;
    }
    return { cover: { what: desc(h), page: !!page, dialog: page ? dialogOver(h) : null } };
  }
}
"""#

/// Pick options of a native <select> (the element, an <option> of it, or something holding
/// one). Sets them through the prototype's setters, not the element's own `value`: a framework
/// that tracks the value on the element (React) would otherwise see no change and keep its
/// old choice. Then tells the page (input, change). No values: the <option> itself. No match:
/// the error lists the options there are.
let pickJS = #"""
function (vals) {
  const s = this.tagName === 'SELECT' ? this : this.tagName === 'OPTION' ? this.closest('select') : this.querySelector('select');
  if (!s) throw new Error('not a <select>');
  const opts = [...s.options];
  const words = (v) => String(v).replace(/\s+/g, ' ').trim();
  const said = (o) => words(o.label || o.textContent || '');
  let picked = [];
  if (this.tagName === 'OPTION' && !vals.length) picked = [this];
  else {
    for (const v of vals) {
      const o = opts.find((o) => o.value === v || said(o) === words(v)) || opts.find((o) => said(o).toLowerCase() === words(v).toLowerCase());
      if (o && !picked.includes(o)) picked.push(o);
    }
    if (!picked.length) {
      const all = opts.map(said).filter(Boolean);
      throw new Error('no option matches ' + vals.map((v) => JSON.stringify(v)).join(', ') + '; the options are: ' + all.slice(0, 40).map((t) => JSON.stringify(t)).join(', ') + (all.length > 40 ? ' (+' + (all.length - 40) + ' more)' : ''));
    }
    if (!s.multiple) picked = picked.slice(0, 1);
  }
  if (s.disabled) throw new Error('the list is disabled');
  const off = picked.find((o) => o.disabled || (o.parentElement && o.parentElement.tagName === 'OPTGROUP' && o.parentElement.disabled));
  if (off) throw new Error('option "' + said(off) + '" is disabled: pick another');
  const P = HTMLSelectElement.prototype;
  if (s.multiple) {
    const sel = Object.getOwnPropertyDescriptor(HTMLOptionElement.prototype, 'selected').set;
    for (const o of opts) sel.call(o, picked.includes(o));
  } else {
    Object.getOwnPropertyDescriptor(P, 'value').set.call(s, picked[0].value);
    if (s.selectedIndex !== picked[0].index) Object.getOwnPropertyDescriptor(P, 'selectedIndex').set.call(s, picked[0].index);
  }
  s.dispatchEvent(new Event('input', { bubbles: true }));
  s.dispatchEvent(new Event('change', { bubbles: true }));
  return picked.map((o) => ({ value: o.value, text: said(o) }));
}
"""#

/// What a <select> holds now (read back after a pick), or `gone` when the page replaced it.
let pickedJS = #"""
function () {
  const s = this.tagName === 'SELECT' ? this : this.tagName === 'OPTION' ? this.closest('select') : this.querySelector('select');
  if (!this.isConnected || !s || !s.isConnected) return { gone: true };
  return { now: [...s.selectedOptions].map((o) => ({ value: o.value, text: String(o.label || o.textContent || '').replace(/\s+/g, ' ').trim() })) };
}
"""#

/// Wait until the DOM has been quiet for `quiet` ms (at most `cap` ms): the page has
/// answered what was just done.
let settleJS = #"""
(quiet, cap) => new Promise((done) => {
  const t0 = performance.now();
  let last = t0;
  const mo = new MutationObserver(() => { last = performance.now(); });
  mo.observe(document.documentElement || document, { subtree: true, childList: true, characterData: true });
  const tick = () => {
    const now = performance.now();
    if (now - last >= quiet || now - t0 >= cap) { mo.disconnect(); done(Math.round(now - t0)); } else setTimeout(tick, 25);
  };
  setTimeout(tick, 25);
})
"""#

/// After typing `typed` into the element: what the field the keys reached holds (the element,
/// or the editor inside it that has focus), judged against what was typed:
///   ok      it holds the text; a whole number may gain a currency sign or ".00"
///   unsure  the field rewrote it in a way that may mean the same or not (regrouped digits,
///           "three zeros after a separator", a mask, a code with letters around it, more text)
///   bad     anything else: a dropped or added sign, a moved decimal point, a number that is
///           part of a longer one, other text
/// `set`: first put the text in with the setter of the element's own prototype and tell the
/// page (for when the keys did not take). Something that is not a field is never given a value:
/// the answer says what it shows instead. `list`: a combobox's list is open under it.
let fieldJS = #"""
function (typed, set) {
  if (!this.isConnected) return { gone: true };
  const up = (n) => n.parentElement || (n.parentNode && n.parentNode.host) || null;
  const within = (n, top) => { for (; n; n = up(n)) if (n === top) return true; return false; };
  const words = (x) => String(x).replace(/\s+/g, ' ').trim();
  const clip = (x, n) => (x.length > n ? x.slice(0, n - 1) + '…' : x);
  let a = document.activeElement;
  while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
  const f = a && a !== this && within(a, this) ? a : this;
  const setter = (n) => {
    for (let p = Object.getPrototypeOf(n); p; p = Object.getPrototypeOf(p)) {
      const d = Object.getOwnPropertyDescriptor(p, 'value');
      if (d) return d.set ? d : null;
    }
    return null;
  };
  const field = f.isContentEditable || /^(INPUT|TEXTAREA)$/.test(f.tagName) || (f.tagName.includes('-') && !!setter(f)) || Object.prototype.hasOwnProperty.call(f, 'value');
  if (!field) {
    let what = f.tagName.toLowerCase();
    if (f.getAttribute('role')) what += '[role=' + f.getAttribute('role') + ']';
    return { field: false, what, shows: clip(words(f.innerText || f.textContent || ''), 120) };
  }
  if (set && !f.isContentEditable) {
    const d = setter(f);
    if (d) {
      d.set.call(f, typed);
      f.dispatchEvent(new Event('input', { bubbles: true }));
      f.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }
  const value = f.isContentEditable ? String(f.innerText || '').replace(/\n+$/, '') : String(f.value == null ? '' : f.value);
  const password = f.tagName === 'INPUT' && f.type === 'password';
  const judge = () => {
    if (value === typed) return 'ok';
    if (password) return 'bad';
    const t = words(typed), s = words(value);
    if (s === t) return 'ok';
    if (!t || !s) return 'bad';
    // a minus (not a hyphen after letters or digits, as in SKU-12) or parentheses: negative
    const neg = (x) => /^\(.*\d.*\)$/.test(x) || /(^|[^\p{L}\p{N}])[-−]\s*[^\s\p{L}\p{N}]?\s*\d/u.test(x);
    if (/\d/.test(t) && /\d/.test(s) && neg(s) !== neg(t)) return 'bad';
    const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // t as a number of its own in x: not part of a longer one (12.50 is not in 112.50)
    const alone = (x) => new RegExp('(^|[^\\d.,])' + esc(t) + '(?:[.,]0+)?(?![\\d]|[.,]\\d)').test(x);
    if (/^\d+$/.test(t)) {
      const v = words(s.replace(/\p{Sc}/gu, ' ').replace(/(^|\s)[A-Z]{3}(?=\s|$)/g, ' '));
      if (v === t || new RegExp('^' + t + '[.,]0{1,2}$').test(v)) return 'ok';
      if (new RegExp('^' + t + '[.,]000$').test(v)) return 'unsure';
      const g = v.match(/^(\d{1,3}(?:[.,'’   ]\d{3})+)(?:[.,]0{1,2})?$/);
      if (g && g[1].replace(/\D/g, '') === t) return 'unsure';
      if (/[\p{L}#]/u.test(v) && alone(v)) return 'unsure';
      if (v.replace(/\D/g, '') === t && !/[.,]/.test(v)) return 'unsure';
      return 'bad';
    }
    // an amount with a point, comma or sign: as typed
    if (/^[\p{Sc}\s]*[-−+(]?[\p{Sc}\s]*[\d.,'’\s]*\d[\d.,'’\s]*\)?[\p{Sc}\s]*$/u.test(t)) return alone(s) ? 'ok' : 'bad';
    const lo = (x) => x.toLowerCase();
    if (lo(s) === lo(t)) return 'ok';
    const alnum = (x) => lo(x).replace(/[^\p{L}\p{N}]/gu, '');
    if (alnum(t) && alnum(s) === alnum(t)) return 'unsure';
    if (lo(s).includes(lo(t))) return 'unsure';
    return 'bad';
  };
  const box = f.matches('[role=combobox],[aria-autocomplete],[aria-controls]') ? f : f.closest('[role=combobox]');
  const list = !!box && (box.getAttribute('aria-expanded') === 'true' || f.getAttribute('aria-expanded') === 'true');
  return { field: true, value, verdict: judge(), password, list, locked: !!(f.readOnly || f.disabled) };
}
"""#
