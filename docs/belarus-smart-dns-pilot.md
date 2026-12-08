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
