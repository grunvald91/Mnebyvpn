'use strict';

const get = (id) => document.getElementById(id);
const invoke = window.__TAURI__?.core?.invoke;
let adapters = [];
let selectedAdapterGuid = null;
let showAllAdapters = false;
let preflightLoading = false;
let adaptersLoading = false;
let dnsLoading = false;
let dotLoading = false;
let proxySmokeLoading = false;
let dotInputRevision = 0;
let fullTestLoading = false;
let requestedRegion = null;
let savedProfileRegion = null;
let savedRegions = [];
let homeFailure = '';
let profileNotice = '';
let returnHomeAfterSave = false;

// DE uses the legacy dns zone; FI has a separate issued credential.
// Never derive a FI credential from a German token.
function personalRegion(host) {
  const match = /^([a-z0-9]{12})\.(dns|fi)\.mnebyvpn\.site$/i.exec(host);
  return match ? (match[2].toLowerCase() === 'dns' ? 'de' : 'fi') : null;
}

function setMenuBackgroundInert(inert) {
  for (const panel of document.querySelectorAll('.view')) panel.inert = inert;
}

function closeDesignMenu() {
  const drawer = get('menu-drawer');
  drawer.hidden = true;
  setMenuBackgroundInert(false);
  get('menu-scrim').hidden = true;
  get('menu-button').setAttribute('aria-expanded', 'false');
}

function openTab(tab) {
  closeDesignMenu();
  for (const candidate of document.querySelectorAll('[data-tab]')) {
    const active = candidate.dataset.tab === tab;
    candidate.classList.toggle('active', active);
    if (active) candidate.setAttribute('aria-current', 'page');
    else candidate.removeAttribute('aria-current');
  }
  for (const panel of document.querySelectorAll('.view')) {
    panel.classList.toggle('hidden', panel.id !== tab);
  }
  if (tab === 'diagnostics') void refreshStatus();
  if (tab === 'settings' && !systemDnsOperationPending) void refreshSystemDns();
}

for (const button of document.querySelectorAll('[data-tab]')) {
  button.addEventListener('click', () => {
    if (button.dataset.tab === 'home' && !systemDnsOperationPending &&
        !systemDnsLoading && !connectionTestBusy()) {
      returnHome();
      return;
    }
    openTab(button.dataset.tab);
    if (button.dataset.tab === 'home') get('toggle-system-dns').focus();
    else get(button.dataset.tab + '-back').focus();
  });
}

get('menu-button').addEventListener('click', () => {
  const drawer = get('menu-drawer');
  if (!drawer.hidden) { closeDesignMenu(); get('menu-button').focus(); return; }
  drawer.hidden = false;
  setMenuBackgroundInert(true);
  get('menu-scrim').hidden = false;
  get('menu-button').setAttribute('aria-expanded', 'true');
  drawer.querySelector('button')?.focus();
});
get('menu-scrim').addEventListener('click', () => { closeDesignMenu(); get('menu-button').focus(); });
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !get('menu-drawer').hidden) {
    closeDesignMenu(); get('menu-button').focus();
  }
});
for (const button of document.querySelectorAll('[data-region]')) {
  button.addEventListener('click', async () => {
    if (connectionTestBusy() || systemDnsOperationPending || systemDnsLoading) return;
    if (systemDnsConfigured && savedProfileRegion === button.dataset.region && !profileEditing) {
      get('toggle-system-dns').focus();
      return;
    }
    homeFailure = '';
    if (!['active', 'disabled', 'not-installed'].includes(systemDnsState)) {
      homeFailure = 'Сначала восстановите DNS центральной кнопкой.';
      renderHomeConnection();
      return;
    }
    if (savedRegions.includes(button.dataset.region)) {
      await switchSavedRegion(button.dataset.region);
      return;
    }
    profileNotice = '';
    requestedRegion = button.dataset.region;
    returnHomeAfterSave = true;
    profileEditing = true;
    openTab('settings');
    renderProfileState();
    const label = requestedRegion === 'de' ? 'Германии' : 'Финляндии';
    get('dot-help').textContent = 'Вставьте персональный DNS ' + label + ' из подписки. Адрес понадобится только один раз.';
    get('dot-host').focus();
  });
}

function returnHome() {
  if (systemDnsOperationPending || systemDnsLoading || connectionTestBusy()) return;
  requestedRegion = null;
  returnHomeAfterSave = false;
  profileEditing = false;
  profileNotice = '';
  get('dot-host').value = '';
  dotInputRevision += 1;
  get('dot-host').removeAttribute('aria-invalid');
  get('dot-help').textContent = 'Вставьте персональный DNS из подписки.';
  get('system-dns-message').textContent = '';
  openTab('home');
  renderHomeConnection();
  get('toggle-system-dns').focus();
}
get('settings-back').addEventListener('click', returnHome);
get('diagnostics-back').addEventListener('click', returnHome);

async function hideToTray() {
  if (typeof invoke !== 'function') {
    get('status').textContent = 'В браузере трей недоступен. Запустите приложение Tauri.';
    return;
  }
  try {
    await invoke('hide_to_tray');
  } catch (error) {
    get('status').textContent = 'Ошибка сворачивания: ' + String(error);
  }
}

function updateEndpoint(prefix, endpoint) {
  get(prefix + '-state').textContent = endpoint.ok
    ? 'Отвечает · ' + endpoint.latency_ms + ' мс'
    : (endpoint.error || 'Нет ответа');
  get(prefix + '-state').classList.toggle('good', endpoint.ok);
  get(prefix + '-state').classList.toggle('bad', !endpoint.ok);
}

function appendDetailLine(parent, label, value) {
  const row = document.createElement('div');
  row.className = 'adapter-detail-line';
  const name = document.createElement('span');
  name.textContent = label;
  const content = document.createElement('strong');
  content.textContent = value;
  row.append(name, content);
  parent.append(row);
}

function renderAdapterDetails(adapter) {
  const target = get('adapter-details');
  target.replaceChildren();
  if (!adapter) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'Выберите адаптер';
    target.append(empty);
    return;
  }
  const title = document.createElement('h3');
  title.textContent = adapter.name;
  target.append(title);
  appendDetailLine(target, 'Тип', adapter.kind);
  appendDetailLine(target, 'Состояние', adapter.operational ? 'Активен' : 'Не активен');
  appendDetailLine(target, 'IPv4 DNS', adapter.dns_ipv4.length ? adapter.dns_ipv4.join(', ') : 'Не сообщаются');
  appendDetailLine(target, 'IPv6 DNS', adapter.dns_ipv6.length ? adapter.dns_ipv6.join(', ') : 'Не сообщаются');
  const note = document.createElement('p');
  note.className = adapter.is_tunnel || adapter.is_loopback || !adapter.likely_physical ? 'adapter-warning' : 'muted';
  note.textContent = adapter.note;
  target.append(note);
}

function renderAdapters() {
  const target = get('adapters-list');
  target.replaceChildren();
  const visible = showAllAdapters ? adapters : adapters.filter(item => item.operational && item.likely_physical);
  const toggle = get('toggle-all-adapters');
  toggle.textContent = showAllAdapters
    ? 'Только активные'
    : 'Все интерфейсы (' + (adapters.length - visible.length) + ')';
  if (!visible.length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = adapters.length
      ? 'Подходящие активные Wi-Fi/Ethernet не найдены. Можно просмотреть все интерфейсы для диагностики.'
      : 'Windows не вернула сетевые адаптеры.';
    target.append(empty);
    renderAdapterDetails(null);
    get('preflight-dns').disabled = true;
    return;
  }
  if (!visible.some(item => item.guid === selectedAdapterGuid)) selectedAdapterGuid = null;
  for (const adapter of visible) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'adapter-card' + (adapter.guid === selectedAdapterGuid ? ' selected' : '');
    button.setAttribute('aria-pressed', String(adapter.guid === selectedAdapterGuid));
    const name = document.createElement('strong');
    name.textContent = adapter.name;
    const meta = document.createElement('span');
    meta.textContent = adapter.operational ? 'Активен' : 'Отключён';
    button.append(name, meta);
    button.addEventListener('click', () => {
      selectedAdapterGuid = adapter.guid;
      get('preflight-result').textContent = '';
      renderAdapters();
      renderAdapterDetails(adapter);
    });
    target.append(button);
  }
  renderAdapterDetails(visible.find(item => item.guid === selectedAdapterGuid) || null);
  get('preflight-dns').disabled = !selectedAdapterGuid || preflightLoading;

}

async function refreshAdapters() {
  if (adaptersLoading) return;
  adaptersLoading = true;
  const button = get('refresh-adapters');
  button.disabled = true;
  get('adapters-list').textContent = 'Загрузка…';
  if (typeof invoke !== 'function') {
    get('adapters-list').textContent = 'Список доступен только в приложении Windows.';
    adaptersLoading = false;
    button.disabled = false;
    return;
  }
  try {
    adapters = await invoke('list_network_adapters');
    if (!adapters.some(item => item.guid === selectedAdapterGuid)) selectedAdapterGuid = null;
    get('preflight-result').textContent = '';
    renderAdapters();
    get('status').textContent = '';
  } catch (error) {
    get('adapters-list').textContent = 'Не удалось получить список адаптеров: ' + String(error);
  } finally {
    adaptersLoading = false;
    button.disabled = false;
  }
}

async function preflightDns() {
  if (preflightLoading || !selectedAdapterGuid) return;
  preflightLoading = true;
  const selectedGuid = selectedAdapterGuid;
  const button = get('preflight-dns');
  button.disabled = true;
  const result = get('preflight-result');
  result.replaceChildren();
  result.textContent = 'Читаю настройки DNS выбранного адаптера…';
  try {
    if (typeof invoke !== 'function') throw new Error('Доступно только в Windows-приложении.');
    const snapshot = await invoke('preflight_dns_adapter', { guid: selectedGuid });
    if (selectedAdapterGuid !== selectedGuid) return;
    result.replaceChildren();
    const title = document.createElement('strong');
    title.textContent = snapshot.adapter_name + ' — только чтение';
    result.append(title);
    const showFamily = (family, value, error) => {
      const item = document.createElement('p');
      if (error) {
        item.textContent = family + ': ошибка чтения — ' + error;
      } else {
        const servers = value.static_servers.length ? value.static_servers.join(', ') : 'не заданы';
        const profile = value.profile_servers.length ? value.profile_servers.join(', ') : 'не заданы';
        item.textContent = family + ' · статические: ' + servers
          + '; профильные: ' + profile + '. ' + value.interpretation;
      }
      result.append(item);
    };
    showFamily('IPv4', snapshot.ipv4, snapshot.ipv4_error);
    showFamily('IPv6', snapshot.ipv6, snapshot.ipv6_error);
    const note = document.createElement('p');
    note.className = 'adapter-warning';
    note.textContent = snapshot.warning;
    result.append(note);
    if (snapshot.registry) {
      const evidence = document.createElement('p');
      evidence.className = 'muted';
      const count = (values) => Array.isArray(values) ? values.length + ' адресов' : 'нет записи';
      evidence.textContent = 'Реестр (только чтение): IPv4 статический — '
        + count(snapshot.registry.ipv4_static)
        + '; IPv4 DHCP — ' + count(snapshot.registry.ipv4_dhcp)
        + '; IPv6 статический — ' + count(snapshot.registry.ipv6_static)
        + '. Это не доказывает текущий источник DNS.';
      result.append(evidence);
    } else if (snapshot.registry_error) {
      const problem = document.createElement('p');
      problem.className = 'adapter-warning';
      problem.textContent = 'Независимая проверка реестра недоступна: ' + snapshot.registry_error;
      result.append(problem);
    }
    if (!snapshot.recovery_ready && Array.isArray(snapshot.recovery_blockers)) {
      const heading = document.createElement('strong');
      heading.textContent = 'Почему точное восстановление ещё заблокировано';
      result.append(heading);
      const blockers = document.createElement('ul');
      blockers.className = 'recovery-blockers';
      for (const reason of snapshot.recovery_blockers) {
        const line = document.createElement('li');
        line.textContent = reason;
        blockers.append(line);
      }
      result.append(blockers);
    }
  } catch (error) {
    result.textContent = 'Ошибка предпроверки: ' + String(error);
  } finally {
    preflightLoading = false;
    button.disabled = !selectedAdapterGuid;
  }
}

async function refreshStatus() {
  if (dnsLoading) return;
  dnsLoading = true;
  const refresh = get('refresh-dns');
  refresh.disabled = true;
  if (typeof invoke !== 'function') {
    get('status').textContent = 'Проверка доступна только в Windows-приложении.';
    dnsLoading = false;
    refresh.disabled = false;
    return;
  }
  try {
    const response = await invoke('inspect_dns');
    const v4 = response.local.ipv4.ok;
    const v6 = response.local.ipv6.ok;
    updateEndpoint('ipv4', response.local.ipv4);
    updateEndpoint('ipv6', response.local.ipv6);
    if (response.service) {
      const state = response.service.recovery_state;
      const dns = response.service.dns_state;
      const bad = state === 'unreadable' || dns === 'error' ||
        (state === 'pending' && dns === 'disabled');
      const label = state === 'unreadable' ? 'Ошибка журнала'
        : state === 'pending' && dns === 'disabled' ? 'Нужен откат'
        : dns === 'error' ? 'Ошибка DNS' : 'Работает';
      get('service-state').textContent = label;
      get('service-state').classList.toggle('bad', bad);
      get('service-state').classList.toggle('good', !bad);
    } else {
      get('service-state').textContent = 'Нет связи';
      get('service-state').title = String(response.service_error || 'Служба не отвечает');
      get('service-state').classList.remove('good');
      get('service-state').classList.add('bad');
    }
    get('status').textContent = '';
  } catch (error) {
    get('status').textContent = 'Не удалось проверить DNS: ' + String(error);
  } finally {
    dnsLoading = false;
    refresh.disabled = false;
  }
}


let compatibilityLoading = false;

async function checkCompatibility() {
  if (compatibilityLoading || typeof invoke !== 'function') return;
  const button = get('check-compatibility');
  const result = get('compatibility-result');
  compatibilityLoading = true;
  button.disabled = true;
  get('check-domain').disabled = true;
  result.textContent = 'Проверяю настройки Windows…';
  try {
    const report = await invoke('inspect_compatibility', { host: get('check-domain').value.trim() });
    const lines = [];
    const active = report.adapters || [];
    const managed = active.filter(a => a.likely_physical && !a.is_tunnel);
    const tunnel = active.filter(a => a.is_tunnel);
    lines.push('Wi-Fi/Ethernet: ' + managed.length + '; туннели: ' + tunnel.length);
    for (const a of active) {
      if (a.is_loopback) continue;
      lines.push(a.name + ': ' + [...a.dns_ipv4, ...a.dns_ipv6].join(', '));
    }
    lines.push('NRPT: ' + (report.nrpt.ok ? report.nrpt.count + ' правил' : 'не удалось прочитать'));
    if (report.routes.ok) {
      for (const family of ['IPv4', 'IPv6']) {
        const routes = report.routes.data.filter(r => r.family === family);
        if (routes.length) lines.push('Маршрут ' + family + ': ' + routes.map(r => r.alias + ' (' + r.metric + ')').join(', '));
      }
    } else lines.push('Маршруты: не удалось прочитать');
    const mode = value => ({unset: 'не задано', unknown: 'неизвестно', off: 'выкл.', automatic: 'авто', secure: 'защищённый'})[value] || 'другое';
    lines.push('DoH-политики Chrome: ПК — ' + mode(report.browser.chrome_machine) + ', пользователь — ' + mode(report.browser.chrome_user));
    lines.push('DoH-политики Edge: ПК — ' + mode(report.browser.edge_machine) + ', пользователь — ' + mode(report.browser.edge_user));
    lines.push('Проверьте также личную настройку Secure DNS в браузере; отсутствие политики не исключает DoH.');
    if (report.queries) {
      const q = report.queries;
      const format = entry => entry.ok ? (entry.data.join(', ') || 'нет адресов') : 'нет подтверждённого ответа';
      for (const [key, label] of [['cached', 'Кэш'], ['system', 'Windows DNS'], ['local', 'Локальный DNS']]) {
        lines.push(label + ' A: ' + format(q[key + '_a']));
        lines.push(label + ' AAAA: ' + format(q[key + '_aaaa']));
      }
      lines.push('Различие IP может быть связано с кэшем, CDN или другим резолвером; совпадение не доказывает маршрут.');
      lines.push('DNS-ответ не подтверждает HTTPS-доступ или страну исходящего IP.');
    }
    result.textContent = lines.join('\n');
    result.style.whiteSpace = 'pre-wrap';
  } catch (error) {
    result.textContent = 'Проверка не выполнена: ' + String(error);
  } finally {
    compatibilityLoading = false;
    button.disabled = false;
    get('check-domain').disabled = false;
  }
}
get('check-compatibility').addEventListener('click', checkCompatibility);

async function checkPersonalDot() {
  if (systemDnsOperationPending || systemDnsLoading || connectionTestBusy()) return;
  const host = get('dot-host').value.trim();
  const requestRevision = dotInputRevision;
  const button = get('check-dot');
  const result = get('dot-status');
  const diagnostic = get('dot-diag-state');
  if (systemDnsConfigured && !profileEditing) {
    return testSavedProfile('dot');
  }
  if (!host) {
    result.textContent = 'Введите персональное имя DoT-сервера.';
    return;
  }
  if (typeof invoke !== 'function') {
    result.textContent = 'Проверка доступна только в Windows-приложении.';
    return;
  }
  dotLoading = true;
  renderHomeConnection();
  button.disabled = true;
  result.classList.remove('good', 'bad');
  result.textContent = 'Проверяю TCP:853, сертификат TLS и DNS-ответы…';
  try {
    const report = await invoke('probe_personal_dot', { host });
    if (dotInputRevision !== requestRevision || get('dot-host').value.trim() !== host) {
      result.textContent = 'Адрес был изменён. Повторите проверку.';
      diagnostic.textContent = 'Нужна новая проверка';
      return;
    }
    if (report.complete) {
      result.textContent = 'TLS-сертификат проверен. A и AAAA получены внутри TLS. '
        + 'Общее время: ' + report.elapsed_ms + ' мс.';
      diagnostic.textContent = 'DoT отвечает · TLS проверен';
      result.classList.add('good');
    } else {
      const reason = !report.ipv4.ok ? report.ipv4.error : report.ipv6.error;
      result.textContent = 'TLS-сертификат принят, но DNS-запрос не прошёл: ' + (reason || 'нет ответа');
      diagnostic.textContent = 'TLS принят, DNS не подтверждён';
      result.classList.add('bad');
    }
  } catch (error) {
    if (dotInputRevision !== requestRevision) {
      result.textContent = 'Адрес изменился — выполните новую проверку.';
      return;
    }
    // Error strings are sanitized by Rust; never echo or log the hostname.
    result.textContent = String(error);
    result.classList.add('bad');
    diagnostic.textContent = 'DoT не подтверждён';
  } finally {
    dotLoading = false;
    renderHomeConnection();
    button.disabled = false;
  }
}

get('tray-button').addEventListener('click', hideToTray);

let systemDnsLoading = false;
let systemDnsPollGeneration = 0;
let systemDnsRefreshSequence = 0;
let idleStatusRefreshPending = false;
let systemDnsOperationPending = false;
let systemDnsPendingAction = null;
let systemDnsState = 'checking';
let systemDnsHealthy = false;
let systemDnsConfigured = false;
let systemDnsLastError = null;
let profileEditing = false;

function renderProfileState() {
  const saved = systemDnsConfigured && !profileEditing;
  get('profile-saved').hidden = !saved;
  get('profile-editor').hidden = saved;
  // Changing a live DoT profile is blocked by the service to protect DNS
  // recovery records. Make the restriction visible before any click.
  get('edit-profile').disabled = connectionTestBusy() || systemDnsOperationPending ||
    !['disabled', 'not-installed'].includes(systemDnsState);
}

get('edit-profile').addEventListener('click', () => {
  if (connectionTestBusy() || systemDnsOperationPending ||
      !['disabled', 'not-installed'].includes(systemDnsState)) return;
  profileNotice = '';
  requestedRegion = null;
  get('dot-help').textContent = 'Вставьте персональный DNS из подписки.';
  profileEditing = true;
  renderProfileState();
  get('dot-host').focus();
});

const SYSTEM_DNS_POLL_INTERVAL_MS = 2000;
const SYSTEM_DNS_POLL_MAX_ATTEMPTS = 24;

function connectionTestBusy() {
  return fullTestLoading || dotLoading || proxySmokeLoading;
}

function renderHomeConnection() {
  const button = get('toggle-system-dns');
  const summary = get('home-summary');
  const hint = get('home-action-hint');
  const home = document.querySelector('.home-dashboard');
  const labels = {
    checking: 'Проверка…',
    'not-installed': 'Не установлен',
    disabled: 'Выключен',
    starting: 'Подключение…',
    active: 'Включён',
    restoring: 'Отключение…',
    error: 'Ошибка подключения',
    unknown: 'Служба недоступна'
  };
  const active = systemDnsState === 'active';
  const confirmed = active && systemDnsHealthy && !systemDnsOperationPending;
  if (confirmed) {
    homeFailure = '';
    if (profileNotice.startsWith('Ошибка:')) profileNotice = '';
  }
  const connecting = systemDnsState === 'starting';
  const recoveryNeeded = ['error', 'unknown'].includes(systemDnsState);
  const busy = connectionTestBusy() || systemDnsLoading || systemDnsOperationPending ||
    ['restoring', 'checking'].includes(systemDnsState);
  summary.textContent = active && !systemDnsHealthy ? 'DNS не отвечает' : labels[systemDnsState] || labels.unknown;
  button.textContent = systemDnsOperationPending
    ? (systemDnsPendingAction === 'Disable' ? 'Отключение…'
      : systemDnsPendingAction === 'Save' ? 'Сохранение…'
      : systemDnsPendingAction === 'Upgrade' ? 'Обновление…'
      : systemDnsPendingAction === 'Switch' ? 'Смена страны…' : 'Подключение…')
    : recoveryNeeded ? 'Восстановить DNS' : active || connecting ? 'Выключить' : 'Включить';
  button.disabled = busy;
  button.setAttribute('aria-pressed', String(confirmed));
  button.setAttribute('aria-label', button.textContent);
  button.setAttribute('title', button.textContent);
  home.classList.toggle('is-active', confirmed);
  home.classList.toggle('is-pending', busy);
  home.classList.toggle('unhealthy', active && !systemDnsHealthy);
  home.classList.toggle('is-error', recoveryNeeded);
  renderProfileState();
  for (const region of document.querySelectorAll('[data-region]')) {
    const selected = systemDnsConfigured && savedProfileRegion === region.dataset.region;
    region.setAttribute('aria-pressed', String(selected));
    region.classList.toggle('selected', selected);
    const stored = savedRegions.includes(region.dataset.region);
    region.classList.toggle('stored', stored);
    region.setAttribute('aria-label', (region.dataset.region === 'de' ? 'Германия' : 'Финляндия') + (selected ? ', выбрана' : stored ? ', адрес сохранён' : ', добавить адрес'));
    region.disabled = busy;
  }
  get('settings-back').disabled = systemDnsOperationPending || connectionTestBusy();
  get('diagnostics-back').disabled = systemDnsOperationPending || connectionTestBusy();
  hint.textContent = systemDnsOperationPending
    ? (systemDnsState === 'not-installed' ? 'Подтвердите установку Windows' : button.textContent)
    : homeFailure || (systemDnsState === 'checking' ? 'Проверяю службу DNS…'
      : active && !systemDnsHealthy ? (systemDnsLastError || 'DNS не отвечает. Откройте «Проверка».')
      : recoveryNeeded || (systemDnsState === 'disabled' && systemDnsLastError)
        ? (systemDnsLastError ? String(systemDnsLastError).slice(0, 160) : 'Откройте «Проверка»')
        : (systemDnsState === 'not-installed' || systemDnsState === 'disabled') &&
            !systemDnsConfigured && !get('dot-host').value.trim()
          ? 'Укажите персональный DNS в настройках' : '');
}

async function refreshSystemDns() {
  const generation = systemDnsPollGeneration;
  const sequence = ++systemDnsRefreshSequence;
  const current = () => generation === systemDnsPollGeneration && sequence === systemDnsRefreshSequence;
  if (typeof invoke !== 'function') {
    systemDnsState = 'unknown';
    get('system-dns-state').textContent = 'Недоступно в браузере';
    get('system-dns-message').textContent = 'Откройте Windows-приложение.';
    renderHomeConnection();
    return systemDnsState;
  }
  try {
    const report = await invoke('system_dns_status');
    if (!current()) return systemDnsState;
    const state = report.dns_state || 'unknown';
    systemDnsState = state;
    systemDnsHealthy = report.probe?.ipv4?.ok === true && report.probe?.ipv6?.ok === true && !report.last_error;
    systemDnsConfigured = report.configured === true;
    savedProfileRegion = systemDnsConfigured && ['de', 'fi'].includes(report.profile_region)
      ? report.profile_region : null;
    savedRegions = ['de', 'fi'].filter(region => region === savedProfileRegion || report.saved_regions?.includes(region));
    systemDnsLastError = report.last_error || null;
    const labels = {
      disabled: 'Выключен',
      starting: 'Настраивается',
      active: 'Включён',
      restoring: 'Восстановление',
      error: 'Ошибка',
      unknown: 'Неизвестно'
    };
    get('system-dns-state').textContent = state === 'active' && !systemDnsHealthy
      ? 'DNS не отвечает' : labels[state] || state;
    get('system-dns-state').classList.toggle('good', state === 'active' && systemDnsHealthy);
    get('system-dns-state').classList.toggle('bad', state === 'error' || (state === 'active' && !systemDnsHealthy));
    // Only actionable errors occupy space; technical measurements live
    // in the Diagnostics tab instead of repeating under the profile field.
    get('system-dns-message').textContent = profileNotice || report.last_error ||
      ((state === 'disabled' || state === 'restoring' || state === 'error') &&
        report.recovery_state !== 'clear' ? 'Восстановление DNS не завершено' : '');
    renderHomeConnection();
    if (systemDnsLastError && (state === 'error' || (state === 'disabled' && report.recovery_state === 'pending'))) {
      get('home-action-hint').textContent = 'Причина: ' + systemDnsLastError;
    }
    if (state === 'disabled' && report.recovery_state !== 'clear') {
      systemDnsState = 'error';
      get('system-dns-state').textContent = 'Нужен откат';
      get('system-dns-state').classList.add('bad');
      renderHomeConnection();
      get('home-action-hint').textContent = 'Восстановление не завершено';
    }
    return systemDnsState;
  } catch (error) {
    if (!current()) return systemDnsState;
    systemDnsHealthy = false;
    systemDnsLastError = String(error);
    const uninstalled = String(error).includes('SERVICE_NOT_INSTALLED');
    systemDnsState = uninstalled ? 'not-installed' : 'unknown';
    if (uninstalled) { systemDnsConfigured = false; savedProfileRegion = null; savedRegions = []; }
    get('system-dns-state').textContent = uninstalled ? 'Не установлена' : 'Служба недоступна';
    get('system-dns-message').textContent = profileNotice || (uninstalled
      ? ''
      : 'Служба: ' + String(error));
    renderHomeConnection();
    return systemDnsState;
  }
}

async function watchSystemDnsAction(action, generation) {
  const expected = action === 'Enable' ? 'active' : 'disabled';
  for (let attempt = 0; attempt < SYSTEM_DNS_POLL_MAX_ATTEMPTS; attempt += 1) {
    await new Promise(resolve => window.setTimeout(resolve, SYSTEM_DNS_POLL_INTERVAL_MS));
    if (generation !== systemDnsPollGeneration) return;
    const state = await refreshSystemDns();
    if (generation !== systemDnsPollGeneration) return;
    if ((state === expected && (action !== 'Enable' || systemDnsHealthy)) ||
        (state === 'error' && action !== 'Enable')) {
      systemDnsOperationPending = false;
      systemDnsPendingAction = null;
      renderHomeConnection();
      return;
    }
  }
  if (generation !== systemDnsPollGeneration) return;
  await refreshSystemDns();
  if (generation !== systemDnsPollGeneration) return;
  systemDnsOperationPending = false;
  systemDnsPendingAction = null;
  if (systemDnsState === expected && (action !== 'Enable' || systemDnsHealthy)) {
    homeFailure = '';
  } else {
    homeFailure = systemDnsLastError || 'Не удалось подтвердить изменение. Откройте «Проверка».';
  }
  renderHomeConnection();
}

// A switch is one serialized UI transaction. Never select a different
// profile until the original adapter settings are confirmed restored.
async function waitRegionState(expected, region, generation) {
  for (let attempt = 0; attempt < SYSTEM_DNS_POLL_MAX_ATTEMPTS; attempt += 1) {
    await new Promise(resolve => window.setTimeout(resolve, SYSTEM_DNS_POLL_INTERVAL_MS));
    if (generation !== systemDnsPollGeneration) throw Error('Операция отменена');
    const state = await refreshSystemDns();
    if (generation !== systemDnsPollGeneration) throw Error('Операция отменена');
    if (state === expected && (!region || savedProfileRegion === region) &&
        (expected !== 'active' || systemDnsHealthy)) return;
  }
  throw Error(systemDnsLastError || 'Служба не подтвердила состояние DNS');
}

async function switchSavedRegion(region) {
  const reconnect = systemDnsState === 'active';
  const generation = ++systemDnsPollGeneration;
  systemDnsOperationPending = true;
  systemDnsPendingAction = 'Switch';
  profileNotice = '';
  homeFailure = '';
  renderHomeConnection();
  try {
    if (reconnect) {
      await invoke('launch_system_dns_action', { action: 'Disable', host: null });
      await waitRegionState('disabled', null, generation);
    }
    await invoke('launch_system_dns_action', { action: region === 'de' ? 'SelectGermany' : 'SelectFinland', host: null });
    await waitRegionState('disabled', region, generation);
    if (reconnect) {
      await invoke('launch_system_dns_action', { action: 'Enable', host: null });
      await waitRegionState('active', region, generation);
    }
  } catch (error) {
    await refreshSystemDns();
    homeFailure = 'Не удалось сменить страну: ' + String(error);
    profileNotice = homeFailure;
  } finally {
    systemDnsOperationPending = false;
    systemDnsPendingAction = null;
    renderHomeConnection();
    get('toggle-system-dns').focus();
  }
}

async function requestSystemDns(action) {
  if (connectionTestBusy() || systemDnsLoading || systemDnsOperationPending || typeof invoke !== 'function') return;
  homeFailure = '';
  profileNotice = '';
  // Once configured, the normal power button reuses the protected profile.
  // A new hostname is installed only through the explicit Settings action.
  const host = null;
  if (action === 'Enable' && (!systemDnsConfigured || profileEditing)) {
    returnHomeAfterSave = true;
    openTab('settings');
    get('dot-host').focus();
    get('system-dns-message').textContent = 'Введите адрес DNS и нажмите «Сохранить». ';
    return;
  }
  if (action === 'Enable' && !['disabled', 'not-installed'].includes(systemDnsState)) return;
  if (action === 'Disable' && !['active', 'starting', 'error', 'unknown'].includes(systemDnsState)) return;
  systemDnsLoading = true;
  systemDnsOperationPending = true;
  systemDnsPendingAction = action;
  const generation = ++systemDnsPollGeneration;
  renderHomeConnection();
  try {
    const message = await invoke('launch_system_dns_action', { action, host: host || null });
    get('system-dns-message').textContent = message;
    systemDnsLoading = false;
    renderHomeConnection();
    void watchSystemDnsAction(action, generation);
  } catch (error) {
    // Keep the command locked until the authenticated status is refreshed.
    await refreshSystemDns();
    if (generation !== systemDnsPollGeneration) return;
    systemDnsOperationPending = false;
    systemDnsPendingAction = null;
    systemDnsLoading = false;
    homeFailure = 'Ошибка: ' + String(error);
    renderHomeConnection();
    profileNotice = homeFailure;
    get('system-dns-message').textContent = profileNotice;
    if (String(error).includes('CONTROL_PIPE_UNAVAILABLE')) {
      homeFailure = 'Служба управления DNS недоступна. Настройки → Службы и восстановление.';
      renderHomeConnection();
    }
  }
}

get('apply-new-dot').addEventListener('click', async () => {
  const host = get('dot-host').value.trim().toLowerCase().replace(/\.$/, '');
  if (!host) {
    get('dot-host').setAttribute('aria-invalid', 'true');
    profileNotice = 'Введите адрес DNS.';
    get('system-dns-message').textContent = profileNotice;
    get('dot-host').focus();
    return;
  }
  if (connectionTestBusy() || systemDnsOperationPending || systemDnsLoading) return;
  const reconnect = systemDnsState === 'active' && requestedRegion !== null &&
    requestedRegion !== savedProfileRegion;
  if (!reconnect && !['disabled', 'not-installed'].includes(systemDnsState)) {
    get('system-dns-message').textContent = 'Сначала выключите DNS на главной.';
    return;
  }
  if (requestedRegion && personalRegion(host) !== requestedRegion) {
    get('dot-host').setAttribute('aria-invalid', 'true');
    get('dot-host').focus();
    profileNotice = requestedRegion === 'de'
      ? 'Для Германии нужен выданный адрес вида ключ.dns.mnebyvpn.site.'
      : 'Для Финляндии нужен отдельно выданный адрес вида ключ.fi.mnebyvpn.site.';
    get('system-dns-message').textContent = profileNotice;
    return;
  }
  profileNotice = '';
  const button = get('apply-new-dot');
  button.disabled = true;
  get('dot-host').disabled = true;
  systemDnsOperationPending = true;
  systemDnsPendingAction = 'Save';
  const generation = ++systemDnsPollGeneration;
  renderHomeConnection();
  try {
    if (reconnect) {
      await invoke('launch_system_dns_action', { action: 'Disable', host: null });
      await waitRegionState('disabled', null, generation);
    }
    const message = await invoke('launch_system_dns_action', { action: 'Save', host });
    await refreshSystemDns();
    // A protected IPC acknowledgement proves that the service stored the
    // profile. Its status publication can lag behind by one polling cycle.
    systemDnsConfigured = true;
    savedProfileRegion = personalRegion(host);
    if (savedProfileRegion && !savedRegions.includes(savedProfileRegion)) savedRegions.push(savedProfileRegion);
    profileEditing = false;
    const goHome = returnHomeAfterSave || requestedRegion !== null;
    requestedRegion = null;
    returnHomeAfterSave = false;
    homeFailure = '';
    get('dot-help').textContent = 'Адрес DoT без https:// и порта';
    get('dot-host').value = '';
    get('dot-host').removeAttribute('aria-invalid');
    dotInputRevision += 1;
    setTestStep('dot-status', 'dot-diag-state', 'Не проверено', 'pending');
    setTestStep('proxy-status', 'proxy-diag-state', 'Не проверено', 'pending');
    get('system-dns-message').textContent = message;
    if (goHome) {
      openTab('home');
    }
    if (reconnect) {
      await waitRegionState('disabled', savedProfileRegion, generation);
      const region = savedProfileRegion;
      systemDnsPendingAction = 'Enable';
      renderHomeConnection();
      await invoke('launch_system_dns_action', { action: 'Enable', host: null });
      await waitRegionState('active', region, generation);
    }
  } catch (error) {
    profileNotice = 'Не удалось завершить настройку: ' + String(error);
    if (!get('home').classList.contains('hidden')) homeFailure = profileNotice;
    get('system-dns-message').textContent = profileNotice;
  } finally {
    systemDnsOperationPending = false;
    systemDnsPendingAction = null;
    button.disabled = false;
    get('dot-host').disabled = false;
    renderHomeConnection();
    if (!document.getElementById('home').classList.contains('hidden')) get('toggle-system-dns').focus();
  }
});

get('upgrade-system-service').addEventListener('click', async () => {
  if (connectionTestBusy() || systemDnsOperationPending || systemDnsLoading) return;
  const button = get('upgrade-system-service');
  if (!['disabled', 'unknown', 'error'].includes(systemDnsState)) {
    get('upgrade-system-message').textContent =
      'Сначала выключите DNS и подтвердите восстановление настроек.';
    return;
  }
  // An unavailable status pipe must not make safe maintenance unreachable.
  // The elevated helper independently verifies the protected config, journal
  // and effective adapter DNS before and after stopping the service.
  profileNotice = '';
  homeFailure = '';
  // Upgrade changes the privileged service executable. Serialize it with
  // DNS power, Save and Repair to avoid competing writes to the recovery journal.
  button.disabled = true;
  systemDnsOperationPending = true;
  systemDnsPendingAction = 'Upgrade';
  ++systemDnsPollGeneration;
  renderHomeConnection();
  get('upgrade-system-message').textContent = 'Проверяю службу перед обновлением…';
  try {
    const message = await invoke('launch_system_dns_action', { action: 'Upgrade', host: null });
    const state = await refreshSystemDns();
    get('upgrade-system-message').textContent = state === 'disabled'
      ? message : 'Обновление запрошено, но безопасное состояние DNS ещё не подтверждено.';
  } catch (error) {
    get('upgrade-system-message').textContent = 'Обновление не выполнено: ' + String(error);
  } finally {
    systemDnsOperationPending = false;
    systemDnsPendingAction = null;
    button.disabled = false;
    renderHomeConnection();
  }
});

get('toggle-system-dns').addEventListener('click', () => {
  const recoveryNeeded = ['active', 'starting', 'error', 'unknown'].includes(systemDnsState);
  void requestSystemDns(recoveryNeeded ? 'Disable' : 'Enable');
});
get('restore-system-dns').addEventListener('click', async () => {
  if (connectionTestBusy() || systemDnsOperationPending || systemDnsLoading) return;
  systemDnsOperationPending = true;
  systemDnsPendingAction = 'Disable';
  profileNotice = '';
  homeFailure = '';
  ++systemDnsPollGeneration;
  renderHomeConnection();
  try {
    await invoke('launch_system_dns_action', { action: 'Repair', host: null });
    const state = await refreshSystemDns();
    profileNotice = state === 'disabled'
      ? 'DNS восстановлен'
      : 'Восстановление выполнено, но состояние основной службы не подтверждено.';
    get('system-dns-message').textContent = profileNotice;
  } catch (error) {
    profileNotice = 'Восстановление не подтверждено: ' + String(error);
    get('system-dns-message').textContent = profileNotice;
  } finally {
    systemDnsOperationPending = false;
    systemDnsPendingAction = null;
    renderHomeConnection();
  }
});
// Read only the local service status while the window is visible. This
// catches automatic recovery without DNS probes, adapter enumeration or UAC.
async function refreshIdleSystemDns() {
  if (document.visibilityState === 'hidden' || systemDnsOperationPending ||
      systemDnsLoading || idleStatusRefreshPending || typeof invoke !== 'function') return;
  idleStatusRefreshPending = true;
  try {
    await refreshSystemDns();
  } finally {
    idleStatusRefreshPending = false;
  }
}
window.addEventListener('focus', refreshIdleSystemDns);
window.setInterval(refreshIdleSystemDns, 5000);

get('refresh-dns').addEventListener('click', refreshStatus);
document.querySelector('.adapter-section').addEventListener('toggle', (event) => {
  if (event.currentTarget.open && !adapters.length && !adaptersLoading) {
    void refreshAdapters();
  }
});
get('refresh-adapters').addEventListener('click', refreshAdapters);
get('toggle-all-adapters').addEventListener('click', () => {
  showAllAdapters = !showAllAdapters;
  renderAdapters();
});
get('preflight-dns').addEventListener('click', preflightDns);

async function smokeProxy() {
  if (systemDnsOperationPending || systemDnsLoading || connectionTestBusy()) return;
  const host = get('dot-host').value.trim();
  const revision = dotInputRevision;
  const button = get('check-proxy');
  const result = get('proxy-status');
  const diagnostic = get('proxy-diag-state');
  if (systemDnsConfigured && !profileEditing) {
    return testSavedProfile('proxy');
  }
  if (!host) {
    result.textContent = 'Укажите имя персонального DoT-сервера.';
    return;
  }
  if (typeof invoke !== 'function') {
    result.textContent = 'Проверка доступна только в Windows-приложении.';
    return;
  }
  proxySmokeLoading = true;
  renderHomeConnection();
  button.disabled = true;
  result.classList.remove('good', 'bad');
  result.textContent = 'Запускаю временный UDP-порт и проверяю передачу через TLS…';
  try {
    const report = await invoke('smoke_local_dot_proxy', { host });
    if (dotInputRevision !== revision) {
      result.textContent = 'Имя сервера изменилось — выполните новую проверку.';
      diagnostic.textContent = 'Нужна повторная проверка';
      return;
    }
    if (!report.success) throw new Error('Положительный DNS-ответ не подтверждён');
    result.textContent = 'UDP → DoT работает. A-ответов: ' + report.answer_count
      + ', тестовый порт: ' + report.local_port
      + ', время: ' + report.elapsed_ms + ' мс. Прокси остановлен.';
    diagnostic.textContent = 'Тест UDP → DoT успешен';
    result.classList.add('good');
  } catch (error) {
    if (dotInputRevision !== revision) {
      result.textContent = 'Имя сервера изменилось — выполните новую проверку.';
      return;
    }
    result.textContent = 'Локальный прокси: ' + String(error);
    diagnostic.textContent = 'Тест не пройден';
    result.classList.add('bad');
  } finally {
    proxySmokeLoading = false;
    renderHomeConnection();
    button.disabled = false;
  }
}


function showTestHeading(title, hint) {
  get('connection-title').textContent = title;
  get('connection-hint').textContent = hint;
}

function setTestStep(id, diagnosticId, message, status) {
  const result = get(id);
  result.textContent = message;
  result.classList.toggle('good', status === 'good');
  result.classList.toggle('bad', status === 'bad');
  get(diagnosticId).textContent = status === 'good' ? 'Успешно' :
    status === 'bad' ? 'Ошибка' : 'Не проверено';
}

// Use the saved profile in the LocalSystem service. No credential is
// copied into the UI and no Windows DNS setting is changed by these tests.
async function testSavedProfile(which = 'both') {
  if (systemDnsOperationPending || systemDnsLoading || connectionTestBusy() || typeof invoke !== 'function') return;
  const buttons = [get('run-all-tests'), get('check-dot'), get('check-proxy')];
  fullTestLoading = true;
  renderHomeConnection();
  buttons.forEach(button => { button.disabled = true; });
  try {
    if (which !== 'proxy') {
      showTestHeading('Проверяю сохранённый DNS…', '');
      setTestStep('dot-status', 'dot-diag-state', 'Проверяю TLS и DNS A/AAAA…', 'pending');
      await invoke('launch_system_dns_action', { action: 'TestSaved', host: null });
      setTestStep('dot-status', 'dot-diag-state', 'TLS и DNS A/AAAA подтверждены', 'good');
    }
    if (which !== 'dot') {
      if (systemDnsState !== 'active') {
        setTestStep('proxy-status', 'proxy-diag-state', 'Локальный DNS не проверен: выключен', 'pending');
      } else {
        const report = await invoke('inspect_dns');
        const v4 = report.local.ipv4.ok;
        const v6 = report.local.ipv6.ok;
        setTestStep('proxy-status', 'proxy-diag-state',
          v4 && v6 ? 'Локальный DNS IPv4/IPv6 отвечает' : 'Локальный DNS: есть ошибки',
          v4 && v6 ? 'good' : 'bad');
      }
    }
    showTestHeading(systemDnsState === 'active' ? 'Проверка завершена' : 'Адрес проверен — Smart DNS выключен', 'DoT проверен через сохранённые IP. Для включения вернитесь на главную и нажмите центральную кнопку.');
  } catch (error) {
    if (which === 'proxy') {
      setTestStep('proxy-status', 'proxy-diag-state', String(error), 'bad');
    } else {
      setTestStep('dot-status', 'dot-diag-state', String(error), 'bad');
    }
    showTestHeading('Не удалось проверить соединение', 'Подробности указаны ниже.');
  } finally {
    fullTestLoading = false;
    renderHomeConnection();
    buttons.forEach(button => { button.disabled = false; });
  }
}

async function runAllTests() {
  if (systemDnsOperationPending || systemDnsLoading || connectionTestBusy()) return;
  const input = get('dot-host');
  const host = input.value.trim();
  if (systemDnsConfigured && !profileEditing) {
    return testSavedProfile();
  }
  if (host && requestedRegion && personalRegion(host.toLowerCase().replace(/\.$/, '')) !== requestedRegion) {
    showTestHeading('Адрес другой страны', 'Вставьте персональный DNS именно выбранной страны.');
    input.focus();
    return;
  }
  if (!host) {
    input.setAttribute('aria-invalid', 'true');
    showTestHeading('Нужен адрес DNS', 'Введите персональный DoT-адрес из подписки и повторите проверку.');
    input.focus();
    return;
  }
  if (typeof invoke !== 'function') {
    showTestHeading('Запустите EXE на Windows', 'В браузерном просмотре реальные сетевые проверки недоступны.');
    return;
  }
  const revision = dotInputRevision;
  const buttons = [get('run-all-tests'), get('check-dot'), get('check-proxy')];
  fullTestLoading = true;
  renderHomeConnection();
  buttons.forEach(button => { button.disabled = true; });
  let phase = 'dot';
  setTestStep('dot-status', 'dot-diag-state', 'Проверяю сертификат TLS и DNS-ответы…', 'pending');
  setTestStep('proxy-status', 'proxy-diag-state', 'Ожидает защищённого DNS', 'pending');
  showTestHeading('Проверяю защищённый DNS…', 'Первый этап: TLS и ответы A / AAAA через порт 853.');
  try {
    const tls = await invoke('probe_personal_dot', { host });
    if (revision !== dotInputRevision) return;
    if (!tls.complete) {
      const reason = tls.ipv4.ok ? tls.ipv6.error : tls.ipv4.error;
      setTestStep('dot-status', 'dot-diag-state', 'TLS проверен, но DNS-запрос не прошёл: ' + (reason || 'нет ответа'), 'bad');
      setTestStep('proxy-status', 'proxy-diag-state', 'Пропущен: сначала нужен DoT', 'pending');
      showTestHeading('DoT не прошёл проверку', 'Адрес верный? Посмотрите сообщение первого этапа.');
      return;
    }
    setTestStep('dot-status', 'dot-diag-state', 'TLS и DNS A/AAAA подтверждены · ' + tls.elapsed_ms + ' мс', 'good');
    phase = 'proxy';
    showTestHeading('Проверяю DNS-прокси…', 'Второй этап: временный UDP → DoT, без изменения настроек Windows.');
    setTestStep('proxy-status', 'proxy-diag-state', 'Проверяю локальную передачу DNS…', 'pending');
    const proxy = await invoke('smoke_local_dot_proxy', { host });
    if (revision !== dotInputRevision) return;
    if (!proxy.success) {
      setTestStep('proxy-status', 'proxy-diag-state', 'Положительный ответ DNS не получен', 'bad');
      showTestHeading('Прокси не прошёл проверку', 'DoT работает, но локальная передача DNS не подтверждена.');
      return;
    }
    setTestStep('proxy-status', 'proxy-diag-state',
      'UDP → DoT подтверждён · ' + proxy.elapsed_ms + ' мс · прокси закрыт', 'good');
    showTestHeading('Адрес проверен — Smart DNS ещё не включён', 'DoT и UDP-прокси отвечают. Текущее состояние системного DNS показано на главной.');
  } catch (error) {
    if (revision !== dotInputRevision) return;
    if (phase === 'dot') {
      setTestStep('dot-status', 'dot-diag-state', 'DoT: ' + String(error), 'bad');
      setTestStep('proxy-status', 'proxy-diag-state', 'Пропущен: сначала нужен DoT', 'pending');
      showTestHeading('DoT не прошёл проверку', 'Проверьте DNS-имя и доступность порта TCP 853.');
    } else {
      setTestStep('proxy-status', 'proxy-diag-state', 'Прокси: ' + String(error), 'bad');
      showTestHeading('Прокси не прошёл проверку', 'DoT работает, но локальный UDP-тест не подтвердился.');
    }
  } finally {
    fullTestLoading = false;
    renderHomeConnection();
    buttons.forEach(button => { button.disabled = false; });
  }
}

get('run-all-tests').addEventListener('click', runAllTests);
get('check-dot').addEventListener('click', checkPersonalDot);
get('check-proxy').addEventListener('click', smokeProxy);
get('dot-host').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    get('apply-new-dot').click();
  }
});
get('dot-host').addEventListener('input', () => {
  profileNotice = '';
  get('system-dns-message').textContent = '';
  dotInputRevision += 1;
  get('dot-host').removeAttribute('aria-invalid');
  showTestHeading('Проверка нового DNS-адреса', 'Проверьте новый адрес перед включением на главной.');
  get('dot-status').textContent = 'Адрес изменён — проверка требуется заново.';
  renderHomeConnection();
  get('dot-status').classList.remove('good', 'bad');
  get('dot-diag-state').textContent = 'Не проверено';
  get('proxy-status').textContent = 'Адрес изменился — проверка локального прокси сброшена.';
  get('proxy-status').classList.remove('good', 'bad');
  get('proxy-diag-state').textContent = 'Не проверено';
});

// Startup is read-only. No redundant Rust round-trip or adapter enumeration.
renderHomeConnection();
if (typeof invoke === 'function') {
  void refreshIdleSystemDns();
} else {
  systemDnsState = 'unknown';
  renderHomeConnection();
}
