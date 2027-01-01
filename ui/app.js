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
let pendingRemoveRegion = null;
let pendingRemoveTimer = null;

const COUNTRY_NAMES = {
  de: 'Германия', fi: 'Финляндия', nl: 'Нидерланды', us: 'США',
  gb: 'Великобритания', fr: 'Франция', se: 'Швеция', ch: 'Швейцария',
  pl: 'Польша', tr: 'Турция', sg: 'Сингапур', jp: 'Япония',
  ca: 'Канада', es: 'Испания', it: 'Италия', at: 'Австрия',
  cz: 'Чехия', lv: 'Латвия', lt: 'Литва', ee: 'Эстония',
  kz: 'Казахстан', ae: 'ОАЭ', cy: 'Кипр', no: 'Норвегия',
  dk: 'Дания', be: 'Бельгия', ie: 'Ирландия', pt: 'Португалия',
  ro: 'Румыния', bg: 'Болгария', ua: 'Украина', ru: 'Россия',
  by: 'Беларусь', au: 'Австралия', kr: 'Южная Корея', hk: 'Гонконг',
  in: 'Индия', br: 'Бразилия', il: 'Израиль', xx: 'Другой DNS'
};

let ruRegionNames = null;
try {
  if (typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function') {
    ruRegionNames = new Intl.DisplayNames(['ru'], { type: 'region' });
  }
} catch {
  ruRegionNames = null;
}

function isValidRegionCode(code) {
  return typeof code === 'string' && /^[a-z]{2}$/.test(code);
}

// Offline-only fallback for the two unambiguous legacy MNEBY zones.
// Never guess `.by.mnebyvpn.site` as Belarus — real egress/server IP GeoIP decides.
function personalRegion(host) {
  const normalized = String(host || '').trim().toLowerCase().replace(/\.$/, '');
  if (!normalized.endsWith('.mnebyvpn.site')) return null;
  const prefix = normalized.slice(0, -'.mnebyvpn.site'.length);
  const parts = prefix.split('.');
  if (parts.length < 2) return null;
  const zone = parts[parts.length - 1];
  if (zone === 'dns') return 'de';
  if (zone === 'fi') return 'fi';
  return null;
}

function regionName(region) {
  const code = String(region || '').toLowerCase();
  if (!code) return '';
  if (COUNTRY_NAMES[code]) return COUNTRY_NAMES[code];
  if (isValidRegionCode(code) && ruRegionNames) {
    try {
      const name = ruRegionNames.of(code.toUpperCase());
      if (name && name.toUpperCase() !== code.toUpperCase()) return name;
    } catch {
      // fall through to uppercase code
    }
  }
  return code.toUpperCase();
}

const FLAG_STRIPES_H = {
  de: ['#111111', '#d4202a', '#ffcc00'],
  nl: ['#ae1c28', '#ffffff', '#21468b'],
  ru: ['#ffffff', '#0039a6', '#d52b1e'],
  ua: ['#0057b7', '#ffd700'],
  pl: ['#ffffff', '#dc143c'],
  at: ['#ed2939', '#ffffff', '#ed2939'],
  ee: ['#0072ce', '#111111', '#ffffff'],
  lt: ['#fdb913', '#006a44', '#c1272d'],
  bg: ['#ffffff', '#00966e', '#d62612'],
  es: ['#aa151b', '#f1bf00', '#f1bf00', '#aa151b'],
  lv: ['#9e3039', '#9e3039', '#ffffff', '#9e3039', '#9e3039'],
  ae: ['#00732f', '#ffffff', '#111111']
};

const FLAG_STRIPES_V = {
  fr: ['#002395', '#ffffff', '#ed2939'],
  it: ['#009246', '#ffffff', '#ce2b37'],
  be: ['#111111', '#fdda24', '#ef3340'],
  ie: ['#169b62', '#ffffff', '#ff883e'],
  ro: ['#002b7f', '#fcd116', '#ce1126']
};

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function createPlusSvg(size = 18) {
  if (typeof document.createElementNS !== 'function') return '+';
  const svg = svgEl('svg', {
    viewBox: '0 0 24 24',
    width: size,
    height: size,
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 2.1,
    'stroke-linecap': 'round',
    'aria-hidden': 'true'
  });
  svg.append(
    svgEl('line', { x1: 12, y1: 5, x2: 12, y2: 19 }),
    svgEl('line', { x1: 5, y1: 12, x2: 19, y2: 12 })
  );
  return svg;
}

function createCloseSvg(size = 14) {
  if (typeof document.createElementNS !== 'function') return '×';
  const svg = svgEl('svg', {
    viewBox: '0 0 24 24',
    width: size,
    height: size,
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 2.2,
    'stroke-linecap': 'round',
    'aria-hidden': 'true'
  });
  svg.append(
    svgEl('line', { x1: 6, y1: 6, x2: 18, y2: 18 }),
    svgEl('line', { x1: 18, y1: 6, x2: 6, y2: 18 })
  );
  return svg;
}

function clearPendingRemove() {
  pendingRemoveRegion = null;
  if (pendingRemoveTimer && typeof window.clearTimeout === 'function') {
    window.clearTimeout(pendingRemoveTimer);
  }
  pendingRemoveTimer = null;
}

function createFlagElement(region) {
  const code = String(region || '').toLowerCase();
  const span = document.createElement('span');
  span.className = 'flag';
  span.setAttribute('aria-hidden', 'true');
  if (typeof document.createElementNS !== 'function') {
    span.textContent = code === 'xx' ? '🌐' : code.toUpperCase();
    return span;
  }
  if (code === 'xx' || !isValidRegionCode(code)) {
    span.classList.add('flag-globe');
    const svg = svgEl('svg', { viewBox: '0 0 24 24', width: 22, height: 22 });
    svg.append(
      svgEl('circle', { cx: 12, cy: 12, r: 10, fill: '#122640', stroke: '#4df0ff', 'stroke-width': 1.5 }),
      svgEl('ellipse', { cx: 12, cy: 12, rx: 4.5, ry: 9.5, fill: 'none', stroke: '#4df0ff', 'stroke-width': 1.2 }),
      svgEl('line', { x1: 2.5, y1: 12, x2: 21.5, y2: 12, stroke: '#4df0ff', 'stroke-width': 1.2 }),
      svgEl('line', { x1: 4, y1: 7.5, x2: 20, y2: 7.5, stroke: '#4df0ff', 'stroke-width': 1 }),
      svgEl('line', { x1: 4, y1: 16.5, x2: 20, y2: 16.5, stroke: '#4df0ff', 'stroke-width': 1 })
    );
    span.append(svg);
    return span;
  }
  const svg = svgEl('svg', { viewBox: '0 0 24 24', width: 22, height: 22 });
  if (FLAG_STRIPES_H[code]) {
    const colors = FLAG_STRIPES_H[code];
    const h = 24 / colors.length;
    colors.forEach((fill, idx) => svg.append(svgEl('rect', { x: 0, y: idx * h, width: 24, height: h + 0.3, fill })));
    if (code === 'ae') svg.append(svgEl('rect', { x: 0, y: 0, width: 7, height: 24, fill: '#ff0000' }));
    span.append(svg);
    return span;
  }
  if (FLAG_STRIPES_V[code]) {
    const colors = FLAG_STRIPES_V[code];
    const w = 24 / colors.length;
    colors.forEach((fill, idx) => svg.append(svgEl('rect', { x: idx * w, y: 0, width: w + 0.3, height: 24, fill })));
    span.append(svg);
    return span;
  }
  if (code === 'fi') {
    svg.append(
      svgEl('rect', { x: 0, y: 0, width: 24, height: 24, fill: '#ffffff' }),
      svgEl('rect', { x: 0, y: 9.5, width: 24, height: 5, fill: '#0b3d91' }),
      svgEl('rect', { x: 7, y: 0, width: 5, height: 24, fill: '#0b3d91' })
    );
  } else if (code === 'se') {
    svg.append(
      svgEl('rect', { x: 0, y: 0, width: 24, height: 24, fill: '#006aa7' }),
      svgEl('rect', { x: 0, y: 9.5, width: 24, height: 5, fill: '#fecc00' }),
      svgEl('rect', { x: 7, y: 0, width: 5, height: 24, fill: '#fecc00' })
    );
  } else if (code === 'no' || code === 'dk') {
    const bg = code === 'no' ? '#ba0c2f' : '#c60c30';
    svg.append(
      svgEl('rect', { x: 0, y: 0, width: 24, height: 24, fill: bg }),
      svgEl('rect', { x: 0, y: 9, width: 24, height: 6, fill: '#ffffff' }),
      svgEl('rect', { x: 6.5, y: 0, width: 6, height: 24, fill: '#ffffff' })
    );
    if (code === 'no') {
      svg.append(
        svgEl('rect', { x: 0, y: 10.5, width: 24, height: 3, fill: '#00205b' }),
        svgEl('rect', { x: 8, y: 0, width: 3, height: 24, fill: '#00205b' })
      );
    }
  } else if (code === 'ch') {
    svg.append(
      svgEl('rect', { x: 0, y: 0, width: 24, height: 24, fill: '#d52b1e' }),
      svgEl('rect', { x: 10, y: 5, width: 4, height: 14, fill: '#ffffff' }),
      svgEl('rect', { x: 5, y: 10, width: 14, height: 4, fill: '#ffffff' })
    );
  } else if (code === 'jp') {
    svg.append(
      svgEl('rect', { x: 0, y: 0, width: 24, height: 24, fill: '#ffffff' }),
      svgEl('circle', { cx: 12, cy: 12, r: 5.5, fill: '#bc002d' })
    );
  } else if (code === 'tr') {
    svg.append(
      svgEl('rect', { x: 0, y: 0, width: 24, height: 24, fill: '#e30a17' }),
      svgEl('circle', { cx: 10.5, cy: 12, r: 5.2, fill: '#ffffff' }),
      svgEl('circle', { cx: 12.2, cy: 12, r: 4.1, fill: '#e30a17' }),
      svgEl('circle', { cx: 16.5, cy: 12, r: 1.5, fill: '#ffffff' })
    );
  } else if (code === 'us') {
    svg.append(svgEl('rect', { x: 0, y: 0, width: 24, height: 24, fill: '#ffffff' }));
    for (let i = 0; i < 13; i += 2) {
      svg.append(svgEl('rect', { x: 0, y: i * (24 / 13), width: 24, height: 24 / 13 + 0.2, fill: '#b22234' }));
    }
    svg.append(svgEl('rect', { x: 0, y: 0, width: 12, height: 13, fill: '#3c3b6e' }));
    svg.append(
      svgEl('circle', { cx: 3.5, cy: 4, r: 0.9, fill: '#ffffff' }),
      svgEl('circle', { cx: 8, cy: 4, r: 0.9, fill: '#ffffff' }),
      svgEl('circle', { cx: 5.7, cy: 7, r: 0.9, fill: '#ffffff' }),
      svgEl('circle', { cx: 3.5, cy: 10, r: 0.9, fill: '#ffffff' }),
      svgEl('circle', { cx: 8, cy: 10, r: 0.9, fill: '#ffffff' })
    );
  } else if (code === 'gb') {
    svg.append(
      svgEl('rect', { x: 0, y: 0, width: 24, height: 24, fill: '#012169' }),
      svgEl('line', { x1: 0, y1: 0, x2: 24, y2: 24, stroke: '#ffffff', 'stroke-width': 4 }),
      svgEl('line', { x1: 24, y1: 0, x2: 0, y2: 24, stroke: '#ffffff', 'stroke-width': 4 }),
      svgEl('line', { x1: 0, y1: 0, x2: 24, y2: 24, stroke: '#c8102e', 'stroke-width': 1.8 }),
      svgEl('line', { x1: 24, y1: 0, x2: 0, y2: 24, stroke: '#c8102e', 'stroke-width': 1.8 }),
      svgEl('rect', { x: 0, y: 9, width: 24, height: 6, fill: '#ffffff' }),
      svgEl('rect', { x: 9, y: 0, width: 6, height: 24, fill: '#ffffff' }),
      svgEl('rect', { x: 0, y: 10.2, width: 24, height: 3.6, fill: '#c8102e' }),
      svgEl('rect', { x: 10.2, y: 0, width: 3.6, height: 24, fill: '#c8102e' })
    );
  } else if (code === 'ca') {
    svg.append(
      svgEl('rect', { x: 0, y: 0, width: 6, height: 24, fill: '#d80621' }),
      svgEl('rect', { x: 6, y: 0, width: 12, height: 24, fill: '#ffffff' }),
      svgEl('rect', { x: 18, y: 0, width: 6, height: 24, fill: '#d80621' }),
      svgEl('polygon', { points: '12,6.5 13.5,11 16,10.5 13.8,13.2 14.8,16 12,14.3 9.2,16 10.2,13.2 8,10.5 10.5,11', fill: '#d80621' })
    );
  } else if (code === 'cz') {
    svg.append(
      svgEl('rect', { x: 0, y: 0, width: 24, height: 12, fill: '#ffffff' }),
      svgEl('rect', { x: 0, y: 12, width: 24, height: 12, fill: '#d7141a' }),
      svgEl('polygon', { points: '0,0 12,12 0,24', fill: '#11457e' })
    );
  } else if (code === 'sg') {
    svg.append(
      svgEl('rect', { x: 0, y: 0, width: 24, height: 12, fill: '#ef3340' }),
      svgEl('rect', { x: 0, y: 12, width: 24, height: 12, fill: '#ffffff' }),
      svgEl('circle', { cx: 8, cy: 6.5, r: 3.4, fill: '#ffffff' }),
      svgEl('circle', { cx: 9.2, cy: 6.5, r: 2.9, fill: '#ef3340' })
    );
  } else if (code === 'cy') {
    svg.append(
      svgEl('rect', { x: 0, y: 0, width: 24, height: 24, fill: '#ffffff' }),
      svgEl('ellipse', { cx: 12, cy: 11.5, rx: 6, ry: 3.2, fill: '#d57800' }),
      svgEl('line', { x1: 7.5, y1: 16.5, x2: 12, y2: 18, stroke: '#4e5b31', 'stroke-width': 1.6 }),
      svgEl('line', { x1: 16.5, y1: 16.5, x2: 12, y2: 18, stroke: '#4e5b31', 'stroke-width': 1.6 })
    );
  } else if (code === 'kz') {
    svg.append(
      svgEl('rect', { x: 0, y: 0, width: 24, height: 24, fill: '#00afca' }),
      svgEl('circle', { cx: 12, cy: 12, r: 4.5, fill: '#fec50c' })
    );
  } else if (code === 'pt') {
    svg.append(
      svgEl('rect', { x: 0, y: 0, width: 9.5, height: 24, fill: '#006600' }),
      svgEl('rect', { x: 9.5, y: 0, width: 14.5, height: 24, fill: '#ff0000' }),
      svgEl('circle', { cx: 9.5, cy: 12, r: 3.2, fill: '#ffcc00' })
    );
  } else {
    span.classList.add('flag-badge');
    span.textContent = code.toUpperCase();
    return span;
  }
  span.append(svg);
  return span;
}

function normalizeHostInput(raw) {
  let text = String(raw || '').trim();
  if (!text) return '';
  const lower = text.toLowerCase();
  for (const prefix of ['tls://', 'dot://', 'https://', 'http://', 'dns://']) {
    if (lower.startsWith(prefix)) {
      text = text.slice(prefix.length);
      break;
    }
  }
  text = text.split(/[/?#]/)[0];
  if (text.includes(':') && !text.includes('[')) {
    const [hostOnly, port] = text.split(':');
    if (port === '853' || port === '443') text = hostOnly;
  }
  return text.toLowerCase().replace(/\.$/, '');
}

function validateHostInput(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return { ok: false, error: 'Введите ссылку или адрес DNS.' };
  if (/[\r\n\0]/.test(trimmed) || /\s/.test(trimmed)) {
    return { ok: false, error: 'Ссылка DNS не должна содержать пробелы или переносы строк.' };
  }
  const lower = trimmed.toLowerCase();
  let isHttps = false;
  let rest = trimmed;
  if (lower.startsWith('tls://')) rest = trimmed.slice(6);
  else if (lower.startsWith('dot://')) rest = trimmed.slice(6);
  else if (lower.startsWith('https://')) { isHttps = true; rest = trimmed.slice(8); }
  else if (lower.startsWith('http://')) rest = trimmed.slice(7);
  else if (lower.startsWith('dns://')) rest = trimmed.slice(6);
  else if (lower.includes('://')) {
    return { ok: false, error: 'Поддерживаются ссылки dns://, tls://, dot://, https:// или доменное имя.' };
  }
  const authority = rest.split(/[/?#]/)[0];
  if (!authority) return { ok: false, error: 'В ссылке DNS не указано доменное имя.' };
  if (authority.includes('@')) return { ok: false, error: 'Ссылка DNS не должна содержать логин или пароль.' };
  if (authority.includes('[') || authority.includes(']')) {
    return { ok: false, error: 'Укажите доменное имя сервера, а не IPv6-адрес.' };
  }
  let hostPart = authority;
  if (authority.includes(':')) {
    const parts = authority.split(':');
    if (parts.length !== 2 || !/^\d+$/.test(parts[1])) {
      return { ok: false, error: 'Поддерживается DNS-over-TLS (порт 853). Укажите домен без нестандартного порта.' };
    }
    const port = Number(parts[1]);
    if (port !== 853 && !(isHttps && port === 443)) {
      return { ok: false, error: 'Поддерживается DNS-over-TLS (порт 853). Укажите домен без нестандартного порта.' };
    }
    hostPart = parts[0];
  }
  const host = hostPart.toLowerCase().replace(/\.$/, '');
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    return { ok: false, error: 'Укажите доменное имя DNS, а не IP-адрес.' };
  }
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    return { ok: false, error: 'Локальные имена нельзя использовать как DNS-сервер.' };
  }
  if (host.length < 4 || host.length > 253 || !host.includes('.') ||
      host.split('.').some(label => !label || label.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label))) {
    return { ok: false, error: 'Некорректное доменное имя DNS. Пример: dns.example.com или ключ.dns.mnebyvpn.site' };
  }
  return { ok: true, host };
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
  const bar = get('brandbar');
  if (bar) bar.hidden = tab !== 'home';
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
get('close-menu-button').addEventListener('click', () => { closeDesignMenu(); get('menu-button').focus(); });
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !get('menu-drawer').hidden) {
    closeDesignMenu(); get('menu-button').focus();
  }
});
function openAddDnsEditor() {
  if (connectionTestBusy() || systemDnsOperationPending || systemDnsLoading) return;
  clearPendingRemove();
  homeFailure = '';
  profileNotice = '';
  requestedRegion = null;
  returnHomeAfterSave = true;
  profileEditing = true;
  openTab('settings');
  renderProfileState();
  get('dot-help').textContent = 'Страна определится автоматически по IP';
  get('dot-host').focus();
}

function renderRegionRow(busy) {
  const row = get('region-row');
  if (!row) return;
  row.replaceChildren();
  const countries = savedRegions.filter(isValidRegionCode);
  if (!countries.length) {
    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'region-button add-dns-button';
    addBtn.dataset.action = 'add-dns';
    addBtn.append(createPlusSvg(20));
    const text = document.createElement('span');
    text.textContent = 'Добавить DNS';
    addBtn.append(text);
    addBtn.setAttribute('aria-label', 'Добавить DNS');
    addBtn.disabled = busy;
    addBtn.addEventListener('click', openAddDnsEditor);
    row.append(addBtn);
    return;
  }
  const list = document.createElement('div');
  list.className = 'region-list';
  for (const code of countries) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'region-button';
    button.dataset.region = code;
    const selected = systemDnsConfigured && savedProfileRegion === code;
    button.setAttribute('aria-pressed', String(selected));
    button.classList.toggle('selected', selected);
    button.classList.toggle('stored', true);
    const label = regionName(code);
    button.setAttribute('aria-label', label + (selected ? ', выбрана' : ', переключиться'));
    button.disabled = busy;
    button.append(createFlagElement(code));
    const text = document.createElement('span');
    text.className = 'region-label';
    text.textContent = label;
    button.append(text);
    button.addEventListener('click', async () => {
      if (connectionTestBusy() || systemDnsOperationPending || systemDnsLoading) return;
      if (systemDnsConfigured && savedProfileRegion === code && !profileEditing) {
        get('toggle-system-dns').focus();
        return;
      }
      homeFailure = '';
      if (!['active', 'disabled', 'not-installed'].includes(systemDnsState)) {
        homeFailure = 'Сначала восстановите DNS центральной кнопкой.';
        renderHomeConnection();
        return;
      }
      await switchSavedRegion(code);
    });
    list.append(button);
  }
  const addMore = document.createElement('button');
  addMore.type = 'button';
  addMore.className = 'region-button add-region-button';
  addMore.dataset.action = 'add-dns';
  addMore.append(createPlusSvg(22));
  addMore.setAttribute('aria-label', 'Добавить ещё один DNS');
  addMore.title = 'Добавить ещё один DNS';
  addMore.disabled = busy;
  addMore.addEventListener('click', openAddDnsEditor);
  row.append(list, addMore);
  if (typeof window.requestAnimationFrame === 'function') {
    window.requestAnimationFrame(() => {
      if (list.isConnected) {
        list.classList.toggle('has-overflow', list.scrollWidth > list.clientWidth + 2);
      }
    });
  }
}

function returnHome() {
  if (systemDnsOperationPending || systemDnsLoading || connectionTestBusy()) return;
  clearPendingRemove();
  requestedRegion = null;
  returnHomeAfterSave = false;
  profileEditing = false;
  profileNotice = '';
  get('dot-host').value = '';
  dotInputRevision += 1;
  get('dot-host').removeAttribute('aria-invalid');
  get('dot-help').textContent = 'Страна определится автоматически по IP';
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
    meta.className = 'adapter-dot ' + (adapter.operational ? 'active' : 'idle');
    meta.setAttribute('aria-label', adapter.operational ? 'Активен' : 'Отключён');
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
get('check-domain').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    get('check-compatibility').click();
  }
});

async function checkPersonalDot() {
  if (systemDnsOperationPending || systemDnsLoading || connectionTestBusy()) return;
  const rawHost = get('dot-host').value;
  const requestRevision = dotInputRevision;
  const button = get('check-dot');
  const result = get('dot-status');
  const diagnostic = get('dot-diag-state');
  if (systemDnsConfigured && !profileEditing) {
    return testSavedProfile('dot');
  }
  const checked = validateHostInput(rawHost);
  if (!checked.ok) {
    result.textContent = checked.error;
    result.classList.add('bad');
    return;
  }
  const host = checked.host;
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
    if (dotInputRevision !== requestRevision || normalizeHostInput(get('dot-host').value) !== host) {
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

async function removeSavedRegion(code) {
  if (connectionTestBusy() || systemDnsOperationPending || systemDnsLoading || typeof invoke !== 'function') return;
  if (systemDnsState !== 'disabled') {
    profileNotice = 'Выключите DNS на главной, чтобы удалить профиль.';
    get('system-dns-message').textContent = profileNotice;
    return;
  }
  const generation = ++systemDnsPollGeneration;
  systemDnsOperationPending = true;
  systemDnsPendingAction = 'Remove';
  profileNotice = '';
  homeFailure = '';
  renderHomeConnection();
  try {
    await invoke('launch_system_dns_action', { action: 'RemoveRegion', host: null, region: code });
    if (generation !== systemDnsPollGeneration) return;
    await refreshSystemDns();
    profileNotice = 'Профиль «' + regionName(code) + '» удалён.';
    get('system-dns-message').textContent = profileNotice;
  } catch (error) {
    await refreshSystemDns();
    profileNotice = 'Не удалось удалить профиль: ' + String(error);
    get('system-dns-message').textContent = profileNotice;
  } finally {
    systemDnsOperationPending = false;
    systemDnsPendingAction = null;
    renderHomeConnection();
  }
}

function renderProfileState() {
  const saved = systemDnsConfigured && !profileEditing;
  const savedRow = get('profile-saved');
  savedRow.hidden = !saved;
  savedRow.classList.toggle('is-disconnected', systemDnsState !== 'active' && systemDnsState !== 'error');
  savedRow.classList.toggle('is-error', systemDnsState === 'error');
  get('profile-editor').hidden = saved;
  const activeName = regionName(savedProfileRegion);
  const label = get('profile-saved-label');
  if (label) {
    const isConnected = systemDnsState === 'active' && systemDnsHealthy;
    label.textContent = activeName
      ? (isConnected ? 'Подключено: ' : 'Выбрана: ') + activeName
      : 'Адрес сохранён';
  }
  const note = get('profile-saved-note');
  const canEdit = ['disabled', 'not-installed', 'active'].includes(systemDnsState);
  const canRemove = systemDnsState === 'disabled';
  if (note) {
    const parts = [];
    if (!canRemove && ['active', 'starting'].includes(systemDnsState)) {
      parts.push('Выключите DNS, чтобы удалить профиль');
    }
    note.textContent = parts.join(' · ');
  }
  const listEl = get('saved-regions-list');
  if (listEl) {
    listEl.replaceChildren();
    listEl.hidden = !savedRegions.length || profileEditing;
    for (const code of savedRegions) {
      const chip = document.createElement('div');
      const selected = systemDnsConfigured && savedProfileRegion === code;
      chip.className = 'saved-region-chip' + (selected ? ' selected' : '');
      const selectBtn = document.createElement('button');
      selectBtn.type = 'button';
      selectBtn.className = 'saved-region-select';
      selectBtn.disabled = connectionTestBusy() || systemDnsOperationPending || selected;
      selectBtn.setAttribute('aria-pressed', String(selected));
      selectBtn.append(createFlagElement(code));
      const nameSpan = document.createElement('span');
      nameSpan.textContent = regionName(code);
      selectBtn.append(nameSpan);
      if (selected) {
        const tag = document.createElement('span');
        tag.className = 'active-tag';
        tag.textContent = 'Активна';
        selectBtn.append(tag);
      }
      selectBtn.addEventListener('click', () => {
        if (!selected) void switchSavedRegion(code);
      });
      const confirming = pendingRemoveRegion === code;
      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'saved-region-remove' + (confirming ? ' confirming' : '');
      if (confirming) {
        removeBtn.textContent = 'Удалить?';
        removeBtn.setAttribute('aria-label', 'Подтвердить удаление ' + regionName(code));
      } else {
        removeBtn.append(createCloseSvg(13));
        removeBtn.setAttribute('aria-label', 'Удалить ' + regionName(code));
      }
      removeBtn.title = confirming ? 'Нажмите ещё раз для удаления' : 'Удалить ' + regionName(code);
      removeBtn.disabled = connectionTestBusy() || systemDnsOperationPending || !canRemove;
      removeBtn.addEventListener('click', () => {
        if (pendingRemoveRegion !== code) {
          clearPendingRemove();
          pendingRemoveRegion = code;
          if (typeof window.setTimeout === 'function') {
            pendingRemoveTimer = window.setTimeout(() => {
              if (pendingRemoveRegion === code) {
                clearPendingRemove();
                renderProfileState();
              }
            }, 3500);
          }
          renderProfileState();
          return;
        }
        clearPendingRemove();
        void removeSavedRegion(code);
      });
      chip.append(selectBtn, removeBtn);
      listEl.append(chip);
    }
  }
  get('edit-profile').disabled = connectionTestBusy() || systemDnsOperationPending || !canEdit;
  const cancelBtn = get('cancel-edit-profile');
  if (cancelBtn) {
    cancelBtn.hidden = !systemDnsConfigured;
    cancelBtn.disabled = connectionTestBusy() || systemDnsOperationPending;
  }
}

get('edit-profile').addEventListener('click', () => {
  if (connectionTestBusy() || systemDnsOperationPending ||
      !['disabled', 'not-installed', 'active'].includes(systemDnsState)) return;
  profileNotice = '';
  requestedRegion = null;
  get('dot-help').textContent = 'Вставьте любую ссылку или домен DNS — страна определится автоматически.';
  profileEditing = true;
  renderProfileState();
  get('dot-host').focus();
});

get('cancel-edit-profile').addEventListener('click', () => {
  if (connectionTestBusy() || systemDnsOperationPending) return;
  requestedRegion = null;
  returnHomeAfterSave = false;
  profileEditing = false;
  get('dot-host').value = '';
  dotInputRevision += 1;
  get('dot-host').removeAttribute('aria-invalid');
  renderProfileState();
});

const SYSTEM_DNS_POLL_INTERVAL_MS = 2000;
const SYSTEM_DNS_POLL_MAX_ATTEMPTS = 28;

function pollDelayMs(attempt) {
  return attempt < 4 ? 350 : SYSTEM_DNS_POLL_INTERVAL_MS;
}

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
  const activeCountry = regionName(savedProfileRegion);
  const baseSummary = active && !systemDnsHealthy ? 'Нет связи с DNS'
    : labels[systemDnsState] || labels.unknown;
  summary.textContent = active && systemDnsHealthy && activeCountry
    ? baseSummary + ' — ' + activeCountry
    : baseSummary;
  button.textContent = systemDnsOperationPending
    ? (systemDnsPendingAction === 'Disable' ? 'Отключение…'
      : systemDnsPendingAction === 'Save' ? 'Сохранение…'
      : systemDnsPendingAction === 'Remove' ? 'Удаление…'
      : systemDnsPendingAction === 'Upgrade' ? 'Обновление…'
      : systemDnsPendingAction === 'Switch' ? 'Смена страны…' : 'Подключение…')
    : recoveryNeeded ? 'Восстановить DNS' : active || connecting ? 'Выключить' : 'Включить';
  button.disabled = busy;
  button.setAttribute('aria-pressed', String(confirmed));
  button.setAttribute('aria-label', button.textContent);
  button.setAttribute('title', button.textContent);
  home.classList.toggle('is-active', confirmed);
  home.classList.toggle('is-connecting', connecting || systemDnsOperationPending);
  home.classList.toggle('is-pending', busy);
  home.classList.toggle('unhealthy', active && !systemDnsHealthy);
  home.classList.toggle('is-error', recoveryNeeded);
  renderProfileState();
  renderRegionRow(busy);
  get('settings-back').disabled = systemDnsOperationPending || connectionTestBusy();
  get('diagnostics-back').disabled = systemDnsOperationPending || connectionTestBusy();
  hint.textContent = systemDnsOperationPending
    ? (systemDnsState === 'not-installed' ? 'Подтвердите установку Windows' : button.textContent)
    : homeFailure || (systemDnsState === 'checking' ? 'Проверяю службу DNS…'
      : connecting && systemDnsLastError ? systemDnsLastError
      : active && !systemDnsHealthy
        ? (systemDnsLastError || 'Интернет заблокирован (Kill-Switch). Нажмите кнопку, чтобы отключить Smart DNS.')
      : recoveryNeeded || (systemDnsState === 'disabled' && systemDnsLastError)
        ? (systemDnsLastError ? String(systemDnsLastError).slice(0, 160) : 'Откройте «Проверка»')
        : (systemDnsState === 'not-installed' || systemDnsState === 'disabled') &&
            !systemDnsConfigured && !get('dot-host').value.trim()
          ? 'Добавьте ссылку DNS — страна определится автоматически' : '');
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
    const rawState = report.dns_state || 'unknown';
    const recoveryIncomplete = rawState === 'disabled' && report.recovery_state !== 'clear';
    const state = recoveryIncomplete ? 'error' : rawState;
    systemDnsState = state;
    systemDnsHealthy = report.probe?.ipv4?.ok === true && report.probe?.ipv6?.ok === true && !report.last_error;
    systemDnsConfigured = report.configured === true;
    savedProfileRegion = systemDnsConfigured && isValidRegionCode(report.profile_region)
      ? report.profile_region : null;
    const reportedRegions = Array.isArray(report.saved_regions)
      ? report.saved_regions.filter(isValidRegionCode)
      : [];
    if (savedProfileRegion && !reportedRegions.includes(savedProfileRegion)) {
      reportedRegions.push(savedProfileRegion);
    }
    savedRegions = [...new Set(reportedRegions)];
    systemDnsLastError = report.last_error || null;
    const labels = {
      disabled: 'Выключен',
      starting: 'Настраивается',
      active: 'Включён',
      restoring: 'Восстановление',
      error: 'Ошибка',
      unknown: 'Неизвестно'
    };
    const stateEl = get('system-dns-state');
    stateEl.textContent = recoveryIncomplete
      ? 'Нужен откат'
      : rawState === 'active' && !systemDnsHealthy ? 'DNS не отвечает' : labels[state] || state;
    stateEl.classList.toggle('good', rawState === 'active' && systemDnsHealthy);
    stateEl.classList.toggle('bad', state === 'error' || (rawState === 'active' && !systemDnsHealthy));
    // Only actionable errors occupy space; technical measurements live
    // in the Diagnostics tab instead of repeating under the profile field.
    get('system-dns-message').textContent = profileNotice || report.last_error ||
      ((rawState === 'disabled' || rawState === 'restoring' || rawState === 'error') &&
        report.recovery_state !== 'clear' ? 'Восстановление DNS не завершено' : '');
    renderHomeConnection();
    if (systemDnsLastError && (state === 'error' || recoveryIncomplete)) {
      get('home-action-hint').textContent = 'Причина: ' + systemDnsLastError;
    } else if (recoveryIncomplete) {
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
    const stateEl = get('system-dns-state');
    stateEl.textContent = uninstalled ? 'Не установлена' : 'Служба недоступна';
    stateEl.classList.remove('good', 'bad');
    if (!uninstalled) stateEl.classList.add('bad');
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
    await new Promise(resolve => window.setTimeout(resolve, pollDelayMs(attempt)));
    if (generation !== systemDnsPollGeneration) return;
    const state = await refreshSystemDns();
    if (generation !== systemDnsPollGeneration) return;
    if ((state === expected && (action !== 'Enable' || systemDnsHealthy)) ||
        (action === 'Enable' && state === 'active' && !systemDnsHealthy && attempt >= 3) ||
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
    await new Promise(resolve => window.setTimeout(resolve, pollDelayMs(attempt)));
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
      await invoke('launch_system_dns_action', { action: 'Disable', host: null, region: null });
      await waitRegionState('disabled', null, generation);
    }
    await invoke('launch_system_dns_action', { action: 'SelectRegion', host: null, region });
    await waitRegionState('disabled', region, generation);
    if (reconnect) {
      await invoke('launch_system_dns_action', { action: 'Enable', host: null, region: null });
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
    const message = await invoke('launch_system_dns_action', { action, host: host || null, region: null });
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
  const checked = validateHostInput(get('dot-host').value);
  if (!checked.ok) {
    get('dot-host').setAttribute('aria-invalid', 'true');
    profileNotice = checked.error;
    get('system-dns-message').textContent = profileNotice;
    get('dot-host').focus();
    return;
  }
  const host = checked.host;
  if (connectionTestBusy() || systemDnsOperationPending || systemDnsLoading) return;
  const reconnect = systemDnsState === 'active';
  if (!reconnect && !['disabled', 'not-installed'].includes(systemDnsState)) {
    get('system-dns-message').textContent = 'Сначала выключите DNS на главной.';
    return;
  }
  profileNotice = '';
  const button = get('apply-new-dot');
  button.disabled = true;
  button.textContent = 'Сохранение…';
  get('dot-host').disabled = true;
  get('system-dns-message').textContent = systemDnsState === 'not-installed'
    ? 'Устанавливаю службу DNS (подтвердите запрос Windows)…'
    : 'Определяю страну и сохраняю адрес…';
  systemDnsOperationPending = true;
  systemDnsPendingAction = 'Save';
  const generation = ++systemDnsPollGeneration;
  renderHomeConnection();
  try {
    if (reconnect) {
      await invoke('launch_system_dns_action', { action: 'Disable', host: null, region: null });
      await waitRegionState('disabled', null, generation);
    }
    const message = await invoke('launch_system_dns_action', { action: 'Save', host, region: null });
    await refreshSystemDns();
    // A protected IPC acknowledgement proves that the service stored the
    // profile. Its status publication can lag behind by one polling cycle.
    systemDnsConfigured = true;
    if (!savedProfileRegion) {
      const hintRegion = personalRegion(host);
      if (hintRegion) savedProfileRegion = hintRegion;
    }
    if (savedProfileRegion && !savedRegions.includes(savedProfileRegion)) {
      savedRegions.push(savedProfileRegion);
    }
    const detectedName = regionName(savedProfileRegion);
    profileEditing = false;
    const goHome = returnHomeAfterSave || requestedRegion !== null;
    requestedRegion = null;
    returnHomeAfterSave = false;
    homeFailure = '';
    get('dot-help').textContent = 'Вставьте любую ссылку или домен DNS — страна определится автоматически.';
    get('dot-host').value = '';
    get('dot-host').removeAttribute('aria-invalid');
    dotInputRevision += 1;
    setTestStep('dot-status', 'dot-diag-state', 'Не проверено', 'pending');
    setTestStep('proxy-status', 'proxy-diag-state', 'Не проверено', 'pending');
    profileNotice = detectedName ? 'Адрес DNS сохранён · страна: ' + detectedName : message;
    get('system-dns-message').textContent = profileNotice;
    if (goHome) {
      openTab('home');
    }
    if (reconnect) {
      const targetRegion = savedProfileRegion;
      if (systemDnsState !== 'disabled') {
        await waitRegionState('disabled', targetRegion, generation);
      }
      systemDnsPendingAction = 'Enable';
      renderHomeConnection();
      await invoke('launch_system_dns_action', { action: 'Enable', host: null, region: null });
      await waitRegionState('active', targetRegion, generation);
    }
  } catch (error) {
    await refreshSystemDns();
    profileNotice = 'Не удалось завершить настройку: ' + String(error);
    if (!get('home').classList.contains('hidden')) homeFailure = profileNotice;
    get('system-dns-message').textContent = profileNotice;
  } finally {
    systemDnsOperationPending = false;
    systemDnsPendingAction = null;
    button.disabled = false;
    button.textContent = 'Сохранить';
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
  const rawHost = get('dot-host').value;
  const revision = dotInputRevision;
  const button = get('check-proxy');
  const result = get('proxy-status');
  const diagnostic = get('proxy-diag-state');
  if (systemDnsConfigured && !profileEditing) {
    return testSavedProfile('proxy');
  }
  const checked = validateHostInput(rawHost);
  if (!checked.ok) {
    result.textContent = checked.error;
    result.classList.add('bad');
    return;
  }
  const host = checked.host;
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
  const dot = get(id === 'dot-status' ? 'dot-step-dot' : 'proxy-step-dot');
  if (dot) dot.dataset.state = status || 'idle';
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
  if (systemDnsConfigured && !profileEditing) {
    return testSavedProfile();
  }
  const checked = validateHostInput(input.value);
  if (!checked.ok) {
    input.setAttribute('aria-invalid', 'true');
    showTestHeading('Проверьте адрес DNS', checked.error);
    input.focus();
    return;
  }
  const host = checked.host;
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
  if (get('dot-step-dot')) get('dot-step-dot').dataset.state = 'idle';
  get('proxy-status').textContent = 'Адрес изменился — проверка локального прокси сброшена.';
  get('proxy-status').classList.remove('good', 'bad');
  get('proxy-diag-state').textContent = 'Не проверено';
  if (get('proxy-step-dot')) get('proxy-step-dot').dataset.state = 'idle';
});

// Startup is read-only. No redundant Rust round-trip or adapter enumeration.
renderHomeConnection();
if (typeof invoke === 'function') {
  void refreshIdleSystemDns();
} else {
  systemDnsState = 'unknown';
  renderHomeConnection();
}
