// Real Chromium rendering, with deterministic mocked IPC. No real DNS changes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { chromium } = require('playwright');

const ui = path.join(__dirname, '../ui');
const config = JSON.parse(fs.readFileSync(path.join(__dirname, '../src-tauri/tauri.conf.json')));
const files = { '/': ['index.html', 'text/html'], '/styles.css': ['styles.css', 'text/css'],
  '/app.js': ['app.js', 'text/javascript'], '/design.js': ['design.js', 'text/javascript'],
  '/world.webp': ['world.webp', 'image/webp'] };
const server = http.createServer((req, res) => {
  const entry = files[req.url];
  if (!entry) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': entry[1], 'Content-Security-Policy': config.app.security.csp });
  res.end(fs.readFileSync(path.join(ui, entry[0])));
});

async function main() {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 460, height: 460 }, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  const out = process.env.MNEBY_UI_SCREENSHOTS;
  if (out) fs.mkdirSync(out, { recursive: true });
  try {
    await page.addInitScript(() => {
      const status = { dns_state: 'disabled', configured: false, profile_region: null, saved_regions: [],
        recovery_state: 'clear', last_error: null, adapter_count: 0,
        probe: { ipv4: { ok: true }, ipv6: { ok: true } } };
      window.__testStatus = status;
      window.__testActions = [];
      window.__TAURI__ = { core: { invoke: async (command, args) => {
        if (command === 'system_dns_status') return JSON.parse(JSON.stringify(status));
        if (command !== 'launch_system_dns_action') throw Error('Unexpected mocked IPC: ' + command);
        window.__testActions.push(args.action);
        if (args.action === 'Save') {
          status.configured = true;
          status.profile_region = args.host.endsWith('.dns.mnebyvpn.site') ? 'de' : 'fi';
          status.saved_regions = [...new Set([...status.saved_regions, status.profile_region])];
        }
        if (args.action === 'SelectGermany' || args.action === 'SelectFinland') {
          if (status.dns_state !== 'disabled') throw Error('Must restore DNS first');
          status.profile_region = args.action === 'SelectGermany' ? 'de' : 'fi';
        }
        if (args.action === 'Enable') {
          status.dns_state = 'active'; status.adapter_count = 1; status.recovery_state = 'pending';
        }
        if (args.action === 'Disable') {
          status.dns_state = 'disabled'; status.adapter_count = 0; status.recovery_state = 'clear';
        }
        return 'Подтверждено';
      } } };
    });
    await page.goto('http://127.0.0.1:' + server.address().port + '/');
    const power = page.locator('#toggle-system-dns');
    await page.waitForFunction(() => !document.getElementById('toggle-system-dns').disabled);
    const menu = page.locator('#menu-button');
    const de = page.locator('[data-region="de"]');
    const fi = page.locator('[data-region="fi"]');
    for (const [width, height] of [[360,420], [460,460], [680,500]]) {
      await page.setViewportSize({ width, height });
      const b = await power.boundingBox();
      assert.ok(Math.abs(b.x + b.width / 2 - width / 2) <= 1, 'Power must be horizontally centered');
      assert.ok(Math.abs(b.y + b.height / 2 - height / 2) <= 1, 'Power must be vertically centered');
      const region = await page.locator('.region-row').boundingBox();
      assert.ok(region.y >= b.y + b.height && region.y + region.height <= height, 'No overlap or clipping');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    }
    await page.setViewportSize({ width: 460, height: 460 });
    if (out) await page.screenshot({path: path.join(out, '01-first-run.png')});
    await menu.click();
    assert.equal(await page.locator('#home').evaluate(el => el.inert), true);
    await page.keyboard.press('Escape');
    assert.equal(await menu.evaluate(el => el === document.activeElement), true);
    await de.click();
    await page.locator('#dot-host').fill('abcdefghijkl.fi.mnebyvpn.site');
    await page.locator('#apply-new-dot').click();
    assert.equal(await page.locator('#dot-host').getAttribute('aria-invalid'), 'true');
    assert.match(await page.locator('#system-dns-message').innerText(), /ключ\.dns\.mnebyvpn\.site/);
    await page.locator('#settings-back').click();
    assert.equal(await power.isVisible(), true);
    await power.click();
    await page.locator('#dot-host').fill('abcdefghijkl.dns.mnebyvpn.site');
    await page.locator('#apply-new-dot').click();
    await page.waitForFunction(() => !document.getElementById('toggle-system-dns').disabled &&
      !document.getElementById('home').classList.contains('hidden'));
    assert.equal(await de.getAttribute('aria-pressed'), 'true');
    assert.equal(await power.evaluate(el => el === document.activeElement), true);
    await de.click();
    assert.equal(await power.isVisible(), true);
    await power.click();
    await page.waitForFunction(() => document.getElementById('toggle-system-dns').getAttribute('aria-pressed') === 'true');
    if (out) await page.screenshot({path: path.join(out, '02-connected.png')});
    await fi.click();
    await page.locator('#dot-host').fill('mnopqrstuvwx.fi.mnebyvpn.site');
    await page.locator('#apply-new-dot').click();
    await page.waitForFunction(() => document.getElementById('toggle-system-dns').getAttribute('aria-pressed') === 'true');
    assert.equal(await fi.getAttribute('aria-pressed'), 'true');
    await de.click();
    await page.waitForFunction(() => document.getElementById('toggle-system-dns').getAttribute('aria-pressed') === 'true' &&
      document.querySelector('[data-region="de"]').getAttribute('aria-pressed') === 'true');
    assert.equal(await power.isVisible(), true);
    await power.click();
    await page.waitForFunction(() => !document.getElementById('toggle-system-dns').disabled &&
      document.getElementById('toggle-system-dns').getAttribute('aria-pressed') === 'false');
    assert.deepEqual(await page.evaluate(() => window.__testActions), ['Save','Enable','Disable','Save','Enable','Disable','SelectGermany','Enable','Disable']);
    assert.equal(await de.getAttribute('aria-pressed'), 'true');
    assert.deepEqual(errors, []);
    console.log('Browser UX passed: real layout, focus, cancellation, validation, saved region, enable and disable (mock IPC)');
  } catch (error) {
    if (out) await page.screenshot({path: path.join(out, 'failure.png')}).catch(() => {});
    throw error;
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => server.close());
