import { hashTypedData, type Address } from 'viem';
import { fiatMinorUnits } from './economics.js';

export type Quote = {
  orderId: `0x${string}`; buyer: Address; seller: Address; asset: Address;
  netRaw: bigint; feeBps: bigint; fiatMinorUnits: bigint; fiatCurrency: string;
  priceNumerator: bigint; priceDenominator: bigint; listingRevision: bigint;
  offerId: `0x${string}`; offerVersion: bigint; nonce: bigint; validUntil: bigint;
};

export function quoteHash(quote: Quote, chainId = 11155111, verifyingContract?: Address) {
  if (!verifyingContract) throw new Error('VERIFYING_CONTRACT_REQUIRED');
  return hashTypedData({
    domain: { name: 'TrustRail', version: '1', chainId, verifyingContract },
    types: { Quote: [
      { name: 'orderId', type: 'bytes32' }, { name: 'buyer', type: 'address' }, { name: 'seller', type: 'address' }, { name: 'asset', type: 'address' },
      { name: 'netAmount', type: 'uint256' }, { name: 'feeBps', type: 'uint256' }, { name: 'fiatMinorUnits', type: 'uint256' }, { name: 'fiatCurrency', type: 'bytes3' },
      { name: 'priceNumerator', type: 'uint256' }, { name: 'priceDenominator', type: 'uint256' }, { name: 'listingRevision', type: 'uint256' }, { name: 'offerId', type: 'bytes32' },
      { name: 'offerVersion', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'validUntil', type: 'uint256' }
    ] },
    primaryType: 'Quote',
    message: {
      orderId: quote.orderId, buyer: quote.buyer, seller: quote.seller, asset: quote.asset,
      netAmount: quote.netRaw, feeBps: quote.feeBps, fiatMinorUnits: quote.fiatMinorUnits,
      fiatCurrency: quote.fiatCurrency as `0x${string}`, priceNumerator: quote.priceNumerator,
      priceDenominator: quote.priceDenominator, listingRevision: quote.listingRevision,
      offerId: quote.offerId, offerVersion: quote.offerVersion, nonce: quote.nonce, validUntil: quote.validUntil
    }
  });
}
export { fiatMinorUnits };
