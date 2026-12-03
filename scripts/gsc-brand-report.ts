/** Daily private exact-brand Search Console measurements. Read-only Google scope. */
import {pathToFileURL} from 'node:url';
import {GSC_ALLOWED_PROPERTIES,GSC_ORIGIN,getAccessToken,reportPeriods,sendGscReportToExistingOwner} from './gsc-weekly-report.ts';

export const BRAND_QUERIES=Object.freeze([
  {label:'MNEBYVPN',pattern:'(?i)^mnebyvpn$'},
  {label:'MNEBYDNS',pattern:'(?i)^mnebydns$'},
  {label:'Мне бы VPN',pattern:'(?i)^мне бы (vpn|впн)$'},
  {label:'Мнебывпн',pattern:'(?i)^мнебывпн$'},
  {label:'MNEBYVPN Smart DNS',pattern:'(?i)^mnebyvpn smart dns$'},
  {label:'mnebyvpn.site',pattern:'(?i)^mnebyvpn\\.site$'},
]);
type Client=(url:string|URL,init?:RequestInit)=>Promise<Response>;
type Period={startDate:string;endDate:string};
type Metrics={impressions:number;clicks:number;position:number|null;ctr:number|null};
type BrandRow={label:string;property:Metrics|null;home:Metrics|null};
export type BrandReport={period:Period;rows:BrandRow[]};

export function brandBody(period:Period,pattern:string,home:boolean){
  if(!BRAND_QUERIES.some(q=>q.pattern===pattern))throw Error('BRAND_QUERY_NOT_ALLOWED');
  const filters=[{dimension:'query',operator:'includingRegex',expression:pattern}];
  if(home)filters.push({dimension:'page',operator:'equals',expression:GSC_ORIGIN+'/'});
  return {...period,dimensions:[],type:'web',dataState:'final',
    aggregationType:home?'auto':'byProperty',rowLimit:1,
    dimensionFilterGroups:[{groupType:'and',filters}]};
}
export function parseMetrics(data:unknown):Metrics|null{
  if(!data||typeof data!=='object'||Array.isArray(data))throw Error('BRAND_INVALID_RESPONSE');
  const rows=(data as {rows?:unknown}).rows;
  if(rows===undefined)return null;
  if(!Array.isArray(rows)||rows.length>1)throw Error('BRAND_INVALID_ROWS');
  if(!rows.length)return null;
  const r=rows[0];
  if(!r||!Number.isSafeInteger(r.impressions)||!Number.isSafeInteger(r.clicks)||
    r.impressions<0||r.clicks<0||r.clicks>r.impressions)throw Error('BRAND_INVALID_METRICS');
  if(r.impressions>0&&(typeof r.position!=='number'||!Number.isFinite(r.position)||r.position<1))
    throw Error('BRAND_INVALID_POSITION');
  return {impressions:r.impressions,clicks:r.clicks,
    position:r.impressions>0?r.position:null,ctr:r.impressions>0?r.clicks/r.impressions:null};
}
async function request(fetchImpl:Client,url:string,init:RequestInit):Promise<unknown>{
  let response:Response;
  try{response=await fetchImpl(url,{...init,redirect:'error',signal:AbortSignal.timeout(18000)});}
  catch{throw Error('BRAND_NETWORK');}
  if(!response.ok)throw Error('BRAND_HTTP_'+response.status);
  try{return await response.json();}catch{throw Error('BRAND_JSON');}
}
export async function readBrandReport(property:string,credentials:string,fetchImpl:Client=fetch,now=new Date()):Promise<BrandReport>{
  if(!GSC_ALLOWED_PROPERTIES.includes(property))throw Error('BRAND_PROPERTY_NOT_ALLOWED');
  const token=await getAccessToken(credentials,fetchImpl);
  const base='https://www.googleapis.com/webmasters/v3/sites/'+encodeURIComponent(property);
  const headers={Authorization:'Bearer '+token,'Content-Type':'application/json'};
  const site=await request(fetchImpl,base,{method:'GET',headers}) as {siteUrl?:string;permissionLevel?:string}|null;
  if(site?.siteUrl!==property||!['siteOwner','siteFullUser','siteRestrictedUser'].includes(site.permissionLevel??''))
    throw Error('BRAND_PROPERTY_ACCESS_NOT_VERIFIED');
  const period=reportPeriods(now).current;
  const rows:BrandRow[]=[];
  for(const q of BRAND_QUERIES){
    const search=async(home:boolean)=>parseMetrics(await request(fetchImpl,base+'/searchAnalytics/query',{
      method:'POST',headers,body:JSON.stringify(brandBody(period,q.pattern,home)),
    }));
    const [siteMetrics,homeMetrics]=await Promise.all([search(false),search(true)]);
    rows.push({label:q.label,property:siteMetrics,home:homeMetrics});
  }
  return {period,rows};
}
function fmt(m:Metrics|null):string{
  if(!m)return 'Google не вернул данные';
  return m.impressions+' показов / '+m.clicks+' кликов; CTR '+(m.ctr===null?'—':(100*m.ctr).toFixed(1)+'%')+
    '; поз. '+(m.position===null?'—':m.position.toFixed(2));
}
export function formatBrandReport(report:BrandReport):string{
  const lines=['MNEBYVPN · ежедневный контроль бренда',
    report.period.startDate+' — '+report.period.endDate+' (28 дней, финальные данные Google, PT)',
    'Цель: средняя позиция главной по MNEBYVPN = 1 при наличии показов. Это ориентир, не гарантия первого места в каждой выдаче.',''];
  for(const row of report.rows){
    lines.push(row.label,'  Домен: '+fmt(row.property),'  Главная: '+fmt(row.home));
    if(row.label==='MNEBYVPN'){
      if(row.home?.position!=null&&row.home.position>1)lines.push('  Цель пока не достигнута.');
      else if(!row.home||row.home.position===null)lines.push('  Цель не измерена: недостаточно данных.');
      else lines.push('  Ориентир достигнут в среднем.');
    }
  }
  lines.push('','Google скрывает часть редких запросов; нет строки ≠ ноль показов. Средняя позиция не равна позиции в конкретной выдаче. Домен и главная агрегируются отдельно.');
  return lines.join('\n');
}
export async function main():Promise<void>{
  const credentials=process.env.GSC_SERVICE_ACCOUNT_JSON;
  const botToken=process.env.GSC_TELEGRAM_BOT_TOKEN||'';
  if(!credentials)throw Error('BRAND_GSC_NOT_CONFIGURED');
  if(process.env.GITHUB_ACTIONS==='true'&&!/^[0-9]{5,20}:[A-Za-z0-9_-]{25,}$/.test(botToken))
    throw Error('BRAND_PRIVATE_DELIVERY_NOT_CONFIGURED');
  const report=await readBrandReport(process.env.GSC_SITE_URL||'sc-domain:mnebyvpn.site',credentials);
  if(process.env.GITHUB_ACTIONS==='true'){
    try{await sendGscReportToExistingOwner(formatBrandReport(report),botToken);}
    catch{throw Error('BRAND_PRIVATE_DELIVERY_FAILED');}
    console.log('BRAND_REPORT=DELIVERED; QUERIES=6; PRIVATE_METRICS_EXPORTED=0');
  }else process.stdout.write(formatBrandReport(report)+'\n');
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  main().catch(error=>{
    const code=error instanceof Error&&/^BRAND_[A-Z0-9_]+$/.test(error.message)?error.message:'BRAND_UPSTREAM_ERROR';
    console.error('BRAND_REPORT=FAILED; REASON='+code);process.exitCode=1;
  });
}
