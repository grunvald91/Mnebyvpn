# Planeta Telegram MTProxy route release — review only

The current owner-only cabinet and Telemt reconciler remain separate from public
purchase/issuance. This proposal is **not** authorization to activate or deploy.
It does not create, modify, renew or revoke any entitlement, account, payment,
or Telemt user's key. Existing public WebSocket proxy paths are a different
protocol and stay unchanged.

## Exact routes and gate

- Owner direct-only compatibility/rollback remains exactly
  `[{"route":"direct","host":"89.125.90.101","port":9446}]`.
- New owner profile is exactly Russian primary
  `tg-ru.servgo.ru:443` followed by direct fallback `89.125.90.101:9446`.
  Both refer to the same independently wire-checked Telemt backend, with the
  exact FakeTLS name `xapi.ozon.ru`. No old numeric IP or arbitrary host/SNI/port.
- Old owner readiness flags still guard the owner release. Two routes also need
  a distinct `MNEBYVPN_OFFLINE_MTPROXY_RU_E2E_VERIFIED=yes`; the previous
  direct-only attestation cannot enable RU.
- The owner reconciler's future startup guard accepts only its exact existing
  owner-only production flags and `xapi.ozon.ru`; a wrong domain or changed
  scope fails before opening the DB/socket. This source safeguard is not a request
  to restart the already-working worker during the cabinet-only route change.
- Public regular issuance stays disabled. Its existing network, public E2E
  and revoker gates remain necessary, plus an independent
  `WEB_DNS_MT_PROXY_REGULAR_PATH_VERIFIED=yes`. Owner-only manual link checks
  are not proof of a regular paid grant activation/expiry/revocation and real
  client connectivity. No public flags are set by the route overlay.
- Link order/wording is RU primary then direct fallback. The existing encrypted
  credential remains bound to its entitlement and username; both URLs have
  identical secret material, and the original direct URL is unchanged.
  Expiry/revocation and paid/active ownership checks remain the same.

## Offline non-secret configuration renderer

`ops/render-planeta-owner-proxy-routes.ts` is a pure allowlisted overlay renderer,
not the production installer. It reads only a bounded **non-secret** reviewed
receipt projection; never feed it environment files or keys. It does not verify
the proof itself or grant authority: the operator must compare the independently
verified receipt and approve the exact release first.

Example receipt shape (placeholder hash deliberately invalid):

```json
{
  "schemaVersion": 1,
  "profile": "verified-ru-primary",
  "ruHost": "tg-ru.servgo.ru",
  "ruPort": 443,
  "directHost": "89.125.90.101",
  "directPort": 9446,
  "tlsDomain": "xapi.ozon.ru",
  "ownerWireVerified": true,
  "wrongSecretRejected": true,
  "directFallbackVerified": true,
  "ownerRevokerVerified": true,
  "regularPublicActivation": false,
  "verifiedReceiptSha256": "0000000000000000000000000000000000000000000000000000000000000000"
}
```

Run locally only after replacing the placeholder with the independently verified
receipt digest:

```sh
node --experimental-strip-types ops/render-planeta-owner-proxy-routes.ts /path/to/redacted-receipt.json
```

Output is only the two route-related keys, no secret or public flag. Direct-only
rollback input is `{"schemaVersion":1,"profile":"direct-only-rollback"}`.
The migration's protected runtime renderer must apply this reviewed overlay
only with explicit operator approval; restore defaults otherwise remain
direct-only. Do not copy live environment files into GitHub.

## Later controlled deployment (not part of this PR)

1. Review exact trusted source file changes against the actual deployed baseline,
   not an unrelated full main deployment. Verify both entrypoints and all existing
   owner-only flags, exact current image/rollback identity and protected backup.
2. Prove the actual Russian public DNS and SNI route, direct fallback and same
   owner credential via genuine FakeTLS/MTProto; wrong secret rejected. Separately
   confirm owner revocation contract and authorized scope. No new grant is needed
   merely to change a displayed route.
3. Review immutable cabinet-only image artifact/overlay, run offline tests and
   a private read-only/isolated smoke. Under separate approval, update only the
   exact two route-related keys of the protected owner cabinet environment and
   replace only the cabinet image. No DB migrations, no worker/reconciler
   changes, no payment or ordinary public flags. Preserve old direct-only
   image/config for rollback and verify existing roles/mounts/restart controls.
4. Verify an actual authorized owner view generates RU then direct, old direct
   URL bytes unchanged and a repeated view does not write a new entitlement.
   Verify actual private/public cabinet health and existing site/SmartDNS.
   On failure restore exact original image and route-only env.
5. For any future ordinary public issuance, independently review least-privilege
   regular grant provisioning, paid/active ledger and real client connect,
   expiry/revoke, failure behavior and support. Only a separate release may set
   the regular public readiness flag; never broaden the current owner-only worker.

Historic redacted URLs and old server references are migration evidence,
not activation instructions. Literal old IP links need reimport with the new
host; DNS alone cannot transfer them. Do not preserve them with broad generic
fallback or revive retired services.
