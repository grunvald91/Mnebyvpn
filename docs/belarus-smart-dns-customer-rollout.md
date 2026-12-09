# Belarus customer Smart DNS: release contract

Status: source staging only. No live changes, no change to the owner's 24-hour grant and no customer button. The verified owner pilot does not cover paid entitlements.

One Smart DNS purchase covers Germany, Finland, Germany for Belarus, and Finland for Belarus. The Belarus profiles have separate hostnames and independently verified admission on the German and Finnish nodes. The proposed Finnish label uses a by- prefix under the existing Finnish wildcard to reuse its DNS and TLS. They use the existing subscription expiry and shared query allowance.

Both surfaces must call the same server-side BY issuer and report availability only after the release gate passes. The switch is `MNEBYDNS_BY_CUSTOMER_ISSUANCE_ENABLED=yes`, unset/disabled by default. It must not be used to replace the automated readiness checks.

## Before either channel exposes a link

- BY-specific transactional entitlement ownership, issue/read/rotation/revocation, channel binding and replay protection. Reuse the canonical Smart DNS purchase and shared query allowance, not a separate purchase or parallel allowance. Existing DE/FI links and flags retain their behavior.
- Integrate the authenticated Telegram cabinet action and signed-in website API. On web preserve existing CSRF/no-store handling; only the one-time authorized issue response returns the existing profile hostname if already issued, or creates one idempotently. Apple configuration needs the existing byte-safe profile builder parameterized for the BY host; test the Android private DNS value too.
- Add a production BY admission adapter, not the owner-only grants file. Verify acknowledgment of the route-specific digest, renewal and revocation on each serving node. Check quota reserve/settle/release across regions and revocation without reconnect.
- Verify automated TLS renewal, shared policy propagation, and Sites HTTPS on both Belarus routes. The pilot overlay expires with the current owner grant; it is not the permanent Sites rollout.
- Run a paid-entitlement canary from both channels through issuance and DoT, including authorization failures, no double entitlement, expired/cancelled purchase, correct DNS host/SNI and link delivery; externally verify Android playback or a controlled physical-device run.
- Provide a route-bound, verified server-only readiness receipt for each route, renewed within 15 minutes. A bool sent by a client or the pilot flag is not an attestation.
- Enable the release flag when both routes pass these checks. Roll back by disabling only customer BY issuance, leaving currently valid profiles and DE/FI untouched; incidents with a compromised profile are a separate revoke operation.

## Current patch

The shared issuer validates route-specific hostnames, grant digests and readiness. Apple profiles carry separate identifiers. Paid digests are distinct from the owner pilot digest. Production still needs persistent grants, matching node admission and metering, signed readiness, and integration into the website and bot.
