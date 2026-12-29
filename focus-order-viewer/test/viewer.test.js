'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), path = require('path');
const { chromium } = require('playwright');
const focusOrder = require('../focus-order.js');
const RUN = `(${focusOrder})()`;
let browser;
test.before(async () => { browser = await chromium.launch(); });
test.after(() => browser.close());

async function open(body, t, options) {
  const page = await browser.newPage(options); t.after(() => page.close());
  await page.setContent(`<!DOCTYPE html><title>t</title><style>body{margin:40px}</style>${body}`);
  return page;
}
const start = page => page.evaluate(RUN + ',0');
const result = page => page.evaluate(() => ({
  stops: __focusOrder.stops.map(s => ({ id: s.el.id, issues: s.issues })), gaps: __focusOrder.gaps.map(g => g.el.id)
}));
const issues = async page => Object.fromEntries((await result(page)).stops.map(s => [s.id, s.issues]));

const TRICKY = `<a id=a href=#>a</a><a id=nohref>x</a><button id=b tabindex=2>b</button><button id=c tabindex=1>c</button><button disabled id=d>d</button>
<fieldset disabled><legend><button id=leg>leg</button></legend><input id=dis></fieldset><button id=neg tabindex=-1>n</button><div id=div tabindex=0>div</div>
<input type=radio name=r id=r1><input type=radio name=r id=r2 checked><input type=radio name=q id=q1><input type=radio name=q id=q2>
<details id=dt><summary id=s1>closed</summary><button id=in1>in</button></details><details open><summary id=s2>open</summary><button id=in2>in</button></details>
<div inert><button id=inr>x</button></div><button id=vh style="visibility:hidden">x</button><button id=dn style="display:none">x</button>
<div id=h1><button id=slotted>slotted</button><button id=lost slot=nope>lost</button></div><div id=h2 tabindex=-1></div><div id=h3 tabindex=0></div>
<div id=ce contenteditable>edit</div><button id=bad tabindex=foo>foo</button><select id=sel><option>1</select><input type=hidden id=hid><button id=z>z</button>
<script>const S=(id,html)=>document.getElementById(id).attachShadow({mode:'open'}).innerHTML=html;
S('h1','<button id=sh1>1</button><slot></slot><button id=sh2 tabindex=1>2</button>');S('h2','<button id=no>no</button>');S('h3','<button id=sh3>3</button>')</script>`;

test('predicted order matches real Tab presses', async t => {
  const page = await open(TRICKY, t);
  const real = [];
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab');
    const id = await page.evaluate(() => { let a = document.activeElement; while (a.shadowRoot?.activeElement) a = a.shadowRoot.activeElement; return a === document.body ? null : a.id; });
    if (id === null || real.includes(id)) break;
    real.push(id);
  }
  await start(page);
  assert.ok(real.length > 15);
  assert.deepEqual((await result(page)).stops.map(s => s.id), real);
});

test('finds each kind of problem and leaves good elements alone', async t => {
  const page = await open(`<style>.n{outline:none}.slow{outline:none;transition:box-shadow 1s}.slow:focus{box-shadow:0 0 0 3px red}
    .skip{position:absolute;left:-999px}.skip:focus{left:0}.rev{display:flex;flex-direction:row-reverse;justify-content:flex-end}
    .vh{position:absolute;opacity:0}.vh:focus+span{outline:2px solid red}</style>
    <a class=skip id=skip href=#>Skip</a><p><button id=ok>ok</button><p><button id=none class=n>x</button><p><input id=text class=n aria-label=t>
    <p><button id=slow class=slow>x</button><p><button id=noname></button><p><button id=img><img alt=Search></button>
    <a id=off href=# style="position:absolute;left:-999px">off</a><p><label><input id=box type=checkbox class=vh><span>Box</span></label>
    <div class=rev><button id=r1>one</button><button id=r2>two</button></div>
    <div id=fake onclick="1">Fake</div><div id=ptr style="cursor:pointer">Pointer</div><label style="cursor:pointer" for=ok>Label</label>
    <div role=button id=okrole tabindex=0 style="cursor:pointer">Fine</div>`, t);
  await start(page);
  const got = await issues(page);
  assert.deepEqual(got, { skip: [], ok: [], none: ['outline'], text: ['caret'], slow: [], noname: ['name'], img: [], off: ['hidden'], box: [], r1: [], r2: ['back'], okrole: [] });
  assert.deepEqual((await result(page)).gaps, ['fake', 'ptr']);
});

test('judges how visible the focus indicator is', async t => {
  const cases = { // css on focus -> expected issue
    strong: ['outline:2px solid #000', []], faint: ['outline:3px solid #ddd', ['weak']], thin: ['outline:1px solid #000', ['thin']],
    glow: ['box-shadow:0 0 0 4px rgba(13,110,253,.25)', ['weak']], ring: ['box-shadow:0 0 0 2px #fff,0 0 0 4px #00f', []], covered: ['box-shadow:0 0 0 3px #fff,0 0 0 4px #00f', ['thin']],
    fill: ['background:#000', []], tint: ['background:#eee', ['weak']], edge: ['border-color:#000', []], pair: ['outline:1px solid #000;border-color:#000', []],
    modern: ['outline:3px solid oklch(0.95 0.02 200)', ['weak']], under: ['text-decoration:underline', []], scale: ['transform:scale(1.2)', []], inner: ['outline:3px solid #fff;outline-offset:-4px', ['weak']]
  };
  const page = await open('<style>button{background:#fff;color:#000;border:2px solid #fff;outline:none;display:block;margin:20px}#dark{background:#000;padding:9px}#dark button:focus{outline:3px solid #fff}#pic{background:linear-gradient(red,blue)}#pic button:focus{outline:3px solid #fff}'
    + Object.entries(cases).map(([k, v]) => `#${k}:focus{${v[0]}}`).join('') + '</style>' + Object.keys(cases).map(k => `<button id=${k}>x</button>`).join('')
    + '<div id=dark><button id=ondark>x</button></div><div id=pic><button id=onpic>x</button></div>', t);
  await start(page);
  assert.deepEqual(await issues(page), { ...Object.fromEntries(Object.entries(cases).map(([k, v]) => [k, v[1]])), ondark: [], onpic: [] });
  const report = await page.evaluate(() => __focusOrder.report());
  assert.match(report, /hard to see: 1\.3:1 contrast, aim for 3:1/);
  assert.match(report, /thin: 1px, aim for 2px/);
  assert.match(report, /by eye .*: 13, 16$/m);
});

test('spots traps while tabbing, but not in dialogs', async t => {
  const page = await open(`<button id=a>a</button><textarea id=ed aria-label=e></textarea><button id=z>z</button>
    <script>ed.onkeydown=e=>{if(e.key==='Tab')e.preventDefault()}</script>`, t);
  await start(page);
  for (let i = 0; i < 3; i++) await page.keyboard.press('Tab');
  await page.waitForTimeout(50);
  assert.deepEqual((await issues(page)).ed, ['stuck']);

  const loop = await open(`<button id=a>a</button><button id=b>b</button><button id=c>c</button><script>b.onkeydown=e=>{if(e.key==='Tab'){e.preventDefault();a.focus()}}</script>`, t);
  await start(loop);
  for (let i = 0; i < 3; i++) await loop.keyboard.press('Tab');
  await loop.waitForTimeout(50);
  assert.deepEqual((await issues(loop)).b, ['loop']);

  const modal = await open('<button id=out>o</button><dialog id=d><button id=x>x</button><button id=y>y</button></dialog><script>d.showModal()</script>', t);
  await start(modal);
  const quick = await open('<button>x</button>'.repeat(30), t);
  await start(quick);
  await Promise.all(Array.from({ length: 30 }, () => quick.keyboard.press('Tab')));
  await quick.waitForTimeout(50);
  assert.match(await quick.evaluate(() => document.querySelector('focus-order-viewer').shadowRoot.querySelector('#tip').textContent), /30 of 30/);

  for (let i = 0; i < 5; i++) await modal.keyboard.press('Tab');
  assert.deepEqual(await issues(modal), { x: [], y: [] });
});

test('the first Tab starts at the top, or where the person clicked', async t => {
  const page = await open('<button id=a>a</button><p id=p>text</p><button id=b tabindex=1>b</button><button id=c>c</button>', t);
  const id = () => page.evaluate(() => document.activeElement.id);
  await start(page); await page.keyboard.press('Tab'); assert.equal(await id(), 'b');
  await start(page); await page.evaluate(() => document.activeElement.blur()); await start(page);
  await page.click('#p'); await page.keyboard.press('Tab'); assert.notEqual(await id(), 'a');
});

test('leaves the page as it was and closes when run again', async t => {
  const page = await open(`<input id=a value=hi><button id=b>b</button><script>window.log=[];for(const e of['focus','blur','focusin','focusout'])document.addEventListener(e,()=>log.push(e),true)</script>`, t);
  await page.focus('#a');
  const before = await page.evaluate(() => { log.length = 0; return document.documentElement.outerHTML; });
  await start(page);
  assert.deepEqual(await page.evaluate(() => [log.length, document.activeElement.id]), [0, 'a']);
  await start(page);
  assert.equal(await page.evaluate(() => document.documentElement.outerHTML), before);
  assert.equal(await page.evaluate(() => typeof __focusOrder + document.adoptedStyleSheets.length), 'undefined0');
});

test('works under a strict content security policy', async t => {
  const page = await browser.newPage(); t.after(() => page.close());
  const errors = []; page.on('console', m => m.type() === 'error' && errors.push(m.text()));
  await page.route('http://strict.test/', r => r.fulfill({ contentType: 'text/html', headers: { 'content-security-policy': "default-src 'none'; require-trusted-types-for 'script'" }, body: '<!DOCTYPE html><title>t</title><button id=a>a</button>' }));
  await page.goto('http://strict.test/'); await start(page);
  assert.equal((await result(page)).stops.length, 1); assert.deepEqual(errors, []);
});

test('the bookmarklet link on the site runs the tool', async t => {
  const page = await browser.newPage(); t.after(() => page.close());
  await page.route(/^https?:/, r => r.abort());
  await page.goto('file://' + path.join(__dirname, '../index.html'), { waitUntil: 'domcontentloaded' });
  const href = await page.getAttribute('#mark', 'href');
  const other = await open('<button id=a>a</button><a id=go>go</a>', t);
  await other.evaluate(h => { document.getElementById('go').href = h; }, href);
  await other.click('#go');
  await other.waitForFunction(() => window.__focusOrder);
  assert.equal((await result(other)).stops.length, 2);
});
