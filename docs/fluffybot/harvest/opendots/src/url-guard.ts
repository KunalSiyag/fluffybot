import { isIP } from 'node:net';
// Hostname-only screen for computers that strangers can steer. It does not stop
// DNS rebinding; pair it with an egress firewall on the computer network.
const blockedSuffixes = ['.localhost', '.local', '.internal', '.home.arpa'];
function privateV4(address: string) {
  const [a, b] = address.split('.').map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19))
  );
}
function privateV6(address: string) {
  const value = address.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(value);
  if (mapped) return privateV4(mapped[1]);
  if (/^::ffff:[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(value)) return true;
  return (
    value === '::' ||
    value === '::1' ||
    /^f[cd][0-9a-f]{0,2}:/.test(value) ||
    /^fe[89ab][0-9a-f]?:/.test(value) ||
    value.startsWith('ff')
  );
}
export function publicWebUrl(raw: string): URL {
  const url = new URL(raw);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new Error(
      'Only public http(s) URLs without credentials are allowed.',
    );
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const family = isIP(host);
  const blocked =
    family === 4
      ? privateV4(host)
      : family === 6
        ? privateV6(host)
        : !host.includes('.') ||
          host === 'localhost' ||
          blockedSuffixes.some((suffix) => host.endsWith(suffix));
  if (blocked)
    throw new Error('Private, local, and internal addresses are blocked.');
  return url;
}
