const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const playwright = require('playwright');

const browserType = playwright[process.env.BROWSER || 'chromium'];
const key = 'dse.sidebar.order.v2';
const client = path.join(__dirname, '../lib/client.js');

async function openRail(t, { saved = [], wrapped = true, menu = true } = {}) {
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 780 }, hasTouch: true });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: `
    <style>
      nav, .host_panelEntry { display: flex }
      nav { flex-direction: column; max-height: none !important }
      .host_panelRow { flex: 1 }
    </style>
    <nav class="host_panelList">
      ${['A', 'B', 'C'].map(name => {
        const button = `<button class="host_panelRow" aria-label="${name}"><span class="host_panelTitle">${name}</span></button>`;
        return wrapped ? `<div class="host_panelEntry">${button}<button class="host_panelUnpin" aria-label="Unpin ${name}">📌</button></div>` : button;
      }).join('')}
      ${menu ? '<span class="host_moreAnchor"><button class="host_panelRow" aria-haspopup="menu">More</button></span>' : ''}
    </nav>` }));
  await page.goto('https://sidebar.test/');
  await page.evaluate(({ key, saved }) => {
    localStorage.setItem(key, JSON.stringify(saved));
    window.__ModuleLoader__ = {
      load: plugin => plugin.factory(() => ({})).apply({ slots: {}, effect: start => start() })
    };
  }, { key, saved });
  await page.addScriptTag({ path: client });
  await page.waitForSelector('nav [data-dse-ui="toggle"]', { timeout: 3000 });
  return page;
}

async function assertPairs(page, names) {
  const pairs = await page.locator('nav > .host_panelEntry').evaluateAll(entries =>
    entries.map(entry => [
      entry.querySelector('.host_panelTitle')?.textContent,
      entry.querySelector('.host_panelUnpin')?.getAttribute('aria-label')
    ]));
  assert.deepEqual(pairs, names.map(name => [name, 'Unpin ' + name]));
  assert.equal(await page.locator('nav > button:not([data-dse-ui])').count(), 0);
  assert.equal(await page.locator('nav > .host_moreAnchor:last-child').count(), 1);
}

test('restoring a saved order keeps every title with its own pin', async t => {
  const page = await openRail(t, { saved: ['C', 'A', 'B'] });
  await assertPairs(page, ['C', 'A', 'B']);
});

async function drag(page, name, target, after = false) {
  const row = label => page.locator('.host_panelRow[aria-label="' + label + '"]').first();
  const from = await row(name).boundingBox();
  const to = await row(target).boundingBox();
  await page.mouse.move(from.x + 20, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + 20, to.y + (after ? to.height - 2 : 2));
  await page.mouse.up();
}

test('dragging before a wrapped row and to the end persists the complete entries', async t => {
  const page = await openRail(t);
  await drag(page, 'C', 'A');
  await assertPairs(page, ['C', 'A', 'B']);
  await page.waitForFunction(() => !document.getAnimations().length);
  await drag(page, 'A', 'B', true);
  await assertPairs(page, ['C', 'B', 'A']);
  assert.deepEqual(await page.evaluate(key => JSON.parse(localStorage.getItem(key)), key), ['C', 'B', 'A']);
});

test('a legacy rail with bare buttons and no menu can restore and drag', async t => {
  const page = await openRail(t, { saved: ['C', 'A', 'B'], wrapped: false, menu: false });
  const rows = page.locator('nav > .host_panelRow:not([data-dse-ui])');
  assert.deepEqual(await rows.allTextContents(), ['C', 'A', 'B']);
  await page.waitForFunction(() => !document.getAnimations().length);
  await drag(page, 'A', 'B', true);
  assert.deepEqual(await rows.allTextContents(), ['C', 'B', 'A']);
});

test('folding hides pins with their titles and tapping a pin targets the same plugin', async t => {
  const page = await openRail(t, { saved: ['B', 'C', 'A'] });
  const toggle = page.locator('[data-dse-ui="toggle"]');
  await toggle.tap();
  assert.equal(await page.locator('.host_panelEntry:visible').count(), 0);
  await toggle.tap();
  await assertPairs(page, ['B', 'C', 'A']);
  await page.evaluate(() => {
    for (const pin of document.querySelectorAll('.host_panelUnpin')) {
      pin.onclick = () => pin.parentElement.remove();
    }
  });
  await page.locator('.host_panelUnpin').first().tap();
  await assertPairs(page, ['C', 'A']);
});

test('dragging a group to the end keeps equal labels in their original order', async t => {
  const page = await openRail(t);
  await page.evaluate(() => {
    const row = document.querySelector('[aria-label="A"]').parentElement;
    const second = row.cloneNode(true);
    second.querySelector('.host_panelUnpin').setAttribute('aria-label', 'Unpin A2');
    row.after(second);
  });
  await drag(page, 'A', 'C', true);
  await page.waitForFunction(() => !document.getAnimations().length);
  await drag(page, 'A', 'A', true);
  const pins = await page.locator('.host_panelUnpin').evaluateAll(nodes => nodes.map(node => node.ariaLabel));
  assert.deepEqual(pins, ['Unpin B', 'Unpin C', 'Unpin A', 'Unpin A2']);
});

test('on the touch plugins tab a short sidebar can scroll to its last pin', async t => {
  const page = await openRail(t);
  await page.evaluate(() => {
    document.documentElement.dataset.touchTab = 'plugins';
    const nav = document.querySelector('nav');
    const port = document.createElement('div');
    port.dataset.sidebarScrollport = '';
    port.style.cssText = 'height:82px; overflow-y:auto';
    nav.before(port);
    port.append(nav);
  });
  const last = page.locator('[aria-label="Unpin C"]');
  const visible = () => last.evaluate(el => {
    const r = el.getBoundingClientRect();
    return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el;
  });
  assert.equal(await visible(), false);
  if (browserType.name() === 'chromium') {
    const session = await page.context().newCDPSession(page);
    const touch = (type, y) => session.send('Input.dispatchTouchEvent', {
      type, touchPoints: y ? [{ x: 60, y }] : []
    });
    await touch('touchStart', 78);
    for (let y = 73; y > 5; y -= 5) await touch('touchMove', y);
    await touch('touchEnd');
  } else {
    await page.mouse.move(60, 64);
    await page.mouse.wheel(0, 220);
  }
  await page.waitForFunction(() => {
    const port = document.querySelector('[data-sidebar-scrollport]');
    return port.scrollTop + port.clientHeight >= port.scrollHeight - 1;
  }, null, { timeout: 1500 });
  assert.equal(await visible(), true);
});
