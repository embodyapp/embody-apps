import { jwtVerify, SignJWT } from 'jose';
import { appKeyBytes } from './keys.js';

/**
 * Checks a token the framework issued for `appName` with the gateway's key (signature, issuer,
 * audience, age) and signs the same claims again with that app's own key. A token for another
 * app, an expired one or a forged one is refused, so the gateway never forwards it.
 */
export async function resignToken(token: string, options: { issuer: string; gatewayKey: Uint8Array; appName: string }) {
  const { payload } = await jwtVerify(token, options.gatewayKey, {
    issuer: options.issuer, audience: options.appName, algorithms: ['HS256'], maxTokenAge: '60s', requiredClaims: ['iat', 'exp'] });
  return new SignJWT(payload).setProtectedHeader({ alg: 'HS256' }).sign(appKeyBytes(options.gatewayKey, options.appName));
}

/** Rewrites the `x-gateway-auth` header of an outgoing request (any HeadersInit shape). */
export async function resignHeaders(headers: HeadersInit | undefined, options: { issuer: string; gatewayKey: Uint8Array; appName: string }) {
  const next = new Headers(headers);
  const value = next.get('x-gateway-auth');
  if (!value) return next;
  const token = /^Bearer (.+)$/.exec(value)?.[1];
  if (!token) throw new Error('Malformed gateway token');
  next.set('x-gateway-auth', `Bearer ${await resignToken(token, options)}`);
  return next;
}

/**
 * The workspace a gateway-issued call token is for, verified with the gateway's key (any app as
 * audience); null when the request carries none or it doesn't verify. The gateway uses it to find
 * the called app in that workspace's catalog.
 */
export async function gatewayTokenOrg(headers: HeadersInit | undefined, options: { issuer: string; gatewayKey: Uint8Array }) {
  const token = /^Bearer (.+)$/.exec(new Headers(headers).get('x-gateway-auth') ?? '')?.[1];
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, options.gatewayKey, { issuer: options.issuer, algorithms: ['HS256'], maxTokenAge: '60s', requiredClaims: ['iat', 'exp'] });
    const { orgId } = payload as { orgId?: unknown };
    return typeof orgId === 'string' ? orgId : null;
  } catch { return null; }
}
