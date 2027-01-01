import test from 'node:test';
import assert from 'node:assert/strict';
import {workerConfig} from '../apps/service/src/replacement-private-worker.ts';
test('private controller worker configuration is service-specific and import never starts',()=>{
 const nodeReview={};
 assert.equal(workerConfig({mode:'meter',nodeReview,controllerSigningKeyFile:'/protected/key',privateReleaseSha256:'a'.repeat(64)}).mode,'meter');
 assert.throws(()=>workerConfig({mode:'meter',nodeReview,controllerSigningKeyFile:'/protected/key',privateReleaseSha256:'a'.repeat(64),publicActivation:true}));
 assert.throws(()=>workerConfig({mode:'dns',nodeReview,controllerSigningKeyFile:'/protected/key',privateReleaseSha256:'a'.repeat(64)}));
 assert.throws(()=>workerConfig({mode:'unknown',nodeReview}));
});
