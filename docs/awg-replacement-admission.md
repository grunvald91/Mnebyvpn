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
