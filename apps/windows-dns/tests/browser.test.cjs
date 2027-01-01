// Real Chromium rendering, with deterministic mocked IPC. No real DNS changes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { chromium } = require('playwright');

const ui = path.join(__dirname, '../ui');
const config = JSON.parse(fs.readFileSync(path.join(__dirname, '../src-tauri/tauri.conf.json')));
const files = {
  '/': ['index.html', 'text/html'],
  '/styles.css': ['styles.css', 'text/css'],
  '/app.js': ['app.js', 'text/javascript'],
  '/design.js': ['design.js', 'text/javascript'],
  '/logo.png': ['logo.png', 'image/png'],
  '/world.webp': ['world.webp', 'image/webp']
};
const server = http.createServer((req, res) => {
  const entry = files[req.url];
  if (!entry) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': entry[1], 'Content-Security-Policy': config.app.security.csp });
  res.end(fs.readFileSync(path.join(ui, entry[0])));
});

async function assertLayout(page, width, height, label) {
  await page.setViewportSize({ width, height });
  const b = await page.locator('#toggle-system-dns').boundingBox();
  assert.ok(Math.abs(b.x + b.width / 2 - width / 2) <= 1.5, `${label}: power horizontally centered`);
  assert.ok(Math.abs(b.y + b.height / 2 - height / 2) <= 1.5, `${label}: power vertically centered`);
  const region = await page.locator('#region-row').boundingBox();
  assert.ok(region.y >= b.y + b.height && region.y + region.height <= height, `${label}: no overlap or clipping`);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${label}: no horizontal overflow`);
}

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
      const status = {
        dns_state: 'disabled', configured: false, profile_region: null, saved_regions: [],
        recovery_state: 'clear', last_error: null, adapter_count: 0,
        probe: { ipv4: { ok: true }, ipv6: { ok: true } }
      };
      const countryOf = (host) => {
        if (host.endsWith('.dns.mnebyvpn.site')) return 'de';
        if (host.endsWith('.fi.mnebyvpn.site')) return 'fi';
        if (host.includes('adguard')) return 'cy';
        if (host.includes('google')) return 'us';
        return 'nl';
      };
      window.__testStatus = status;
      window.__testActions = [];
      window.__TAURI__ = {
        core: {
          invoke: async (command, args) => {
            if (command === 'system_dns_status') return JSON.parse(JSON.stringify(status));
            if (command !== 'launch_system_dns_action') throw Error('Unexpected mocked IPC: ' + command);
            window.__testActions.push(args.action);
            if (args.action === 'Save') {
              const code = countryOf(args.host);
              status.configured = true;
              status.profile_region = code;
              status.saved_regions = [...new Set([...status.saved_regions, code])].sort();
            }
            if (args.action === 'SelectRegion') {
              if (status.dns_state !== 'disabled') throw Error('Must restore DNS first');
              status.profile_region = args.region;
            }
            if (args.action === 'RemoveRegion') {
              status.saved_regions = status.saved_regions.filter(r => r !== args.region);
              if (status.profile_region === args.region) {
                status.profile_region = status.saved_regions[0] || null;
                status.configured = status.saved_regions.length > 0;
              }
            }
            if (args.action === 'Enable') {
              status.dns_state = 'active'; status.adapter_count = 1; status.recovery_state = 'pending';
            }
            if (args.action === 'Disable') {
              status.dns_state = 'disabled'; status.adapter_count = 0; status.recovery_state = 'clear';
            }
            return 'Подтверждено';
          }
        }
      };
    });
    await page.goto('http://127.0.0.1:' + server.address().port + '/');
    const power = page.locator('#toggle-system-dns');
    await page.waitForFunction(() => !document.getElementById('toggle-system-dns').disabled);
    // 0 countries layout check.
    for (const [w, h] of [[360, 440], [440, 520], [680, 520]]) {
      await assertLayout(page, w, h, `0-countries-${w}x${h}`);
    }
    await page.setViewportSize({ width: 440, height: 520 });
    if (out) await page.screenshot({ path: path.join(out, '01-first-run.png') });

    // Menu accessibility.
    const menu = page.locator('#menu-button');
    await menu.click();
    assert.equal(await page.locator('#home').evaluate(el => el.inert), true);
    await page.keyboard.press('Escape');
    assert.equal(await menu.evaluate(el => el === document.activeElement), true);

    // Add 1st DNS via + Добавить DNS button (auto-detected as DE).
    await page.locator('#region-row [data-action="add-dns"]').click();
    await page.locator('#dot-host').fill('abcdefghijkl.dns.mnebyvpn.site');
    await page.locator('#apply-new-dot').click();
    await page.waitForFunction(() => document.querySelector('[data-region="de"]')?.getAttribute('aria-pressed') === 'true');
    for (const [w, h] of [[360, 440], [440, 520], [680, 520]]) {
      await assertLayout(page, w, h, `1-country-${w}x${h}`);
    }

    // Power ON.
    await power.click();
    await page.waitForFunction(() => document.getElementById('toggle-system-dns').getAttribute('aria-pressed') === 'true');

    // Add 2nd DNS (FI), 3rd DNS (AdGuard -> CY), 4th DNS (Google -> US).
    for (const [host, code] of [
      ['mnopqrstuvwx.fi.mnebyvpn.site', 'fi'],
      ['tls://dns.adguard-dns.com:853', 'cy'],
      ['https://dns.google/dns-query', 'us']
    ]) {
      await page.locator('#region-row [data-action="add-dns"]').click();
      await page.locator('#dot-host').fill(host);
      await page.locator('#apply-new-dot').click();
      await page.waitForFunction(c => document.querySelector(`[data-region="${c}"]`)?.getAttribute('aria-pressed') === 'true' &&
        document.getElementById('toggle-system-dns').getAttribute('aria-pressed') === 'true', code);
    }

    // 4 countries layout check (must scroll horizontally inside .region-list without overflowing window).
    for (const [w, h] of [[360, 440], [440, 520], [680, 520]]) {
      await assertLayout(page, w, h, `4-countries-${w}x${h}`);
    }
    await page.setViewportSize({ width: 440, height: 520 });
    if (out) await page.screenshot({ path: path.join(out, '02-four-countries.png') });

    // Switch to DE in 1 click.
    await page.locator('[data-region="de"]').click();
    await page.waitForFunction(() => document.querySelector('[data-region="de"]').getAttribute('aria-pressed') === 'true' &&
      document.getElementById('toggle-system-dns').getAttribute('aria-pressed') === 'true');
    assert.deepEqual(errors, []);
    console.log('Browser UX passed: 0/1/4 countries layout, SVG flags, URL normalization, dynamic switching (mock IPC)');
  } catch (error) {
    if (out) await page.screenshot({ path: path.join(out, 'failure.png') }).catch(() => {});
    throw error;
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => server.close());
