import test from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync,mkdtempSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createConfiguredBelarusPilot,lookupBelarusPilotGrant} from '../apps/service/src/belarus-personal-dot-pilot.ts';

test('pilot grant lookup observes expiry and atomic revocation, with no legacy fallback',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'by-grant-test-'));
  const path=join(dir,'grants.json'),temp=join(dir,'next.json');
  const digest='a'.repeat(64),other='b'.repeat(64);
  let now=1000;
  const lookup=lookupBelarusPilotGrant(path,()=>now);
  const write=(rows:unknown)=>{
    writeFileSync(temp,JSON.stringify(rows),{mode:0o600});
    renameSync(temp,path);
  };
  const entry={digest,issuedAt:1000,expiresAt:2000};
  try{
    assert.equal(await lookup(digest),'DENY_UNKNOWN');
    write([entry]);
    assert.equal(await lookup(digest),'ALLOWED_BY_DIRECT');
    assert.equal(await lookup(other),'DENY_UNKNOWN');
    now=2000;
    assert.equal(await lookup(digest),'DENY_UNKNOWN');
    now=1000;
    write([]);
    assert.equal(await lookup(digest),'DENY_UNKNOWN');
    for(const invalid of [[entry,entry],[{...entry,label:'no-plain-label'}],
        [{...entry,expiresAt:1000+86_400_001}], [{...entry,issuedAt:1001}],
        [entry,{...entry,digest:other},{...entry,digest:'c'.repeat(64)}]]){
      write(invalid);
      assert.equal(await lookup(digest),'DENY_UNKNOWN');
    }
    write([entry]);chmodSync(path,0o644);
    assert.equal(await lookup(digest),'DENY_UNKNOWN');
    chmodSync(path,0o640);
    assert.equal(await lookup(digest),'ALLOWED_BY_DIRECT');
    renameSync(path,temp);symlinkSync(temp,path);
    assert.equal(await lookup(digest),'DENY_UNKNOWN');
  }finally{rmSync(dir,{recursive:true,force:true});}
});
test('pilot config never starts from a legacy flag or low/public port',()=>{
  assert.throws(()=>createConfiguredBelarusPilot({MNEBYVPN_ENV:'production',MNEBYDNS_PERSONAL_DOT_ENABLED:'yes'}),/disabled/);
  assert.throws(()=>createConfiguredBelarusPilot({MNEBYVPN_ENV:'production',MNEBYDNS_BY_PILOT_ENABLED:'yes',
    MNEBYDNS_BY_PRIVATE_PORT:'853'}),/Unsafe/);
});

test('invalid BY YouTube route is rejected before loading production files',()=>{
  for(const mode of ['','DIRECT','auto','direct ']){
    assert.throws(()=>createConfiguredBelarusPilot({MNEBYVPN_ENV:'production',
      MNEBYDNS_BY_PILOT_ENABLED:'yes',MNEBYDNS_BY_PRIVATE_PORT:'18857',
      MNEBYDNS_BY_YOUTUBE_ROUTE:mode}),/Invalid BY YouTube route/);
  }
});
