// Dependency-free simulated interaction test: actual frontend event handlers,
// mocked Tauri IPC, and no network or system DNS mutations.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const base = new URL('./', import.meta.url);
const html = readFileSync(new URL('index.html', base), 'utf8');
const source = readFileSync(new URL('app.js', base), 'utf8');
const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);

class Element {
  constructor(id = '', tagName = 'DIV') {
    this.id = id;
    this.tagName = tagName;
    this.value = '';
    this.disabled = false;
    this.hidden = false;
    this.textContent = '';
    this.title = '';
    this.className = '';
    this.dataset = {};
    this.listeners = {};
    this.attributes = {};
    this.style = {};
    this.children = [];
    const classes = new Set();
    this.classList = {
      add: (...names) => names.forEach(name => classes.add(name)),
      remove: (...names) => names.forEach(name => classes.delete(name)),
      contains: name => classes.has(name),
      toggle(name, force = !classes.has(name)) {
        if (force) classes.add(name); else classes.delete(name);
        return force;
      }
    };
  }
  addEventListener(name, fn) { (this.listeners[name] ??= []).push(fn); }
  async click() {
    if (this.disabled) return;
    await Promise.all((this.listeners.click || []).map(fn => fn()));
  }
  setAttribute(name, value) { this.attributes[name] = value; }
  removeAttribute(name) { delete this.attributes[name]; }
  focus() { this.focused = true; }
  querySelector() { return tabs[0]; }
  replaceChildren(...nodes) { this.children = [...nodes]; }
  append(...nodes) { this.children.push(...nodes); }
  findAll(predicate, out = []) {
    for (const child of this.children) {
      if (child && typeof child === 'object') {
        if (predicate(child)) out.push(child);
        if (typeof child.findAll === 'function') child.findAll(predicate, out);
      }
    }
    return out;
  }
}

const elements = Object.fromEntries(ids.map(id => [id, new Element(id)]));
elements['profile-saved'].hidden = true;
elements['saved-regions-list'].hidden = true;
elements['cancel-edit-profile'].hidden = true;
const tabs = ['home', 'diagnostics', 'settings'].map(tab => {
  const button = new Element('', 'BUTTON');
  button.dataset.tab = tab;
  return button;
});
elements['menu-drawer'].hidden = true;
elements['menu-scrim'].hidden = true;
const documentListeners = {};
const homeCard = new Element();
const adapterSection = new Element();
const document = {
  visibilityState: 'visible',
  addEventListener(name, fn) { documentListeners[name] = fn; },
  createElement: tag => new Element('', tag.toUpperCase()),
  createElementNS: (_ns, tag) => new Element('', tag.toUpperCase()),
  getElementById: id => elements[id] ?? null,
  querySelector: selector => ({
    '.home-dashboard': homeCard,
    '.adapter-section': adapterSection
  })[selector] ?? null,
  querySelectorAll: selector => ({
    '[data-tab]': tabs,
    '.view': [elements.home, elements.diagnostics, elements.settings]
  })[selector] || []
};

const actions = [];
const status = {
  dns_state: 'disabled',
  configured: false,
  profile_region: null,
  saved_regions: [],
  recovery_state: 'clear',
  last_error: null,
  probe: { ipv4: { ok: true }, ipv6: { ok: true } }
};
const hostToCountry = (host) => {
  if (host.includes('.dns.mnebyvpn.site')) return 'de';
  if (host.includes('.fi.mnebyvpn.site')) return 'fi';
  if (host.includes('adguard')) return 'cy';
  if (host.includes('nextdns')) return 'nl';
  if (host.includes('google')) return 'us';
  return 'xx';
};
const storedProfiles = new Map();
let statusUnavailable = false;
let commandFailure = null;
let finishUpgrade = null;
let holdTest = false;
let finishTest = null;
let statusReads = 0;
let idleTick = null;

const invoke = async (command, args = {}) => {
  if (command === 'system_dns_status') {
    statusReads += 1;
    if (statusUnavailable) throw new Error('SERVICE_DOWN');
    return { ...status, saved_regions: [...status.saved_regions] };
  }
  if (command === 'launch_system_dns_action') {
    actions.push({ ...args });
    if (commandFailure && args.action === 'Enable') throw new Error(commandFailure);
    if (args.action === 'Save') {
      const code = hostToCountry(args.host);
      storedProfiles.set(code, args.host);
      status.configured = true;
      status.profile_region = code;
      status.saved_regions = [...storedProfiles.keys()].sort();
    }
    if (args.action === 'SelectRegion') {
      assert.equal(status.dns_state, 'disabled');
      assert.ok(storedProfiles.has(args.region), 'Region must exist: ' + args.region);
      status.profile_region = args.region;
    }
    if (args.action === 'RemoveRegion') {
      assert.equal(status.dns_state, 'disabled');
      storedProfiles.delete(args.region);
      status.saved_regions = [...storedProfiles.keys()].sort();
      if (status.profile_region === args.region) {
        status.profile_region = status.saved_regions[0] || null;
        status.configured = status.saved_regions.length > 0;
      }
    }
    if (args.action === 'Enable') status.dns_state = 'active';
    if (args.action === 'Disable' || args.action === 'Repair') status.dns_state = 'disabled';
    if (args.action === 'TestSaved' && holdTest) {
      return new Promise(resolve => { finishTest = resolve; });
    }
    if (args.action === 'Upgrade') {
      return new Promise(resolve => { finishUpgrade = resolve; });
    }
    return 'Подтверждено';
  }
  if (command === 'inspect_compatibility') {
    assert.equal(args.host, 'youtube.com');
    const answer = ip => ({ ok: true, data: [ip] });
    const missing = { ok: false, data: [] };
    return {
      adapters: [
        { name: 'Ethernet', likely_physical: true, is_tunnel: false, dns_ipv4: ['127.0.0.1'], dns_ipv6: ['::1'] },
        { name: 'VPN', likely_physical: false, is_tunnel: true, dns_ipv4: ['192.0.2.53'], dns_ipv6: [] }
      ],
      nrpt: { ok: true, count: 1 },
      routes: { ok: true, data: [{ family: 'IPv4', alias: 'VPN', metric: 5 }] },
      browser: { chrome_machine: 'secure', chrome_user: 'unset', edge_machine: 'unset', edge_user: 'unknown' },
      queries: {
        cached_a: missing, cached_aaaa: missing,
        system_a: answer('192.0.2.2'), system_aaaa: missing,
        local_a: answer('192.0.2.3'), local_aaaa: missing
      }
    };
  }
  if (command === 'inspect_dns') {
    return {
      local: { ipv4: { ok: true, latency_ms: 8 }, ipv6: { ok: true, latency_ms: 9 } },
      service: { recovery_state: 'clear' }
    };
  }
  throw new Error('Unexpected IPC command: ' + command);
};

const window = {
  __TAURI__: { core: { invoke } },
  setTimeout: (fn, ms = 0) => (ms >= 3000 ? 99 : (Promise.resolve().then(fn), 1)),
  clearTimeout: () => {},
  setInterval: (fn, ms) => { assert.equal(ms, 5000); idleTick = fn; return 1; },
  addEventListener() {}
};

runInNewContext(source, { document, window, console, Promise, Intl }, { timeout: 3000 });
async function flush() {
  for (let i = 0; i < 30; i++) await Promise.resolve();
}
const regionButton = (code) =>
  elements['region-row'].findAll(el => el.dataset?.region === code)[0];
const addDnsButton = () =>
  elements['region-row'].findAll(el => el.dataset?.action === 'add-dns')[0];

await flush();
assert.equal(elements['home-summary'].textContent, 'Выключен');
assert.ok(addDnsButton(), 'Empty Home screen must show Add DNS button');
assert.ok(addDnsButton().findAll(el => el.textContent === 'Добавить DNS').length === 1);

// Menu opens and closes with Escape and close button.
await elements['menu-button'].click();
assert.equal(elements['menu-drawer'].hidden, false);
assert.equal(elements.home.inert, true);
assert.equal(elements['menu-button'].attributes['aria-expanded'], 'true');
documentListeners.keydown({ key: 'Escape' });
assert.equal(elements['menu-drawer'].hidden, true);
assert.equal(elements.home.inert, false);
assert.equal(elements['menu-button'].focused, true);
assert.equal(homeCard.classList.contains('is-active'), false);
await elements['menu-button'].click();
assert.equal(elements['menu-drawer'].hidden, false);
await elements['close-menu-button'].click();
assert.equal(elements['menu-drawer'].hidden, true);
assert.equal(elements['menu-button'].focused, true);

// Floating brandbar is visible only on Home.
assert.equal(elements['brandbar'].hidden, false);
await tabs[1].click(); // diagnostics
assert.equal(elements['brandbar'].hidden, true);
await elements['diagnostics-back'].click();
assert.equal(elements['brandbar'].hidden, false);

// First click on power opens DNS input without enabling DNS.
await elements['toggle-system-dns'].click();
await flush();
assert.ok(elements['dot-host'].focused);
assert.equal(actions.length, 0);

// Accepts ANY DNS link (not just MNEBY template) and auto-detects country.
elements['dot-host'].value = 'tls://dns.adguard-dns.com:853';
await elements['apply-new-dot'].click();
await flush();
assert.deepEqual(actions.map(a => a.action), ['Save']);
assert.equal(actions[0].host, 'dns.adguard-dns.com');
assert.equal(status.profile_region, 'cy');
assert.equal(elements['home'].classList.contains('hidden'), false);
assert.ok(regionButton('cy'), 'Detected country CY must appear on Home');
assert.equal(regionButton('cy').attributes['aria-pressed'], 'true');
assert.ok(addDnsButton(), '+ button must appear alongside saved country');

// Rejects unsupported URL scheme / non-standard port.
const beforeBad = actions.length;
await addDnsButton().click();
elements['dot-host'].value = 'ftp://bad.example.com';
await elements['apply-new-dot'].click();
assert.equal(actions.length, beforeBad);
elements['dot-host'].value = 'dns.example.com:9999';
await elements['apply-new-dot'].click();
assert.equal(actions.length, beforeBad);
assert.equal(elements['dot-host'].attributes['aria-invalid'], 'true');

// Cancel returns home without losing saved profile.
await elements['settings-back'].click();
assert.equal(elements['home'].classList.contains('hidden'), false);
assert.equal(regionButton('cy').attributes['aria-pressed'], 'true');

// Failed enable remains visible after idle refresh.
commandFailure = 'TEST_ENABLE_FAILURE';
await elements['toggle-system-dns'].click();
await flush();
assert.ok(elements['home-action-hint'].textContent.includes('TEST_ENABLE_FAILURE'));
await idleTick();
assert.ok(elements['home-action-hint'].textContent.includes('TEST_ENABLE_FAILURE'));
commandFailure = null;

// Power on activates saved profile and lights glow only when healthy.
await elements['toggle-system-dns'].click();
await flush();
assert.equal(status.dns_state, 'active');
assert.equal(homeCard.classList.contains('is-active'), true);
status.probe.ipv4.ok = false;
await idleTick();
assert.equal(homeCard.classList.contains('is-active'), false);
status.probe.ipv4.ok = true;
await idleTick();
assert.equal(homeCard.classList.contains('is-active'), true);

// Add a second DNS (https:// DoH-style link) while connected -> disables, saves, re-enables.
const beforeAddSecond = actions.length;
await addDnsButton().click();
elements['dot-host'].value = 'https://dns.google/dns-query';
await elements['apply-new-dot'].click();
await flush();
assert.deepEqual(actions.slice(beforeAddSecond).map(a => a.action), ['Disable', 'Save', 'Enable']);
assert.equal(status.profile_region, 'us');
assert.deepEqual(status.saved_regions, ['cy', 'us']);
assert.equal(status.dns_state, 'active');

// Add a third DNS (MNEBY FI zone) and switch back to CY in 1 click.
await addDnsButton().click();
elements['dot-host'].value = 'mnopqrstuvwx.fi.mnebyvpn.site';
await elements['apply-new-dot'].click();
await flush();
assert.deepEqual(status.saved_regions, ['cy', 'fi', 'us']);
const beforeSwitch = actions.length;
await regionButton('cy').click();
await flush();
assert.deepEqual(actions.slice(beforeSwitch).map(a => a.action), ['Disable', 'SelectRegion', 'Enable']);
assert.equal(actions.slice(beforeSwitch)[1].region, 'cy');
assert.equal(status.profile_region, 'cy');
assert.equal(status.dns_state, 'active');

// Saved-profile test must serialize with power button.
holdTest = true;
const testInFlight = elements['run-all-tests'].click();
await flush();
assert.equal(elements['toggle-system-dns'].disabled, true);
finishTest('Подтверждено');
await testInFlight;
holdTest = false;
assert.equal(elements['toggle-system-dns'].disabled, false);

// Power off and remove one saved country from Settings (2-step confirmation).
await elements['toggle-system-dns'].click();
await flush();
assert.equal(status.dns_state, 'disabled');
const removeCyBtn = () => elements['saved-regions-list'].findAll(el => el.className.startsWith('saved-region-remove'))[0];
assert.ok(removeCyBtn(), 'Remove button must be rendered in Settings');
const beforeConfirm = actions.length;
await removeCyBtn().click();
await flush();
assert.equal(actions.length, beforeConfirm, 'First click must arm inline confirmation without deleting');
assert.equal(removeCyBtn().textContent, 'Удалить?');
await removeCyBtn().click();
await flush();
assert.deepEqual(status.saved_regions, ['fi', 'us']);
assert.equal(regionButton('cy'), undefined);

// Long-running upgrade locks power action.
const beforeUpgrade = actions.length;
const upgrading = elements['upgrade-system-service'].click();
await flush();
assert.equal(elements['toggle-system-dns'].disabled, true);
finishUpgrade('Обновлено');
await upgrading;
await flush();
assert.equal(actions.length, beforeUpgrade + 1);
assert.equal(elements['toggle-system-dns'].disabled, false);

// Unavailable status pipe still allows guarded upgrade and warns on unverified recovery.
statusUnavailable = true;
await idleTick();
await elements['restore-system-dns'].click();
await flush();
assert.ok(elements['system-dns-message'].textContent.includes('не подтверждено'));

// Compatibility check works cleanly.
elements['check-domain'].value = 'youtube.com';
await elements['check-compatibility'].click();
const compatibility = elements['compatibility-result'].textContent;
assert.ok(compatibility.includes('туннели: 1'));
assert.ok(compatibility.includes('NRPT: 1'));
assert.ok(compatibility.includes('Windows DNS A: 192.0.2.2'));
assert.equal(elements['check-compatibility'].disabled, false);

console.log('Flow test OK: dynamic countries, arbitrary DNS links, auto-detection, switching, removal, upgrade and recovery');
