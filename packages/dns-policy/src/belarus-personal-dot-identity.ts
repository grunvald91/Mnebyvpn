import {createHash} from 'node:crypto';
import {parseRegionalPersonalDnsHostname} from './regional-personal-dot-identity.ts';

export type BelarusDnsRoute = 'BY_DIRECT_DE' | 'BY_DIRECT_FI';

const deHostname = /^by-([a-z0-9]{12})\.by\.mnebyvpn\.site$/;
const fiHostname = /^by-([a-z0-9]{12})\.fi\.mnebyvpn\.site$/;
const digestDomain = {
  BY_DIRECT_DE: 'MNEBYVPN_BY_DE_CUSTOMER_DOT_V1',
  BY_DIRECT_FI: 'MNEBYVPN_BY_FI_CUSTOMER_DOT_V1',
} satisfies Record<BelarusDnsRoute, string>;

export function isBelarusDnsRoute(value: unknown): value is BelarusDnsRoute {
  return value === 'BY_DIRECT_DE' || value === 'BY_DIRECT_FI';
}

export function parseBelarusDnsHostname(hostname: string): {label: string; route: BelarusDnsRoute}|null {
  const de = deHostname.exec(hostname);
  if (de && de[0] === hostname) return {label: de[1], route: 'BY_DIRECT_DE'};
  const fi = fiHostname.exec(hostname);
  if (fi && fi[0] === hostname) return {label: fi[1], route: 'BY_DIRECT_FI'};
  return null;
}

/** Use the existing paid credential and quota for the matching country. */
export function belarusDnsAlias(hostname: string): string|null {
  const profile = parseRegionalPersonalDnsHostname(hostname);
  if (!profile) return null;
  const zone = profile.countryCode === 'FI' ? 'fi.mnebyvpn.site' : 'by.mnebyvpn.site';
  return 'by-' + profile.label + '.' + zone;
}

export function belarusDnsProfileDigest(route: BelarusDnsRoute, hostname: string): string|null {
  const profile = parseBelarusDnsHostname(hostname);
  if (!profile || profile.route !== route) return null;
  return digestLabel(route, profile.label);
}

function digestLabel(route: BelarusDnsRoute, label: string): string {
  return createHash('sha256')
    .update(digestDomain[route] + '\0' + label, 'ascii').digest('hex');
}
