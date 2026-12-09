# Belarus personal Smart DNS pilot (not published)

This profile is a separate choice, not a migration or automatic geo-IP
redirect. The existing regional and legacy profiles remain as they are.
Both the TLS DNS endpoint and the DNS answers for mapped domains must use
the same approved foreign ingress. Ordinary domains keep their native answers.
The TLS connection certificate covers the exact BY wildcard; credentials are
independently generated and domain-separated, never logged or exported.

## Release gates

- Stage an independent listener with strict TLS, a pinned ruleset and an
  isolated admission adapter. First pilot is owner-only and expiring; unknown,
  expired and revoked profiles must not resolve even ordinary domains. No
  unmetered paid-customer issuance: enforce existing product entitlement and
  shared limits before expanding access.
- Verify wildcard DNS and certificate on external resolvers and over real TLS
  DoT. Test A, AAAA, SVCB and HTTPS for the mapped group including video, and
  test that an unrelated site's DNS is unchanged. Check DNS answers and
  connection ingress separately. Never publish only a hostname.
- Verify actual video playback for the reported example from the intended
  client network. A TLS handshake or an HTTP error on a control domain is
  not a playable segment. Verify existing profiles once more after staging.
- Roll back only the pilot listener/route and its grants if it fails. Leave
  existing customers, account balances and existing profiles unchanged.

This source change adds the BY resolver and TLS factory. It does not publish
DNS, install a certificate, create grants, expose a port, or enable issuance
in the website or bot.

## Optional direct YouTube route

`MNEBYDNS_BY_YOUTUBE_ROUTE=proxy` is the default. The explicit `direct`
option is an exception to the mapped-domain policy for the BY listener only.
It returns the existing independent upstream DNS answers for the listed
YouTube domains, including their original address and service records.
This is not a change to the host IPv6 configuration or to other listeners.
The upstream DNS remains remote; this does not guarantee local ISP CDN
selection, native HTTP/3 negotiation, or successful playback. It is not a
repair of the UDP relay. The grant checks still apply before and after each
query. Invalid mode values fail startup.

Use only when direct YouTube access from the intended client network is
acceptable and verified. Do not silently enable this policy for other
profiles. Keep the previous setting and verify real video playback before
claiming success; an isolated unit test does not authorize deployment.
