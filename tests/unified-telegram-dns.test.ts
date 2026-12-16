import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { telegramPersonalDnsSummary, rotateTelegramPersonalDns } from '../packages/dns-policy/src/personal-dot-telegram.ts';

test('Telegram Smart DNS operations resolve confirmed membership using the trusted actor, then retain actual legacy owner', async()=>{
  const flag=process.env.MNEBYVPN_ACCOUNT_LINKING_ENABLED;
  process.env.MNEBYVPN_ACCOUNT_LINKING_ENABLED='yes';
  try {
    const seen:string[]=[];
    const db={query:async(sql:string,args:unknown[])=>{
      seen.push(sql);
      assert.match(sql,/a\.telegram_user_id=\$1 AND e\.account_id IN \(SELECT public\.mnebyvpn_account_member_ids\(a\.id\)\)/);
      if(args[0]==='98')return {rows:[]};
      if(sql.includes('ORDER BY'))return {rows:[{entitlement_id:'legacy',account_id:'original',state:'ACTIVE',expires_at:new Date(Date.now()+60_000),credential_revision:1,revoked_at:null}]};
      if(sql.includes('rotate_personal_dns_credential')){
        assert.match(sql,/rotate_personal_dns_credential\(e\.account_id,e\.id/);
        assert.equal(args[1],'legacy');
        return {rows:[{result:'ROTATED'}]};
      }
      return {rows:[]};
    }};
    assert.equal(await telegramPersonalDnsSummary(db as never,98),null);
    assert.deepEqual(await rotateTelegramPersonalDns(db as never,98,1),{kind:'not-active'});
    assert.equal((await rotateTelegramPersonalDns(db as never,99,1)).kind,'rotated');
    assert.equal(seen.length,4);
  } finally {
    if(flag===undefined)delete process.env.MNEBYVPN_ACCOUNT_LINKING_ENABLED;
    else process.env.MNEBYVPN_ACCOUNT_LINKING_ENABLED=flag;
  }
});

test('FI/Belarus established selector resolves only a group rooted at the matching Telegram actor',()=>{
  const sql=readFileSync(new URL('../db/migrations/0165_unified_account_telegram_dns.sql',import.meta.url),'utf8');
  assert.match(sql,/WHERE a\.telegram_user_id=p_telegram_user AND e\.product='smart_dns'/);
  assert.match(sql,/mnebyvpn_account_member_ids\(a\.id\)/);
  assert.match(sql,/o\.account_id=e\.account_id/);
  assert.match(sql,/REVOKE ALL .* FROM PUBLIC/);
});
