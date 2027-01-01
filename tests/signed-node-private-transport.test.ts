import assert from 'node:assert/strict';
import test from 'node:test';
import {createHmac} from 'node:crypto';
import {signedNodeEndpoint,SignedXrayNodeApi} from '../packages/provisioning/src/xray-node.ts';
test('old WG URL is unchanged by default, only exact reviewed mode selects localhost',()=>{
  assert.equal(signedNodeEndpoint({}),'http://10.66.77.1:18944/v1/provision');
  assert.equal(signedNodeEndpoint({MNEBYVPN_NODE_PRIVATE_TRANSPORT:'planeta-loopback-v1'}),'http://127.0.0.1:18944/v1/provision');
  assert.throws(()=>signedNodeEndpoint({MNEBYVPN_NODE_PRIVATE_TRANSPORT:'http://evil.example'}));
});
test('private transport preserves HMAC, exact POST, no redirect, synthetic unknown inspection',async()=>{
  const key='42'.repeat(32);
  const fake=(async(input,opts)=>{
    assert.equal(input,'http://127.0.0.1:18944/v1/provision');
    assert.equal(opts?.method,'POST');assert.equal(opts?.redirect,'error');
    const raw=String(opts?.body);
    assert.equal(new Headers(opts?.headers).get('X-Mnebyvpn-Signature'),createHmac('sha256',Buffer.from(key,'hex')).update(raw).digest('hex'));
    assert.equal(JSON.parse(raw).op,'inspect');
    return new Response(JSON.stringify({revision:0,enabled:false,expiresAt:null}),{status:200,headers:{Date:new Date().toUTCString()}});
  }) as typeof fetch;
  const n=new SignedXrayNodeApi(key,fake,{MNEBYVPN_NODE_PRIVATE_TRANSPORT:'planeta-loopback-v1'});
  const o=await n.inspect('00000000-0000-4000-8000-0123456789ab');
  assert.equal(o.enabled,false);assert.equal(o.revision,0);
});
