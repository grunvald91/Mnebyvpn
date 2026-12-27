import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {SEO_PAGES,SEO_REFERENCES,renderSeoPage} from '../apps/web/src/seo-pages.ts';
import {SEO_DIAGNOSTICS} from '../apps/web/src/seo-diagnostics.ts';
import {PUBLIC_SEO_PATHS,renderSitemap,canonicalAlias,requiresNoindex} from '../apps/web/src/seo-core.ts';

const ORIGIN='https://mnebyvpn.site';

test('public topic pages have crawlable metadata, unique H1, canonical and structured data',()=>{
  assert.equal(SEO_PAGES.length,7);
  assert.equal(new Set(SEO_PAGES.map(p=>p.path)).size,SEO_PAGES.length);
  const titles=new Set<string>();
  for(const page of SEO_PAGES){
    const html=renderSeoPage(page.path);
    assert.ok(html,page.path);
    assert.ok(html.includes('<html lang="ru">'));
    assert.ok(html.includes('<title>'+page.title+'</title>'));
    assert.ok(html.includes('<meta name="description" content="'));
    assert.ok(html.includes('rel="canonical" href="'+ORIGIN+page.path+'"'));
    assert.equal((html.match(/<h1>/g)??[]).length,1,page.path);
    assert.ok(html.includes('<script type="application/ld+json">'),page.path);
    assert.ok(html.includes('"BreadcrumbList"'),page.path);
    assert.ok(html.includes('class="seo-faq"'),page.path);
    assert.ok(html.includes('href="/#plans"'),page.path);
    assert.ok(!html.includes('name="robots" content="noindex"'),page.path);
    assert.ok(!html.includes('/sub/')&&!html.includes('/payment/'),page.path);
    assert.ok(!titles.has(page.title),page.title);
    titles.add(page.title);
    assert.equal(canonicalAlias(page.path+'/'),page.path);
    assert.equal(requiresNoindex(page.path),false);
    assert.ok(PUBLIC_SEO_PATHS.includes(page.path));
  }
});

test('sitemap covers new public pages but not authorization, checkout or opaque credentials',()=>{
  const xml=renderSitemap(ORIGIN);
  for(const page of SEO_PAGES)assert.ok(xml.includes('<loc>'+ORIGIN+page.path+'</loc>'));
  for(const excluded of ['/api/','/auth/','/payment/','/sub/','/install/'])
    assert.ok(!xml.includes(excluded));
});

test('public SEO renderer does not capture unknown or user-specific paths',()=>{
  for(const path of ['/', '/vpn/not-a-page', '/payment/success', '/sub/abc',
    '/gemini/anything', '/api/plans']) assert.equal(renderSeoPage(path),null);
});

test('homepage includes Gemini, Antigravity, canonical, organization schema and route links',()=>{
  const home=readFileSync(new URL('../apps/web/public/index.html',import.meta.url),'utf8');
  assert.ok(home.includes('Gemini не работает'));
  assert.ok(home.includes('Gemini не открывается'));
  assert.ok(home.includes('Google Antigravity'));
  assert.ok(home.includes('"Organization"'));
  assert.ok(home.includes('"WebSite"'));
  for(const page of SEO_PAGES)assert.ok(home.includes('href="'+page.path+'"'),page.path);
  // Progressive enhancement starts with one visible no-JS heading; interactive views promote their own.
  assert.equal((home.match(/<h1\b/g)??[]).length,1);
  assert.match(home,/<h1 id="legacy-hero-title">VPN без/);
  assert.match(home,/<section class="journey-landing[^>]*aria-labelledby="journey-front-heading"/);
  assert.match(home,/<h2 id="journey-front-heading" class="journey-screen-reader-title">/);
  assert.match(home,/<strong id="account-name">Личный кабинет<\/strong>/);
  for(const id of ['journey-title','journey-trial-title','journey-setup-title','journey-order-title','journey-payment-heading'])
    assert.ok(home.includes('<h2 id="'+id+'">'),id);
});

test('SEO-specific CSS has no inline scripts, and routes have an external stylesheet',()=>{
  const style=readFileSync(new URL('../apps/web/public/seo-pages.css',import.meta.url),'utf8');
  assert.ok(style.includes('.seo-top'));
  for(const page of SEO_PAGES){
    const html=renderSeoPage(page.path)!;
    assert.ok(html.includes('href="/seo-pages.css"'));
    assert.ok(!/<script(?! type="application\/ld\+json")/i.test(html));
  }
});

test('guides link to verified official references without tracking or credentials',()=>{
  assert.deepEqual(Object.keys(SEO_REFERENCES).sort(),SEO_PAGES.map(p=>p.path).sort());
  for(const page of SEO_PAGES){
    const html=renderSeoPage(page.path)!;
    assert.ok(html.includes('class="seo-sources"'),page.path);
    const refs=SEO_REFERENCES[page.path];
    assert.ok(refs?.length>0,page.path);
    for(const {title,url} of refs){
      const parsed=new URL(url);
      assert.equal(parsed.protocol,'https:',page.path);
      assert.ok(!parsed.username&&!parsed.password,page.path);
      assert.ok(!/[?&](?:key|token|secret|session|api_key)=/i.test(parsed.search),page.path);
      assert.ok(title.trim().length>10,page.path);
      assert.ok(html.includes('href="'+url+'" rel="noopener noreferrer"'),url);
    }
  }
});

test('public cache is explicitly restricted to anonymous guides and their stylesheet',()=>{
  const server=readFileSync(new URL('../apps/web/src/server.ts',import.meta.url),'utf8');
  assert.match(server,/function send\([^\n]+cacheControl = 'no-store'/);
  assert.match(server,/send\(res,200,informationalPage,'text\/html; charset=utf-8','public, max-age=300, must-revalidate'\)/);
  assert.match(server,/send\(res,200,seoCss,'text\/css; charset=utf-8','public, max-age=300, must-revalidate'\)/);
  assert.ok(!server.includes('public, max-age=300, must-revalidate') ||
    (server.match(/public, max-age=300, must-revalidate/g)??[]).length===2);
});

test('each guide has three unique, readable diagnostic answers in server-rendered HTML',()=>{
  assert.deepEqual(Object.keys(SEO_DIAGNOSTICS).sort(),SEO_PAGES.map(p=>p.path).sort());
  const symptoms=new Set<string>();
  for(const page of SEO_PAGES){
    const rows=SEO_DIAGNOSTICS[page.path];
    assert.equal(rows.length,3,page.path);
    const html=renderSeoPage(page.path)!;
    assert.ok(html.includes('class="seo-diagnostics"'),page.path);
    assert.ok(html.includes('aria-label="Разбор частых симптомов"'),page.path);
    assert.equal((html.match(/class="seo-diagnostic-card"/g)??[]).length,3,page.path);
    assert.equal((html.match(/<h1>/g)??[]).length,1,page.path);
    for(const row of rows){
      assert.ok(row.symptom.length>=16&&row.next.length>=55,page.path);
      assert.ok(!symptoms.has(row.symptom),row.symptom);
      symptoms.add(row.symptom);
      assert.ok(html.includes(row.symptom.replace(/&/g,'&amp;')),page.path);
    }
    assert.ok(html.includes('href="/#plans"'),page.path);
    assert.ok(html.includes('class="seo-sources"'),page.path);
  }
  const css=readFileSync(new URL('../apps/web/public/seo-pages.css',import.meta.url),'utf8');
  assert.ok(css.includes('@media(max-width:860px)'));
  assert.ok(css.includes('.seo-diagnostic-grid'));
});

test('rendered JS storefront keeps seven semantic guide links visible without moving its full-height art',()=>{
  const home=readFileSync(new URL('../apps/web/public/index.html',import.meta.url),'utf8');
  const css=readFileSync(new URL('../apps/web/public/journey.css',import.meta.url),'utf8');
  const nav=home.match(/<nav class="journey-guide-links"[^>]*>([\s\S]*?)<\/nav>/)?.[1];
  assert.ok(nav,'missing server-rendered guide navigation');
  const hrefs=[...nav.matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g)];
  assert.equal(hrefs.length,SEO_PAGES.length);
  assert.deepEqual(hrefs.map(x=>x[1]).sort(),SEO_PAGES.map(x=>x.path).sort());
  for(const [,href,text] of hrefs){
    assert.ok(text.trim().length>10,'empty or generic anchor text: '+href);
    assert.ok(!text.includes('Подробнее'),'ambiguous anchor text: '+href);
  }
  assert.match(css,/\.journey-guide-links\{display:none\}/);
  assert.match(css,/body\.journey-active\[data-journey-view="plans"\] \.journey-guide-links\{[\s\S]*?display:block/);
  assert.match(css,/\.journey-front-stage iframe\{display:block;width:100%;height:100vh;height:100dvh/);
  assert.match(css,/body\.journey-active \.(?:hero|features)/);
});

test('Gemini guide directly answers VPN and DNS intent, links to catalog, and distinguishes setup from verified availability',()=>{
  const html=renderSeoPage('/gemini')!;
  assert.match(html,/<h1>VPN и Smart DNS для Google Gemini<\/h1>/);
  for(const copy of ['Подключение в трёх шагах','Как подключить Gemini на Android','Как подключить Gemini на iPhone и iPad','Какой VPN выбрать для Google Gemini?','Стоимость доступа на 15 дней','89 ₽','149 ₽','249 ₽','27 декабря 2026 г.','Актуальные условия','Не обещаем'])assert.ok(html.includes(copy),copy);
  assert.match(html,/href="\/#plans">Выбрать VPN или Smart DNS/);
  assert.ok(html.includes('href="/#contact-support"'));
  for(const other of SEO_PAGES.filter(p=>p.path!=='/gemini'))assert.ok(!renderSeoPage(other.path)!.includes('class="seo-gemini-start"'));
  assert.ok(!html.includes('/auth/')&&!html.includes('/sub/'));
  assert.match(readFileSync(new URL('../apps/web/public/index.html',import.meta.url),'utf8'),/href="\/gemini">VPN и Smart DNS для Gemini/);
});

test('Smart DNS explains actual personal settings, restore path and subscription options',()=>{
  const html=renderSeoPage('/smart-dns')!;
  for(const copy of ['Что вы получите в личном кабинете','Android · Private DNS','Копировать DoT','Скачать профиль Apple (.mobileconfig)','Android 9','Samsung Galaxy','Управление устройством','DNS1/DNS2','прежний адрес отключится','149 / 249 ₽','249 / 399 ₽','1 000 000 запросов','верните исходный режим частного DNS','не является средством полной анонимности'])assert.ok(html.includes(copy),copy);
  assert.match(html,/href="\/#plans">Выбрать Smart DNS/);
  assert.match(html,/href="\/chatgpt">VPN и Smart DNS для ChatGPT/);
  assert.ok(!html.includes('/auth/')&&!html.includes('/sub/'));
});

test('ChatGPT guide distinguishes DNS, account, model errors, and links to supported configuration',()=>{
  const html=renderSeoPage('/chatgpt')!;
  assert.match(html,/<h1>VPN и Smart DNS для ChatGPT<\/h1>/);
  for(const copy of ['С чего начать','не покупайте VPN','WebSocket','загрузкой файлов или голосовым режимом','не увеличивают лимиты запросов','Это тарифы MNEBYVPN, а не подписка ChatGPT','доступ из неподдерживаемых стран может привести к ограничениям аккаунта'])assert.ok(html.includes(copy),copy);
  assert.match(html,/href="\/#plans">Сравнить тарифы VPN и Smart DNS/);
  assert.match(html,/href="\/smart-dns">Настройка Smart DNS на устройстве/);
  const home=readFileSync(new URL('../apps/web/public/index.html',import.meta.url),'utf8');
  assert.match(home,/href="\/chatgpt">VPN и Smart DNS для ChatGPT/);
  assert.match(home,/href="\/smart-dns">Smart DNS: настройка Android и iPhone/);
  for(const page of SEO_PAGES.filter(p=>!['/smart-dns','/chatgpt'].includes(p.path)))
    assert.ok(!renderSeoPage(page.path)!.includes('class="seo-connect-start"'),page.path);
});
