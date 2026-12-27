/**
 * Local visual acceptance of the REAL storefront HTML/CSS/JS, with isolated
 * synthetic catalog data (no Prodamus, customer accounts or production APIs).
 * Run from GitHub Actions only; screenshots are an audit, not a design mock.
 */
import http from 'node:http';
import { readFileSync, copyFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {renderSeoPage} from '../apps/web/src/seo-pages.ts';

const publicDir=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../apps/web/public');
const plans=[
  ...[15,30,60,90].map((durationDays,i)=>({
    id:'vpn_'+durationDays+'d_1device',
    title:'VPN Лайт · '+durationDays+' дней · 1 устройство',product:'vpn',
    durationDays,rubMinor:[8900,14900,26900,36900][i],deviceLimit:1,dnsQuotaQueriesPer30d:null,
  })),
  ...[15,30,60,90].map((durationDays,i)=>({
    id:'smart_dns_'+durationDays+'d_rub',
    title:'Smart Доступ · '+durationDays+' дней · DNS + Telegram-прокси',product:'smart_dns',
    durationDays,rubMinor:[14900,24900,44900,59900][i],deviceLimit:1,dnsQuotaQueriesPer30d:1000000,
  })),
  ...[15,30,60,90].map((durationDays,i)=>({
    id:'bundle_'+durationDays+'d_3device',
    title:'Экосистема «3 в 1» · '+durationDays+' дней · до 3 устройств',product:'bundle',
    durationDays,rubMinor:[24900,39900,69900,94900][i],deviceLimit:3,dnsQuotaQueriesPer30d:1000000,
  })),
];
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8','.webp':'image/webp',
  '.mp4':'video/mp4','.webm':'video/webm'};
const server=http.createServer((req,res)=>{
  const url=new URL(req.url,'http://127.0.0.1');
  if(url.pathname==='/api/plans'){
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({plans,checkoutEnabled:true,loginEnabled:true,
      telegramLoginEnabled:true,emailLoginEnabled:true,trialOffers:['vpn']}));
    return;
  }
  if(url.pathname==='/api/me'){
    res.writeHead(401,{'Content-Type':'application/json'});
    res.end(JSON.stringify({code:'LOGIN_REQUIRED'}));return;
  }
  if(url.pathname.startsWith('/api/support/')){
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({available:true,tickets:[]}));return;
  }
  const guide=renderSeoPage(url.pathname);
  if(guide){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});res.end(guide);return;}
  const asset=url.pathname==='/'?'/index.html':url.pathname;
  const pathname=path.resolve(publicDir,'.'+asset);
  if(!pathname.startsWith(publicDir+path.sep)){
    res.writeHead(403);res.end();return;
  }
  try{
    let bytes=readFileSync(pathname);
    // Simulate the real server-rendered catalog inside the initial HTML,
    // then make /api/plans fail to reproduce the screenshot without hardcoded UI prices.
    if(url.pathname==='/'&&url.searchParams.get('test_bootstrap')==='1'){
      const payload={plans,checkoutEnabled:true,loginEnabled:true,
        telegramLoginEnabled:false,emailLoginEnabled:true,trialOffers:['vpn']};
      const encoded=Buffer.from(JSON.stringify(payload),'utf8').toString('base64');
      bytes=Buffer.from(bytes.toString('utf8').replace('</head>',
        '<meta name="mnebyvpn-public-catalog" content="'+encoded+'"></head>'));
    }
    res.writeHead(200,{'Content-Type':types[path.extname(pathname)]||'application/octet-stream',
      'Cache-Control':'no-store'});
    res.end(bytes);
  }catch{
    res.writeHead(404);res.end('NOT_FOUND');
  }
});

const listen=()=>new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
await listen();
const base='http://127.0.0.1:'+server.address().port;
const { chromium }=await import(process.env.VISUAL_PLAYWRIGHT_PACKAGE||'playwright');
const browser=await chromium.launch({headless:true,args:['--no-sandbox'],
  ...(process.env.VISUAL_CHROME_PATH?{executablePath:process.env.VISUAL_CHROME_PATH}:{})});
let failed=false;
// Hold the deferred journey script to reproduce a genuinely slow first paint.
// The old storefront must never become visible before interactive hydration.
async function auditFirstPaint(){
  const page=await browser.newPage({viewport:{width:390,height:844}});
  let releaseScript;
  const paused=new Promise(resolve=>{releaseScript=resolve;});
  await page.route('**/journey.js',async route=>{
    await paused;
    await route.continue();
  });
  try{
    await page.goto(base+'/',{waitUntil:'commit'});
    await page.locator('#legacy-hero-title').waitFor({state:'attached'});
    await page.waitForFunction(()=>
      [...document.styleSheets].some(s=>s.href?.endsWith('/journey.css')));
    const before=await page.evaluate(()=>({
      activated:document.body.classList.contains('journey-active'),
      legacy:getComputedStyle(document.querySelector('main > .hero')).display,
      legacyPlans:getComputedStyle(document.querySelector('main > .plans-section')).display,
      loader:getComputedStyle(document.querySelector('main'),'::before').content,
    }));
    console.log('FIRST_PAINT_BEFORE_JOURNEY='+JSON.stringify(before));
    if(before.activated||before.legacy!=='none'||before.legacyPlans!=='none'||
       !before.loader.includes('MNEBYVPN'))failed=true;
  }finally{
    releaseScript();
  }
  await page.waitForFunction(()=>document.body.classList.contains('journey-active'));
  const after=await page.evaluate(()=>({
    legacy:getComputedStyle(document.querySelector('main > .hero')).display,
    landing:getComputedStyle(document.getElementById('journey-landing')).display,
  }));
  console.log('FIRST_PAINT_AFTER_JOURNEY='+JSON.stringify(after));
  if(after.legacy!=='none'||after.landing==='none')failed=true;
  await page.close();

  const ctx=await browser.newContext({javaScriptEnabled:false,viewport:{width:390,height:844}});
  const staticPage=await ctx.newPage();
  await staticPage.goto(base+'/',{waitUntil:'load'});
  const noJs=await staticPage.evaluate(()=>({
    legacy:getComputedStyle(document.querySelector('main > .hero')).display,
    legacyHeading:document.getElementById('legacy-hero-title')?.textContent?.trim(),
    journeyHidden:document.getElementById('journey-landing')?.hidden,
  }));
  console.log('FIRST_PAINT_NO_JS='+JSON.stringify(noJs));
  if(noJs.legacy==='none'||!noJs.legacyHeading||!noJs.journeyHidden)failed=true;
  await ctx.close();
}
await auditFirstPaint();
/* Verify the actual vertical geometry instead of inferring it from a JPG:
   - footer at document bottom, or viewport bottom for short screens;
   - single blocks centered in the available main area;
   - no sideways clipping, logo always links to /#plans;
   - content-heavy screens may scroll, without clipping the legal footer. */
/* Check the accessibility tree's candidate H1 in the PARENT document.
   Counting tags alone missed H1 nodes nested in display:none sections. */
async function auditActiveHeading(page,expected,label){
  const result=await page.evaluate(()=>{
    const all=[...document.querySelectorAll('main h1')];
    const accessible=all.filter(heading=>{
      for(let node=heading;node;node=node.parentElement){
        if(node.hidden||node.getAttribute('aria-hidden')==='true')return false;
        const style=getComputedStyle(node);
        if(style.display==='none'||style.visibility==='hidden'||style.visibility==='collapse')
          return false;
      }
      return true;
    }).map(node=>node.id);
    const primary=accessible.length===1?document.getElementById(accessible[0]):null;
    return {route:document.body.dataset.journeyView,
      total:all.length,accessible,
      headingText:primary?.textContent?.trim()||'',
      mainSection:primary?.closest('section')?.id||'',
      accountVisible:primary?.id==='account-name'?
        primary.getBoundingClientRect().width>5:null};
  });
  console.log('PRIMARY_HEADING_'+label+'='+JSON.stringify(result));
  if(result.total!==1||result.accessible.length!==1||
    result.accessible[0]!==expected||!result.headingText||
    (expected==='account-name'&&!result.accountVisible))failed=true;
  return result;
}
async function auditNativeGeometry(page,selector,label){
  const geometry=await page.evaluate(selector=>{
    const main=document.querySelector('body>main');
    const header=document.querySelector('body>header');
    const footer=document.querySelector('body>footer');
    const block=document.querySelector(selector);
    const logo=document.querySelector('header .brand');
    if(!main||!header||!footer||!block)return {error:'missing layout element',selector};
    const m=main.getBoundingClientRect(),b=block.getBoundingClientRect(),
      h=header.getBoundingClientRect(),f=footer.getBoundingClientRect();
    const docHeight=document.documentElement.scrollHeight;
    const fits=docHeight<=innerHeight+2;
    const centerDelta=Math.round((b.top+b.bottom-m.top-m.bottom)/2);
    const horizontallyCentered=Math.round((b.left+b.right)/2-innerWidth/2);
    const supportCols=selector==='.contact-support'
      ?getComputedStyle(block).gridTemplateColumns.split(' ').filter(Boolean).length:null;
    return {
      view:document.body.dataset.journeyView,
      viewportWidth:innerWidth,viewportHeight:innerHeight,
      docHeight,fits,headerHeight:Math.round(h.height),
      footerDocGap:Math.round(docHeight-f.bottom),
      footerViewportGap:Math.round(innerHeight-f.bottom),
      mainHeight:Math.round(m.height),blockHeight:Math.round(b.height),
      centerDelta,horizontallyCentered,
      hasHorizontalOverflow:document.documentElement.scrollWidth>innerWidth+2,
      logoHref:logo?.getAttribute('href'),supportCols,
      headerBeforeMain:h.bottom<=m.top+2,
      footerAfterMain:f.top>=m.bottom-2,
    };
  },selector);
  console.log('NATIVE_LAYOUT_'+label+'='+JSON.stringify(geometry));
  const tooLarge=geometry.blockHeight>geometry.mainHeight+2;
  // These screens previously rendered a legal footer below the viewport,
  // while the old test incorrectly treated "document bottom" as a pass.
  const shouldFitViewport=/^(support|account)_(320x700|390x700)$/.test(label)||
    label==='account_1280x800';
  if(shouldFitViewport&&!geometry.fits)failed=true;
  if(geometry.error||geometry.hasHorizontalOverflow||
    geometry.logoHref!=='/#plans'||!geometry.headerBeforeMain||
    !geometry.footerAfterMain||Math.abs(geometry.horizontallyCentered)>3||
    Math.abs(geometry.footerDocGap)>3||
    (geometry.fits&&Math.abs(geometry.footerViewportGap)>3)||
    (!tooLarge&&Math.abs(geometry.centerDelta)>12)||
    (selector==='.contact-support'&&geometry.supportCols!==(geometry.viewportWidth<=680?1:2)))
    failed=true;
  return geometry;
}
for(const [width,height] of [[320,700],[360,700],[390,700],[360,740],[390,844],[390,1000],[1440,900]]){
  const page=await browser.newPage({viewport:{width,height},deviceScaleFactor:1});
  const browserErrors=[];
  const backdropRequests=[];
  page.on('request',request=>{
    const pathname=new URL(request.url()).pathname;
    if(/^\/(?:bg3|bg-desktop)(?:-poster)?\.(?:mp4|webm|webp)$/.test(pathname))
      backdropRequests.push(pathname);
  });
  page.on('pageerror',error=>{
    const message=String(error.message).slice(0,250);
    browserErrors.push(message);
    console.error('VISUAL_PAGE_ERROR='+message);
  });
  await page.goto(base,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>{
    const frame=document.querySelector('#journey-front-frame');
    const btn=frame?.contentDocument?.querySelector('#price-bundle');
    return document.body.classList.contains('journey-active')&&btn&&btn.textContent!=='—'
      && !frame?.contentDocument?.querySelector('.cta')?.disabled;
  },{timeout:15000});
  await auditActiveHeading(page,'journey-front-heading','plans_'+width+'x'+height);
  // Verify the JS-rendered top-level DOM (not merely raw HTML or iframe
  // content): all guide links remain readable in the scrollable page.
  const helpLinks=await page.evaluate(()=>{
    const frame=document.querySelector('#journey-front-stage')?.getBoundingClientRect();
    const nav=document.querySelector('.journey-guide-links');
    const box=nav?.getBoundingClientRect();
    const links=[...nav?.querySelectorAll('a[href]')||[]];
    return {visible:!!nav&&getComputedStyle(nav).display!=='none',
      frameHeight:frame?.height,navTop:box?.top,navLeft:box?.left,navRight:box?.right,
      viewportHeight:innerHeight,viewportWidth:innerWidth,
      outerScrollHeight:document.documentElement.scrollHeight,
      hrefs:links.map(a=>a.getAttribute('href')),
      allVisible:links.every(a=>getComputedStyle(a).display!=='none'&&
        a.getBoundingClientRect().width>0),
      horizontalOverflow:document.documentElement.scrollWidth>innerWidth+2};
  });
  console.log('SEO_GUIDE_RENDERED_'+width+'x'+height+'='+JSON.stringify(helpLinks));
  const required=['/vpn','/smart-dns','/chatgpt','/claude','/gemini','/google-antigravity','/telegram-proxy'];
  if(!helpLinks.visible||!helpLinks.allVisible||helpLinks.horizontalOverflow||
    helpLinks.hrefs.length!==required.length||
    !required.every(path=>helpLinks.hrefs.includes(path))||
    Math.abs(helpLinks.frameHeight-helpLinks.viewportHeight)>4||
    Math.abs(helpLinks.navTop-helpLinks.viewportHeight)>8||
    helpLinks.navLeft<0||helpLinks.navRight>helpLinks.viewportWidth+2||
    (width<=390&&helpLinks.outerScrollHeight>helpLinks.viewportHeight+340))failed=true;
  // The design fades its title and tariff card in over ~1.5 seconds.
  // Capture settled pixels, not an initially transparent card.
  await page.waitForFunction(()=>{
    const inner=document.querySelector('#journey-front-frame')?.contentDocument;
    const card=inner?.querySelector('.card');
    const heading=inner?.querySelector('.hero h1');
    return card&&heading &&
      Number(getComputedStyle(card).opacity)>=0.99 &&
      Number(getComputedStyle(heading).opacity)>=0.99;
  },null,{timeout:10000});
  // Parent layout may expand the iframe on desktop. Select the media that
  // matches its real CSS viewport, never blindly use the outer window width.
  const videoChoice=await page.evaluate(()=>{
    const doc=document.querySelector('#journey-front-frame')?.contentDocument;
    const mobile=doc?.querySelector('#bgv'),desktop=doc?.querySelector('#bgv-desktop');
    return {frameWidth:doc?.documentElement?.clientWidth,
      mobileSources:mobile?.querySelectorAll('source').length??0,
      desktopSources:desktop?.querySelectorAll('source').length??0,
      desktopPosterHasSrc:doc?.querySelector('.desk-poster')?.hasAttribute('src')??false};
  });
  console.log('BACKDROP_ASSETS_'+width+'x'+height+'='+JSON.stringify({videoChoice,backdropRequests}));
  const desktopScene=videoChoice.frameWidth>=768;
  if(desktopScene){
    if(videoChoice.desktopSources!==2||videoChoice.mobileSources!==0||
      !videoChoice.desktopPosterHasSrc||
      !backdropRequests.some(path=>path.startsWith('/bg-desktop')))failed=true;
  }else{
    if(videoChoice.mobileSources!==2||videoChoice.desktopSources!==0||
      videoChoice.desktopPosterHasSrc||
      backdropRequests.some(path=>path.startsWith('/bg-desktop')))failed=true;
  }
  const metrics=await page.evaluate(()=>{
    const frame=document.querySelector('#journey-front-frame');
    const inner=frame.contentDocument;
    const art=inner.querySelector('.app');
    return{
      width:innerWidth,height:innerHeight,
      frontTop:Math.round(frame.getBoundingClientRect().top),
      footerBottomGap:Math.round(innerHeight-inner.querySelector('footer').getBoundingClientRect().bottom),
      iframeBottomGap:Math.round(innerHeight-frame.getBoundingClientRect().bottom),
      fullFrameBackground:inner.querySelector('.app').getBoundingClientRect().height>=innerHeight-2,
      videoUncroppedAspect:Math.abs(inner.querySelector('.scene').getBoundingClientRect().width/
        inner.querySelector('.scene').getBoundingClientRect().height-(9/16))<0.005,
      outerScrollHeight:document.documentElement.scrollHeight,
      outerCanScroll:document.documentElement.scrollHeight>innerHeight+2,
      headerSingleRow:(()=>{
        const links=[...inner.querySelectorAll('.top>*')].map(x=>x.getBoundingClientRect());
        return links.every(x=>x.bottom>0)&&Math.max(...links.map(x=>x.top))-Math.min(...links.map(x=>x.top))<=12;
      })(),
      topButtonsUnwrapped:[...inner.querySelectorAll('.top .pill')].every(x=>x.getBoundingClientRect().height<43),
      headerFits:inner.querySelector('.top').getBoundingClientRect().right<=frame.getBoundingClientRect().width+1,
      legalSingleRow:(()=>{
        const links=[...inner.querySelectorAll('.legal-links a')];
        return links.length===3&&links.every(link=>Math.abs(link.getBoundingClientRect().top-links[0].getBoundingClientRect().top)<=2);
      })(),
      footerVisible:innerWidth<768?inner.querySelector('.action-strip').getBoundingClientRect().bottom<=innerHeight+3:inner.querySelector('footer').getBoundingClientRect().bottom<=innerHeight+3,
      horizontalOverflow:document.documentElement.scrollWidth>innerWidth+1,
      frameWidth:Math.round(frame.getBoundingClientRect().width),
      frameHeight:Math.round(frame.getBoundingClientRect().height),
      artBottom:Math.round(art.getBoundingClientRect().bottom),
      innerHorizontalOverflow:inner.documentElement.scrollWidth>frame.contentWindow.innerWidth+1,
      iframeHasHeader:Boolean(inner.querySelector('.top .brand')),
      headerNavGrouped:(()=>{
        const links=[...inner.querySelectorAll('.top-links .pill')]
          .filter(el=>getComputedStyle(el).display!=='none');
        return links.length>=2 && links.every(l=>
          Math.abs(l.getBoundingClientRect().top-links[0].getBoundingClientRect().top)<=2);
      })(),
      iframeHasEarth:Boolean(inner.querySelector('.kb')&&inner.querySelector('.desk-poster')),
      lockTop:Math.round(inner.querySelector('.lock').getBoundingClientRect().top),
      lockBottom:Math.round(inner.querySelector('.lock').getBoundingClientRect().bottom),
      lockWidth:Math.round(inner.querySelector('.lock').getBoundingClientRect().width),
      cardTop:Math.round(inner.querySelector('.card').getBoundingClientRect().top),
      clearLockGap:Math.round(inner.querySelector('.card').getBoundingClientRect().top-
        inner.querySelector('.lock').getBoundingClientRect().bottom),
      sellerRemoved:!inner.querySelector('.seller-details') &&
        !inner.querySelector('footer').textContent.includes('745214444705'),
      paymentNotesRemoved:!inner.querySelector('.note,.note2'),
      paymentInfoVisible:inner.querySelector('#payment-info-open').getBoundingClientRect().width>=20,
      backdropFilter:getComputedStyle(inner.querySelector('.card')).backdropFilter,
      canvasPresent:Boolean(inner.querySelector('canvas')),
      introFilter:getComputedStyle(inner.querySelector('.card')).filter,
      videoPresent:Boolean(inner.querySelector('video#bgv')&&inner.querySelector('video#bgv-desktop')),
      videoSources:inner.querySelectorAll('video source').length,
      iframeHasTariffs:inner.querySelectorAll('.desk-durations .dur-pill').length===4 && inner.querySelectorAll('.tier').length===3,
      bundlePrice:inner.querySelector('#price-bundle')?.textContent?.trim()||'',
      bundleUnitMeta:inner.querySelector('#meta-bundle')?.textContent?.trim(),
      dnsQuotaMeta:inner.querySelector('#meta-smart_dns')?.textContent?.trim(),
      discount60:inner.querySelector('[data-discount-days="60"]')?.textContent?.trim(),
      discount90:inner.querySelector('[data-discount-days="90"]')?.textContent?.trim(),
      cardOpacity:Number(getComputedStyle(inner.querySelector('.card')).opacity),
      price:inner.querySelector('#price-bundle').textContent,
      selected:inner.querySelector('.desk-durations .dur-pill[data-d="30"]').getAttribute('aria-checked'),
      buyText:inner.querySelector('.cta').textContent,
      trialVisible:getComputedStyle(inner.querySelector('.free')).display!=='none',
      retryVisible:getComputedStyle(inner.querySelector('#front-retry')).display!=='none',
    };
  });
  const file=process.env.RUNNER_TEMP+'/mnebyvpn-'+width+'x'+height+'.jpg';
  await page.screenshot({path:file,type:'jpeg',quality:72,fullPage:true,timeout:20000});
  if(width===390&&height===844)
    copyFileSync(file,process.env.RUNNER_TEMP+'/mnebyvpn-audit-01-plans-390x844.jpg');
  console.log('VISUAL_METRICS_'+width+'='+JSON.stringify({...metrics,browserErrors}));
  if(metrics.horizontalOverflow||metrics.innerHorizontalOverflow||browserErrors.length||
    !metrics.iframeHasHeader||!metrics.iframeHasEarth||!metrics.iframeHasTariffs||
    !metrics.bundlePrice.includes('₽')||
    metrics.discount60!=='−12%'||metrics.discount90!=='−20%'||
    !metrics.bundleUnitMeta.includes('≈ 133 ₽/устройство')||
    !/1\D*000\D*000 DNS-запросов \/ 30 д/.test(metrics.dnsQuotaMeta)||
    !metrics.videoPresent||metrics.retryVisible||metrics.cardOpacity<0.99||
    (width<900&&metrics.backdropFilter!=='none')||metrics.canvasPresent||metrics.introFilter!=='none'||
    (width<=390&&(metrics.lockWidth>52||metrics.clearLockGap<20||metrics.cardTop>350))||
    !metrics.paymentNotesRemoved||!metrics.paymentInfoVisible||!metrics.sellerRemoved||
    // Only the guide nav may add height BELOW the unchanged 100dvh storefront.
    // The iframe height, content bounds and horizontal overflow are checked separately.
    (width<=390&&metrics.height>=700&&metrics.outerScrollHeight>metrics.height+340)||
    !metrics.headerSingleRow||!metrics.headerNavGrouped||!metrics.topButtonsUnwrapped||!metrics.headerFits||
    !metrics.legalSingleRow||metrics.frontTop>12||
    (width<=390&&(metrics.iframeBottomGap>12||!metrics.fullFrameBackground||
      !metrics.videoUncroppedAspect))||
    !metrics.trialVisible||metrics.selected!=='true'||
    (width<900&&metrics.frameWidth>480)||metrics.frameWidth<Math.min(360,width)||
    Math.abs(metrics.frameHeight-metrics.artBottom)>28||
    (width<=390&&metrics.outerScrollHeight>metrics.height+340)||
    !metrics.price.includes('₽'))failed=true;
  if(process.env.VISUAL_SCREENSHOT_INLINE==='yes'){
    console.log('VISUAL_JPEG_'+width+'_BEGIN');
    console.log(readFileSync(file).toString('base64'));
    console.log('VISUAL_JPEG_'+width+'_END');
  }
  // Smart DNS information must behave as a small in-card popover:
  // no modal overlay, no page growth, and all service caveats remain visible.
  const beforeDns=await page.evaluate(()=>{
    const doc=document.querySelector('#journey-front-frame').contentDocument;
    const appScroll=doc.querySelector('.app')?.scrollTop||0;
    return {h:doc.documentElement.scrollHeight,footer:doc.querySelector('footer').getBoundingClientRect().top+appScroll};
  });
  const infoTrigger='#dns-info-open';
  await page.frameLocator('#journey-front-frame').locator(infoTrigger).click();
  const info=page.frameLocator('#journey-front-frame').locator('#dns-info-dialog');
  if(!await info.isVisible())failed=true;
  const infoContent=await info.textContent();
  if(infoContent.includes('YouTube')||
    !['ChatGPT','Gemini','Claude','Antigravity','Grok','TikTok','Telegram','и другие'].every(x=>infoContent.includes(x))||
    !infoContent.includes('домен')||!infoContent.includes('VPN'))failed=true;
  const dnsMetrics=await page.evaluate((sel)=>{
    const doc=document.querySelector('#journey-front-frame').contentDocument;
    const pop=doc.querySelector('#dns-info-dialog');
    const rect=pop.getBoundingClientRect();
    const card=doc.querySelector('.card').getBoundingClientRect();
    return {
      width:Math.round(rect.width),height:Math.round(rect.height),
      top:Math.round(rect.top),bottom:Math.round(rect.bottom),
      ariaModal:pop.getAttribute('aria-modal'),
      buttonExpanded:doc.querySelector(sel).getAttribute('aria-expanded'),
      modalCount:doc.querySelectorAll('dialog[open]').length,
      backdrop:getComputedStyle(pop).position,
      scrollHeight:doc.documentElement.scrollHeight,
      footerTop:doc.querySelector('footer').getBoundingClientRect().top+(doc.querySelector('.app')?.scrollTop||0),
      cardVisible:card.height>0,
      hasScrollableContent:pop.scrollHeight>pop.clientHeight,
    };
  },infoTrigger);
  console.log('SMART_DNS_TIP_'+width+'='+JSON.stringify(dnsMetrics));
  if(dnsMetrics.width>450||dnsMetrics.height>420||dnsMetrics.top<0||
    dnsMetrics.ariaModal!=='false'||dnsMetrics.buttonExpanded!=='true'||
    dnsMetrics.modalCount!==0||dnsMetrics.backdrop!=='fixed'||
    !dnsMetrics.cardVisible||beforeDns.h!==dnsMetrics.scrollHeight||
    Math.abs(beforeDns.footer-dnsMetrics.footerTop)>1)failed=true;
  if(width===390&&height===844){
    const file=process.env.RUNNER_TEMP+'/mnebyvpn-audit-02-smartdns-popover-390x844.jpg';
    await page.screenshot({path:file,type:'jpeg',quality:82,fullPage:true});
    if(process.env.VISUAL_SCREENSHOT_INLINE==='yes'){
      console.log('AUDIT_SMARTDNS_JPEG_BEGIN');
      console.log(readFileSync(file).toString('base64'));
      console.log('AUDIT_SMARTDNS_JPEG_END');
    }
  }
  await page.frameLocator('#journey-front-frame').locator('#dns-info-close').click();
  if(await info.isVisible())failed=true;
  // The informational card must float above price tiles and never open a modal
  // backdrop, resize the storefront, or hide the rest of the tariff controls.
  const beforeInfo=await page.evaluate(()=>{
    const doc=document.querySelector('#journey-front-frame').contentDocument;
    return {h:doc.documentElement.scrollHeight,footer:doc.querySelector('footer').getBoundingClientRect().top};
  });
  await page.frameLocator('#journey-front-frame').locator('#payment-info-open').click();
  const paymentInfo=page.frameLocator('#journey-front-frame').locator('#payment-info-dialog');
  if(!await paymentInfo.isVisible()||
     !(await paymentInfo.textContent()).includes('Без автосписаний'))failed=true;
  const popupMetrics=await page.evaluate(()=>{
    const doc=document.querySelector('#journey-front-frame').contentDocument;
    const pop=doc.querySelector('#payment-info-dialog');
    const r=pop.getBoundingClientRect();
    return {
      width:Math.round(r.width),height:Math.round(r.height),top:Math.round(r.top),
      ariaModal:pop.getAttribute('aria-modal'),hasModalState:Boolean(pop.open),
      scrollHeight:doc.documentElement.scrollHeight,
      footerTop:doc.querySelector('footer').getBoundingClientRect().top,
      backgroundBackdrop:doc.querySelectorAll('dialog[open]').length,
      contentVisible:doc.querySelector('.cta').getBoundingClientRect().height>0,
    };
  });
  console.log('PAYMENT_POPOVER_'+width+'='+JSON.stringify(popupMetrics));
  if(popupMetrics.width>450||popupMetrics.height>240||popupMetrics.top<0||
    popupMetrics.ariaModal!=='false'||popupMetrics.hasModalState||
    popupMetrics.backgroundBackdrop!==0||!popupMetrics.contentVisible||
    popupMetrics.scrollHeight!==beforeInfo.h||
    Math.abs(popupMetrics.footerTop-beforeInfo.footer)>1)failed=true;
  if(width===390&&height===844){
    await page.screenshot({
      path:process.env.RUNNER_TEMP+'/mnebyvpn-audit-03-payment-popover-390x844.jpg',
      type:'jpeg',quality:82,fullPage:true
    });
  }
  await page.frameLocator('#journey-front-frame').locator('#payment-info-close').click();
  if(await paymentInfo.isVisible())failed=true;
  // Product & duration selection stays instant inside the iframe with zero reloads.
  await page.evaluate(()=>{
    window.__frontLoads=0;
    document.querySelector('#journey-front-frame')
      .addEventListener('load',()=>window.__frontLoads++);
  });
  const pickSmart='.tier-pick[data-pick="smart_dns"]';
  const pickDuration60='.desk-durations .dur-pill[data-d="60"]';
  await page.frameLocator('#journey-front-frame').locator(pickSmart).click();
  await page.frameLocator('#journey-front-frame').locator(pickDuration60).click();
  const switched=await page.evaluate(({selProd,selDur})=>{
    const inner=document.querySelector('#journey-front-frame').contentDocument;
    return{
      smartPressed:inner.querySelector(selProd).getAttribute('aria-pressed'),
      dur60Pressed:inner.querySelector(selDur).getAttribute('aria-checked'),
      summary:inner.querySelector('#sum').textContent,
      bundleUnitMeta:inner.querySelector('#meta-bundle')?.textContent?.trim(),
      dnsQuotaMeta:inner.querySelector('#meta-smart_dns')?.textContent?.trim(),
      discount60:inner.querySelector('[data-discount-days="60"]')?.textContent?.trim(),
      discount90:inner.querySelector('[data-discount-days="90"]')?.textContent?.trim(),
      buyEnabled:!inner.querySelector('.cta').disabled,
      frameLoads:window.__frontLoads,
      opacity:getComputedStyle(inner.querySelector('.card')).opacity,
    };
  },{selProd:pickSmart,selDur:pickDuration60});
  console.log('PRODUCT_SWITCH_'+width+'='+JSON.stringify(switched));
  if(switched.smartPressed!=='true'||switched.dur60Pressed!=='true'||
     !switched.summary.includes('Smart Доступ')||!switched.summary.includes('60')||
     switched.discount60!=='−9%'||switched.discount90!=='−19%'||
     !switched.bundleUnitMeta.includes('≈ 233 ₽/устройство')||
     !/1\D*000\D*000 DNS-запросов \/ 30 д/.test(switched.dnsQuotaMeta)||
     !switched.buyEnabled||switched.frameLoads!==0||Number(switched.opacity)<0.99)failed=true;
  // Let the iframe finish any deferred parent-height sync from tariff taps.
  await page.waitForTimeout(220);
  const chooserBefore=await page.evaluate(()=>{
    const frame=document.querySelector('#journey-front-frame');
    const doc=frame.contentDocument;
    const slot=doc.querySelector('#trial-slot').getBoundingClientRect();
    const footer=doc.querySelector('footer').getBoundingClientRect();
    return {slotHeight:slot.height,slotTop:slot.top,footerTop:footer.top,
      headerHeight:doc.querySelector('.top').offsetHeight,
      heroHeight:doc.querySelector('.hero').offsetHeight,
      cardHeight:doc.querySelector('.card').offsetHeight,
      footerHeight:doc.querySelector('footer').offsetHeight,
      scrollHeight:doc.documentElement.scrollHeight,
      frameHeight:frame.getBoundingClientRect().height};
  });
  await page.frameLocator('#journey-front-frame').locator('.try').click();
  if(!await page.frameLocator('#journey-front-frame').locator('#trial-options').isVisible())failed=true;
  await page.waitForTimeout(100);
  const chooserAfter=await page.evaluate(()=>{
    const frame=document.querySelector('#journey-front-frame');
    const doc=frame.contentDocument;
    const slot=doc.querySelector('#trial-slot').getBoundingClientRect();
    const footer=doc.querySelector('footer').getBoundingClientRect();
    const free=doc.querySelector('.trial-slot .free').getBoundingClientRect();
    const options=doc.querySelector('#trial-options').getBoundingClientRect();
    return {slotHeight:slot.height,slotTop:slot.top,footerTop:footer.top,
      headerHeight:doc.querySelector('.top').offsetHeight,
      heroHeight:doc.querySelector('.hero').offsetHeight,
      cardHeight:doc.querySelector('.card').offsetHeight,
      footerHeight:doc.querySelector('footer').offsetHeight,
      scrollHeight:doc.documentElement.scrollHeight,
      frameHeight:frame.getBoundingClientRect().height,
      optionsOnStrip:Math.abs(free.top-options.top)<=1 &&
        Math.abs(free.bottom-options.bottom)<=1,
      freeHidden:getComputedStyle(doc.querySelector('.trial-slot .free')).visibility==='hidden',
      open:doc.querySelector('.try').getAttribute('aria-expanded')==='true'};
  });
  console.log('TRIAL_IN_PLACE_'+width+'='+JSON.stringify({chooserBefore,chooserAfter}));
  if(!chooserAfter.optionsOnStrip||!chooserAfter.freeHidden||!chooserAfter.open||
     Math.abs(chooserAfter.slotHeight-chooserBefore.slotHeight)>1||
     Math.abs(chooserAfter.slotTop-chooserBefore.slotTop)>1||
     Math.abs(chooserAfter.footerTop-chooserBefore.footerTop)>1||
     Math.abs(chooserAfter.scrollHeight-chooserBefore.scrollHeight)>2||
     Math.abs(chooserAfter.frameHeight-chooserBefore.frameHeight)>2)failed=true;
  if(width===390&&height===844){
    await page.screenshot({
      path:process.env.RUNNER_TEMP+'/mnebyvpn-audit-04-free-trial-chooser-390x844.jpg',
      type:'jpeg',quality:82,fullPage:true
    });
  }
  await page.frameLocator('#journey-front-frame').locator('#trial-dns').click();
  const trialDns=await page.frameLocator('#journey-front-frame').locator('#trial-dns-status');
  if(!await trialDns.isVisible())failed=true;
  if(await page.evaluate(()=>document.body.dataset.journeyView!=='plans'))failed=true;
  await page.frameLocator('#journey-front-frame').locator('#trial-vpn').click();
  await page.waitForFunction(()=>document.body.dataset.journeyView==='trial-auth');
  await auditActiveHeading(page,'journey-trial-title','trial_'+width+'x'+height);
  const trial=await page.evaluate(()=>{
    const form=document.querySelector('#email-start-form');
    const panel=document.querySelector('#email-auth-panel');
    const button=document.querySelector('#journey-trial-telegram');
    const mount=document.querySelector('#journey-email-mount');
    return {
      route:location.hash,
      emailMounted:mount?.contains(form),
      emailVisible:panel&&!panel.classList.contains('hidden'),
      telegram:button?.getAttribute('aria-disabled'),
      telegramVisibilityCorrect:button?.getAttribute('aria-disabled')==='true'
        ?getComputedStyle(button).display==='none'
        :getComputedStyle(button).display!=='none',
      header:(()=>{
        const inner=document.querySelector('.header-inner').getBoundingClientRect();
        const group=document.querySelector('.header-actions').getBoundingClientRect();
        const about=document.querySelector('.header-actions .about-trigger').getBoundingClientRect();
        const account=document.querySelector('.header-actions .journey-header-account').getBoundingClientRect();
        return {
          adjacent:Math.abs(about.top-account.top)<3 &&
            account.left-about.right>=0&&account.left-about.right<=12,
          rightAligned:Math.abs(group.right-inner.right)<=12,
          insideViewport:about.left>=0&&account.right<=innerWidth,
        };
      })(),
      footer:(()=>{
        const outer=document.querySelector('.footer').getBoundingClientRect();
        const inner=document.querySelector('.footer-inner');
        const links=document.querySelector('.footer-links').getBoundingClientRect();
        return {
          height:Math.round(outer.height),
          innerHeight:Math.round(inner.getBoundingClientRect().height),
          layout:getComputedStyle(inner).display,
          centered:Math.abs((links.left+links.right)/2-innerWidth/2)<=15,
          links:document.querySelectorAll('.footer-links a,.footer-links button').length,
          overflow:outer.left<0||outer.right>innerWidth+1,
        };
      })(),
      telegramExplained:document.querySelector('.journey-telegram-method .journey-telegram-note')?.textContent,
      horizontalOverflow:document.documentElement.scrollWidth>innerWidth+1,
      viewportHeight:innerHeight,
      documentHeight:document.documentElement.scrollHeight,
      noVerticalScroll:document.documentElement.scrollHeight<=innerHeight+2,
      footerInsideViewport:document.querySelector('.footer').getBoundingClientRect().bottom<=innerHeight+2,
      footerSellerRemoved:!document.querySelector('.footer-seller') &&
        !document.querySelector('.footer').textContent.includes('745214444705'),
      footerLinkRows:(()=>{
        const a=[...document.querySelectorAll('.footer-links a,.footer-links button')];
        return a.length===6 && a.slice(0,3).every(x=>Math.abs(x.getBoundingClientRect().top-a[0].getBoundingClientRect().top)<2) &&
          a.slice(3).every(x=>Math.abs(x.getBoundingClientRect().top-a[3].getBoundingClientRect().top)<2);
      })(),
      headerVisualMatch:(()=>{
        const front=document.querySelector('#journey-front-frame')?.contentDocument;
        const original=front?.querySelector('.top-links .pill');
        const native=document.querySelector('.header-actions .about-trigger');
        if(!original||!native)return false;
        const a=getComputedStyle(original),b=getComputedStyle(native);
        return a.fontSize===b.fontSize && a.paddingLeft===b.paddingLeft &&
          a.paddingTop===b.paddingTop &&
          a.borderTopWidth===b.borderTopWidth &&
          parseFloat(getComputedStyle(document.querySelector('.header')).borderBottomWidth)===0;
      })(),
      trialTitle:document.querySelector('#journey-trial-title')?.textContent,
      backArrow:(()=>{
        const anchor=document.querySelector('#journey-trial-back')?.getBoundingClientRect();
        const circle=document.querySelector('#journey-trial-back .journey-back-icon')?.getBoundingClientRect();
        const svg=document.querySelector('#journey-trial-back svg')?.getBoundingClientRect();
        if(!anchor||!circle||!svg)return null;
        return {
          controlCenterDelta:Math.round((anchor.left+anchor.width/2)-(innerWidth/2)),
          arrowCenterDelta:Math.round((svg.left+svg.width/2)-(circle.left+circle.width/2)),
          arrowVerticalDelta:Math.round((svg.top+svg.height/2)-(circle.top+circle.height/2)),
          circleSize:Math.round(circle.width),
        };
      })(),
      emailButton:(()=>{
        const input=document.querySelector('#email-input')?.getBoundingClientRect();
        const button=document.querySelector('#email-send-button');
        const rect=button?.getBoundingClientRect();
        return rect&&input?{
          width:Math.round(rect.width),height:Math.round(rect.height),
          centerDelta:Math.round((rect.left+rect.width/2)-(input.left+input.width/2)),
          radius:parseFloat(getComputedStyle(button).borderTopRightRadius),
          leftRadius:parseFloat(getComputedStyle(button).borderTopLeftRadius),
        }:null;
      })(),
    };
  });
  const authImage=process.env.RUNNER_TEMP+'/mnebyvpn-trial-auth-'+width+'x'+height+'.jpg';
  await auditNativeGeometry(page,'.journey-trial-auth','trial_'+width+'x'+height);
  await page.screenshot({path:authImage,type:'jpeg',quality:72,fullPage:true,timeout:20000});
  if(width===390&&height===844)
    copyFileSync(authImage,process.env.RUNNER_TEMP+'/mnebyvpn-audit-05-trial-email-390x844.jpg');
  console.log('TRIAL_AUTH_METRICS_'+width+'='+JSON.stringify({...trial,browserErrors}));
  if(!trial.emailMounted||!trial.emailVisible||!trial.telegramExplained?.includes('email')||
     trial.horizontalOverflow||browserErrors.length||trial.route!=='#try'||
     !trial.telegramVisibilityCorrect||!trial.header.adjacent||!trial.header.rightAligned||
     !trial.header.insideViewport||trial.footer.layout!=='flex'||
     trial.footer.height>130||trial.footer.innerHeight>129||!trial.footer.centered||
     trial.footer.links!==6||trial.footer.overflow||
     !trial.headerVisualMatch||!trial.footerInsideViewport||
     !trial.backArrow||Math.abs(trial.backArrow.controlCenterDelta)>2||
     Math.abs(trial.backArrow.arrowCenterDelta)>1||
     Math.abs(trial.backArrow.arrowVerticalDelta)>1||
     !trial.footerSellerRemoved||!trial.footerLinkRows||
     (width<=390&&!trial.noVerticalScroll)||
     !trial.emailButton||Math.abs(trial.emailButton.centerDelta)>5||
     trial.emailButton.width<200||trial.emailButton.height>54||
     trial.emailButton.radius<20||trial.emailButton.leftRadius!==trial.emailButton.radius)failed=true;
  if(process.env.VISUAL_SCREENSHOT_INLINE==='yes'){
    console.log('TRIAL_AUTH_JPEG_'+width+'_BEGIN');
    console.log(readFileSync(authImage).toString('base64'));
    console.log('TRIAL_AUTH_JPEG_'+width+'_END');
  }
  await page.locator('#journey-trial-back').click();
  const returned=await page.evaluate(()=>({
    home:document.body.dataset.journeyView==='plans',
    emailRestored:document.querySelector('.account-panel')?.contains(
      document.querySelector('#email-start-form')),
  }));
  if(!returned.home||!returned.emailRestored){
    console.error('TRIAL_AUTH_BACK_FAILED',JSON.stringify(returned));failed=true;
  }
  await page.close();
}

// The standalone (non-embedded) wide landing must keep its desktop backdrop.
{
  const page=await browser.newPage({viewport:{width:1200,height:800}});
  const media=[];
  page.on('pageerror',error=>{console.error('STANDALONE_DESKTOP_ERROR',String(error));failed=true;});
  page.on('request',request=>{
    const pathname=new URL(request.url()).pathname;
    if(pathname.startsWith('/bg-desktop'))media.push(pathname);
  });
  await page.goto(base+'/landing-art.html',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>{
    const poster=document.querySelector('.desk-poster');
    const video=document.querySelector('#bgv-desktop');
    return poster?.getAttribute('src')==='/bg-desktop-poster.webp' &&
      video?.querySelectorAll('source').length===2;
  });
  const actual=await page.evaluate(()=>({
    poster:document.querySelector('.desk-poster')?.getAttribute('src'),
    desktopSources:document.querySelector('#bgv-desktop')?.querySelectorAll('source').length,
    mobileSources:document.querySelector('#bgv')?.querySelectorAll('source').length,
    visible:getComputedStyle(document.querySelector('#desk-scene')).display!=='none',
  }));
  console.log('STANDALONE_DESKTOP_BACKGROUND='+JSON.stringify({actual,media}));
  if(!actual.visible||actual.desktopSources!==2||actual.mobileSources!==0||
    !media.includes('/bg-desktop-poster.webp'))failed=true;
  await page.close();
}

// Deep-linked account must not start downloading either video in the hidden iframe.
{
  const page=await browser.newPage({viewport:{width:390,height:844}});
  const media=[];
  page.on('pageerror',error=>{console.error('ACCOUNT_LANDING_MEDIA_ERROR',String(error));failed=true;});
  page.on('request',request=>{
    if(/^\/bg(?:3|-desktop)\.(?:mp4|webm)$/.test(new URL(request.url()).pathname))
      media.push(new URL(request.url()).pathname);
  });
  await page.goto(base+'/#account',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>{
    const frame=document.querySelector('#journey-front-frame');
    return document.body.dataset.journeyView==='account' &&
      frame?.contentDocument?.readyState==='complete';
  },null,{timeout:12000});
  await page.waitForTimeout(300);
  const actual=await page.evaluate(()=>{
    const doc=document.querySelector('#journey-front-frame')?.contentDocument;
    return {
      mobileSources:doc?.querySelector('#bgv')?.querySelectorAll('source').length??-1,
      desktopSources:doc?.querySelector('#bgv-desktop')?.querySelectorAll('source').length??-1,
    };
  });
  console.log('ACCOUNT_NO_BACKGROUND_DOWNLOAD='+JSON.stringify({actual,media}));
  if(actual.mobileSources!==0||actual.desktopSources!==0||media.length)failed=true;
  await page.close();
}

/* The real owner's screenshot shows Telegram unavailable until it is linked.
 * Test that state separately from the synthetic all-features-enabled catalog.
 */
{
  const page=await browser.newPage({viewport:{width:390,height:844}});
  page.on('pageerror',error=>{console.error('TRIAL_DISABLED_PAGE_ERROR',String(error.message));failed=true;});
  await page.route('**/api/plans',route=>route.fulfill({
    status:200,contentType:'application/json',
    body:JSON.stringify({plans,checkoutEnabled:true,loginEnabled:true,
      telegramLoginEnabled:false,emailLoginEnabled:true,trialOffers:['vpn']}),
  }));
  await page.goto(base+'/#try',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>
    document.body.dataset.journeyView==='trial-auth' &&
    document.querySelector('#journey-email-mount #email-start-form') &&
    !document.querySelector('#email-auth-panel').classList.contains('hidden')
  );
  const disabled=await page.evaluate(()=>{
    const button=document.querySelector('#journey-trial-telegram');
    const method=document.querySelector('.journey-telegram-method');
    return {
      aria:button.getAttribute('aria-disabled'),
      hidden:getComputedStyle(button).display==='none',
      methodHidden:method.hidden&&getComputedStyle(method).display==='none',
      footerHeight:Math.round(document.querySelector('.footer').getBoundingClientRect().height),
      overflow:document.documentElement.scrollWidth>innerWidth+1,
      noVerticalScroll:document.documentElement.scrollHeight<=innerHeight+2,
    };
  });
  const image=process.env.RUNNER_TEMP+'/mnebyvpn-trial-disabled-390x844.jpg';
  await page.screenshot({path:image,type:'jpeg',quality:78,fullPage:true});
  console.log('TRIAL_UNLINKED_TELEGRAM_METRICS='+JSON.stringify(disabled));
  if(disabled.aria!=='true'||!disabled.hidden||!disabled.methodHidden||
     disabled.footerHeight>130||disabled.overflow||!disabled.noVerticalScroll)failed=true;
  await page.close();
}
/* Real Android regression: iframe may load before journey.js is available.
 * Delaying the parent controller must NOT leave the tariff grid in 'loading'.
 */
{
  const page=await browser.newPage({viewport:{width:360,height:740},
    userAgent:'Mozilla/5.0 (Linux; Android 13; SM-N985F) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36'});
  await page.route('**/journey.js',async route=>{
    await new Promise(resolve=>setTimeout(resolve,1800));
    await route.continue();
  });
  await page.goto(base,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>{
    const doc=document.querySelector('#journey-front-frame')?.contentDocument;
    return document.body.classList.contains('journey-active') &&
      doc?.querySelector('#price-bundle')?.textContent?.includes('₽') &&
      !doc.querySelector('.cta')?.disabled;
  },null,{timeout:15000});
  const result=await page.evaluate(()=>{
    const frame=document.querySelector('#journey-front-frame');
    return {
      top:Math.round(frame.getBoundingClientRect().top),
      price:frame.contentDocument.querySelector('#price-bundle').textContent,
      button:frame.contentDocument.querySelector('.cta').textContent,
      reloadVisible:getComputedStyle(frame.contentDocument.querySelector('#front-retry')).display!=='none',
      error:frame.contentDocument.querySelector('#front-error').textContent,
    };
  });
  console.log('ANDROID_SLOW_PARENT_HANDSHAKE='+JSON.stringify(result));
  if(result.top>12||result.reloadVisible||!result.price.includes('₽')||result.error)failed=true;
  await page.close();
}
// A phone may load HTML successfully and lose every subsequent API request.
// Server-rendered prices must still appear and the regular cabinet must work.
{
  const page=await browser.newPage({viewport:{width:390,height:844}});
  await page.route('**/api/plans',route=>route.abort('failed'));
  await page.goto(base+'/?test_bootstrap=1#plans',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>{
    const doc=document.querySelector('#journey-front-frame')?.contentDocument;
    return doc?.querySelector('#price-bundle')?.textContent?.includes('₽')&&
      !doc?.querySelector('.cta')?.disabled;
  },null,{timeout:15000});
  const first=await page.evaluate(()=>{
    const doc=document.querySelector('#journey-front-frame').contentDocument;
    return {price:doc.querySelector('#price-bundle').textContent,
      unavailable:doc.querySelector('#sum').textContent.includes('недоступен'),
      checkoutDisabled:doc.querySelector('.cta').disabled,
      retryVisible:!doc.querySelector('#front-retry').hidden};
  });
  await page.frameLocator('#journey-front-frame').locator('.top-links a[href="/#account"]').click();
  await page.waitForFunction(()=>document.body.dataset.journeyView==='account');
  await auditActiveHeading(page,'account-name','account');
  const cabinet=await page.evaluate(()=>({
    emailShown:document.getElementById('email-auth-panel').getBoundingClientRect().width>0,
    hash:location.hash,
  }));
  console.log('BOOTSTRAPPED_CATALOG_NETWORK_LOSS='+JSON.stringify({first,cabinet}));
  if(!first.price.includes('₽')||first.unavailable||first.checkoutDisabled||
     first.retryVisible||!cabinet.emailShown||cabinet.hash!=='#account')failed=true;
  await page.close();
}
// The tariff service can fail. Never leave the visual frame spinning forever.
{
  const page=await browser.newPage({viewport:{width:390,height:700}});
  let catalogUnavailable=true;
  await page.route('**/api/plans',route=>route.fulfill(catalogUnavailable?{
    status:503,contentType:'application/json',body:'{"code":"TEMP_UNAVAILABLE"}',
  }:{
    status:200,contentType:'application/json',
    body:JSON.stringify({plans,checkoutEnabled:true,loginEnabled:true,
      telegramLoginEnabled:true,emailLoginEnabled:true,trialOffers:['vpn']}),
  }));
  await page.goto(base,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>{
    const doc=document.querySelector('#journey-front-frame')?.contentDocument;
    return doc?.querySelector('.cta')?.textContent==='Тариф недоступен';
  },null,{timeout:15000});
  const result=await page.evaluate(()=>{
    const doc=document.querySelector('#journey-front-frame').contentDocument;
    return {
      loading:doc.querySelector('.cta').textContent.includes('Загрузка'),
      retryVisible:getComputedStyle(doc.querySelector('#front-retry')).display!=='none',
      retryTopLevel:doc.querySelector('#front-retry').getAttribute('target')==='_top',
      purchaseDisabled:doc.querySelector('.cta').disabled,
      trialDisabled:doc.querySelector('.try').disabled,
    };
  });
  console.log('CATALOG_FAILURE_FALLBACK='+JSON.stringify(result));
  if(result.loading||!result.retryVisible||!result.retryTopLevel||!result.purchaseDisabled||!result.trialDisabled)failed=true;
  // A recovered mobile connection should update the iframe without a full
  // page reload, preserving the selected product and pending account intent.
  catalogUnavailable=false;
  await page.frameLocator('#journey-front-frame').locator('#front-retry').click();
  await page.waitForFunction(()=>{
    const doc=document.querySelector('#journey-front-frame').contentDocument;
    return doc.querySelector('#price-bundle')?.textContent?.includes('₽') &&
      !doc.querySelector('.cta').disabled;
  },null,{timeout:15000});
  const recovered=await page.evaluate(()=>{
    const doc=document.querySelector('#journey-front-frame').contentDocument;
    return {price:doc.querySelector('#price-bundle').textContent,
      retryHidden:doc.querySelector('#front-retry').hidden,
      buyDisabled:doc.querySelector('.cta').disabled,
      trialDisabled:doc.querySelector('.try').disabled};
  });
  console.log('CATALOG_RETRY_WITHOUT_RELOAD='+JSON.stringify(recovered));
  if(!recovered.retryHidden||recovered.buyDisabled||recovered.trialDisabled||!recovered.price.includes('₽'))failed=true;
  await page.close();
}
// A published price never unlocks a trial unless the server advertises one.
{
  const page=await browser.newPage({viewport:{width:320,height:700}});
  await page.route('**/api/plans',route=>route.fulfill({
    status:200,contentType:'application/json',
    body:JSON.stringify({plans,checkoutEnabled:true,loginEnabled:true,
      telegramLoginEnabled:true,emailLoginEnabled:true,trialOffers:[]}),
  }));
  await page.goto(base,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>{
    const doc=document.querySelector('#journey-front-frame')?.contentDocument;
    return doc?.querySelector('#price-bundle')?.textContent?.includes('₽')&&
      !doc.querySelector('.cta').disabled;
  },null,{timeout:15000});
  const trialUnavailable=await page.evaluate(()=>{
    const doc=document.querySelector('#journey-front-frame').contentDocument;
    return {disabled:doc.querySelector('.try').disabled,
      label:doc.querySelector('.try').textContent.trim(),
      chooserHidden:doc.querySelector('#trial-options').hidden,
      hasPaidOffers:doc.querySelector('#price-bundle').textContent.includes('₽')};
  });
  console.log('TRIAL_UNAVAILABLE_BUT_CATALOG_LIVE='+JSON.stringify(trialUnavailable));
  if(!trialUnavailable.disabled||trialUnavailable.label!=='Недоступно'||
     !trialUnavailable.chooserHidden||!trialUnavailable.hasPaidOffers)failed=true;
  await page.close();
}
// Verify the original owner video loads on normal connections and stays
// optional for visitors who requested reduced motion.
{
  const page=await browser.newPage({viewport:{width:390,height:844}});
  await page.goto(base,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>{
    const v=document.querySelector('#journey-front-frame')?.contentDocument?.querySelector('#bgv');
    return v?.videoWidth===432 && v?.videoHeight===768 &&
      v.querySelectorAll('source').length===2;
  },{timeout:15000});
  console.log('VIDEO_ASSET_SMOKE=played_or_loaded_metadata');
  await page.close();
  const reduced=await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'});
  await reduced.goto(base,{waitUntil:'networkidle'});
  const optOut=await reduced.evaluate(()=>{
    const inner=document.querySelector('#journey-front-frame')?.contentDocument;
    const v=inner?.querySelector('#bgv');
    return {videoSources:v?.querySelectorAll('source').length,
      fallbackVisible:!inner?.querySelector('.scene')?.classList.contains('vid')};
  });
  console.log('VIDEO_REDUCED_MOTION='+JSON.stringify(optOut));
  if(optOut.videoSources!==0||!optOut.fallbackVisible)failed=true;
  await reduced.close();
}
// Data-saving visitors get static globe artwork with no playback control.
// This remains true after a normal tap; autoplay does not override saveData.
{
  const dataSave=await browser.newPage({viewport:{width:390,height:844}});
  await dataSave.addInitScript(()=>{
    Object.defineProperty(navigator,'connection',{
      configurable:true,get:()=>({saveData:true,effectiveType:'4g'})
    });
  });
  await dataSave.goto(base,{waitUntil:'load'});
  await dataSave.locator('#journey-front-frame').waitFor({state:'visible'});
  const state=await dataSave.evaluate(()=>{
    const inner=document.querySelector('#journey-front-frame').contentDocument;
    const video=inner.querySelector('#bgv');
    return {
      noReplayButton:!inner.querySelector('#video-retry'),
      noSources:video.querySelectorAll('source').length===0,
      staticVisible:!inner.querySelector('.scene').classList.contains('vid'),
      artworkPresent:getComputedStyle(inner.querySelector('.kb')).backgroundImage.includes('landing-earth.webp')
    };
  });
  await dataSave.frameLocator('#journey-front-frame').locator('.hero').click({force:true});
  const afterTap=await dataSave.evaluate(()=>{
    const inner=document.querySelector('#journey-front-frame').contentDocument;
    return inner.querySelector('#bgv').querySelectorAll('source').length===0 &&
      inner.querySelector('#video-retry')===null;
  });
  console.log('DATA_SAVER_STATIC_BACKGROUND='+JSON.stringify({...state,afterTap}));
  if(!Object.values(state).every(Boolean)||!afterTap)failed=true;
  await dataSave.close();
}
// Mobile regression: the video used to be disabled on 2-core devices and
// networks classified 3g. The restored MP4 must autoplay muted when allowed;
// entering the fast native cabinet pauses it until returning to the storefront.
{
  const page=await browser.newPage({viewport:{width:390,height:844},
    userAgent:'Mozilla/5.0 (Linux; Android 13; Pixel 5) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36'});
  page.on('pageerror',e=>{console.error('VIDEO_ACCOUNT_PAGE_ERROR',String(e));failed=true;});
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'hardwareConcurrency',{configurable:true,get:()=>2});
    if(navigator.connection)
      try{Object.defineProperty(navigator.connection,'effectiveType',{configurable:true,get:()=>'3g'});}catch{}
  });
  await page.goto(base,{waitUntil:'domcontentloaded'});
  const playing=()=>page.waitForFunction(()=>{
    const inner=document.querySelector('#journey-front-frame')?.contentDocument;
    const video=inner?.querySelector('#bgv');
    return video?.currentTime>0.1 && !video.paused &&
      inner.querySelector('.scene')?.classList.contains('vid');
  },null,{timeout:12000});
  let autoplayBlocked=false;
  try{await playing();}
  catch{
    autoplayBlocked=true;
    // When the browser rejects muted autoplay, keep static artwork visible.
    // A normal tap can retry playback without adding a separate UI button.
    await page.frameLocator('#journey-front-frame').locator('.hero').click({force:true});
    try{await playing();}catch{ /* Browser policy may still block autoplay. */ }
  }
  const before=await page.evaluate(()=>{
    const inner=document.querySelector('#journey-front-frame')?.contentDocument;
    const video=inner?.querySelector('#bgv');
    return {
      time:video?.currentTime,paused:video?.paused,
      source:video?.currentSrc,videoWidth:video?.videoWidth,videoHeight:video?.videoHeight,
      scenePlaying:inner?.querySelector('.scene')?.classList.contains('vid'),
      navGrouped:[...inner.querySelectorAll('.top-links .pill')]
        .filter(el=>getComputedStyle(el).display!=='none').length===2,
      artworkExternal:getComputedStyle(inner.querySelector('.kb')).backgroundImage.includes('landing-earth.webp'),
      error:video?.error?.code||null,
    };
  });
  const videoFallback=await page.evaluate(()=>{
    const inner=document.querySelector('#journey-front-frame')?.contentDocument;
    return {noReplayButton:!inner?.querySelector('#video-retry'),
      staticVisible:!inner?.querySelector('.scene')?.classList.contains('vid')};
  });
  console.log('ANDROID_VIDEO_2CORE_3G='+JSON.stringify({...before,autoplayBlocked,videoFallback}));
  const isPlaying=before.scenePlaying&&!before.paused&&before.time>0.1;
  if(!before.artworkExternal||!before.navGrouped||before.error||
    !videoFallback.noReplayButton||(!isPlaying&&!videoFallback.staticVisible))failed=true;

  await page.frameLocator('#journey-front-frame').locator('.top-links a[href="/#account"]').click();
  await page.waitForFunction(()=>document.body.dataset.journeyView==='account');
  await auditActiveHeading(page,'account-name','account');
  await page.waitForFunction(()=>{
    const v=document.querySelector('#journey-front-frame')?.contentDocument?.querySelector('#bgv');
    return !v||v.paused;
  },null,{timeout:4000});
  const account=await page.evaluate(()=>{
    const top=document.querySelector('.header-inner');
    const about=top.querySelector('.about-trigger').getBoundingClientRect();
    const access=top.querySelector('.journey-header-account').getBoundingClientRect();
    const heading=document.querySelector('.account-section>.section-head');
    const panel=document.querySelector('.account-panel');
    const video=document.querySelector('#journey-front-frame')?.contentDocument?.querySelector('#bgv');
    return {
      route:location.hash,view:document.body.dataset.journeyView,
      viewportOverflow:document.documentElement.scrollWidth>innerWidth+1,
      buttonsAdjacent:Math.abs(about.top-access.top)<3 && access.left-about.right<=12,
      headingVisible:getComputedStyle(heading).display!=='none',
      headerTextVisible:getComputedStyle(top.querySelector('.brand-text')).display!=='none',
      brandImage:getComputedStyle(document.querySelector('.account-heading .avatar')).backgroundImage,
      panelBlur:getComputedStyle(panel).backdropFilter,
      videoPaused:video?.paused,
      backLinkVisible:getComputedStyle(document.querySelector('.account-back-to-plans')).display!=='none',
    };
  });
  console.log('ACCOUNT_BRANDED_METRICS='+JSON.stringify(account));
  const accountImage=process.env.RUNNER_TEMP+'/mnebyvpn-branded-account-390x844.jpg';
  await page.screenshot({path:accountImage,type:'jpeg',quality:75,fullPage:true});
  copyFileSync(accountImage,process.env.RUNNER_TEMP+'/mnebyvpn-audit-07-account-390x844.jpg');
  if(process.env.VISUAL_SCREENSHOT_INLINE==='yes'){
    console.log('ACCOUNT_JPEG_390_BEGIN');
    console.log(readFileSync(accountImage).toString('base64'));
    console.log('ACCOUNT_JPEG_390_END');
  }
  if(account.view!=='account'||!account.buttonsAdjacent||
    !account.headingVisible||!account.headerTextVisible||
    !account.brandImage.includes('brand-avatar.webp')||
    account.panelBlur!=='none'||!account.videoPaused||account.viewportOverflow||
    !account.backLinkVisible)failed=true;
  await page.locator('.account-back-to-plans').click();
  await page.waitForFunction(()=>document.body.dataset.journeyView==='plans');
  await page.waitForFunction(()=>{
    const inner=document.querySelector('#journey-front-frame')?.contentDocument;
    const v=inner?.querySelector('#bgv');
    return v&&(!v.paused&&v.currentTime>0.1||
      !inner.querySelector('.scene').classList.contains('vid'));
  },null,{timeout:8000}).catch(()=>{failed=true;});
  console.log('ACCOUNT_RETURN_VIDEO_OR_STATIC_FALLBACK=true');
  await page.close();
}
// Branded checkout visual acceptance: real authenticated route, no card data
// entry and no provider HTTP call before the explicit confirmation click.
{
  const page=await browser.newPage({viewport:{width:390,height:844}});
  let checkoutCalls=0;
  page.on('pageerror',error=>{console.error('ORDER_PAGE_ERROR',String(error.message));failed=true;});
  await page.route('**/api/me',route=>route.fulfill({
    status:200,contentType:'application/json',
    body:JSON.stringify({csrf:'visual-order-csrf',
      identity:{email:'visual-test@example.com',emailLinked:true,telegramLinked:false},
      access:[],orders:[]}),
  }));
  await page.route('**/api/checkout',route=>{
    checkoutCalls++;
    return route.fulfill({status:500,contentType:'application/json',body:'{"code":"BLOCKED_BY_VISUAL_TEST"}'});
  });
  await page.goto(base,{waitUntil:'networkidle'});
  await page.waitForFunction(()=>document.body.classList.contains('journey-active')&&
    !document.querySelector('#journey-buy').disabled);
  // Re-select the existing duration after changing it; checkout remains active.
  await page.frameLocator('#journey-front-frame').locator('.desk-durations .dur-pill[data-d="30"]').click();
  await page.frameLocator('#journey-front-frame').locator('.desk-durations .dur-pill[data-d="15"]').click();
  await page.frameLocator('#journey-front-frame').locator('.cta').click();
  await page.waitForFunction(()=>document.body.dataset.journeyView==='checkout');
  await auditActiveHeading(page,'journey-order-title','checkout');
  const order=await page.evaluate(()=>({
    route:location.hash,
    total:document.querySelector('#journey-order-price')?.textContent,
    period:document.querySelector('#journey-order-period')?.textContent,
    email:document.querySelector('#journey-order-email')?.textContent,
    confirmEnabled:!document.querySelector('#journey-order-pay')?.disabled,
    hasCardFields:!!document.querySelector('.journey-order input[type="tel"],.journey-order input[autocomplete="cc-number"]'),
    screenHasProviderBrand:document.querySelector('.journey-order')?.textContent?.includes('Prodamus'),
    hasHorizontalOverflow:document.documentElement.scrollWidth>innerWidth+1,
  }));
  await auditNativeGeometry(page,'.journey-order','checkout_390x844');
  const image=process.env.RUNNER_TEMP+'/mnebyvpn-branded-order-390x844.jpg';
  await page.screenshot({path:image,type:'jpeg',quality:75,fullPage:true});
  copyFileSync(image,process.env.RUNNER_TEMP+'/mnebyvpn-audit-08-checkout-390x844.jpg');
  console.log('BRANDED_CHECKOUT_METRICS='+JSON.stringify({...order,checkoutCalls}));
  if(process.env.VISUAL_SCREENSHOT_INLINE==='yes'){
    console.log('BRANDED_ORDER_JPEG_BEGIN');
    console.log(readFileSync(image).toString('base64'));
    console.log('BRANDED_ORDER_JPEG_END');
  }
  await page.locator('[data-order-product="smart_dns"]').click();
  await page.locator('[data-order-days="60"]').click();
  const switchedOrder=await page.evaluate(()=>({
    period:document.querySelector('#journey-order-period')?.textContent,
    total:document.querySelector('#journey-order-price')?.textContent,
    overflowX:document.documentElement.scrollWidth>innerWidth+1,
  }));
  if(order.route!=='#checkout'||!order.email?.includes('visual-test@example.com')||
    order.total==='—'||!order.confirmEnabled||order.hasCardFields||
    order.screenHasProviderBrand||order.hasHorizontalOverflow||checkoutCalls!==0||
    !switchedOrder.period?.includes('Smart Доступ')||!switchedOrder.period?.includes('60')||
    !switchedOrder.total?.includes('449')||switchedOrder.overflowX)failed=true;
  await page.locator('#journey-order-back').click();
  if(await page.locator('#journey-landing').isHidden())failed=true;
  await page.close();
}
// Synthetic *end-to-end* email OTP and trial request (no customer records,
 // external email or paid orders). Verifies that clicking Try does not issue
 // an anonymous trial and the server-backed grant occurs after OTP only.
{
  const page=await browser.newPage({
    viewport:{width:390,height:844},hasTouch:true,isMobile:true,
    userAgent:'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36'
  });
  let verified=false,trialCalls=0;
  page.on('pageerror',error=>{
    console.error('TRIAL_OTP_PAGE_ERROR',String(error.message));failed=true;
  });
  await page.route('**/api/me',route=>route.fulfill({
    status:verified?200:401,contentType:'application/json',
    body:JSON.stringify(verified?{
      csrf:'visual-test-csrf',identity:{email:'visual-test@example.com',
        emailLinked:true,telegramLinked:false},
      access:[],orders:[],
    }:{code:'LOGIN_REQUIRED'}),
  }));
  await page.route('**/api/auth/email/start',route=>route.fulfill({
    status:200,contentType:'application/json',body:'{"status":"SENT"}',
  }));
  await page.route('**/api/auth/email/verify',route=>{
    verified=true;
    return route.fulfill({status:200,contentType:'application/json',body:'{"status":"SIGNED_IN"}'});
  });
  await page.route('**/api/trial',route=>{
    trialCalls++;
    return route.fulfill({status:200,contentType:'application/json',body:'{"status":"GRANTED"}'});
  });
  await page.goto(base,{waitUntil:'networkidle'});
  await page.waitForFunction(()=>document.body.classList.contains('journey-active')&&
    !document.querySelector('#journey-trial').disabled);
  await page.frameLocator('#journey-front-frame').locator('.try').click();
  await page.frameLocator('#journey-front-frame').locator('#trial-vpn').click();
  if(trialCalls!==0)failed=true;
  await page.locator('#email-input').fill('visual-test@example.com');
  await page.locator('#email-send-button').click();
  await page.screenshot({
    path:process.env.RUNNER_TEMP+'/mnebyvpn-audit-06-trial-code-390x844.jpg',
    type:'jpeg',quality:82,fullPage:true
  });
  await page.locator('#email-code-input').fill('123456');
  await page.locator('#email-verify-button').click();
  try{await page.waitForFunction(()=>document.body.dataset.journeyView==='setup',{timeout:7000});}
  catch{failed=true;}
  const actual=await page.evaluate(()=>({
    view:document.body.dataset.journeyView,
    title:document.querySelector('#journey-setup-title')?.textContent,
    emailFormDuplicates:document.querySelectorAll('#email-start-form').length,
  }));
  console.log('TRIAL_EMAIL_OTP_SMOKE='+JSON.stringify({...actual,trialCalls}));
  if(actual.view!=='setup'||trialCalls!==1||actual.emailFormDuplicates!==1)failed=true;
  await page.screenshot({
    path:process.env.RUNNER_TEMP+'/mnebyvpn-audit-09-setup-pending-390x844.jpg',
    type:'jpeg',quality:82,fullPage:true
  });
  // Visualize a *synthetic* active subscription. This does NOT call provisioning:
  // the mock token never exists on the real backend.
  const syntheticUrl='https://mnebyvpn.site/sub/'+'x'.repeat(43);
  await page.evaluate(url=>window.renderVpnSetup({subscriptionUrl:url}),syntheticUrl);
  await page.waitForFunction(()=>!document.querySelector('#journey-setup-controls').hidden);
  const setupBefore=await page.evaluate(()=>({
    installedButton:document.querySelector('#journey-installed')?.textContent,
    installPressed:document.querySelector('#journey-installed')?.getAttribute('aria-pressed'),
    importHidden:document.querySelector('#journey-import-step')?.hidden,
    downloadVisible:document.querySelector('#journey-download')?.getBoundingClientRect().height>0,
    selectedPlatform:document.querySelector('#journey-platform-name')?.textContent,
    alternateHidden:document.querySelector('#journey-platform-grid')?.hidden,
    toastHidden:document.querySelector('#toast')?.classList.contains('hidden'),
    viewportHeight:innerHeight,
    documentHeight:document.documentElement.scrollHeight
  }));
  await page.locator('#journey-platform-change').click();
  const alternateOpen=await page.evaluate(()=>({
    open:document.querySelector('#journey-platform-grid')?.hidden===false,
    expanded:document.querySelector('#journey-platform-change')?.getAttribute('aria-expanded')
  }));
  await page.locator('[data-journey-platform="ios"]').click();
  const changedPlatform=await page.evaluate(()=>({
    platform:document.querySelector('#journey-platform-name')?.textContent,
    download:document.querySelector('#journey-download')?.textContent,
    alternateHidden:document.querySelector('#journey-platform-grid')?.hidden,
    importHidden:document.querySelector('#journey-import-step')?.hidden,
    pressed:document.querySelector('#journey-installed')?.getAttribute('aria-pressed')
  }));
  await page.locator('#journey-platform-change').click();
  await page.locator('[data-journey-platform="android"]').click();
  await auditNativeGeometry(page,'.journey-setup','setup_install_390x844');
  await page.screenshot({
    path:process.env.RUNNER_TEMP+'/mnebyvpn-audit-10-setup-install-390x844.jpg',
    type:'jpeg',quality:82,fullPage:true
  });
  await page.locator('#journey-installed').click();
  const setupAfter=await page.evaluate(()=>({
    importVisible:!document.querySelector('#journey-import-step')?.hidden,
    autoVisible:document.querySelector('#journey-auto')?.getBoundingClientRect().height>0,
    installConfirmed:document.querySelector('#journey-installed')?.getAttribute('aria-pressed'),
    installText:document.querySelector('#journey-installed')?.textContent,
    documentHeight:document.documentElement.scrollHeight,
    viewportHeight:innerHeight,
    toastHidden:document.querySelector('#toast')?.classList.contains('hidden')
  }));
  await auditNativeGeometry(page,'.journey-setup','setup_import_390x844');
  const setupImportImage=process.env.RUNNER_TEMP+'/mnebyvpn-audit-11-setup-import-390x844.jpg';
  await page.screenshot({path:setupImportImage,type:'jpeg',quality:82,fullPage:true});
  if(process.env.VISUAL_SCREENSHOT_INLINE==='yes'){
    console.log('AUDIT_SETUP_IMPORT_JPEG_BEGIN');
    console.log(readFileSync(setupImportImage).toString('base64'));
    console.log('AUDIT_SETUP_IMPORT_JPEG_END');
  }
  console.log('AUDIT_INSTALL_GATE='+JSON.stringify({setupBefore,alternateOpen,changedPlatform,setupAfter,synthetic:true}));
  if(!setupBefore.installedButton?.includes('Я установил')||
    setupBefore.installPressed!=='false'||!setupBefore.importHidden||
    !setupBefore.downloadVisible||setupBefore.selectedPlatform!=='Android'||
    !setupBefore.alternateHidden||!setupBefore.toastHidden||
    !alternateOpen.open||alternateOpen.expanded!=='true'||
    changedPlatform.platform!=='iPhone'||!changedPlatform.download.includes('Karing')||
    !changedPlatform.alternateHidden||!changedPlatform.importHidden||changedPlatform.pressed!=='false'||
    !setupAfter.importVisible||!setupAfter.autoVisible||
    setupAfter.installConfirmed!=='true'||!setupAfter.installText.includes('установлено')||
    !setupAfter.toastHidden)failed=true;
  await page.close();
}
// Cross-screen visual review. Each image is created from the actual site
// markup with synthetic API data; no customer accounts or live payments.
for(const scenario of [
  {name:'12-support',url:'/#contact-support',expected:'support'},
  {name:'13-payment-verification',url:'/?payment=returned',expected:'payment'},
  {name:'14-cabinet-logged-out',url:'/#account',expected:'account'}
]){
  const page=await browser.newPage({viewport:{width:390,height:844}});
  const pageErrors=[];
  page.on('pageerror',e=>pageErrors.push(String(e.message).slice(0,220)));
  await page.goto(base+scenario.url.slice(1),{waitUntil:'networkidle'});
  await page.waitForFunction(()=>document.body.classList.contains('journey-active'),null,{timeout:10000});
  const selectors={support:'.contact-support',payment:'.journey-payment-intro',account:'.account-section'};
  await auditNativeGeometry(page,selectors[scenario.expected],scenario.expected+'_390x844');
  const result=await page.evaluate(()=>({
    route:location.hash,view:document.body.dataset.journeyView,
    bodyHeight:document.documentElement.scrollHeight,viewportHeight:innerHeight,
    overflowX:document.documentElement.scrollWidth>innerWidth+2,
    header:(()=>{
      const brand=document.querySelector('.header .brand-text');
      const avatar=document.querySelector('.header .brand-avatar');
      const action=document.querySelector('.header-actions .about-trigger');
      const next=document.querySelector('.header-actions .journey-header-account');
      const br=brand?.getBoundingClientRect(),ar=action?.getBoundingClientRect(),
        nr=next?.getBoundingClientRect();
      return {
        nameVisible:!!brand&&getComputedStyle(brand).display!=='none'&&br.width>0,
        logoVisible:!!avatar&&avatar.getBoundingClientRect().width>=27,
        sameRow:!!ar&&!!nr&&Math.abs(ar.top-nr.top)<2,
        compact:document.querySelector('.header')?.getBoundingClientRect().height<=50,
        allInside:br?.left>=0&&nr?.right<=innerWidth+1,
      };
    })(),
    payment:(()=>{
      if(document.body.dataset.journeyView!=='payment')return null;
      const account=document.querySelector('.account-section');
      const button=document.querySelector('#journey-payment-to-account');
      return {
        accountHidden:getComputedStyle(account).display==='none',
        loginNotDuplicated:!account.getBoundingClientRect().height,
        buttonText:button.textContent.trim(),
        buttonVisible:button.getBoundingClientRect().height>=35,
        statusVisible:document.querySelector('#journey-payment-info').getBoundingClientRect().height>0,
        noExtraScroll:document.documentElement.scrollHeight<=innerHeight+2,
      };
    })(),
    footer:(()=>{
      const links=[...document.querySelectorAll('.footer-links a,.footer-links button')];
      const rects=links.map(el=>el.getBoundingClientRect());
      const sellerRemoved=!document.querySelector('.footer-seller')&&
        !document.querySelector('.footer')?.textContent?.includes('745214444705');
      return {
        linkCount:links.length,
        allVisible:rects.length===6&&rects.every(r=>r.width>0&&r.left>=0&&r.right<=innerWidth+1),
        rows:rects.length===6&&rects.slice(0,3).every(r=>Math.abs(r.top-rects[0].top)<2)&&
          rects.slice(3).every(r=>Math.abs(r.top-rects[3].top)<2),
        sellerRemoved,
      };
    })(),
    visibleHeading:[...document.querySelectorAll('h1,h2')].filter(h=>{
      const s=getComputedStyle(h),r=h.getBoundingClientRect();
      return s.display!=='none'&&s.visibility!=='hidden'&&r.width>0&&r.height>0;
    }).map(h=>h.textContent.trim()).slice(0,4)
  }));
  const dest=process.env.RUNNER_TEMP+'/mnebyvpn-audit-'+scenario.name+'-390x844.jpg';
  await page.screenshot({path:dest,type:'jpeg',quality:82,fullPage:true});
  if(process.env.VISUAL_SCREENSHOT_INLINE==='yes'){
    console.log('AUDIT_SCREEN_JPEG_'+scenario.name+'_BEGIN');
    console.log(readFileSync(dest).toString('base64'));
    console.log('AUDIT_SCREEN_JPEG_'+scenario.name+'_END');
  }
  console.log('AUDIT_SCREEN_'+scenario.name+'='+JSON.stringify({...result,pageErrors}));
  if(result.overflowX||pageErrors.length||result.view!==scenario.expected||
    !result.header.nameVisible||!result.header.logoVisible||
    !result.header.sameRow||!result.header.compact||!result.header.allInside||
    !result.footer.allVisible||!result.footer.rows||!result.footer.sellerRemoved||
    (scenario.expected==='payment'&&(!result.payment?.accountHidden||
      !result.payment.loginNotDuplicated||!result.payment.buttonVisible||
      !result.payment.buttonText.includes('Войти')||
      !result.payment.statusVisible||!result.payment.noExtraScroll)))failed=true;
  if(scenario.expected==='payment'){
    await page.locator('#journey-payment-to-account').click();
    const afterClick=await page.evaluate(()=>({
      view:document.body.dataset.journeyView,
      accountVisible:getComputedStyle(document.querySelector('.account-section')).display!=='none',
      emailVisible:document.querySelector('#email-auth-panel')?.getBoundingClientRect().height>0,
    }));
    console.log('PAYMENT_AUTH_EXPLICIT_CLICK='+JSON.stringify(afterClick));
    if(afterClick.view!=='account'||!afterClick.accountVisible||!afterClick.emailVisible)failed=true;
  }
  await page.close();
}
// Small, tall and desktop sizes must have the same structural invariants.
// In particular: no footer hovering midway up a tall phone and no form stuck
// to the top of the otherwise empty viewport.
for(const [width,height] of [[320,700],[390,700],[390,1000],[1280,800]]){
  for(const [route,view,selector] of [
    ['/#contact-support','support','.contact-support'],
    ['/?payment=returned','payment','.journey-payment-intro'],
    ['/#account','account','.account-section']
  ]){
    const page=await browser.newPage({viewport:{width,height}});
    await page.goto(base+route.slice(1),{waitUntil:'domcontentloaded'});
    await page.waitForFunction(expected=>document.body.dataset.journeyView===expected,view);
    const metrics=await auditNativeGeometry(page,selector,view+'_'+width+'x'+height);
    if(width===390&&height===1000){
      const filename=process.env.RUNNER_TEMP+'/mnebyvpn-audit-'+
        ({support:'16',payment:'17',account:'18'}[view])+'-'+view+'-390x1000.jpg';
      await page.screenshot({path:filename,type:'jpeg',quality:80,fullPage:true});
    }
    if(metrics.view!==view)failed=true;
    await page.close();
  }
}
// Technology buttons are inside the storefront iframe; their modal must fit
// the real host viewport, even when the iframe has a different height.
for(const [width,height] of [[320,568],[390,844],[844,390],[1440,900]]){
  const page=await browser.newPage({viewport:{width,height},reducedMotion:'reduce'});
  await page.goto(base,{waitUntil:'domcontentloaded'});
  const frame=page.frameLocator('#journey-front-frame');
  const modal=page.locator('#technology-dialog');
  for(const [technology,title,method] of [
    ['smart_dns','Smart DNS','close'],['vpn','VPN','backdrop'],['telegram','Telegram-прокси','escape']
  ]){
    const chip=frame.locator('[data-technology="'+technology+'"]');
    await chip.click();
    await modal.waitFor({state:'visible'});
    const details=await modal.evaluate(dialog=>{
      const rect=dialog.getBoundingClientRect();
      const body=dialog.querySelector('.technology-dialog-body');
      const close=dialog.querySelector('.technology-close').getBoundingClientRect();
      return {open:dialog.open,title:dialog.querySelector('#technology-title').textContent,
        panels:[...dialog.querySelectorAll('[data-technology-panel]:not([hidden])')].map(p=>p.dataset.technologyPanel),
        fits:rect.left>=0&&rect.top>=0&&rect.right<=innerWidth+1&&rect.bottom<=innerHeight+1,
        closeFits:close.top>=0&&close.bottom<=innerHeight&&close.width>=44,
        bodyFits:body.scrollWidth<=body.clientWidth+1,
        shared:dialog.querySelector('.technology-together').textContent.includes('Финляндия'),
        scrollTop:body.scrollTop};
    });
    if(!details.open||details.title!==title||details.panels.join()!==technology||
       !details.fits||!details.closeFits||!details.bodyFits||!details.shared||details.scrollTop!==0){
      failed=true;console.error('TECHNOLOGY_MODAL_FAILED='+JSON.stringify({width,height,technology,details}));
    }
    if(width===390&&height===844){
      await page.screenshot({path:process.env.RUNNER_TEMP+'/mnebyvpn-audit-19-'+technology+'-390x844.jpg',type:'jpeg',quality:82});
    }
    if(method==='close')await modal.locator('.technology-close').click();
    else if(method==='backdrop')await page.mouse.click(2,2);
    else await page.keyboard.press('Escape');
    await modal.waitFor({state:'hidden'});
    await page.waitForFunction(key=>{
      const doc=document.querySelector('#journey-front-frame')?.contentDocument;
      return doc?.activeElement?.dataset?.technology===key;
    },technology,{timeout:5000});
  }
  console.log('TECHNOLOGY_MODAL_CHECKED='+width+'x'+height);
  await page.close();
}
// Parent "About" dialog is a separate interactive screen.
{
  const page=await browser.newPage({viewport:{width:390,height:844}});
  await page.goto(base,{waitUntil:'networkidle'});
  await page.frameLocator('#journey-front-frame').locator('.top-links a[href="#about"]').click();
  await page.waitForFunction(()=>document.querySelector('#about-dialog')?.open===true,null,{timeout:5000});
  const file=process.env.RUNNER_TEMP+'/mnebyvpn-audit-15-about-390x844.jpg';
  await page.screenshot({path:file,type:'jpeg',quality:82,fullPage:true});
  console.log('AUDIT_ABOUT_DIALOG=open');
  await page.close();
}
// Public SEO guides must remain readable and linked on narrow devices without JS.
for(const route of ['/smart-dns','/chatgpt','/gemini']){
  for(const [width,height] of [[320,568],[390,844],[1440,900]]){
    const context=await browser.newContext({javaScriptEnabled:false,viewport:{width,height}});
    const page=await context.newPage();
    await page.goto(base+route,{waitUntil:'load'});
    const metrics=await page.evaluate(()=>{
      const all=[...document.querySelectorAll('h1')];
      const cta=document.querySelector('.seo-top a[href="/#plans"]');
      const header=document.querySelector('.seo-header');
      const quick=document.querySelector('.seo-connect-start,.seo-gemini-start');
      const rect=cta?.getBoundingClientRect();
      return {h1:all.length,width:innerWidth,scrollWidth:document.documentElement.scrollWidth,
        quickVisible:!!quick&&quick.getBoundingClientRect().width>0,
        headerFits:header.scrollWidth<=header.clientWidth+1,
        ctaFits:!!rect&&rect.left>=0&&rect.right<=innerWidth+1&&rect.width>0,
        ctaText:cta?.textContent?.trim()||''};
    });
    if(metrics.h1!==1||metrics.scrollWidth>width+1||!metrics.quickVisible||
       !metrics.headerFits||!metrics.ctaFits||!metrics.ctaText){
      failed=true;console.error('SEO_GUIDE_LAYOUT_FAILED='+JSON.stringify({route,width,metrics}));
    }else console.log('SEO_GUIDE_LAYOUT_PASS='+route+' '+width+'x'+height);
    if(width===390||width===1440){
      const file=process.env.RUNNER_TEMP+'/mnebyvpn-audit-20-'+route.slice(1)+'-'+width+'x'+height+'.jpg';
      await page.screenshot({path:file,type:'jpeg',quality:82,fullPage:true});
    }
    await context.close();
  }
}
// Build one self-contained HTML gallery in the downloadable workflow artifact.
const auditFiles=readdirSync(process.env.RUNNER_TEMP)
  .filter(name=>/^mnebyvpn-audit-.*\.jpg$/.test(name)).sort();
const auditLabels={
  '01':'Главная / тарифы','02':'Smart DNS / подсказка','03':'Оплата / подсказка',
  '04':'Выбор бесплатного доступа','05':'Email / 24 часа','06':'Ввод кода из письма',
  '07':'Личный кабинет','08':'Подтверждение заказа',
  '09':'Подключение / ожидание','10':'Подключение / установка клиента',
  '11':'Подключение / автоимпорт','12':'Поддержка','13':'Проверка оплаты',
  '14':'Кабинет без авторизации','15':'О проекте',
  '16':'Поддержка · высокий экран','17':'Проверка оплаты · высокий экран',
  '18':'Кабинет · высокий экран','19':'Описание технологии'
};
const figures=auditFiles.map(name=>{
  const code=name.match(/^mnebyvpn-audit-(\d+)/)?.[1]||'';
  const title=auditLabels[code]||name;
  return '<figure><img loading="lazy" src="'+name+'" alt="'+title+'"><figcaption>'+code+' · '+title+'</figcaption></figure>';
}).join('\n');
const gallery='<!doctype html><html lang="ru"><meta charset="utf-8">'+
  '<meta name="viewport" content="width=device-width,initial-scale=1">'+
  '<title>MNEBYVPN · визуальная проверка экранов</title>'+
  '<style>body{background:#080e27;color:#eef8ff;font:15px system-ui;margin:0;padding:20px}'+
  'h1{font-size:22px}p{color:#bfcfe4}section{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px}'+
  'figure{margin:0;background:#131e40;border:1px solid #3274a6;border-radius:13px;padding:8px}'+
  'img{width:100%;height:auto;max-height:620px;object-fit:contain;display:block;border-radius:8px}'+
  'figcaption{padding:7px 2px;font-weight:650}'+
  '</style><h1>MNEBYVPN · обзор мобильных экранов</h1>'+
  '<p>Реальные HTML/CSS/JS страницы в тестовом браузере, размер 390×844. Тарифы, email и ключи синтетические; никаких реальных оплат и подписок.</p>'+
  '<section>'+figures+'</section></html>';
writeFileSync(process.env.RUNNER_TEMP+'/mnebyvpn-audit-gallery.html',gallery);
console.log('AUDIT_SCREENSHOT_SET='+JSON.stringify(auditFiles));
await browser.close();
server.close();
if(failed){
  console.error('VISUAL_ACCEPTANCE_FAILED: overflow, page error or invalid trial auth at required viewport');
  process.exitCode=1;
}else{
  console.log('VISUAL_ACCEPTANCE_PASSED: all required viewports fit without scroll');
}
