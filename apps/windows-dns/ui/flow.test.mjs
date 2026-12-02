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
  constructor(id = '') {
    this.id = id;
    this.value = '';
    this.disabled = false;
    this.hidden = false;
    this.textContent = '';
    this.title = '';
    this.dataset = {};
    this.listeners = {};
    this.attributes = {};
    this.style = {};
    const classes = new Set();
    this.classList = { add: (...names) => names.forEach(name => classes.add(name)),
      remove: (...names) => names.forEach(name => classes.delete(name)),
      contains: name => classes.has(name),
      toggle(name, force = !classes.has(name)) {
        if (force) classes.add(name); else classes.delete(name);
        return force;
      } };
  }
  addEventListener(name, fn) { (this.listeners[name] ??= []).push(fn); }
  async click() { await Promise.all((this.listeners.click || []).map(fn => fn())); }
  setAttribute(name, value) { this.attributes[name] = value; }
  removeAttribute(name) { delete this.attributes[name]; }
  focus() { this.focused = true; }
  querySelector() { return tabs[0]; }
  replaceChildren() {}
  append() {}
}
const elements = Object.fromEntries(ids.map(id => [id, new Element(id)]));
elements['profile-saved'].hidden = true;
const tabs = ['home', 'diagnostics', 'settings'].map(tab => {
  const button = new Element();
  button.dataset.tab = tab;
  return button;
});
const regionButtons = ['de', 'fi'].map(region => {
  const button = new Element(); button.dataset.region = region; return button;
});
elements['menu-drawer'].hidden = true;
elements['menu-scrim'].hidden = true;
const documentListeners = {};
const homeCard = new Element();
const adapterSection = new Element();
const document = {
  visibilityState: 'visible',
  addEventListener(name, fn) { documentListeners[name] = fn; },
  getElementById: id => elements[id] ?? null,
  querySelector: selector => ({
    '.home-dashboard': homeCard,
    '.adapter-section': adapterSection
  })[selector] ?? null,
  querySelectorAll: selector => ({
    '[data-tab]': tabs,
    '[data-region]': regionButtons,
    '.view': [elements.home, elements.diagnostics, elements.settings]
  })[selector] || []
};
const actions = [];
const status = { dns_state: 'disabled', configured: false, recovery_state: 'clear', last_error: null, probe: { ipv4: { ok: true }, ipv6: { ok: true } } };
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
    return { ...status };
  }
  if (command === 'launch_system_dns_action') {
    actions.push({ ...args });
    if (commandFailure && args.action === 'Enable') throw new Error(commandFailure);
    if (args.action === 'Save') {
      status.configured = true;
      status.profile_region = args.host.endsWith('.dns.mnebyvpn.site') ? 'de' : args.host.endsWith('.fi.mnebyvpn.site') ? 'fi' : null;
      status.saved_regions = [...new Set([...(status.saved_regions || []), status.profile_region].filter(Boolean))];
    }
    if (args.action === 'SelectGermany' || args.action === 'SelectFinland') {
      assert.equal(status.dns_state, 'disabled');
      status.profile_region = args.action === 'SelectGermany' ? 'de' : 'fi';
      assert.ok(status.saved_regions.includes(status.profile_region));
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
      adapters: [{ name: 'Ethernet', likely_physical: true, is_tunnel: false, dns_ipv4: ['127.0.0.1'], dns_ipv6: ['::1'] },
        { name: 'VPN', likely_physical: false, is_tunnel: true, dns_ipv4: ['192.0.2.53'], dns_ipv6: [] }],
      nrpt: { ok: true, count: 1 },
      routes: { ok: true, data: [{ family: 'IPv4', alias: 'VPN', metric: 5 }] },
      browser: { chrome_machine: 'secure', chrome_user: 'unset', edge_machine: 'unset', edge_user: 'unknown' },
      queries: { cached_a: missing, cached_aaaa: missing, system_a: answer('192.0.2.2'), system_aaaa: missing,
        local_a: answer('192.0.2.3'), local_aaaa: missing }
    };
  }
  if (command === 'inspect_dns') {
    return {
      local: {
        ipv4: { ok: true, latency_ms: 8 },
        ipv6: { ok: true, latency_ms: 9 }
      },
      service: { recovery_state: 'clear' }
    };
  }
  throw new Error('Unexpected IPC command: ' + command);
};
const window = {
  __TAURI__: { core: { invoke } },
  setTimeout: fn => Promise.resolve().then(fn),
  setInterval: (fn, ms) => { assert.equal(ms, 5000); idleTick = fn; return 1; },
  addEventListener() {}
};
runInNewContext(source, { document, window, console, Promise }, { timeout: 3000 });
async function flush() {
  for (let i = 0; i < 30; i++) await Promise.resolve();
}
await flush();
assert.equal(elements['home-summary'].textContent, 'Выключен');

// The menu is closed initially, opens, and closes with Escape.
await elements['menu-button'].click();
assert.equal(elements['menu-drawer'].hidden, false);
assert.equal(elements.home.inert, true);
assert.equal(elements['menu-button'].attributes['aria-expanded'], 'true');
documentListeners.keydown({ key: 'Escape' });
assert.equal(elements['menu-drawer'].hidden, true);
assert.equal(elements.home.inert, false);
assert.equal(elements['menu-button'].attributes['aria-expanded'], 'false');
assert.equal(elements['menu-button'].focused, true);
assert.equal(homeCard.classList.contains('is-active'), false);

// First click opens the only input, without silently enabling DNS.
await elements['toggle-system-dns'].click();
await flush();
assert.ok(elements['dot-host'].focused, 'First-time user should land on DNS input');
assert.equal(actions.length, 0, 'Home must not enable an unsaved address');

// Saving stores the profile but leaves system DNS disabled.
elements['dot-host'].value = 'user.dns.example.net';
await elements['apply-new-dot'].click();
await flush();
assert.deepEqual(actions.map(action => action.action), ['Save']);
assert.equal(status.dns_state, 'disabled');
assert.equal(elements['profile-saved'].hidden, false);
assert.equal(elements['profile-editor'].hidden, true);
assert.equal(elements['dot-host'].value, '', 'Personal host should not remain in the form');
assert.equal(elements['home'].classList.contains('hidden'), false, 'First-run save returns directly home');
assert.equal(elements['toggle-system-dns'].focused, true);

// A failed real IPC command must remain visible after idle status refresh.
commandFailure = 'TEST_ENABLE_FAILURE';
await elements['toggle-system-dns'].click();
await flush();
assert.ok(elements['home-action-hint'].textContent.includes('TEST_ENABLE_FAILURE'));
await idleTick();
assert.ok(elements['home-action-hint'].textContent.includes('TEST_ENABLE_FAILURE'), 'Do not erase a connection failure during periodic refresh');
commandFailure = null;

// A single Home click now activates the saved profile.
await elements['toggle-system-dns'].click();
await flush();
assert.equal(actions.at(-1).action, 'Enable');
assert.equal(actions.at(-1).host, null);
assert.equal(status.dns_state, 'active');
assert.equal(homeCard.classList.contains('is-active'), true, 'Glow requires confirmed healthy DNS');
status.probe.ipv4.ok = false;
await idleTick();
assert.equal(homeCard.classList.contains('is-active'), false, 'Failed probe must turn glow off');
status.probe.ipv4.ok = true;
await idleTick();
assert.equal(homeCard.classList.contains('is-active'), true);
status.recovery_state = 'pending';
await idleTick();
assert.equal(elements['system-dns-message'].textContent, '', 'Active backups are normal');
status.recovery_state = 'clear';

// A service-side automatic rollback is reflected without reopening the app.
const beforeIdle = actions.length;
status.dns_state = 'disabled';
status.last_error = 'DoT unavailable; restored';
await idleTick();
assert.equal(elements['home-summary'].textContent, 'Выключен');
assert.equal(elements['toggle-system-dns'].textContent, 'Включить');
assert.ok(elements['home-action-hint'].textContent.includes('DoT unavailable'));
status.last_error = null;
assert.equal(actions.length, beforeIdle, 'Idle status must never mutate DNS');
document.visibilityState = 'hidden';
const beforeHidden = statusReads;
await idleTick();
assert.equal(statusReads, beforeHidden, 'Hidden UI must not poll');
document.visibilityState = 'visible';
await elements['toggle-system-dns'].click();
await flush();
assert.equal(status.dns_state, 'active');

// A pending startup (for example after Windows reboot) can be cancelled.
status.dns_state = 'starting';
await idleTick();
assert.equal(elements['toggle-system-dns'].disabled, false);
assert.equal(elements['toggle-system-dns'].textContent, 'Выключить');
await elements['toggle-system-dns'].click();
await flush();
assert.equal(status.dns_state, 'disabled');
await elements['toggle-system-dns'].click();
await flush();
assert.equal(status.dns_state, 'active');

// A saved-profile test must not race with a service mutation.
holdTest = true;
const testInFlight = elements['run-all-tests'].click();
await flush();
assert.equal(elements['toggle-system-dns'].disabled, true);
const beforeTestPower = actions.length;
await elements['toggle-system-dns'].click();
await flush();
assert.equal(actions.length, beforeTestPower, 'Power must not interleave with a saved-profile test');
finishTest('Подтверждено');
await testInFlight;
holdTest = false;
assert.equal(elements['toggle-system-dns'].disabled, false);

assert.ok(actions.some(action => action.action === 'TestSaved'));
assert.equal(elements['dot-status'].textContent, 'TLS и DNS A/AAAA подтверждены');
assert.ok(elements['proxy-status'].textContent.includes('Локальный DNS'));

// Power off from Home. Status and protected profile are kept separately.
await elements['toggle-system-dns'].click();
await flush();
assert.ok(actions.some(action => action.action === 'Disable'));
assert.equal(status.dns_state, 'disabled');
assert.equal(status.configured, true);
assert.equal(homeCard.classList.contains('is-active'), false);
await regionButtons[0].click();
assert.ok(elements['dot-help'].textContent.includes('Германии'));
const beforeGerman = actions.length;
elements['dot-host'].value = 'abcdefghijkl.de.mnebyvpn.site';
await elements['apply-new-dot'].click();
assert.equal(actions.length, beforeGerman, 'Do not accept invented German zone');
await idleTick();
assert.ok(elements['system-dns-message'].textContent.includes('ключ.dns.mnebyvpn.site'), 'Invalid-profile feedback must survive idle polling');
elements['dot-host'].value = 'abcdefghijkl.dns.mnebyvpn.site';
await elements['apply-new-dot'].click();
await flush();
assert.equal(actions.at(-1).host, 'abcdefghijkl.dns.mnebyvpn.site');
assert.equal(regionButtons[0].attributes['aria-pressed'], 'true');
await regionButtons[0].click();
assert.equal(elements.home.classList.contains('hidden'), false, 'Same saved country must not open settings');
await regionButtons[1].click();
await elements['settings-back'].click();
assert.equal(elements.home.classList.contains('hidden'), false, 'Cancel must return home');
assert.equal(regionButtons[0].attributes['aria-pressed'], 'true', 'Cancel keeps saved profile');
assert.equal(status.dns_state, 'disabled');
assert.equal(elements['home'].classList.contains('hidden'), false);
await regionButtons[1].click();
assert.ok(elements['dot-help'].textContent.includes('Финляндии'));
const beforeWrongRegion = actions.length;
elements['dot-host'].value = 'abcdefghijkl.dns.mnebyvpn.site';
await elements['apply-new-dot'].click();
assert.equal(actions.length, beforeWrongRegion, 'Wrong region must not reach service');
elements['dot-host'].value = 'abcdefghijkl.fi.mnebyvpn.site';
await elements['apply-new-dot'].click();
await flush();
assert.equal(actions.at(-1).action, 'Save');
assert.equal(actions.at(-1).host, 'abcdefghijkl.fi.mnebyvpn.site');
assert.equal(status.dns_state, 'disabled');
assert.deepEqual(status.saved_regions, ['de', 'fi']);
const beforeSwitch = actions.length;
await regionButtons[0].click();
assert.equal(status.profile_region, 'de');
assert.deepEqual(actions.slice(beforeSwitch).map(x => x.action), ['SelectGermany']);
await elements['toggle-system-dns'].click();
await flush();
const beforeActiveSwitch = actions.length;
await regionButtons[1].click();
assert.deepEqual(actions.slice(beforeActiveSwitch).map(x => x.action), ['Disable','SelectFinland','Enable']);
assert.equal(status.profile_region, 'fi');
assert.equal(status.dns_state, 'active');
status.recovery_state = 'pending';
const beforeBlockedSwitch = actions.length;
await regionButtons[0].click();
assert.deepEqual(actions.slice(beforeBlockedSwitch).map(x => x.action), ['Disable'], 'Never select until recovery is clear');
status.recovery_state = 'clear';
await idleTick();
await elements['toggle-system-dns'].click();
await flush();
assert.equal(status.dns_state, 'active');
await elements['toggle-system-dns'].click();
await flush();
assert.equal(status.dns_state, 'disabled');

// A long-running service upgrade must lock the main power action.
const beforeUpgrade = actions.length;
const upgrading = elements['upgrade-system-service'].click();
await flush();
assert.equal(elements['toggle-system-dns'].disabled, true);
const beforeBusy = statusReads;
await idleTick();
assert.equal(statusReads, beforeBusy, 'Idle status must not race with upgrade');
await elements['toggle-system-dns'].click();
await flush();
assert.equal(actions.length, beforeUpgrade + 1, 'Power action must not interleave with upgrade');
assert.equal(actions.at(-1).action, 'Upgrade');
finishUpgrade('Обновлено');
await upgrading;
await flush();
assert.equal(elements['toggle-system-dns'].disabled, false);

// An unavailable status pipe must not prevent an explicit guarded upgrade.
statusUnavailable = true;
await idleTick();
const beforeUnavailableUpgrade = actions.length;
const unavailableUpgrade = elements['upgrade-system-service'].click();
await flush();
assert.equal(actions.length, beforeUnavailableUpgrade + 1);
assert.equal(actions.at(-1).action, 'Upgrade');
finishUpgrade('Обновлено');
await unavailableUpgrade;
assert.ok(elements['upgrade-system-message'].textContent.includes('не подтверждено'));

// Recovery can never claim fully verified state if status is unreachable.
statusUnavailable = true;
await elements['restore-system-dns'].click();
await flush();
assert.ok(elements['system-dns-message'].textContent.includes('не подтверждено'),
  'Do not falsely claim verified recovery after status failure');
await idleTick();
assert.ok(elements['system-dns-message'].textContent.includes('не подтверждено'), 'Recovery uncertainty must survive polling');

elements['check-domain'].value = 'youtube.com';
await elements['check-compatibility'].click();
const compatibility = elements['compatibility-result'].textContent;
assert.ok(compatibility.includes('туннели: 1'));
assert.ok(compatibility.includes('NRPT: 1'));
assert.ok(compatibility.includes('VPN (5)'));
assert.ok(compatibility.includes('Windows DNS A: 192.0.2.2'));
assert.ok(compatibility.includes('Локальный DNS A: 192.0.2.3'));
assert.ok(compatibility.includes('не подтверждает HTTPS'));
assert.equal(elements['check-compatibility'].disabled, false);

console.log('Flow test OK: onboarding, save-only, Home power, saved DoT, serialized upgrade and recovery uncertainty');
