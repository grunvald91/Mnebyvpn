/** Generic per-node DB inventory planning. This deliberately reads only the
 * reviewed replacement's rows in one consistent transaction and never makes
 * a customer allocation or changes the legacy FI release path. A future
 * separately approved production allocator must use row locks and must
 * recheck current billing, node admission, proof and release transaction.
 */
import type {Pool} from 'pg';
import {assertVerifiedReplacementNode,assertReplacementPoolRow,planReplacementAddress,
  type VerifiedReplacementNode,AwgReplacementError} from './awg-replacement-admission.ts';

type Db=Pick<Pool,'connect'>;
const SHA=/^[a-f0-9]{64}$/;
export async function inspectReplacementPoolPlan(db:Db,node:VerifiedReplacementNode,now=new Date()):Promise<{
  nodeId:string;endpointHost:string;endpointPort:51821;pool:string;candidateIpv4:string;
  verifiedPoolProofSha256:string;staged:false;subscriberPublicationAllowed:false;
}>{
  assertVerifiedReplacementNode(node);
  const client=await db.connect();
  try{
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const rowResult=await client.query(
      'SELECT p.node_id,p.endpoint_host,p.listen_port,p.subnet_cidr::text,p.server_public_key,'+
      'p.state,p.verified_at,p.external_e2e_proof_sha256,i.status,i.identity_public_spki '+
      'FROM vpn_awg_node_pools p JOIN vpn_node_enrollment_inventory i ON i.node_id=p.node_id '+
      'WHERE p.node_id=$1 AND p.endpoint_host=i.endpoint_host',[node.nodeId]);
    if(rowResult.rows.length!==1)throw new AwgReplacementError('Reviewed replacement pool not available');
    const row=rowResult.rows[0];
    assertReplacementPoolRow(node,row,now);
    const proof=row.external_e2e_proof_sha256;
    if(typeof proof!=='string'||!SHA.test(proof))
      throw new AwgReplacementError('Replacement pool has no bounded external proof identity');
    // Only addresses, never customer entitlement IDs, peer keys or billing
    // material. Include revoked/expired addresses because bindings are
    // immutable until a separately approved rotation reclaims them.
    const used=await client.query(
      'SELECT host(client_ipv4) AS client_ipv4 FROM vpn_awg_replacement_allocations '+
      'WHERE node_id=$1 ORDER BY client_ipv4',[node.nodeId]);
    const planned=planReplacementAddress(node,used.rows.map(row=>row.client_ipv4));
    await client.query('COMMIT');
    return {nodeId:node.nodeId,endpointHost:node.endpointHost,endpointPort:node.endpointPort,pool:node.awgPool,
      verifiedPoolProofSha256:proof,...planned};
  }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
}
