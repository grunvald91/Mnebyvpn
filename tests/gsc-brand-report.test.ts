import assert from 'node:assert/strict';
import test from 'node:test';
import {generateKeyPairSync} from 'node:crypto';
import {BRAND_QUERIES,brandBody,parseMetrics,readBrandReport,formatBrandReport} from '../scripts/gsc-brand-report.ts';
import {GSC_ORIGIN} from '../scripts/gsc-weekly-report.ts';
const property='sc-domain:mnebyvpn.site';
const period={startDate:'2026-11-02',endDate:'2026-11-29'};
test('six fixed exact-brand filters, no arbitrary queries or raw query dimensions',()=>{
  assert.equal(BRAND_QUERIES.length,6);
  for(const q of BRAND_QUERIES){
    assert.ok(q.pattern.startsWith('(?i)^')&&q.pattern.endsWith('$'));
    const body=brandBody(period,q.pattern,true);
    assert.deepEqual(body.dimensions,[]);
    assert.equal(body.aggregationType,'auto');
    assert.equal(body.dataState,'final');
    assert.deepEqual(body.dimensionFilterGroups[0].filters[1],{dimension:'page',operator:'equals',expression:GSC_ORIGIN+'/'});
    assert.equal(brandBody(period,q.pattern,false).aggregationType,'byProperty');
  }
  assert.throws(()=>brandBody(period,'.*',false),/BRAND_QUERY_NOT_ALLOWED/);
  const domain=BRAND_QUERIES[5].pattern.replace('(?i)','');
  assert.ok(new RegExp(domain,'i').test('MNEBYVPN.SITE'));
  assert.ok(!new RegExp(domain,'i').test('mnebyvpnXsite'));
});
test('missing data is not zero; malformed metrics fail closed',()=>{
  assert.equal(parseMetrics({}),null);
  assert.equal(parseMetrics({rows:[]}),null);
  assert.deepEqual(parseMetrics({rows:[{impressions:4,clicks:1,position:2.5,keys:['private-search']}]}),
    {impressions:4,clicks:1,position:2.5,ctr:0.25});
  assert.equal(parseMetrics({rows:[{impressions:0,clicks:0,position:0}]})?.position,null);
  assert.throws(()=>parseMetrics({rows:[{impressions:1,clicks:2,position:1}]}),/BRAND_INVALID_METRICS/);
  assert.throws(()=>parseMetrics({rows:[{impressions:1,clicks:0,position:0}]}),/BRAND_INVALID_POSITION/);
  const report=formatBrandReport({period,rows:[{label:'MNEBYVPN',property:null,home:null}]});
  assert.match(report,/Цель не измерена/);
  assert.match(report,/нет строки ≠ ноль показов/);
  const almost={impressions:4,clicks:1,position:1.25,ctr:0.25};
  const mixed=formatBrandReport({period,rows:[
    {label:'MNEBYVPN',property:almost,home:almost},
    {label:'MNEBYDNS',property:null,home:null},
  ]});
  assert.match(mixed,/Цель пока не достигнута/);
  assert.doesNotMatch(mixed,/Цель не измерена/);
  assert.doesNotMatch(mixed,/Ориентир достигнут/);
});
test('read-only report isolates home and domain; never includes API query keys',async()=>{
  const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
  const creds=JSON.stringify({type:'service_account',client_email:'test@test.iam.gserviceaccount.com',
    private_key:privateKey.export({format:'pem',type:'pkcs8'}).toString(),token_uri:'https://oauth2.googleapis.com/token'});
  const calls:any[]=[];
  const mock=async(url:string|URL,init?:RequestInit)=>{
    const target=String(url);
    assert.equal(init?.redirect,'error');
    const reply=(data:unknown)=>new Response(JSON.stringify(data),{status:200});
    if(target==='https://oauth2.googleapis.com/token')return reply({access_token:'fake'});
    if(target.endsWith('/searchAnalytics/query')){
      const body=JSON.parse(String(init?.body));calls.push(body);
      assert.equal(body.startDate,period.startDate);assert.equal(body.endDate,period.endDate);
      return reply({rows:[{keys:['secret-query'],impressions:10,clicks:2,position:3}]});
    }
    assert.ok(target.endsWith(encodeURIComponent(property)));
    return reply({siteUrl:property,permissionLevel:'siteRestrictedUser'});
  };
  const report=await readBrandReport(property,creds,mock,new Date('2026-12-02T18:00:00Z'));
  assert.equal(report.rows.length,6);assert.equal(calls.length,12);
  assert.equal(calls.filter(b=>b.aggregationType==='auto').length,6);
  const formatted=formatBrandReport(report);
  assert.ok(!formatted.includes('secret-query'));
  assert.match(formatted,/Цель пока не достигнута/);
  assert.ok(formatted.length<3800);
  await assert.rejects(readBrandReport('sc-domain:other.example',creds,mock),/BRAND_PROPERTY_NOT_ALLOWED/);
});
