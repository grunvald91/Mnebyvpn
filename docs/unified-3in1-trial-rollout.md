# Unified 24-hour 3-in-1 trial

Owner decision (2026-11-26): one new free offer, VPN + Smart DNS for 24h and existing common Telegram Proxy links with no trial expiration. DE/FI VPN and Smart DNS, one issued VPN subscription for personal use on one device (owner decision 2026-11-29); strict simultaneous-connection enforcement is deferred; switching DE/FI does not renew the trial. No changes to paid pricing, no new per-customer proxy credentials. Existing trial/paid orders are not extended or reissued.

## Implementation sequence

1. Foundation: preserve account/device uniqueness, zero-price internal order and two entitlements. Maintain old referral links (valid enabled plans only, self-referrals still rejected); permit verified legacy email cohort to reserve bundle. Keep current live offer configuration unchanged until release gates pass.
2. Catalog and quota: configure canonical bundle trial with explicit DNS quota using the existing metering model; enforce the owner-approved 30,000 DNS requests total across DE/FI during the canonical 24-hour trial, including cache hits; do not invent a byte-to-query conversion. Reuse existing VPN issuance and expiry. Do not claim or enable strict shared admission for the trial release.
3. Activation: 0009/0132 currently start the order-wide clock on the first observed enable. Design a two-phase readiness transition that does not deadlock provisional adapters; both VPN and DNS must be ready before the shared 24h clock starts. Verify DE/FI profiles, exact common expiry, retries and rollback; no indefinite provisional access.
4. Website: update server OTP, /api/trial, catalog, journey/app, cabinet and referral resume to request bundle. Accept legacy client product tokens as compatibility aliases for new bundle reservations; retain existing orders and old recovery records. Replace VPN-only CTA and render both entitlements; show the one-device/24-hour warning before activation and in the cabinet. Provide Apple .mobileconfig for iPhone/iPad/Mac and VPN subscription instructions. Recommend matching the country of VPN, Smart DNS and Telegram Proxy. Expose only the existing designated shared Telegram Proxy routes, not the paid-only personalized credentials or the admin configuration. Do not change paid proxy access.
5. Telegram: route trial:vpn and old trial callbacks to bundle, update menu/ready notifications and account view. Include the designated common proxy links, country labels and instructions for opening the link, sending it to Saved Messages, or entering server/port/secret manually. Verify both ready entitlements before stating package ready.
6. Email recovery: switch new pending requests, including LEGACY_EMAIL, to bundle. Keep waiting records tied to their actual order (including earlier VPN-only trials); send truthful ready email once, after all required node confirmations. No duplicate grants. Update invite and ready email wording.
7. Expiry/renewal: revoke VPN/DNS at canonical deadline; common Telegram Proxy unaffected. Verify expired link denial and no changes to paid orders; evaluate credential retention when purchasing a bundle rather than promise it unconditionally.
8. Release: migration and unit/integration tests; verify one order/two entitlements, parallel claims, historical cohort, referral continuity, no premature activation, expired credentials, proxy link still valid, renewal regression. Require live server checks before enabling bundle-only trial offer and deployment verification after CI/merge.

## Current branch scope

The branch now includes billing, joint activation, website, Telegram and email recovery changes (0160–0162). No offer flags have been enabled in production by this branch.

### Cross-service email release dependency

- Gateway change: https://github.com/grunvald91/booking_bot/pull/171. Deploy and verify the ServGo gateway accepts the new signed `bundle_trial_ready` and `bundle_trial_recovery_invite` kinds before turning on the bundle offer. Retain existing OTP and VPN-only formats.
- 0162 snapshots previously missed verified-email accounts without prior access, trial or device claim, excludes reviewer accounts and preserves existing queue rows. These new rows are dormant until the bundle offer is enabled and the updated worker claims them. The worker preserves explicitly selected bundle requests even when the offer is disabled; existing WAITING requests remain tied to their actual grant.
- Ready mail is selected from the actual canonical order only after both final VPN/DNS acknowledgements for bundles. SMTP acceptance is not proof of inbox delivery. The ready notice uses a stable order-derived delivery nonce and a durable gateway acceptance marker. A retry with the identical signed payload confirms recorded SMTP acceptance without another send. A crash before the acceptance marker or an ambiguous SMTP failure remains unconfirmed, never automatically resent; review these cases separately before the trial expires. This is not an exactly-once inbox delivery guarantee.
- Before rollout verify the migration and worker on disposable PostgreSQL, then validate eligible account counts without exporting email addresses. Do not trigger real mail sends during CI.

## Source references

- db/migrations/0007_trials_and_throttle.sql
- db/migrations/0132_yookassa_and_3in1_catalog.sql
- db/migrations/0147_vpn_shared_connection_leases.sql
- db/migrations/0159_fi_dns_trial_eligibility.sql
- packages/billing/src/store.ts
- packages/web/src/website-vpn-trial-recovery.ts
- apps/web/src/server.ts
- apps/service/src/telegram-cabinet-server.ts

## Release gate: do not enable the offer on code-only evidence

- Both repository heads must pass CI; deploy and verify the backward-compatible ServGo gateway first.
- Apply migrations 0160–0167 before restarting upgraded workers; verify the running provisioning and expiry workers can execute the new observed acknowledgement under their actual restricted roles. Keep the existing offer flags unchanged during this rollout.
- Verify actual enforcement of 30,000 requests per trial across both countries, including cache hits; country switching must not reset the counter. The 1 GiB value in test fixtures is not a production quota. Migration 0163 sets 30,000 on newly issued canonical bundle trial DNS credentials, using the existing shared DE/FI reservation meter. The current meter settles successful mapped DNS answers, including upstream-cache hits; ordinary direct DNS lookups bypass it. Migration 0164 and the updated DE listener implement trial-only strict accounting for successful direct and mapped DNS replies (including cache hits) and deny unmetered trial fallback during controller outage, expiry or quota exhaustion. Migration 0165 emits the cryptographically bound ACTIVE_TRIAL grant state for canonical internal bundle trials. Companion FI implementation: https://github.com/grunvald91/telegram-proxy-infra/pull/550. Upgrade the FI snapshot validators and customer runtime before publishing any ACTIVE_TRIAL grant; old validators reject that state (and can reject a mixed snapshot), while legacy passthrough continues to reject trial access. Ensure no existing bundle trial has already been published as legacy ACTIVE before rollout. Run the pinned companion policy/build contracts and actual cross-region trial tests before enabling the offer. Paid and legacy standalone profiles retain the original ACTIVE state. Do not enable the offer until both regions and controller are deployed and verified. Failed/no-answer requests release their holds; this is a successful-answer quota, not an attempted-packet counter. Verify this metric against owner policy. The DE runtime must have EXECUTE on personal_dns_meter_policy(text) before restart; the migration copies explicit existing recognition grants, and startup probes the new function. Existing issued credentials are not migrated; verify no historical bundle trial credentials need reconciliation before enabling.
- Verify an actual newly issued test account: Germany and Finland VPN/Smart DNS links, a single canonical 24-hour deadline, both final acknowledgements, common proxy links and correct email.
- Verify one issued VPN subscription, both existing country profiles, switching without new trial/expiry, and local cutoff on both nodes even if controller contact is lost. Strict simultaneous-connection enforcement is deferred; the shared admission flag remains unchanged.
- Verify expiry on live nodes, not just the database: Germany and Finland DNS credential denial and VPN session termination. The shared HTTPS relay is not a per-user entitlement gate; do not claim revocation of generic HTTPS reachability on a previously learned relay IP. Telegram common proxy stays usable.
- Verify that purchasing a paid bundle creates a separate subscription; this branch does not promise reuse of expired trial credentials.
- Only after these gates pass, switch to the bundle-only offer with the validated DNS allowance. Confirm public catalog and new website/Telegram/email recovery requests use it. Verify counts without exporting customer addresses or credentials. Keep a rollback path for offer flags and workers.


### Trial country chooser (stage 3)

- The authenticated account and setup screens present DE/FI choices for the same active bundle order, using existing VPN and Smart DNS entitlement IDs. Selection is presentation-only: no trial claim, credential rotation, time extension or quota reset is triggered by switching. The customer must actually change client settings manually; Germany uses the existing VPN subscription onboarding and Finland uses the existing AWG setup. Verify those paths on the live nodes before release.
- The Telegram menu selects a country and opens the corresponding authenticated website cabinet for VPN/Smart DNS configuration; it exposes independently verified regional proxy links directly. Native in-bot regional DNS profile delivery and end-to-end user instructions still require review in the next stage.
- Shared proxy country is never inferred from route=ru/direct or hostname. Explicit release settings in both web and bot processes: WEB_TRIAL_WS_PROXY_DE_ROUTES_JSON, WEB_TRIAL_WS_PROXY_FI_ROUTES_JSON (existing WS route schema) and WEB_TRIAL_WS_PROXY_DE_VERIFIED=yes / WEB_TRIAL_WS_PROXY_FI_VERIFIED=yes only after a real end-to-end exit-country check. Do not duplicate the same ingress path across countries. The existing WEB_TELEGRAM_WS_PROXY_* gate and shared fallback links are retained; paid proxy delivery is unchanged. Missing or unverified country routes are shown as unavailable, not mislabeled. Existing shared links remain available after trial expiry. No live route settings have been changed by this PR.


### Device profiles (stage 4)

- The website and Telegram deliver country-named Apple files (MNEBYDNS-Apple-DE.mobileconfig / MNEBYDNS-Apple-FI.mobileconfig) containing the actual country-specific DNS-over-TLS hostname; no VPN, MDM or root certificate payload. Instructions cover iPhone, iPad, Mac, Android and DoT-capable routers. The customer must remove the old Apple DNS profile or change Android Private DNS when switching countries. No claim of successful OS installation is made before real device tests.
- Migration 0166 exposes dedicated bot RPCs limited to the Telegram owner's active canonical bundle order, both components active with identical 24h deadline. Native trial country buttons do not use the generic latest-subscription DNS selector; an existing paid subscription is not touched. DE identity is required before FI; the button prompts the user to obtain DE if missing. The existing credential hash-only storage and revision check remain in force: lost files require explicit rotation, not retrieval of a stored bearer.
- Validate the bot role EXECUTE permissions, actual private sendDocument delivery, country-specific files, repeated callback denial and device setup on iPhone/iPad/macOS/Android before production. No live credentials or device configurations are changed by this PR.


### Shared Telegram Proxy delivery (stage 5)

- Site and bot offer opening the HTTPS Telegram link, copying it into Saved Messages, and manual WebSocket setup. Manual parameters include label, full server/path, HTTPS port 443 (only if the client requests a separate port), and the original manual secret. Do not confuse the WebSocket profile with MTProto or SOCKS5. Browser fallback makes links and manual parameters selectable when clipboard access is unavailable.
- Regional links are available only from the explicitly verified DE/FI configuration. The same ingress hostname (case-insensitive) and exact path cannot identify two countries. The unclassified existing common links remain as a fallback, including after expiry. No paid proxy credentials, personalized accounts or trial renewal are created.
- Review of the infrastructure repository found the RU WEB-proxy manager and deployment contracts, but not sufficient current evidence mapping the actual published customer links to DE and FI. Before setting either regional VERIFIED flag, confirm the deployed backend route and test Telegram traffic on the real client through that route; a TLS handshake or HTTP response alone is insufficient. Keep existing shared routes active; do not label them by country without evidence. No production environment values or services have been changed.
- Confirm opening/copying/manual entry on supported Telegram clients, no disclosure to unrelated accounts, and successful shared-proxy use after VPN/DNS expiry; CI uses synthetic configuration only.


### Automatic issuance and recovery (stage 6)

- Migration 0167 adds a second idempotent one-time historical cohort snapshot: verified-email accounts with no prior grant, access or device claim, and existing unexpired/pending canonical bundle grants missing a recovery queue. Review accounts and existing queue records are excluded. Ungranted legacy email requests (including pre-existing pending recovery records) are parked with requested_product=bundle and next_attempt_at=infinity until the bundle offer is explicitly enabled. Missing notices for existing canonical bundle grants enter WAITING with their original order ID and can be sent even while new grants are disabled. Drain the old recovery worker before migration 0167; a worker that already claimed a row must finish before migration. Existing grants retain their original order, activation and expiry; no replacement or extension is performed. Previously expired or VPN-only grants are not automatically converted.
- Explicit bundle requests are preserved even while the offer is disabled. A new email bundle is not directly granted when the durable ready-notice queue cannot be written. Worker claims persist the bundle choice before attempting the grant, preventing downgrade on retry. Mail readiness requires the canonical order, matching 24h period and both final node acknowledgements; the worker rechecks its lease before sending.
- Telegram ready notification links directly to the trial country menus rather than the generic newest-subscription DNS action; it includes the trial DNS quota.
- ServGo gateway PR 171 is merged, but live gateway availability and delivery behavior must still be verified. Verify counts of historical eligible accounts, outstanding grants, duplicate avoidance, readiness and actual SMTP acceptance on production before enabling; no real email has been sent by this stage. A previously rejected queue is not silently reopened; inspect rejection reasons separately, especially device reuse and expired grants.


### Necessity and sufficiency review — 2026-11-28

- Reuse the existing DE Xray provisioner hard expiry (1s sweep) and FI signed AWG peer watchdog (2s sweep). Do not implement a second 24h timer, a new VPN process/interface or a separate trial-only firewall just to enforce the existing deadline. Verify deployed versions and real expiry first.
- The current FI allocation and mixed subscription already bind one peer per entitlement/node, but copying that configuration does not identify a separate physical device. VLESS bearer UUIDs likewise do not prove physical device identity. One issued credential is NOT one simultaneous connection.
- Strict aggregate concurrent-connection enforcement is a separate future task for paid and trial VPN. Experiments are preserved in archive/shared-vpn-admission-20261129 in both repositories and removed from this release branch. Migration 0160 is a no-op reserved number; 0168 is excluded. Existing admission policy and paid access are unchanged.
- The owner explicitly approved the minimal first release on 2026-11-29: one issued VPN subscription with DE/FI profiles for personal use, without claiming enforcement of concurrent connections or physical device identity. Keep one canonical order/deadline, local expiry, shared DNS quota, proxy and notifications. Reuse existing agents and require actual expiry evidence before enabling.
- Existing CI on both branches remains offline evidence, not permission to enable any live offer. No code rollback or merge was performed by this review.
