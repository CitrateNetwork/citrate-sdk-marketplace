import { sha256, type Hex } from 'viem';

const OPAQUE_ID = /^[a-z0-9][a-z0-9._-]{0,127}$/u;
const FIELD_NAME = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/u;
const MAX_BYTES = 1_048_576;
const MAX_ROWS = 10_000;
const MAX_FIELDS = 64;
const MAX_CONTRIBUTORS = 10_000;

type Scalar = string | number | boolean | null;

export type SanitizedExportCandidate =
  | { readonly format: 'text'; readonly text: string }
  | { readonly format: 'jsonl'; readonly rows: readonly Readonly<Record<string, unknown>>[] };

/** Trusted inputs from a source the caller has already verified as eligible for marketplace use. */
export interface DatasetExportScope {
  readonly datasetId: string;
  readonly datasetVersion: number;
  readonly termsVersion: string;
  /** All required contributors from the authoritative source record. */
  readonly contributorIds: readonly string[];
  /** Server-owned export policy; required and used only for JSONL. */
  readonly allowedFields?: readonly string[];
}

export interface DatasetConsentSubject {
  readonly datasetId: string;
  readonly datasetVersion: number;
  readonly termsVersion: string;
  readonly exportDigest: Hex;
  readonly mediaType: DatasetExport['mediaType'];
}

export interface AuthenticatedDatasetConsent extends DatasetConsentSubject {
  readonly contributorId: string;
  readonly decision: 'approved' | 'denied' | 'revoked';
}

/**
 * Supply trusted server adapters only. The scanner attests the exact UTF-8
 * candidate, and the consent store supplies each effective, authenticated
 * decision for this subject. Browser declarations are not evidence.
 */
export interface DatasetExportAuthority {
  scan(bytes: Readonly<Uint8Array>, mediaType: DatasetExport['mediaType']): Promise<{
    readonly status: 'clear' | 'blocked' | 'uncertain';
    readonly digest: Hex;
    readonly mediaType: DatasetExport['mediaType'];
  }>;
  getCurrentConsents(subject: DatasetConsentSubject): Promise<readonly AuthenticatedDatasetConsent[]>;
}

export interface DatasetExport {
  /** A fresh copy of the attested bytes. */
  readonly bytes: Uint8Array;
  readonly digest: Hex;
  readonly mediaType: 'text/plain' | 'application/x-ndjson';
}

function isScalar(value: unknown): value is Scalar {
  return value === null || typeof value === 'string' || typeof value === 'boolean'
    || (typeof value === 'number' && Number.isFinite(value));
}

function encodeJsonl(
  rows: readonly Readonly<Record<string, unknown>>[],
  allowedFields: readonly string[] | undefined,
): string {
  if (!Array.isArray(allowedFields) || allowedFields.length === 0 || allowedFields.length > MAX_FIELDS
    || !Array.from(allowedFields).every((field) => typeof field === 'string' && FIELD_NAME.test(field))
    || new Set(allowedFields).size !== allowedFields.length) {
    throw new TypeError('A valid JSONL field allowlist is required');
  }
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > MAX_ROWS) {
    throw new TypeError('Invalid JSONL row count');
  }
  const fields = [...allowedFields].sort();
  const lines: string[] = [];
  let length = 0;
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new TypeError('Invalid JSONL row');
    const entries: [string, Scalar][] = [];
    let rowTextLength = 0;
    for (const field of fields) {
      const descriptor = Object.getOwnPropertyDescriptor(row, field);
      if (!descriptor) continue;
      if (!('value' in descriptor) || !isScalar(descriptor.value)) throw new TypeError('Unsupported JSONL field value');
      if (typeof descriptor.value === 'string') rowTextLength += descriptor.value.length;
      if (length + rowTextLength > MAX_BYTES) {
        throw new RangeError('Dataset export exceeds size limit');
      }
      entries.push([field, descriptor.value]);
    }
    if (entries.length === 0) throw new TypeError('JSONL row has no exportable fields');
    const line = JSON.stringify(Object.fromEntries(entries));
    length += line.length + 1;
    if (length > MAX_BYTES) throw new RangeError('Dataset export exceeds size limit');
    lines.push(line);
  }
  return `${lines.join('\n')}\n`;
}

function validateScope(scope: DatasetExportScope): Set<string> {
  const { contributorIds, datasetId, datasetVersion, termsVersion } = scope;
  if (typeof datasetId !== 'string' || !OPAQUE_ID.test(datasetId)
    || !Number.isSafeInteger(datasetVersion) || datasetVersion < 1
    || typeof termsVersion !== 'string' || !OPAQUE_ID.test(termsVersion)) {
    throw new TypeError('Invalid dataset or terms version');
  }
  if (!Array.isArray(contributorIds) || contributorIds.length === 0 || contributorIds.length > MAX_CONTRIBUTORS
    || !Array.from(contributorIds).every((id) => typeof id === 'string' && OPAQUE_ID.test(id))) {
    throw new TypeError('Invalid dataset contributor list');
  }
  const required = new Set(contributorIds);
  if (required.size !== contributorIds.length) throw new TypeError('Duplicate dataset contributor');
  return required;
}

async function scanCandidate(
  candidate: SanitizedExportCandidate,
  scope: DatasetExportScope,
  authority: Pick<DatasetExportAuthority, 'scan'>,
) {
  const { datasetId, datasetVersion, termsVersion } = scope;
  let mediaType: DatasetExport['mediaType'];
  let text: string;
  if (candidate.format === 'text' && typeof candidate.text === 'string') {
    mediaType = 'text/plain';
    text = candidate.text;
  } else if (candidate.format === 'jsonl') {
    mediaType = 'application/x-ndjson';
    text = encodeJsonl(candidate.rows, scope.allowedFields);
  } else {
    throw new TypeError('Unsupported dataset export format');
  }
  if (text.length === 0 || text.length > MAX_BYTES) throw new RangeError('Invalid dataset export size');
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > MAX_BYTES) throw new RangeError('Dataset export exceeds size limit');
  const digest = sha256(bytes);
  const subject = Object.freeze({ datasetId, datasetVersion, termsVersion, exportDigest: digest, mediaType });

  let attestation: Awaited<ReturnType<DatasetExportAuthority['scan']>>;
  try { attestation = await authority.scan(bytes.slice(), mediaType); }
  catch { throw new Error('Dataset export scanner unavailable'); }
  if (attestation?.status !== 'clear' || attestation.digest !== digest || attestation.mediaType !== mediaType) {
    throw new Error('Dataset export scan did not clear these bytes');
  }
  return { bytes, mediaType, subject };
}

/** Describe the scan-cleared export for authenticated contributors to approve. Returns no payload. */
export async function previewDatasetExportConsent(
  candidate: SanitizedExportCandidate,
  scope: DatasetExportScope,
  authority: Pick<DatasetExportAuthority, 'scan'>,
): Promise<DatasetConsentSubject> {
  validateScope(scope);
  const { subject } = await scanCandidate(candidate, scope, authority);
  return subject;
}

/** Export sanitized candidates after exact-byte scan and affirmative consent from every required contributor. */
export async function releaseDatasetExport(
  candidate: SanitizedExportCandidate,
  scope: DatasetExportScope,
  authority: DatasetExportAuthority,
): Promise<DatasetExport> {
  const outstanding = validateScope(scope);
  const { bytes, mediaType, subject } = await scanCandidate(candidate, scope, authority);
  const { datasetId, datasetVersion, termsVersion, exportDigest: digest } = subject;
  let consents: readonly AuthenticatedDatasetConsent[];
  try { consents = await authority.getCurrentConsents(subject); }
  catch { throw new Error('Dataset consent verification unavailable'); }
  if (!Array.isArray(consents) || consents.length !== outstanding.size) {
    throw new Error('Dataset export requires every contributor’s approval');
  }
  for (const consent of consents) {
    if (consent?.decision !== 'approved' || consent.datasetId !== datasetId || consent.datasetVersion !== datasetVersion
      || consent.termsVersion !== termsVersion || consent.exportDigest !== digest || consent.mediaType !== mediaType
      || !outstanding.delete(consent.contributorId)) {
      throw new Error('Dataset export requires every contributor’s approval');
    }
  }
  return Object.freeze({ get bytes() { return bytes.slice(); }, digest, mediaType });
}
