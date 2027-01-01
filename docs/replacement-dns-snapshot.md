# Replacement personal DNS controller source (draft)

A separate per-node gate is disabled by default. The controller can build a
fresh 90-second signed snapshot only for an enrolled exact replacement and
independently approved private runtime digest. The application uses the same
canonical FI and DE bearer credential rows (no new credentials or plaintext
labels). The FI source preserves existing regional meter gate and paid/trial
eligibility; DE uses the existing canonical paid credential plus the same
bounded trial eligibility. Active trial state is explicit for per-question
trial counting. Both countries deny expired/revoked credentials; over-capacity
snapshots fail instead of truncating. The signer pins the controller's Ed25519
public hash, exact node/country, sorted unique grants, canonical timestamp and
short TTL, matching the replacement infra snapshot verifier. No consumer,
meter transport, ingress, publication or live operation is enabled by this
migration. The next step is the authenticated per-country meter adapter and
real private service/transport wiring, then external client proof.
