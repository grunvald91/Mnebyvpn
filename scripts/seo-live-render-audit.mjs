// Read-only production browser approximation, NOT Google's Web Rendering Service.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
const origin='https://mnebyvpn.site';
const guides=['/vpn','/smart-dns','/chatgpt','/claude','/gemini','/google-antigravity','/telegram-proxy'];
const browser=await chromium.launch({headless:true});
const mobileUA='Mozilla/5.0 (Linux; Android 12; Pixel 5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const botUA=mobileUA+' (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
async function check(mode,js,ua){
  const context=await browser.newContext({javaScriptEnabled:js,userAgent:ua,
    viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  try{
    // Do not mutate production, start payments, download media or follow external domains.
    await context.route('**/*',route=>{
      const req=route.request(), url=new URL(req.url());
      if(url.origin!==origin||!['GET','HEAD'].includes(req.method())||
        ['media','image','font'].includes(req.resourceType()))return route.abort();
      return route.continue();
    });
    const page=await context.newPage();
    const response=await page.goto(origin+'/',{waitUntil:'domcontentloaded',timeout:30000});
    assert.equal(response?.status(),200);
    assert.equal(page.url(),origin+'/');
    assert.doesNotMatch(response.headers()['x-robots-tag']||'',/\b(noindex|none)\b/i);
    if(js)await page.waitForFunction(()=>document.body.classList.contains('journey-active')&&
      document.body.dataset.journeyView==='plans',undefined,{timeout:20000});
    else await page.waitForLoadState('load',{timeout:20000});
    const result=await page.evaluate(({guides,origin})=>{
      const visible=element=>{
        for(let node=element;node;node=node.parentElement){
          const style=getComputedStyle(node);
          if(node.hidden||node.getAttribute('aria-hidden')==='true'||
            style.display==='none'||['hidden','collapse'].includes(style.visibility))return false;
        }
        return true;
      };
      const headings=[...document.querySelectorAll('main h1')].filter(visible)
        .map(h=>({id:h.id,text: h.textContent.trim()}));
      const links=[...document.querySelectorAll('main a[href]')].filter(a=>{
        const url=new URL(a.href);
        return visible(a)&&a.getBoundingClientRect().width>0&&a.textContent.trim()&&
          url.origin===origin&&!url.search&&!url.hash&&guides.includes(url.pathname);
      }).map(a=>new URL(a.href).pathname);
      const names=[...document.querySelectorAll('script[type="application/ld+json"]')].flatMap(s=>{
        try{return JSON.parse(s.textContent)['@graph']||[];}catch{return [];}
      }).filter(x=>x['@type']==='WebSite').map(x=>[x.name,...(Array.isArray(x.alternateName)?x.alternateName:[])]);
      return {canonical:[...document.querySelectorAll('link[rel=canonical]')].map(e=>e.href),
        title:document.title,
        description:document.querySelector('meta[name=description]')?.content||'',
        siteNames:names,
        visibleGuideLabels:[...new Set([...document.querySelectorAll('main a[href]')].filter(a=>visible(a)&&guides.includes(new URL(a.href).pathname)&&new URL(a.href).origin===origin).map(a=>new URL(a.href).pathname+' '+a.textContent.trim()))].sort(),
        noindex:[...document.querySelectorAll('meta[name=robots],meta[name=googlebot]')].some(e=>/\b(noindex|none)\b/i.test(e.content)),
        titleBrand:document.title.includes('MNEBYVPN'),
        headings:headings.map(h=>({id:h.id,text:h.text,hasText:!!h.text})),
        links:[...new Set(links)].sort(),
        hasSiteName:names.length===1&&names[0].includes('MNEBYVPN')};
    },{guides,origin});
    console.log('RENDER_'+mode+'='+JSON.stringify(result));
    assert.deepEqual(result.canonical,[origin+'/']);
    assert.equal(result.noindex,false);
    assert.equal(result.titleBrand,true);
    assert.ok(result.description.trim(),'Missing description');
    assert.equal(result.hasSiteName,true);
    assert.equal(result.headings.length,1);
    assert.equal(result.headings[0].hasText,true);
    assert.deepEqual(result.links,[...guides].sort());
    return result;
  }finally{await context.close();}
}
try{
  const fallback=await check('STATIC',false,mobileUA);
  const mobile=await check('MOBILE',true,mobileUA);
  const bot=await check('BOT_UA_SIMULATION',true,botUA);
  assert.deepEqual(bot,mobile,'Bot UA and ordinary mobile browser must expose equivalent SEO signals');
  assert.deepEqual(fallback.links,mobile.links);
  assert.equal(fallback.title,mobile.title);
  assert.equal(fallback.description,mobile.description);
  assert.deepEqual(fallback.siteNames,mobile.siteNames);
  console.log('LIVE_RENDER_AUDIT=PASS; GOOGLE_WRS_VERIFIED=false');
}finally{await browser.close();}
