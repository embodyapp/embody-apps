import { hkdfSync } from 'node:crypto';

/**
 * Per-app token keys. The workspace gateway signs every call to an app with a short-lived token;
 * the framework signs them with the gateway's one key, so instead of handing that key to every app,
 * the gateway re-signs each token with a key derived for that app alone. An app holds only its own
 * key, so it can't mint tokens another app (or another app's records endpoint) would accept.
 *
 * The derived key is 64 hex characters, used as text (apps read `GATEWAY_JWT_SECRET` from the
 * environment), so the key bytes are the UTF-8 bytes of that text, as the framework expects.
 */
export const APP_KEY_VERSION = 1;
export function appKey(gatewayKey: Uint8Array, appName: string, version = APP_KEY_VERSION): string {
  if (gatewayKey.byteLength < 32) throw new Error('The gateway signing key is too short');
  if (!/^[a-z][a-z0-9-]{0,62}$/.test(appName)) throw new Error(`Invalid app name ${appName}`);
  return Buffer.from(hkdfSync('sha256', gatewayKey, `embody-app-key-v${version}`, `app:${appName}`, 32)).toString('hex');
}
export const appKeyBytes = (gatewayKey: Uint8Array, appName: string) => Buffer.from(appKey(gatewayKey, appName), 'utf8');
