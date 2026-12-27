// @citratelabs/marketplace-sdk — public surface.

// Re-export viem's Address + Hex so consumers don't need a direct
// viem dep just for the types we accept.
export type { Address, Hex } from 'viem';

export {
  previewDatasetExportConsent,
  releaseDatasetExport,
  type AuthenticatedDatasetConsent,
  type DatasetConsentSubject,
  type DatasetExport,
  type DatasetExportAuthority,
  type DatasetExportScope,
  type SanitizedExportCandidate,
} from './dataset-export.js';

export { bulkComputeGatewayAbi } from './abi/bulk-compute-gateway.js';
export { computeMarketplaceAbi } from './abi/compute-marketplace.js';
export { computePoolTrainingAbi } from './abi/compute-pool-training.js';
export { computePricingOracleAbi } from './abi/compute-pricing-oracle.js';
export { erc20Abi } from './abi/erc20.js';
export { inferenceRouterAbi } from './abi/inference-router.js';

export {
  challengeStepCalldata,
  closeRecruitmentCalldata,
  commitEpochCalldata,
  finalizeTrainingJobCalldata,
  joinTrainingJobCalldata,
  parseTrainingEvents,
  reassignCoordinatorCalldata,
  requestTrainingJobCalldata,
  voteChallengeCalldata,
  type TrainingEvent,
  type TrainingJobSpec,
} from './training.js';

export {
  erc20ApproveCalldata,
  parseCreditsEvents,
  purchaseComputeCreditsCalldata,
  type CreditsEvent,
  type Erc20ApproveArgs,
  type PurchaseComputeCreditsArgs,
} from './credits.js';

export {
  ABSENT_ON_THIS_NETWORK,
  BOOK_NAMES,
  CITRATE_TESTNET_CHAIN_ID,
  EXPECTED_GENESIS_HASH,
  TESTNET_ADDRESSES,
  defaultAddresses,
  type MarketplaceAddressKey,
  type MarketplaceAddresses,
} from './contracts.js';

export {
  DEFAULT_ORACLE_STALENESS_SECONDS,
  MarketplaceClient,
  type MarketplaceClientOptions,
} from './client.js';

export {
  grainsToSalt,
  grainsToSaltDisplay,
} from './format.js';

export {
  MarketplaceError,
  NotOnThisNetworkError,
  PaymentMethod,
  VerificationTier,
  type PaymentMethodValue,
  type ProviderInfo,
  type ProviderProfile,
  type VerificationTierValue,
} from './types.js';

export {
  parseJobEvents,
  postJobCalldata,
  TIER,
  type JobEvent,
  type PostJobArgs,
} from './jobs.js';

export {
  CitrateWallet,
  clearKeystore,
  createWallet,
  decryptKeystore,
  encryptKeystore,
  hasInjectedProvider,
  hasStoredKeystore,
  InjectedSigner,
  peekKeystoreAddress,
  unlockWallet,
  WalletKind,
  type CitrateWalletState,
  type EthereumProvider,
  type InjectedSignerOptions,
  type Keystore,
  type WalletKindValue,
} from './wallet/index.js';

export {
  X402Client,
  bytesToPayment,
  decodePaymentHeader,
  eip712Digest,
  encodePaymentHeader,
  isTxSigner,
  paymentToBytes,
  PAYLOAD_BYTES,
  signChallenge,
  transferWithAuthorizationStructHash,
  wsaltDomainSeparator,
  type PaymentChallenge,
  type PaymentPayload,
  type Signer,
  type TxSigner,
  type X402ClientOptions,
} from './x402.js';
