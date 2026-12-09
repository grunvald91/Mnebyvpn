# Belarus Smart DNS profiles

A paid Smart DNS subscription supports standard Germany and Finland profiles
and a Belarus profile paired with each country. The country credential creates
both addresses. It is returned once and rotation or revocation affects both
profiles for that country. Query usage is shared across the four profiles.

The German Belarus resolver serves DNS at the German edge and uses only the
canonical paid-eligibility and query-accounting function over the private
controller connection. The Finnish Belarus profile uses the existing signed
Finnish grant and quota policy. The temporary owner pilot keeps its separate
admission and hostname.

After verifying both paid routes, shared quota and unknown-name denial on the
serving nodes, set `MNEBYDNS_BY_CUSTOMER_ISSUANCE_ENABLED=yes` on the website
and bot. Unset the delivery flag to pause new Belarus profile delivery. An
existing Belarus profile follows the expiry and revocation of its paired
credential.
