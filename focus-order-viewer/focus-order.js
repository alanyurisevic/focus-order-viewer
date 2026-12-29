/* Focus Order Viewer. Run focusOrder() on any page; run it again to close it.
   The whole tool is this one function, so index.html can turn it into a bookmarklet. */
function focusOrder() {
  'use strict';
  if (window.__focusOrder) { window.__focusOrder.close(); return null; }

  const NATIVE = 'a[href],button,input:not([type=hidden]),select,textarea,iframe,audio[controls],video[controls],summary,[contenteditable]:not([contenteditable=false]),[tabindex]';
  const TEXT = {
    tabindex: 'Jumps the queue: tabindex is above 0',
    outline: 'No visible change when focused',
    caret: 'Only the text cursor shows focus',
    weak: s => `Focus is hard to see: ${ratioText(s)} contrast, aim for 3:1`,
    thin: s => `Focus indicator is thin: ${+s.seen.px.toFixed(1)}px, aim for 2px`,
    hidden: 'Focus lands on something you can’t see',
    name: 'No name for screen readers',
    back: 'Focus moves backwards on the page',
    stuck: 'Trap: Tab does not move on from here',
    loop: 'Trap: Tab loops back from here before the end',
    gap: 'Looks clickable, but Tab never reaches it'
  };
  const ratioText = s => `${(Math.floor(s.seen.ratio * 10) / 10).toFixed(1)}:1`; // round down, so 2.96 never reads as 3
  const say = (s, k) => typeof TEXT[k] === 'function' ? TEXT[k](s) : TEXT[k];
  const traps = new Map(), reached = new Set();
  let stops = [], gaps = [], busy = false, fresh = false, timer = 0, current = null, settle = null, view = 'problems';

  // ---------- Which elements take focus, and in what order ----------
  const shown = el => el.checkVisibility
    ? el.checkVisibility({ visibilityProperty: true, checkVisibilityCSS: true })
    : el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible';
  const tabAttr = el => { const n = parseInt(el.getAttribute('tabindex'), 10); return Number.isNaN(n) ? null : n; };

  function takesFocus(el) {
    if (!el.matches(NATIVE) || el.matches(':disabled') || !shown(el)) return false;
    if (el.localName === 'summary' && tabAttr(el) === null) {
      const d = el.parentElement;
      return d?.localName === 'details' && d.querySelector(':scope > summary') === el;
    }
    // A tabindex that isn't a number does nothing, so the rest of the list decides.
    return !el.hasAttribute('tabindex') || tabAttr(el) !== null || el.matches(NATIVE.replace(',[tabindex]', ''));
  }

  // Each shadow root and slot is its own scope: it is ordered inside, then placed as one item.
  function scope(elements) {
    const items = [];
    const visit = el => {
      if (el === host || el.inert) return;
      const n = tabAttr(el), at = Math.max(n ?? 0, 0);
      if (el.shadowRoot) {
        if (n !== null && n < 0) return;
        const self = takesFocus(el) && !el.shadowRoot.delegatesFocus ? [el] : [];
        items.push({ at, list: [...self, ...scope(el.shadowRoot.children)] });
        return;
      }
      if (el.localName === 'slot' && el.assignedElements().length) { items.push({ at, list: scope(el.assignedElements()) }); return; }
      if (takesFocus(el) && !(n < 0)) items.push({ at, list: [el] });
      for (const kid of el.children) visit(kid);
    };
    for (const el of elements) visit(el);
    return items.sort((a, b) => (a.at || Infinity) - (b.at || Infinity) || 0).flatMap(i => i.list);
  }

  // Tab visits one radio button per group: the chosen one, or the first.
  function oneRadioPerGroup(list) {
    const groups = [];
    for (const el of list) {
      if (el.type !== 'radio' || !el.name) continue;
      const g = groups.find(x => x.name === el.name && x.form === el.form && x.root === el.getRootNode());
      if (!g) groups.push({ name: el.name, form: el.form, root: el.getRootNode(), pick: el });
      else if (el.checked) g.pick = el;
    }
    return list.filter(el => el.type !== 'radio' || !el.name || groups.some(g => g.pick === el));
  }

  // ---------- Checks ----------
  const textOf = el => [...el.childNodes].map(n => n.nodeType === 3 ? n.data : n.nodeType !== 1 || /^(select|textarea|script|style|svg)$/.test(n.localName) ? '' : textOf(n)).join(' ');
  const label = el => {
    const byId = (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).map(id => el.getRootNode().getElementById?.(id)?.textContent || '').join(' ');
    const inside = [...el.querySelectorAll('img[alt],[aria-label],svg title')].map(x => x.getAttribute('alt') || x.getAttribute('aria-label') || x.textContent).join(' ');
    const field = /^(input|select|textarea)$/.test(el.localName);
    const button = /^(submit|reset|button)$/.test(el.type) && el.localName === 'input';
    const options = [byId, el.getAttribute('aria-label'), [...(el.labels || [])].map(textOf).join(' '), el.getAttribute('alt'),
      button ? el.value || (el.type === 'button' ? '' : el.type) : '', field || el.isContentEditable ? '' : textOf(el), inside, el.title, el.placeholder];
    return (options.find(s => s && s.trim()) || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  };
  const tagOf = el => el.localName + (el.id ? '#' + el.id : el.classList.length ? '.' + el.classList[0] : '');
  const clear = c => c === 'transparent' || /^rgba\(.*, 0\)$|\/ 0\)$/.test(c);

  // ---------- How visible is the focus indicator? ----------
  const PROPS = ['outlineStyle', 'outlineWidth', 'outlineColor', 'outlineOffset', 'boxShadow', 'backgroundColor', 'backgroundImage', 'color', 'textDecorationLine',
    'textDecorationColor', 'textDecorationThickness', 'opacity', 'transform', 'filter', 'fontWeight', 'clipPath',
    ...['Top', 'Right', 'Bottom', 'Left'].flatMap(x => [`border${x}Width`, `border${x}Color`])];

  // The element and its close neighbours, since custom checkboxes and wrappers often show focus for it.
  function look(el) {
    const near = [el, ...(el.labels || []), el.parentElement, el.nextElementSibling].filter(Boolean), out = [];
    for (const x of near) for (const pseudo of [null, '::before', '::after']) {
      const s = getComputedStyle(x, pseudo), v = { x, pseudo };
      v.off = !!pseudo && (s.content === 'none' || s.content === 'normal');
      if (!v.off) PROPS.forEach(p => { v[p] = s[p]; });
      v.ring = !v.off && s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0 && !clear(s.outlineColor);
      if (!v.ring) v.outlineStyle = v.outlineWidth = v.outlineColor = v.outlineOffset = '';
      out.push(v);
    }
    const r = el.getBoundingClientRect();
    out[0].box = [r.x, r.y, r.width, r.height].map(Math.round).join();
    return out;
  }
  const differs = (a, b) => a.off !== b.off || a.box !== b.box || PROPS.some(p => a[p] !== b[p]);

  let ink = null;
  function rgba(c) {
    const m = /^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)$/.exec(c);
    if (m) return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
    // Newer formats such as oklch(): let the browser convert them.
    ink ||= make('canvas', { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
    ink.clearRect(0, 0, 1, 1); ink.fillStyle = c; ink.fillRect(0, 0, 1, 1);
    const d = ink.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2], d[3] / 255];
  }
  const over = (top, under, strength = 1) => { const a = top[3] * strength; return [0, 1, 2].map(i => top[i] * a + under[i] * (1 - a)).concat(1); };
  const light = c => { const [r, g, b] = c.map(v => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g + .0722 * b; };
  const contrast = (a, b) => { const x = light(a), y = light(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };

  // The solid colour behind an element, or null when there is a picture or gradient.
  function behind(el) {
    const layers = [];
    for (let x = el; x; x = x.assignedSlot || x.parentElement || x.getRootNode().host) {
      const s = getComputedStyle(x), c = rgba(s.backgroundColor);
      if (s.backgroundImage !== 'none') return null;
      if (c[3] > 0) layers.push(c);
      if (c[3] === 1) break;
    }
    const scheme = getComputedStyle(document.documentElement).colorScheme;
    const dark = /dark/.test(scheme) && (!/light/.test(scheme) || matchMedia('(prefers-color-scheme: dark)').matches);
    return layers.reduceRight((under, c) => over(c, under), dark ? [18, 18, 18, 1] : [255, 255, 255, 1]);
  }

  const shadows = text => text === 'none' ? [] : text.split(/,(?![^(]*\))/).map(t => {
    const colour = t.match(/[a-z-]+\([^)]*\)|#\w+/i)?.[0] || 'transparent';
    const [x = 0, y = 0, blur = 0, spread = 0] = (t.replace(colour, '').match(/-?[\d.]+(?=px)/g) || []).map(Number);
    return { key: t.trim(), colour: rgba(colour), x, y, blur, spread, inset: /\binset\b/.test(t) };
  });

  /* Returns the clearest change as { ratio, px }, or null when it can't be measured from styles.
     Contrast compares the same spot before and after focus, as WCAG 2.4.13 does. */
  function measure(before, after) {
    let best = { ratio: 1, px: Infinity }, unclear = false, measured = false;
    const better = (ratio, px) => {
      measured = true;
      const rank = (r, p) => r < 3 ? r : p < 2 ? 100 + p : 1000 + r;
      if (rank(ratio, px) > rank(best.ratio, best.px)) best = { ratio, px };
    };
    after.forEach((b, i) => {
      const a = before[i];
      if (!a || a.x !== b.x || !differs(a, b)) return;
      if (a.off !== b.off) { unclear = true; return; }
      if (b.off) return;
      if (['opacity', 'transform', 'filter', 'clipPath', 'backgroundImage', 'fontWeight', 'box'].some(p => a[p] !== b[p])) unclear = true;
      const back = behind(b.pseudo ? b.x : b.x.assignedSlot || b.x.parentElement || b.x.getRootNode().host);
      const fill = v => back && v.backgroundImage === 'none' ? over(rgba(v.backgroundColor), back) : null;
      const was = fill(a), now = fill(b);
      let edge = 0, edgeRatio = Infinity; // lines that touch, such as a border and an outline, add up
      const line = (colour, under, px, strength) => {
        if (px <= 0) return;
        if (!under) { unclear = true; return; }
        const ratio = contrast(over(colour, under, strength), under);
        if (ratio >= 3) { edge += px; edgeRatio = Math.min(edgeRatio, ratio); } else better(ratio, px);
      };
      if (b.ring && ['outlineStyle', 'outlineWidth', 'outlineColor', 'outlineOffset'].some(p => a[p] !== b[p])) {
        const under = parseFloat(b.outlineOffset) < 0 ? was : back;
        if (b.outlineStyle === 'auto') better(21, Infinity); // the browser's own ring, drawn to stand out
        else if (a.ring && a.outlineWidth === b.outlineWidth && a.outlineOffset === b.outlineOffset && under) line(rgba(b.outlineColor), over(rgba(a.outlineColor), under), parseFloat(b.outlineWidth));
        else line(rgba(b.outlineColor), under, parseFloat(b.outlineWidth));
      }
      if (a.boxShadow !== b.boxShadow) {
        const old = shadows(a.boxShadow).map(x => x.key);
        const covered = { true: 0, false: 0 }; // earlier shadows are painted on top of later ones
        for (const x of shadows(b.boxShadow)) {
          if (x.colour[3] === 0) continue;
          const reach = x.spread + x.blur / 2 + Math.max(Math.abs(x.x), Math.abs(x.y));
          const strength = x.blur ? Math.min(1, Math.max(0, .5 + x.spread / x.blur)) : 1;
          if (!old.includes(x.key)) line(x.colour, x.inset ? was : back, reach - covered[x.inset], strength);
          if (!x.blur && x.colour[3] === 1) covered[x.inset] = Math.max(covered[x.inset], x.spread);
        }
      }
      let side = null;
      for (const d of ['Top', 'Right', 'Bottom', 'Left']) {
        const w = `border${d}Width`, c = `border${d}Color`, px = parseFloat(b[w]);
        if (!px || (a[w] === b[w] && a[c] === b[c])) continue;
        const grew = px - parseFloat(a[w]), under = was && (parseFloat(a[w]) ? over(rgba(a[c]), was) : was);
        if (!under) { unclear = true; continue; }
        const now = over(rgba(b[c]), was), ratio = grew > 0 && a[c] === b[c] ? contrast(now, was) : contrast(now, under);
        const one = { ratio, px: a[c] === b[c] ? grew : px };
        if (!side || one.ratio > side.ratio) side = one;
      }
      if (side?.px > 0) { if (side.ratio >= 3) { edge += side.px; edgeRatio = Math.min(edgeRatio, side.ratio); } else better(side.ratio, side.px); }
      if (edge) better(edgeRatio, edge);
      if (a.backgroundColor !== b.backgroundColor) { if (was && now) better(contrast(was, now), Infinity); else unclear = true; }
      if (a.color !== b.color && now) better(contrast(over(rgba(a.color), was || now), over(rgba(b.color), now)), Infinity);
      if (b.textDecorationLine !== 'none' && ['Line', 'Color', 'Thickness'].some(p => a['textDecoration' + p] !== b['textDecoration' + p])) {
        const c = now && over(rgba(b.textDecorationColor), now);
        if (!c) unclear = true;
        else if (a.textDecorationLine !== b.textDecorationLine) better(contrast(c, now), Infinity);
        else if (a.textDecorationThickness !== b.textDecorationThickness) unclear = true;
        else better(contrast(c, over(rgba(a.textDecorationColor), now)), Infinity);
      } else if (a.textDecorationLine !== b.textDecorationLine) unclear = true; // an underline that goes away
    });
    const strong = best.ratio >= 3 && best.px >= 2;
    return strong || (!unclear && measured) ? best : null;
  }

  function unseen(el) {
    const r = el.getBoundingClientRect();
    if (r.width <= 2 || r.height <= 2 || r.right + scrollX <= 0 || r.bottom + scrollY <= 0) return true;
    for (let x = el; x; x = x.parentElement || x.getRootNode().host) if (+getComputedStyle(x).opacity < 0.02) return true;
    return false;
  }

  const active = () => { let a = document.activeElement; while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement; return a; };

  // Focus every stop for a moment and compare how it looks. The page's own focus handlers are held back.
  function probe(list) {
    const was = active(), events = ['focus', 'blur', 'focusin', 'focusout'];
    const hold = e => e.stopImmediatePropagation();
    const still = new CSSStyleSheet(), roots = new Set([document, ...list.map(s => s.el.getRootNode())]);
    still.replaceSync('*,*::before,*::after{transition:none!important}');
    events.forEach(e => window.addEventListener(e, hold, true));
    try {
      roots.forEach(r => { r.adoptedStyleSheets = [...r.adoptedStyleSheets, still]; });
      if (was && was !== document.body) was.blur();
      list.forEach(s => { s.before = look(s.el); s.away = unseen(s.el); });
      for (const s of list) {
        if (s.el.localName === 'iframe') { s.focus = 'skipped'; continue; }
        s.el.focus({ preventScroll: true, focusVisible: true });
        const after = look(s.el), changed = after.length !== s.before.length || after.some((v, i) => differs(s.before[i], v));
        s.focus = !s.el.matches(':focus') ? 'unknown' : changed ? 'seen' : s.el.matches(':focus-visible') ? 'none' : 'unknown';
        if (s.away && s.el.matches(':focus')) s.lost = unseen(s.el) && !(changed && /^(checkbox|radio|file)$/.test(s.el.type));
        if (s.focus === 'seen' && !s.away) s.seen = measure(s.before, after);
        delete s.before;
        s.el.blur();
      }
      if (was && was !== document.body) was.focus({ preventScroll: true });
      else fresh = true;
    } finally {
      roots.forEach(r => { r.adoptedStyleSheets = r.adoptedStyleSheets.filter(x => x !== still); });
      events.forEach(e => window.removeEventListener(e, hold, true));
    }
  }

  const pinned = el => { for (let x = el; x; x = x.parentElement) if (/fixed|sticky/.test(getComputedStyle(x).position)) return true; return false; };
  function goesBack(a, b) {
    if (a.away || b.away || a.el.contains(b.el) || pinned(a.el) || pinned(b.el)) return false;
    const p = a.el.getBoundingClientRect(), q = b.el.getBoundingClientRect(), rtl = getComputedStyle(b.el.parentElement || b.el).direction === 'rtl';
    const overlap = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top);
    const before = rtl ? q.left >= p.right : q.right <= p.left, after = rtl ? q.right <= p.left : q.left >= p.right;
    if (overlap > Math.min(p.height, q.height) / 2) return before;
    return q.bottom <= p.top && !after; // up and across is a new column, which is fine
  }

  function findGaps(root) {
    const found = [], cursor = el => getComputedStyle(el).cursor;
    const visit = el => {
      if (el === host || el.inert || el.localName === 'label' || el.matches(NATIVE + ',:disabled,[aria-disabled=true]')) return;
      const role = /^(button|link|checkbox|switch)$/.test(el.getAttribute('role') || '');
      const pointer = cursor(el) === 'pointer' && (!el.parentElement || cursor(el.parentElement) !== 'pointer');
      if ((role || pointer || el.onclick) && el !== document.body && el !== document.documentElement && shown(el) && !el.querySelector(NATIVE + ',label')) { found.push({ el, issues: ['gap'], name: label(el) }); return; }
      for (const kid of el.shadowRoot ? [...el.shadowRoot.children, ...el.children] : el.children) visit(kid);
    };
    visit(root); return found;
  }

  function scan() {
    if (busy) return;
    busy = true;
    try {
      const modals = document.querySelectorAll('dialog:modal'), root = modals[modals.length - 1] || document.body;
      if (host.parentNode !== (modals.length ? root : document.documentElement)) (modals.length ? root : document.documentElement).append(host);
      if (host.showPopover && !host.matches(':popover-open')) host.showPopover();
      stops = oneRadioPerGroup(scope([root])).map(el => ({ el, issues: [], name: label(el) }));
      gaps = findGaps(root);
      probe(stops);
      stops.forEach((s, i) => {
        if (tabAttr(s.el) > 0) s.issues.push('tabindex');
        if (s.lost) s.issues.push('hidden');
        else if (s.focus === 'none') s.issues.push(s.el.matches('textarea,[contenteditable],input:not([type=checkbox],[type=radio],[type=button],[type=submit],[type=reset],[type=file],[type=range],[type=color],[type=image])') ? 'caret' : 'outline');
        else if (s.seen && s.seen.ratio < 3) s.issues.push('weak');
        else if (s.seen && s.seen.px < 2) s.issues.push('thin');
        if (!s.name && s.el.localName !== 'iframe') s.issues.push('name');
        if (i && !(tabAttr(stops[i - 1].el) > 0) && goesBack(stops[i - 1], s)) s.issues.push('back');
        if (traps.has(s.el)) s.issues.push(traps.get(s.el));
      });
    } finally { busy = false; }
    render();
  }

  // ---------- Following real Tab presses ----------
  function onKey(e) {
    if (e.key !== 'Tab' || e.altKey || e.ctrlKey || e.metaKey) return;
    settle?.(); // fast typing: finish the previous press first
    const from = active();
    // Browsers resume Tab from the last thing focused, which was our check. Start from the top instead.
    if (fresh && from === document.body && !e.shiftKey && stops.length) { e.preventDefault(); stops[0].el.focus({ focusVisible: true }); }
    fresh = false;
    const done = settle = () => {
      if (settle !== done) return;
      settle = null;
      if (!window.__focusOrder) return;
      const to = active(), a = stops.findIndex(s => s.el === from), b = stops.findIndex(s => s.el === to);
      if (to === document.body || host.contains(to) || host.shadowRoot.contains(to)) { current = null; render(); return; }
      if (b >= 0) { current = stops[b]; }
      const dialog = from?.closest?.('dialog,[aria-modal=true]');
      let trap = null;
      if (!e.shiftKey && a >= 0 && a < stops.length - 1 && !dialog && from.localName !== 'iframe') {
        if (to === from) trap = 'stuck';
        else if (b >= 0 && b < a && reached.has(to)) trap = 'loop';
      }
      if (trap && !traps.has(from)) { traps.set(from, trap); stops[a].issues.push(trap); }
      reached.add(to);
      if (b < 0 || stops.some(s => s.focus === 'unknown')) { scan(); current = stops.find(s => s.el === to) || null; }
      render();
    };
    setTimeout(done);
  }

  // ---------- Drawing ----------
  const make = (tag, props = {}, ...kids) => { const el = Object.assign(document.createElement(tag), props); el.append(...kids); return el; };
  const svg = (tag, at = {}) => { const el = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in at) el.setAttribute(k, at[k]); return el; };
  const host = make('focus-order-viewer'), shadow = host.attachShadow({ mode: 'open' }), css = new CSSStyleSheet();
  css.replaceSync(`
    :host{all:initial!important;position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;height:100dvh!important;max-width:none!important;max-height:none!important;margin:0!important;padding:0!important;border:0!important;background:none!important;overflow:visible!important;pointer-events:none!important;z-index:2147483647!important;display:block!important}
    *{box-sizing:border-box}
    svg{position:absolute;inset:0;width:100%;height:100%;overflow:hidden}
    #marks{position:absolute;inset:0;overflow:hidden}
    .mark{position:absolute;min-width:26px;height:26px;padding:0 6px;border-radius:13px;background:#111;color:#ffd400;border:2px solid #fff;font:700 14px/22px system-ui,sans-serif;text-align:center;translate:-9px -9px;box-shadow:0 1px 4px #0008}
    .mark.bad{background:#c8102e;color:#fff;border-radius:3px}
    .mark.now{outline:4px solid #ffd400;z-index:2}
    #panel{position:absolute;bottom:12px;right:12px;width:min(340px,calc(100% - 24px));max-height:min(480px,calc(100% - 24px));display:flex;flex-direction:column;background:#111;color:#fff;font:15px/1.4 system-ui,sans-serif;pointer-events:auto;box-shadow:0 6px 30px #0008;border:2px solid #fff}
    #panel.left{right:auto;left:12px}
    #panel.small>:not(header){display:none}
    header{background:#ffd400;color:#111;padding:8px 8px 8px 12px;display:flex;align-items:center;gap:4px}
    h2{font-size:16px;line-height:1.2;margin:0;flex:1}
    #tip{margin:0;padding:10px 12px}
    button{font:600 14px/1.2 system-ui,sans-serif;min-height:34px;padding:6px 10px;background:none;color:inherit;border:1px solid currentColor;border-radius:0;cursor:pointer}
    header button{border-color:transparent}
    button:hover{text-decoration:underline}
    button:focus-visible{outline:3px solid #4da3ff;outline-offset:1px}
    button[aria-pressed=true]{background:#fff;color:#111}
    .row{display:flex;flex-wrap:wrap;gap:6px;padding:0 12px 10px}
    ol{list-style:none;margin:0;padding:0;overflow:auto;border-top:1px solid #555;flex:1;min-height:0}
    li button{display:grid;grid-template-columns:34px minmax(0,1fr);width:100%;text-align:start;border:0;border-bottom:1px solid #3a3a3a;padding:8px 12px;font-weight:400;overflow-wrap:anywhere}
    li b{color:#ffd400}li .why{color:#ff9aa8;display:block}li .fine{color:#bbb;display:block}li p{margin:0;padding:12px}
    .foot{padding-top:10px;border-top:1px solid #555}`);
  shadow.adoptedStyleSheets = [css];
  const lines = svg('svg', { 'aria-hidden': 'true' }), marks = make('div', { id: 'marks' }), title = make('h2'), tip = make('p', { id: 'tip' }), list = make('ol');
  const btn = (text, onclick) => make('button', { type: 'button', textContent: text, onclick });
  const mode = { problems: btn('', () => { view = 'problems'; render(); }), all: btn('', () => { view = 'all'; render(); }) };
  const fold = btn('Hide', () => { const small = panel.classList.toggle('small'); fold.textContent = small ? 'Show' : 'Hide'; });
  const linesBtn = btn('Lines', () => { lines.toggleAttribute('hidden'); lines.style.display = lines.hasAttribute('hidden') ? 'none' : ''; linesBtn.setAttribute('aria-pressed', !lines.hasAttribute('hidden')); });
  linesBtn.setAttribute('aria-pressed', 'true');
  const copy = btn('Copy report', async () => {
    try { await navigator.clipboard.writeText(report()); copy.textContent = 'Copied'; } catch { copy.textContent = 'Copy was blocked'; }
    setTimeout(() => { copy.textContent = 'Copy report'; }, 1600);
  });
  marks.setAttribute('aria-hidden', 'true');
  const panel = make('section', { id: 'panel' },
    make('header', {}, title, btn('Move', () => panel.classList.toggle('left')), fold, btn('Close', () => close())),
    tip, make('div', { className: 'row' }, mode.problems, mode.all), list,
    make('div', { className: 'row foot' }, linesBtn, btn('Scan again', () => scan()), copy));
  panel.setAttribute('aria-label', 'Focus Order Viewer');
  shadow.append(lines, marks, panel);
  if (innerWidth < 600) fold.click();
  if ('popover' in host) host.setAttribute('popover', 'manual');

  const unmeasured = s => s.focus === 'seen' && !s.away && !s.seen;
  const fineText = s => s.away ? 'Appears when focused' : !s.seen ? 'Focus changes, but check by eye' : s.seen.ratio === 21 && s.seen.px === Infinity ? 'Clear focus' : `Focus contrast ${ratioText(s)}`;
  function report() {
    const out = [`Focus order: ${location.origin === 'null' ? '' : location.origin}${location.pathname}`, `${stops.length} tab stops`, ''];
    stops.forEach((s, i) => { out.push(`${i + 1}. ${s.name || '(no name)'} <${tagOf(s.el)}>`); s.issues.forEach(k => out.push(`   - ${say(s, k)}`)); });
    if (gaps.length) out.push('', 'Not reachable with Tab:', ...gaps.map(g => `- ${g.name || '(no name)'} <${tagOf(g.el)}>`));
    const open = stops.filter(s => s.focus === 'unknown').length;
    const eye = stops.flatMap((s, i) => unmeasured(s) ? [i + 1] : []);
    if (eye.length) out.push('', `Check focus by eye (couldn’t be measured): ${eye.join(', ')}`);
    if (open) out.push('', `${open} focus outlines could not be checked.`);
    return out.join('\n');
  }

  function goTo(s) {
    current = s; s.el.scrollIntoView({ block: 'center', inline: 'nearest' }); render();
  }

  function render() {
    const all = [...stops, ...gaps], bad = all.filter(s => s.issues.length), open = stops.filter(s => s.focus === 'unknown').length;
    const got = stops.filter(s => reached.has(s.el)).length;
    title.textContent = `${stops.length} tab stop${stops.length === 1 ? '' : 's'}`;
    tip.textContent = open ? `Click the page and press Tab once to check ${open} focus outline${open === 1 ? '' : 's'}.`
      : got ? `You have reached ${got} of ${stops.length} with Tab.` : 'Press Tab to walk the page. Traps show up as you go.';
    mode.problems.textContent = `Problems (${bad.length})`; mode.all.textContent = `All stops (${stops.length})`;
    for (const k in mode) mode[k].setAttribute('aria-pressed', k === view);
    const rows = view === 'all' ? stops : bad, hadFocus = shadow.activeElement?.dataset?.i;
    list.replaceChildren(...rows.map((s, i) => {
      const n = stops.indexOf(s) + 1, b = btn('', () => goTo(s));
      b.dataset.i = i;
      b.append(make('b', { textContent: n || '×' }), make('span', {}, s.name || tagOf(s.el), ...s.issues.map(k => make('span', { className: 'why', textContent: say(s, k) })), ...(view === 'all' && s.focus === 'seen' && !s.issues.includes('weak') ? [make('span', { className: 'fine', textContent: fineText(s) })] : [])));
      return make('li', {}, b);
    }));
    if (!rows.length) list.append(make('li', {}, make('p', { textContent: stops.length ? 'No problems found.' : 'Nothing on this page takes focus.' })));
    if (hadFocus !== undefined) list.querySelector(`[data-i="${hadFocus}"]`)?.focus({ preventScroll: true });
    marks.replaceChildren(...all.map((s, i) => (s.mark = make('div', { className: 'mark' + (s.issues.length ? ' bad' : '') + (s === current ? ' now' : ''), textContent: i < stops.length ? i + 1 : '×' }))));
    place();
  }

  function place() {
    const kids = [], seen = [];
    for (const s of [...stops, ...gaps]) {
      if (!s.mark) continue;
      const r = s.el.getBoundingClientRect(), on = s.el.isConnected && r.width + r.height > 0 && shown(s.el);
      s.mark.style.display = on ? '' : 'none';
      if (!on) continue;
      let x = r.left; const y = r.top;
      if (!s.away) while (seen.some(p => Math.abs(p[0] - x) < 24 && Math.abs(p[1] - y) < 20)) x += 28;
      seen.push([x, y]);
      s.at = [x + 4, y + 4]; s.mark.style.left = x + 'px'; s.mark.style.top = y + 'px';
    }
    let prev = null;
    for (const s of stops) {
      if (s.mark?.style.display === 'none' || !s.at) continue;
      if (s.away) continue; // off-screen stops would drag lines across the page
      if (prev) {
        const [a, b] = prev.at, [c, d] = s.at, mx = (a + c) / 2, my = (b + d) / 2, turn = Math.atan2(d - b, c - a) * 180 / Math.PI, red = s.issues.includes('back');
        const at = { x1: a, y1: b, x2: c, y2: d };
        kids.push(svg('line', { ...at, stroke: '#fff', 'stroke-width': 6, opacity: .85 }), svg('line', { ...at, stroke: red ? '#c8102e' : '#111', 'stroke-width': 2.5, ...(red ? { 'stroke-dasharray': '7 4' } : {}) }));
        if (Math.hypot(c - a, d - b) > 60) kids.push(svg('path', { d: 'M-6-7L8 0L-6 7Z', transform: `translate(${mx} ${my}) rotate(${turn})`, fill: red ? '#c8102e' : '#111', stroke: '#fff', 'stroke-width': 1.5 }));
      }
      prev = s;
    }
    lines.replaceChildren(...kids);
  }

  let frame = 0;
  const later = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(place); };
  const quiet = e => e.stopPropagation(); // keep the page from reacting to clicks on the panel
  ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'keydown', 'keyup'].forEach(t => host.addEventListener(t, quiet));
  const clicked = e => { if (e.target !== host) fresh = false; }; // Tab then starts where the person clicked
  window.addEventListener('pointerdown', clicked, true);
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('scroll', later, true);
  window.addEventListener('resize', later);
  function close() {
    clearInterval(timer); cancelAnimationFrame(frame);
    window.removeEventListener('pointerdown', clicked, true);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('scroll', later, true);
    window.removeEventListener('resize', later);
    host.remove(); delete window.__focusOrder;
  }
  const api = { close, scan, report, get stops() { return stops; }, get gaps() { return gaps; } };
  window.__focusOrder = api;
  try { scan(); } catch (e) { close(); throw e; }
  timer = setInterval(later, 500);
  return api;
}
if (typeof module === 'object' && module.exports) module.exports = focusOrder;
