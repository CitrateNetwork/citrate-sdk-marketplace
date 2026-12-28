import { describe, expect, it, vi } from 'vitest';
import {
  MARKETPLACE_X402_SANDBOX_ASSET, MARKETPLACE_X402_SANDBOX_NETWORK,
  sandboxX402Supported, sandboxX402Terms, verifySandboxX402Order, type SandboxX402Order,
} from '../src/index.js';

const payer = '0x1000000000000000000000000000000000000001';
const payee = '0x1000000000000000000000000000000000000002';
const order: SandboxX402Order = {
  resourceUrl: 'https://example.test/orders/sandbox-1',
  payer, payee, amountAtomic: 10_000n, nonce: `0x${'01'.repeat(32)}`,
  validAfter: 1_000, validBefore: 1_060,
};
const nowSeconds = 1_030;
const facilitator = 'https://www.x402.org/facilitator';
const verifyPayload = () => {
  const quote = sandboxX402Terms(order);
  return {
    x402Version: 2,
    accepted: { ...quote.paymentRequirements, extra: { ...quote.paymentRequirements.extra } },
    resource: { ...quote.resource },
    payload: { signature: `0x${'01'.repeat(65)}`, authorization: { ...quote.authorization } },
  };
};
const responding = (value: unknown) => vi.fn<typeof fetch>().mockImplementation(async () => Response.json(value));

describe('sandbox marketplace x402 v2', () => {
  it('matches the public facilitator capability without sending a wallet or signature', async () => {
    const fetcher = responding({ kinds: [{ scheme: 'exact', x402Version: 2, network: MARKETPLACE_X402_SANDBOX_NETWORK }] });
    await expect(sandboxX402Supported(fetcher)).resolves.toBe(true);
    expect(fetcher).toHaveBeenCalledWith(`${facilitator}/supported`, expect.objectContaining({
      method: 'GET', redirect: 'error', credentials: 'omit',
    }));
    expect(fetcher.mock.calls[0][1]?.body).toBeUndefined();
    await expect(sandboxX402Supported(responding({
      kinds: [{ scheme: 'exact', x402Version: 2, network: 'eip155:8453' }],
    }))).resolves.toBe(false);
  });

  it('submits only authoritative requirements for read-only verification', async () => {
    const fetcher = responding({ isValid: true, payer });
    const submitted = verifyPayload();
    submitted.accepted.asset = MARKETPLACE_X402_SANDBOX_ASSET.toLowerCase() as typeof MARKETPLACE_X402_SANDBOX_ASSET;
    await expect(verifySandboxX402Order(order, submitted, { fetcher, nowSeconds })).resolves.toEqual({
      status: 'authorization_verified', payer,
    });
    const [endpoint, init] = fetcher.mock.calls[0];
    expect(endpoint).toBe(`${facilitator}/verify`);
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', credentials: 'omit' });
    const sent = JSON.parse(String(init?.body));
    expect(sent.paymentRequirements).toEqual(sandboxX402Terms(order).paymentRequirements);
    expect(sent.paymentPayload.accepted).toEqual(sent.paymentRequirements);
    expect(sent.paymentPayload.payload.authorization).toEqual(sandboxX402Terms(order).authorization);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('rejects changes to the network, asset, terms, parties, nonce, or resource before HTTP', async () => {
    const fetcher = responding({ isValid: true, payer });
    for (const [section, field, value] of [
      ['accepted', 'network', 'eip155:8453'],
      ['accepted', 'asset', payee], ['accepted', 'payTo', payer],
      ['accepted', 'amount', '1'], ['accepted', 'maxTimeoutSeconds', 61],
      ['accepted', 'extra', { name: 'USDC', version: '2', assetTransferMethod: 'permit2' }],
      ['resource', 'url', 'https://example.test/orders/sandbox-2'],
      ['authorization', 'from', payee], ['authorization', 'to', payer],
      ['authorization', 'value', '10001'], ['authorization', 'validBefore', '1061'],
      ['authorization', 'nonce', `0x${'02'.repeat(32)}`],
    ]) {
      const changed = verifyPayload();
      const part = section === 'authorization' ? changed.payload.authorization
        : changed[section as 'accepted' | 'resource'];
      Object.assign(part, { [String(field)]: value });
      await expect(verifySandboxX402Order(order, changed, { fetcher, nowSeconds })).rejects.toThrow(/does not match/);
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('checks the active window, limits test amounts, and rejects unsafe order URLs', async () => {
    const fetcher = responding({ isValid: true, payer });
    await expect(verifySandboxX402Order(order, verifyPayload(), { fetcher, nowSeconds: 1_060 })).rejects.toThrow(/outside/);
    expect(() => sandboxX402Terms({ ...order, amountAtomic: 1_000_001n })).toThrow(/at most one/);
    expect(() => sandboxX402Terms({ ...order, validBefore: 1_301 })).toThrow(/window/);
    expect(() => sandboxX402Terms({ ...order, resourceUrl: 'https://example.test/order?credential=secret' })).toThrow(/Invalid sandbox resource/);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('distinguishes an unavailable facilitator from an explicitly unsupported rail', async () => {
    await expect(sandboxX402Supported(responding({
      kinds: [
        { scheme: 'exact', x402Version: 1, network: MARKETPLACE_X402_SANDBOX_NETWORK },
        { scheme: 'upto', x402Version: 2, network: MARKETPLACE_X402_SANDBOX_NETWORK },
      ],
    }))).resolves.toBe(false);
    const unavailable = vi.fn<typeof fetch>().mockRejectedValue(new Error('private transport detail'));
    await expect(sandboxX402Supported(unavailable)).rejects.toThrow(/^Sandbox x402 facilitator returned no usable response$/);
    expect(unavailable).toHaveBeenCalledTimes(1);
  });

  it('requires bounded UTF-8 and valid HTTP status before accepting a provider response', async () => {
    for (const response of [
      Response.json({ isValid: true, payer }, { status: 503 }),
      new Response(new Uint8Array([0xc3, 0x28])),
      Response.json({ isValid: true, payer, extra: 'x'.repeat(32_768) }),
    ]) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response);
      await expect(verifySandboxX402Order(order, verifyPayload(), {
        fetcher, nowSeconds,
      })).rejects.toThrow(/^Sandbox x402 facilitator returned no usable response$/);
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(fetcher.mock.calls[0][0]).toBe(`${facilitator}/verify`);
    }
  });

  it('accepts a valid bounded verification response split across a UTF-8 code point', async () => {
    const bytes = new TextEncoder().encode(JSON.stringify({ isValid: true, payer, extra: { label: 'forêt' } }));
    const cut = bytes.indexOf(0xc3) + 1;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.subarray(0, cut));
        controller.enqueue(bytes.subarray(cut));
        controller.close();
      },
    });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(stream));
    await expect(verifySandboxX402Order(order, verifyPayload(), { fetcher, nowSeconds })).resolves.toEqual({
      status: 'authorization_verified', payer,
    });
  });

  it('refuses the same authorization envelope for a second otherwise-identical order', async () => {
    const fetcher = responding({ isValid: true, payer });
    await expect(verifySandboxX402Order(order, verifyPayload(), { fetcher, nowSeconds })).resolves.toMatchObject({
      status: 'authorization_verified',
    });
    const second: SandboxX402Order = { ...order, nonce: `0x${'02'.repeat(32)}` };
    await expect(verifySandboxX402Order(second, verifyPayload(), { fetcher, nowSeconds })).rejects.toThrow(/does not match/);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('fails closed on another payer, invalid signatures and malformed responses', async () => {
    await expect(verifySandboxX402Order(order, verifyPayload(), {
      fetcher: responding({ isValid: true, payer: payee }), nowSeconds,
    })).rejects.toThrow(/not verified/);
    await expect(verifySandboxX402Order(order, { ...verifyPayload(), payload: {} }, {
      fetcher: responding({ isValid: true, payer }), nowSeconds,
    })).rejects.toThrow(/does not match/);
    await expect(verifySandboxX402Order(order, verifyPayload(), {
      fetcher: vi.fn<typeof fetch>().mockResolvedValue(new Response('not JSON')), nowSeconds,
    })).rejects.toThrow(/^Sandbox x402 facilitator returned no usable response$/);
  });
});
