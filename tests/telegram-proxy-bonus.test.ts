import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseBonusRoutes,parseOwnerProxyRoutes,sealProxySecret,openProxySecret,
  makeBonusLinks,makeOwnerProxyLinks,
  loadCustomerProxyBonus,bonusReleaseReady,ownerProxyReleaseReady,ownerTelemtProvisioningReady,
  parseWsProxyRoutes,wsProxyReleaseReady,makeWsProxyLinks,loadCustomerWsProxy,
} from '../packages/web/src/telegram-proxy-bonus.ts';

const id='11111111-1111-4111-8111-111111111111';
const other='22222222-2222-4222-8222-222222222222';
const name='dns_0123456789abcdef01234567';
const key='a'.repeat(64);
const raw='1234567890abcdef1234567890abcdef';
const direct={route:'direct' as const,host:'89.125.90.101',port:9446};
const russian={route:'ru' as const,host:'tg-ru.servgo.ru',port:443};
const routes=[russian,direct];
const legacyRu={route:'ru' as const,host:'188.120.254.223',port:8443};
test('exact verified Russian primary and direct fallback, no legacy or arbitrary hosts/ports',()=>{
  assert.deepEqual(parseBonusRoutes(JSON.stringify(routes)),routes);
  assert.deepEqual(parseBonusRoutes(JSON.stringify([...routes].reverse())),routes);
  for(const malformed of [
    '', '{', '[]', JSON.stringify([direct]), JSON.stringify([russian]),
    JSON.stringify([direct,direct]),JSON.stringify([russian,russian]),
    JSON.stringify([direct,legacyRu]),
    JSON.stringify([{...russian,host:'62.173.154.194'},direct]),
    JSON.stringify([{...russian,host:'relay.servgo.ru'},direct]),
    JSON.stringify([{...russian,host:'proxy.mnebyvpn.site'},direct]),
    JSON.stringify([{...russian,port:9446},direct]),
    JSON.stringify([{...russian,port:2052},direct]),
    JSON.stringify([russian,{...direct,port:443}]),
    JSON.stringify([russian,{...direct,host:'127.0.0.1'}]),
    JSON.stringify([{...russian,port:'443'},direct]),
    JSON.stringify([{...russian,evil:'secret'},direct]),
  ])assert.equal(parseBonusRoutes(malformed),null);
});
test('owner direct-only rollback remains exact; new two-route links preserve the same key',()=>{
  const privateRoutes=[direct];
  assert.deepEqual(parseOwnerProxyRoutes(JSON.stringify(privateRoutes)),privateRoutes);
  assert.deepEqual(parseOwnerProxyRoutes(JSON.stringify([...routes].reverse())),routes);
  assert.equal(parseBonusRoutes(JSON.stringify(privateRoutes)),null);
  const old=makeOwnerProxyLinks(raw,'xapi.ozon.ru',privateRoutes);
  assert.equal(old.length,1);
  const links=makeOwnerProxyLinks(raw,'xapi.ozon.ru',routes);
  assert.deepEqual(links.map(l=>l.route),['ru','direct']);
  assert.equal(links[1].url,old[0].url);
  assert.equal(links[1].tgUrl,old[0].tgUrl);
  assert.match(links[0].label,/основной/);assert.match(links[1].label,/резервный/);
  assert.doesNotMatch(old[0].label,/резервный/);
  for(const link of links){
    const u=new URL(link.url),tg=new URL(link.tgUrl);
    assert.equal(u.hostname,'t.me');assert.equal(u.pathname,'/proxy');
    assert.equal(u.searchParams.get('server'),link.host);
    assert.equal(u.searchParams.get('port'),String(link.port));
    assert.equal(u.searchParams.get('secret'),'ee'+raw+Buffer.from('xapi.ozon.ru','utf8').toString('hex'));
    assert.equal(tg.searchParams.get('secret'),u.searchParams.get('secret'));
  }
  for(const bad of [[russian],[legacyRu],[direct,legacyRu],[{...direct,port:8443}],
    [{...direct,host:'188.120.254.223'}],[{...direct,host:'127.0.0.1'}],
    [{...direct,extra:'unsafe'}],[]]){
    assert.equal(parseOwnerProxyRoutes(JSON.stringify(bad)),null);
    assert.throws(()=>makeOwnerProxyLinks(raw,'xapi.ozon.ru',bad as never));
  }
  assert.throws(()=>makeBonusLinks(raw,'xapi.ozon.ru',privateRoutes),/Unverified MTProxy routes/);
  for(const wrong of ['media.bandbook.site','www.ozon.ru','www.google.com']){
    assert.throws(()=>makeOwnerProxyLinks(raw,wrong,routes),/Invalid MTProxy profile/);
    assert.throws(()=>makeBonusLinks(raw,wrong,routes),/Invalid MTProxy profile/);
  }
});
test('owner provisioner refuses wrong FakeTLS domain and regular customer scope',()=>{
  const env={MNEBYVPN_ENV:'production',DNS_MT_PROXY_BONUS_WORKER:'enabled',DNS_MT_PROXY_OWNER_ONLY:'yes',DNS_MT_PROXY_TLS_DOMAIN:'xapi.ozon.ru'};
  assert.equal(ownerTelemtProvisioningReady(env),true);
  for(const bad of [{...env,DNS_MT_PROXY_TLS_DOMAIN:'www.google.com'},{...env,DNS_MT_PROXY_TLS_DOMAIN:'media.bandbook.site'},{...env,DNS_MT_PROXY_OWNER_ONLY:'no',WEB_DNS_MT_PROXY_REGULAR_PATH_VERIFIED:'yes'},{...env,DNS_MT_PROXY_BONUS_WORKER:'off'},{...env,MNEBYVPN_ENV:'stage'}])assert.equal(ownerTelemtProvisioningReady(bad),false);
  assert.equal(ownerTelemtProvisioningReady({}),false);
});
test('AES-GCM MTProxy secret is bound to entitlement and username',()=>{
  const box=sealProxySecret(raw,key,id,name);
  assert.match(box,/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.ok(!box.includes(raw));
  assert.equal(openProxySecret(box,key,id,name),raw);
  assert.throws(()=>openProxySecret(box,key,other,name));
  assert.throws(()=>openProxySecret(box,'b'.repeat(64),id,name));
  assert.throws(()=>openProxySecret(box,key,id,'dns_ffffffffffffffffffffffff'));
  assert.throws(()=>openProxySecret(box.slice(0,-2)+'aa',key,id,name));
  assert.throws(()=>sealProxySecret('not-a-secret',key,id,name));
});
test('two Telegram links include host, port and correct EE FakeTLS domain',()=>{
  const links=makeBonusLinks(raw,'xapi.ozon.ru',routes);
  assert.equal(links.length,2);
  for(const entry of links){
    const url=new URL(entry.url);
    const tg=new URL(entry.tgUrl);
    assert.equal(url.hostname,'t.me');
    assert.equal(url.pathname,'/proxy');
    assert.equal(tg.protocol,'tg:');
    assert.equal(url.searchParams.get('server'),entry.host);
    assert.equal(url.searchParams.get('port'),String(entry.port));
    assert.equal(url.searchParams.get('secret'),
      'ee'+raw+Buffer.from('xapi.ozon.ru').toString('hex'));
    assert.equal(tg.searchParams.get('secret'),url.searchParams.get('secret'));
  }
});
test('owner-only Telemt release requires separate route and revoker attestations',()=>{
  const env={
    MNEBYVPN_OFFLINE_MTPROXY_ISSUE_ENABLED:'yes',
    MNEBYVPN_OFFLINE_MTPROXY_ROUTES_VERIFIED:'yes',
    MNEBYVPN_OFFLINE_MTPROXY_REVOKER_VERIFIED:'yes',
    WEB_DNS_MT_PROXY_BONUS_KEY:key,
    MNEBYVPN_OFFLINE_MTPROXY_ROUTES_JSON:JSON.stringify([direct]),
  };
  assert.equal(ownerProxyReleaseReady({}),false);
  assert.equal(ownerProxyReleaseReady(env),true);
  for(const k of [
    'MNEBYVPN_OFFLINE_MTPROXY_ISSUE_ENABLED',
    'MNEBYVPN_OFFLINE_MTPROXY_ROUTES_VERIFIED',
    'MNEBYVPN_OFFLINE_MTPROXY_REVOKER_VERIFIED',
    'WEB_DNS_MT_PROXY_BONUS_KEY',
    'MNEBYVPN_OFFLINE_MTPROXY_ROUTES_JSON',
  ]){
    assert.equal(ownerProxyReleaseReady({...env,[k]:''}),false,k);
  }
  assert.equal(bonusReleaseReady(env),false,'public sale must remain gated');
});
test('owner RU route requires a distinct verified RU flag; public stays gated',()=>{
  const privateEnv={
    MNEBYVPN_OFFLINE_MTPROXY_ISSUE_ENABLED:'yes',
    MNEBYVPN_OFFLINE_MTPROXY_ROUTES_VERIFIED:'yes',
    MNEBYVPN_OFFLINE_MTPROXY_REVOKER_VERIFIED:'yes',
    WEB_DNS_MT_PROXY_BONUS_KEY:key,
    MNEBYVPN_OFFLINE_MTPROXY_ROUTES_JSON:JSON.stringify([direct]),
  };
  assert.equal(ownerProxyReleaseReady(privateEnv),true);
  assert.equal(ownerProxyReleaseReady({
    ...privateEnv,MNEBYVPN_OFFLINE_MTPROXY_ROUTES_JSON:JSON.stringify(routes),
  }),false);
  const verified={...privateEnv,MNEBYVPN_OFFLINE_MTPROXY_ROUTES_JSON:JSON.stringify(routes),MNEBYVPN_OFFLINE_MTPROXY_RU_E2E_VERIFIED:'yes'};
  assert.equal(ownerProxyReleaseReady(verified),true);
  assert.equal(ownerProxyReleaseReady({...verified,MNEBYVPN_OFFLINE_MTPROXY_RU_E2E_VERIFIED:'no'}),false);
  assert.equal(ownerProxyReleaseReady({...verified,MNEBYVPN_OFFLINE_MTPROXY_ROUTES_JSON:JSON.stringify([direct,legacyRu])}),false);
  assert.equal(bonusReleaseReady(verified),false);
  assert.equal(ownerProxyReleaseReady({
    ...privateEnv,MNEBYVPN_OFFLINE_MTPROXY_ROUTES_JSON:JSON.stringify([russian]),
  }),false);
  assert.equal(ownerProxyReleaseReady({
    ...privateEnv,MNEBYVPN_OFFLINE_MTPROXY_ROUTES_JSON:undefined,
    WEB_DNS_MT_PROXY_BONUS_ROUTES_JSON:JSON.stringify(routes),
  }),false);
  assert.equal(bonusReleaseReady(privateEnv),false);
});
test('release fails closed unless real E2E and revocation are both attested',()=>{
  const env={
    WEB_DNS_MT_PROXY_BONUS_ENABLED:'yes',
    WEB_DNS_MT_PROXY_BONUS_E2E_VERIFIED:'yes',
    WEB_DNS_MT_PROXY_REGULAR_PATH_VERIFIED:'yes',
    WEB_DNS_MT_PROXY_BONUS_REVOKER_VERIFIED:'yes',
    WEB_DNS_MT_PROXY_BONUS_KEY:key,
    WEB_DNS_MT_PROXY_BONUS_ROUTES_JSON:JSON.stringify(routes),
  };
  assert.equal(bonusReleaseReady({}),false);
  assert.equal(bonusReleaseReady({...env,WEB_DNS_MT_PROXY_REGULAR_PATH_VERIFIED:undefined}),false);
  assert.equal(bonusReleaseReady({...env,WEB_DNS_MT_PROXY_BONUS_REVOKER_VERIFIED:'no'}),false);
  assert.equal(bonusReleaseReady({...env,WEB_DNS_MT_PROXY_BONUS_KEY:''}),false);
  assert.equal(bonusReleaseReady({...env,WEB_DNS_MT_PROXY_BONUS_ROUTES_JSON:'[]'}),false);
  assert.equal(bonusReleaseReady(env),true);
});
test('customer secret delivery is backed by paid, active, owned DNS entitlement query',async()=>{
  const box=sealProxySecret(raw,key,other,name);
  let called=0;
  const db={async query(sql:string,values:unknown[]){
    called++;
    assert.match(sql,/e\.account_id=\$1 AND e\.id=\$2/);
    assert.match(sql,/e\.product=\$3/);
    assert.match(sql,/e\.state=\$4/);
    assert.match(sql,/o\.state=\$5/);
    assert.match(sql,/o\.product IN \(\$3,\$6\)/);
    assert.match(sql,/e\.expires_at>clock_timestamp\(\)/);
    assert.match(sql,/b\.verified_at/);
    assert.deepEqual(values,[id,other,'smart_dns','ACTIVE','PAID','bundle',10080]);
    return {rows:[{
      entitlement_id:other,telemt_username:name,secret_box:box,
      tls_domain:'xapi.ozon.ru',expires_at:new Date('2026-12-12T00:00:00Z'),
    }]};
  }};
  const result=await loadCustomerProxyBonus(db as never,id,other,key,routes);
  assert.equal(called,1);
  assert.deepEqual(result?.links.map(l=>l.route),['ru','direct']);
  assert.equal(result?.links[0].host,'tg-ru.servgo.ru');
  assert.equal(result?.links[1].host,'89.125.90.101');
  assert.equal(result?.expiresAt,'2026-12-12T00:00:00.000Z');
  const none=await loadCustomerProxyBonus({query:async()=>({rows:[]})} as never,id,other,key,routes);
  assert.equal(none,null);
  assert.equal(await loadCustomerProxyBonus(db as never,id,'not-a-uuid',key,routes),null);
  assert.equal(called,1);
  const wrongSni=await loadCustomerProxyBonus({query:async()=>({rows:[{entitlement_id:other,telemt_username:name,secret_box:box,tls_domain:'media.bandbook.site',expires_at:new Date('2026-12-12T00:00:00Z')}]})} as never,id,other,key,routes);
  assert.equal(wrongSni,null);
});

test('WebSocket proxy validates routes, encodes 0x70 marked token and enforces paid smart_dns ownership',async()=>{
  const wsRoutes=[
    {route:'ru' as const,server:'bandbook.site/6omdaevzovf3lisy',secret:raw},
    {route:'direct' as const,server:'cdn.servgo.ru/c3hhpzagkvw7oo3o',secret:'dd'+raw},
  ];
  const parsed=parseWsProxyRoutes(JSON.stringify(wsRoutes));
  assert.equal(parsed?.length,2);
  assert.equal(parseWsProxyRoutes('[]'),null);
  assert.equal(parseWsProxyRoutes(JSON.stringify([{route:'ru',server:'127.0.0.1/abc',secret:raw}])),null);
  assert.equal(parseWsProxyRoutes(JSON.stringify([{route:'ru',server:'bandbook.site/abc',secret:'bad'}])),null);

  const wsEnv={
    WEB_TELEGRAM_WS_PROXY_ENABLED:'yes',
    WEB_TELEGRAM_WS_PROXY_ROUTES_JSON:JSON.stringify(wsRoutes),
  };
  assert.equal(wsProxyReleaseReady({}),false);
  assert.equal(wsProxyReleaseReady(wsEnv),true);

  const links=makeWsProxyLinks(wsRoutes);
  assert.equal(links.length,2);
  const expectedMarked=Buffer.concat([Buffer.from([0x70]),Buffer.from(raw,'hex')]).toString('base64url');
  for(const l of links){
    assert.equal(l.kind,'webproxy');
    assert.ok(l.url.startsWith('https://t.me/webproxy?'));
    assert.ok(l.tgUrl.startsWith('tg://webproxy?'));
    const u=new URL(l.url);
    assert.equal(u.searchParams.get('server'),l.server);
    assert.equal(u.searchParams.get('secret'),expectedMarked);
  }

  let calls=0;
  const db={async query(sql:string,values:unknown[]){
    calls++;
    assert.match(sql,/e\.account_id=\$1 AND e\.id=\$2/);
    assert.match(sql,/o\.state=\$5/);
    assert.deepEqual(values,[id,other,'smart_dns','ACTIVE','PAID','bundle']);
    return {rows:[{expires_at:new Date('2026-12-20T00:00:00Z')}]};
  }};
  const res=await loadCustomerWsProxy(db as never,id,other,wsRoutes);
  assert.equal(calls,1);
  assert.equal(res?.wsLinks.length,2);
  assert.equal(res?.expiresAt,'2026-12-20T00:00:00.000Z');
  assert.equal(await loadCustomerWsProxy(db as never,id,'invalid-uuid',wsRoutes),null);
  assert.equal(calls,1);
});
