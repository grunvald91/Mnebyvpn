# Replacement AWG admission (draft, no production release)

The existing FI217 controller and subscription contract is not changed.
The replacement infrastructure in telegram-proxy-infra PR #628 supports
peerless signed runtime admission and a separate restricted synthetic channel.
It cannot accept arbitrary paid client grants (current synthetic lease limit
five minutes). Do not reuse the legacy FI pool, endpoint, host key or delivery
key for a new node.

The application now provides a pure review verifier for the new node's exact
country-scoped ID/host, pinned public IPv4, port 51821 fixed by the current
signed runtime ABI, non-overlapping 10.73.*.0/24 pool, enrolled Ed25519 identity,
controller identity, server public key, independently reviewed material and
binary hashes, separate forced-command SSH identity and synthetic peer. The
runtime approval signature domain is identical to Nodekit. This is synthetic
admission only; an explicit subscriberPublicationAllowed:false is mandatory.

The dry-run allocator validates and binds a candidate IP to that reviewed pool
and excludes network, gateway, broadcast and reserved .253. It does not mutate
the database, issue a lease or authorize a client. A DB row validator checks
that enrollment/pool/port/key exactly match the cryptographic review.

Next gates: separately scoped generic controller/outbox SQL gateways and
production admission distinct from the current synthetic runtime; signed
runtime production lease policy; entitlement-bound allocation, verified
delivery/revocation and actual new-server external client tests; only then
subscriber publication and regional profile changes. No production release
flags, legacy worker, database or application deployment are modified here.

The separate opt-in controller entrypoint awg-replacement-synthetic-worker.ts
now wires the verified review to the existing application signature and receipt
ABIs. It checks the root-protected pinned host key and public half of the
dedicated SSH delivery identity, verifies the synthetic UUID is absent from
billing with a read-only transaction, checks the current enrolled node key,
uses only the forced SSH command and private synthetic channel, and issues a
two-minute grant or revoke for reserved .253. The signed receipt must match
the exact command and expected active peer count. It never touches customer
allocations, the legacy outbox, release flags or subscription publication.
It is an explicit manual controller operation, not installed or enabled by
existing deployment scripts. Generated-key fixture tests simulate transport
and DB; no live new-node execution has occurred.

The generic DB pool planner now takes one reviewed replacement identity and
reads its exact enrolled pool plus assigned IP addresses in a repeatable-read,
read-only transaction. It checks verified state, endpoint, port, pool, server
key, node identity and presence of the external E2E proof digest. It returns
only the candidate IP and proof digest, not customer identifiers. It remains
a plan, not a grant: the future production allocator must hold row locks,
match independently approved proof/release and recheck billing before mutation.

The assembler accepts exactly the infra target, enrollment and synthetic
delivery schemas plus independently checked public material and runtime
approval. It verifies all three records' node/host/publication flags and
key pins, then returns the validated app review object for the protected
manual worker configuration. This avoids hand-transcribing host/pool/key
identity or accepting aliases/defaults. It does not import any old server
configuration or credentials.

Separate customer-delivery approval and ledger: a new Ed25519 release domain
binds the exact reviewed node runtime, external proof digest, port/pool,
controller/node identity and an independent production forced-command SSH key.
It explicitly cannot publish a subscription. The 0168 migration creates
empty isolated replacement release/allocation/outbox tables; legacy FI worker
and its outbox are unchanged. An optional separate replacement worker may
lock the release/pool/enrollment and billing rows without gaining write
access to those records. Transactions allocate unique pool-bound addresses
(excluding .253), verify current active entitlement revision and expiry,
preserve existing peer binding, sign at most seven days, and atomically
persist a replacement-only outbox command. A signed revoke can stage even
after release revocation, provided the enrolled identity and pool still match.
No migration or service is executed on a real host. Subscriber publication
remains explicitly false; this stage is not a replacement runtime approval.

The isolated application outbox now has claim and ACK paths. They recheck
current release, billing, immutable peer and signed command before claiming,
and check again before accepting a node-signed receipt. An invalid or stale
billing command is marked stale; ambiguous SSH application never produces a
false ACK. The production transport requires the distinct pinned production
SSH key and release-identifying forced-command preflight; it wraps the signed
lease in an additional Ed25519 frame binding release digest and revision.
No legacy/synthetic command can be delivered by this path. It cannot publish.
The corresponding new-node forced handler must be installed and reviewed
separately before production delivery can be exercised.

Existing personal subscription URL: separate signed publication review binds
replacement release digest, node identity, exact endpoint/pool, server and
fresh header-key hashes, plus an independent external client proof. The website
must explicitly opt in with WEB_REPLACEMENT_AWG_PUBLICATION_ENABLED=yes and
protected reviewed config, otherwise it never reads or renders a replacement
entry. The database remains disabled until that exact review is independently
approved; its read-only function rechecks the same opaque bearer, current
active billing and provisioning revision, exact applied replacement grant and
signed node receipt. The website independently verifies signed command and
publication approval before assembling the per-node X25519 profile. Existing
FI/DE/VLESS entries remain intact; any replacement failure only suppresses
that replacement entry. No customer grant creation from GET, no keys in Git
and no live publication.
