import type { Address, Hex } from 'viem';
import { isHexAddress } from './x402.js';

export const MARKETPLACE_X402_SANDBOX_NETWORK = 'eip155:84532';
export const MARKETPLACE_X402_SANDBOX_ASSET = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const FACILITATOR = 'https://www.x402.org/facilitator';
const MAX_AUTHORIZATION_SECONDS = 300;
const MAX_TEST_ATOMIC_UNITS = 1_000_000n;
const MAX_RESPONSE_BYTES = 32_768;
const BYTES32 = /^0x[0-9a-fA-F]{64}$/u;
const EOA_SIGNATURE = /^0x[0-9a-fA-F]{130}$/u;
const ZERO_ADDRESS = /^0x0{40}$/u;

/** Authoritative, immutable checkout terms. Allocate a unique random nonce per order and persist it before quoting. */
export interface SandboxX402Order {
  readonly resourceUrl: string;
  readonly payer: Address;
  readonly payee: Address;
  readonly amountAtomic: bigint;
  readonly nonce: Hex;
  readonly validAfter: number;
  readonly validBefore: number;
}

type JsonRecord = Record<string, unknown>;
const record = (value: unknown): JsonRecord | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as JsonRecord : null;
const addressMatches = (actual: unknown, expected: Address): boolean =>
  isHexAddress(actual) && actual.toLowerCase() === expected.toLowerCase();

/**
 * Build the public x402 v2 requirements and the exact EIP-3009 message for a sandbox order.
 * The authorization nonce and payer come from the persisted order, not the incoming request.
 */
export function sandboxX402Terms(order: SandboxX402Order) {
  let url: URL;
  try { url = new URL(order.resourceUrl); }
  catch { throw new TypeError('Invalid sandbox resource URL'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search) {
    throw new TypeError('Invalid sandbox resource URL');
  }
  if (!isHexAddress(order.payer) || ZERO_ADDRESS.test(order.payer)
    || !isHexAddress(order.payee) || ZERO_ADDRESS.test(order.payee)
    || addressMatches(order.payer, order.payee)) {
    throw new TypeError('Invalid sandbox payment parties');
  }
  if (typeof order.amountAtomic !== 'bigint' || order.amountAtomic < 1n || order.amountAtomic > MAX_TEST_ATOMIC_UNITS) {
    throw new RangeError('Sandbox payment must be at most one test USDC and greater than zero');
  }
  if (typeof order.nonce !== 'string' || !BYTES32.test(order.nonce) || /^0x0{64}$/u.test(order.nonce)) {
    throw new TypeError('A nonzero order nonce is required');
  }
  const duration = order.validBefore - order.validAfter;
  if (!Number.isSafeInteger(order.validAfter) || order.validAfter < 0 || !Number.isSafeInteger(order.validBefore)
    || duration < 1 || duration > MAX_AUTHORIZATION_SECONDS) {
    throw new RangeError('Invalid sandbox order authorization window');
  }

  const amount = order.amountAtomic.toString();
  return {
    resource: { url: url.href },
    paymentRequirements: {
      scheme: 'exact',
      network: MARKETPLACE_X402_SANDBOX_NETWORK,
      asset: MARKETPLACE_X402_SANDBOX_ASSET,
      payTo: order.payee,
      amount,
      maxTimeoutSeconds: duration,
      extra: { name: 'USDC', version: '2' },
    },
    authorization: {
      from: order.payer,
      to: order.payee,
      value: amount,
      validAfter: order.validAfter.toString(),
      validBefore: order.validBefore.toString(),
      nonce: order.nonce.toLowerCase(),
    },
  } as const;
}

async function readFacilitatorJson(url: string, options: RequestInit, fetcher: typeof fetch): Promise<JsonRecord> {
  try {
    const response = await fetcher(url, {
      ...options,
      signal: AbortSignal.timeout(10_000),
      redirect: 'error',
      credentials: 'omit',
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error();
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let bytesRead = 0;
    let json = '';
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        bytesRead += chunk.value.byteLength;
        if (bytesRead > MAX_RESPONSE_BYTES) throw new Error();
        json += decoder.decode(chunk.value, { stream: true });
      }
      const result = record(JSON.parse(json + decoder.decode()));
      if (!result) throw new Error();
      return result;
    } finally {
      await reader.cancel();
    }
  } catch {
    throw new Error('Sandbox x402 facilitator returned no usable response');
  }
}

/** Public capability check without a wallet, credential, or payment payload. */
export async function sandboxX402Supported(fetcher: typeof fetch = fetch): Promise<boolean> {
  const result = await readFacilitatorJson(`${FACILITATOR}/supported`, { method: 'GET' }, fetcher);
  return Array.isArray(result.kinds) && result.kinds.some((entry: unknown) => {
    const kind = record(entry);
    return kind?.x402Version === 2 && kind.scheme === 'exact' && kind.network === MARKETPLACE_X402_SANDBOX_NETWORK;
  });
}

/**
 * Check one sandbox order with the public x402 facilitator's read-only v2 verify operation.
 * The caller must authorize the payer separately and persist one unique nonce per order.
 * A successful result is an authorization check. It is not a payment or fulfillment receipt.
 */
export async function verifySandboxX402Order(
  order: SandboxX402Order,
  paymentPayload: unknown,
  options: { readonly fetcher?: typeof fetch; readonly nowSeconds?: number } = {},
): Promise<{ readonly status: 'authorization_verified'; readonly payer: Address }> {
  const { authorization, paymentRequirements, resource } = sandboxX402Terms(order);
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1_000);
  if (!Number.isSafeInteger(now) || now <= order.validAfter || now >= order.validBefore) {
    throw new Error('Sandbox order is outside its authorization window');
  }
  const payment = record(paymentPayload);
  const accepted = record(payment?.accepted);
  const extra = record(accepted?.extra);
  const payload = record(payment?.payload);
  const offeredAuth = record(payload?.authorization);
  const extensions = record(payment?.extensions);
  if (payment?.x402Version !== 2 || record(payment.resource)?.url !== resource.url
    || (payment.extensions !== undefined && (!extensions || Object.keys(extensions).length !== 0))
    || accepted?.scheme !== paymentRequirements.scheme || accepted.network !== paymentRequirements.network
    || !addressMatches(accepted.asset, paymentRequirements.asset) || !addressMatches(accepted.payTo, paymentRequirements.payTo)
    || accepted.amount !== paymentRequirements.amount || accepted.maxTimeoutSeconds !== paymentRequirements.maxTimeoutSeconds
    || !extra || Object.keys(extra).length !== 2 || extra.name !== paymentRequirements.extra.name
    || extra.version !== paymentRequirements.extra.version || !payload || !offeredAuth
    || !addressMatches(offeredAuth.from, authorization.from) || !addressMatches(offeredAuth.to, authorization.to)
    || offeredAuth.value !== authorization.value || offeredAuth.validAfter !== authorization.validAfter
    || offeredAuth.validBefore !== authorization.validBefore || typeof offeredAuth.nonce !== 'string'
    || offeredAuth.nonce.toLowerCase() !== authorization.nonce
    || typeof payload.signature !== 'string' || !EOA_SIGNATURE.test(payload.signature)) {
    throw new Error('x402 payload does not match the sandbox order');
  }

  const result = await readFacilitatorJson(`${FACILITATOR}/verify`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      x402Version: 2,
      paymentRequirements,
      paymentPayload: {
        x402Version: 2, resource, accepted: paymentRequirements,
        payload: { authorization, signature: payload.signature },
      },
    }),
  }, options.fetcher ?? fetch);
  if (result.isValid !== true || !addressMatches(result.payer, authorization.from)) {
    throw new Error('Sandbox x402 authorization was not verified for this payer');
  }
  return { status: 'authorization_verified', payer: authorization.from };
}
