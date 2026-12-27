import { sha256 } from 'viem';
import { describe, expect, it, vi } from 'vitest';
import {
  previewDatasetExportConsent,
  releaseDatasetExport,
  type AuthenticatedDatasetConsent,
  type DatasetConsentSubject,
  type DatasetExportAuthority,
  type DatasetExportScope,
} from '../src/index.js';

const scope: DatasetExportScope = {
  datasetId: 'fixture-questions', datasetVersion: 2, termsVersion: 'terms-3', contributorIds: ['leo', 'charlie'],
  allowedFields: ['question', 'score'],
};
const text = { format: 'text', text: 'Why do mint plants spread?' } as const;
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const approvals = (subject: DatasetConsentSubject): AuthenticatedDatasetConsent[] =>
  scope.contributorIds.toReversed().map((contributorId) => ({ ...subject, contributorId, decision: 'approved' }));
const authorities = (overrides: Partial<DatasetExportAuthority> = {}): DatasetExportAuthority => ({
  scan: async (bytes, mediaType) => ({ status: 'clear', digest: sha256(bytes), mediaType }),
  getCurrentConsents: async (subject) => approvals(subject),
  ...overrides,
});

describe('version-scoped sanitized dataset export', () => {
  it('scans and releases only allowlisted JSONL with the same digest consent approved', async () => {
    const scan = vi.fn<DatasetExportAuthority['scan']>(async (bytes, mediaType) => ({ status: 'clear', digest: sha256(bytes), mediaType }));
    const getCurrentConsents = vi.fn<DatasetExportAuthority['getCurrentConsents']>(async (subject) => approvals(subject));
    const exported = await releaseDatasetExport({
      format: 'jsonl',
      rows: [{ score: 1, privateMemo: 'must not leave the row', question: 'Why does fog roll in?' }],
    }, scope, authorities({ scan, getCurrentConsents }));
    expect(exported.mediaType).toBe('application/x-ndjson');
    expect(decode(exported.bytes)).toBe('{"question":"Why does fog roll in?","score":1}\n');
    expect(decode(scan.mock.calls[0][0])).toBe(decode(exported.bytes));
    expect(exported.digest).toBe(sha256(exported.bytes));
    expect(getCurrentConsents.mock.calls[0][0]).toEqual({
      datasetId: scope.datasetId, datasetVersion: scope.datasetVersion, termsVersion: scope.termsVersion,
      exportDigest: exported.digest, mediaType: 'application/x-ndjson',
    });
  });

  it('passes through scanner-cleared text and leaves no mutable references to the attested bytes', async () => {
    const exported = await releaseDatasetExport(text, scope, authorities({
      scan: async (bytes, mediaType) => {
        const digest = sha256(bytes);
        (bytes as Uint8Array).fill(0);
        return { status: 'clear', digest, mediaType };
      },
    }));
    expect(exported.mediaType).toBe('text/plain');
    exported.bytes.fill(0);
    expect(decode(exported.bytes)).toBe(text.text);
    expect(exported.digest).toBe(sha256(exported.bytes));
  });

  it('previews only the approval subject and requires new approval if the delivered bytes change', async () => {
    const authority = authorities();
    const subject = await previewDatasetExportConsent(text, scope, authority);
    expect(subject).toEqual({
      datasetId: scope.datasetId, datasetVersion: scope.datasetVersion, termsVersion: scope.termsVersion,
      exportDigest: sha256(new TextEncoder().encode(text.text)), mediaType: 'text/plain',
    });
    const approved = authorities({ getCurrentConsents: async () => approvals(subject) });
    await expect(releaseDatasetExport(text, scope, approved)).resolves.toMatchObject({ digest: subject.exportDigest });
    await expect(releaseDatasetExport({ ...text, text: 'Changed result' }, scope, approved)).rejects.toThrow(/requires every contributor/);
  });

  it('fails closed on uncertain, blocked, stale, or unavailable scan results', async () => {
    const getCurrentConsents = vi.fn<DatasetExportAuthority['getCurrentConsents']>(async (subject) => approvals(subject));
    for (const status of ['blocked', 'uncertain'] as const) {
      await expect(releaseDatasetExport(text, scope, authorities({
        getCurrentConsents, scan: async (bytes, mediaType) => ({ status, digest: sha256(bytes), mediaType }),
      }))).rejects.toThrow(/scan did not clear/);
    }
    await expect(releaseDatasetExport(text, scope, authorities({
      getCurrentConsents, scan: async (_, mediaType) => ({ status: 'clear', digest: sha256(new Uint8Array()), mediaType }),
    }))).rejects.toThrow(/scan did not clear/);
    await expect(releaseDatasetExport(text, scope, authorities({
      getCurrentConsents, scan: async () => { throw new Error('private scanner detail'); },
    }))).rejects.toThrow(/^Dataset export scanner unavailable$/);
    expect(getCurrentConsents).not.toHaveBeenCalled();
  });

  it('does not reuse a scan or approval for identical bytes in a different format', async () => {
    const jsonl = { format: 'jsonl', rows: [{ question: 'Why?' }] } as const;
    const rawText = { format: 'text', text: '{"question":"Why?"}\n' } as const;
    const subject = await previewDatasetExportConsent(rawText, scope, authorities());
    const ndjsonSubject = await previewDatasetExportConsent(jsonl, scope, authorities());
    expect(ndjsonSubject.exportDigest).toBe(subject.exportDigest);
    await expect(releaseDatasetExport(jsonl, scope, authorities({
      getCurrentConsents: async () => approvals(subject),
    }))).rejects.toThrow(/requires every contributor/);
    await expect(releaseDatasetExport(jsonl, scope, authorities({
      scan: async () => ({ status: 'clear', digest: subject.exportDigest, mediaType: 'text/plain' }),
    }))).rejects.toThrow(/scan did not clear/);
  });

  it('denies missing, revoked, duplicate, and mismatched approvals', async () => {
    const alterations: ((rows: AuthenticatedDatasetConsent[]) => AuthenticatedDatasetConsent[])[] = [
      ([a]) => [a],
      ([a]) => [a, a],
      ([a, b]) => [a, { ...b, contributorId: 'unknown' }],
      ([a, b]) => [a, { ...b, decision: 'revoked' }],
      ([a, b]) => [a, { ...b, decision: 'denied' }],
      ([a, b]) => [a, { ...b, datasetId: 'another-dataset' }],
      ([a, b]) => [a, { ...b, datasetVersion: 1 }],
      ([a, b]) => [a, { ...b, termsVersion: 'terms-2' }],
      ([a, b]) => [a, { ...b, exportDigest: sha256(new Uint8Array()) }],
    ];
    for (const alter of alterations) {
      await expect(releaseDatasetExport(text, scope, authorities({
        getCurrentConsents: async (subject) => alter(approvals(subject)),
      }))).rejects.toThrow(/requires every contributor/);
    }
    await expect(releaseDatasetExport(text, scope, authorities({
      getCurrentConsents: async () => { throw new Error('private consent detail'); },
    }))).rejects.toThrow(/^Dataset consent verification unavailable$/);
  });

  it('rejects ambiguous or unsupported serialization, contributor rosters, and oversized UTF-8', async () => {
    const jsonRows = { format: 'jsonl', rows: [{ question: 'Question' }] } as const;
    await expect(releaseDatasetExport(jsonRows, { ...scope, allowedFields: undefined }, authorities())).rejects.toThrow(/allowlist/);
    await expect(releaseDatasetExport(jsonRows, { ...scope, allowedFields: ['question', 'question'] }, authorities())).rejects.toThrow(/allowlist/);
    await expect(releaseDatasetExport({
      format: 'jsonl', rows: [{ question: { text: 'hidden' } }],
    }, scope, authorities())).rejects.toThrow(/Unsupported JSONL field/);
    await expect(releaseDatasetExport({
      format: 'jsonl', rows: [{ notes: 'not exported' }],
    }, scope, authorities())).rejects.toThrow(/no exportable fields/);
    await expect(releaseDatasetExport(text, { ...scope, contributorIds: ['leo', 'leo'] }, authorities())).rejects.toThrow(/Duplicate/);
    await expect(releaseDatasetExport(text, { ...scope, contributorIds: [] }, authorities())).rejects.toThrow(/Invalid dataset contributor/);
    await expect(releaseDatasetExport({ ...text, text: 'é'.repeat(524_289) }, scope, authorities())).rejects.toThrow(/size limit/);
  });
});
