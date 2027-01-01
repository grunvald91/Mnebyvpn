import {createHash,generateKeyPairSync,sign,type KeyObject} from 'node:crypto';
import {replacementRuntimeMessage,replacementSha} from '../../packages/provisioning/src/awg-replacement-admission.ts';
const spki=(key:KeyObject)=>key.export({format:'der',type:'spki'});
const sshHeader=Buffer.from('0000000b7373682d6564323535313900000020','hex');
const sshBlob=(raw:Buffer)=>Buffer.concat([sshHeader,raw.subarray(12)]);
export function replacementFixture(country:'fi'|'de'='fi'){
  const node=generateKeyPairSync('ed25519'),controller=generateKeyPairSync('ed25519'),
    host=generateKeyPairSync('ed25519'),delivery=generateKeyPairSync('ed25519'),enrollment=generateKeyPairSync('ed25519');
  const nodeSpki=spki(node.publicKey),controllerSpki=spki(controller.publicKey);
  const hostBlob=sshBlob(spki(host.publicKey)),deliveryBlob=sshBlob(spki(delivery.publicKey));
  const nodeId='rebuild-'+country+'-fixture01',endpointHost=nodeId+'.mnebyvpn.site',
    awgPool='10.73.'+(country==='fi'?'92':'93')+'.0/24';
  const server=Buffer.alloc(32,7),peer=Buffer.alloc(32,8);
  const hashes={'amneziawg-go':'1'.repeat(64),awg:'2'.repeat(64),'awg-quick':'3'.repeat(64)};
  const runtimeApproval={schemaVersion:1,nodeId,endpointHost,nodePublicSha256:replacementSha(nodeSpki),
    controllerPublicSha256:replacementSha(controllerSpki),configSha256:'4'.repeat(64),
    serverPublicKeySha256:replacementSha(server),sourceBinarySha256:hashes,awgPool,egressInterface:'eth0',
    approvalRevision:1,signature:Buffer.alloc(64).toString('base64url')};
  const message=replacementRuntimeMessage(runtimeApproval);
  runtimeApproval.signature=sign(null,message,controller.privateKey).toString('base64url');
  const review={schemaVersion:1,nodeId,country,endpointHost,endpointPort:51821,sshIpv4:'8.8.8.8',awgPool,
    nodePublicSpki:nodeSpki.toString('base64url'),controllerPublicSpki:controllerSpki.toString('base64url'),
    serverPublicKey:server.toString('base64'),
    hostKeyFingerprint:'SHA256:'+createHash('sha256').update(hostBlob).digest('base64').replace(/=+$/,''),
    enrollmentSshSha256:replacementSha(sshBlob(spki(enrollment.publicKey))),
    deliverySshPublic:'ssh-ed25519 '+deliveryBlob.toString('base64'),
    deliverySshSha256:replacementSha(deliveryBlob),
    syntheticEntitlementId:'00000000-0000-4000-8000-000000000123',
    syntheticPeerPublicKey:peer.toString('base64'),syntheticPeerSha256:replacementSha(peer),
    reviewedMaterialSha256:replacementSha(message),reviewedBinaryHashes:hashes,runtimeApproval,
    approvedForSyntheticDelivery:true,subscriberPublicationAllowed:false};
  return {review,message,node,controller,hostKnown:endpointHost+' ssh-ed25519 '+hostBlob.toString('base64')+'\n',
    enrollmentPublic:"ssh-ed25519 "+sshBlob(spki(enrollment.publicKey)).toString("base64"),
    deliveryPublic:review.deliverySshPublic+'\n'};
}
