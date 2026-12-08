# Belarus customer Smart DNS: release contract

Status: source staging only. No live changes, no change to the owner's 24-hour grant and no customer button. Owner confirmation is required before changing the final switch. The verified owner pilot is not a paid entitlement test.

Both surfaces must call the same server-side BY issuer and report availability only after the release gate passes. The switch is `MNEBYDNS_BY_CUSTOMER_ISSUANCE_ENABLED=yes`, unset/disabled by default. It must not be used to replace the automated readiness checks.

## Before either channel exposes a link

- BY-specific transactional entitlement ownership, issue/read/rotation/revocation, channel binding and replay protection. Reuse the canonical Smart DNS purchase and shared query allowance, not a separate purchase or parallel allowance. Existing DE/FI links and flags retain their behavior.
- Integrate the authenticated Telegram cabinet action and signed-in website API. On web preserve existing CSRF/no-store handling; only the one-time authorized issue response returns the existing profile hostname if already issued, or creates one idempotently. Apple configuration needs the existing byte-safe profile builder parameterized for the BY host; test the Android private DNS value too.
- Add a production BY admission adapter, not the owner-only grants file. Verify acknowledgment of the BY-only digest/route, renewal and revocation on the serving node. Check quota reserve/settle/release across regions and revocation without reconnect.
- Verify automated TLS renewal, shared policy propagation, and Sites HTTPS via DE. The pilot overlay expires with the current owner grant; it is not the permanent Sites rollout.
- Run a paid-entitlement canary from both channels through issuance and DoT, including authorization failures, no double entitlement, expired/cancelled purchase, correct DNS host/SNI and link delivery; externally verify Android playback or a controlled physical-device run.
- Provide a verified server-only readiness receipt renewed within 15 minutes. A bool sent by a client or the pilot flag is not an attestation.
- Rollout after owner confirmation: enable the single release flag only after above gates pass. Roll back by disabling only customer BY issuance, leaving currently valid profiles and DE/FI untouched; incidents with a compromised profile are a separate revoke operation.

## Current patch

Adds shared server-side gate and dependency interface with regression tests. It deliberately does not implement persistent lifecycle, SQL, external readiness signing or change caller routes. The two current surfaces are still informational until production wiring has been verified.
