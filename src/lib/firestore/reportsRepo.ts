import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase.ts';
import type {
  ItemCategory,
  ItemReport,
  PrivateVerificationDetails,
  ReportStatus,
  ReportType,
} from '../../shared/types.ts';
import {
  isSafeImagePreviewUrl,
  sanitizeStringList,
  sanitizeText,
} from '../../shared/validation.ts';
import { toMillis } from './utils.ts';

const CATALOG_CACHE_TTL_MS = 45_000;

let activeCatalogCache: {
  reports: ItemReport[];
  fetchedAt: number;
} | null = null;

const reportByIdCache = new Map<string, ItemReport>();

export function invalidateActiveReportsCache(): void {
  activeCatalogCache = null;
}

export function clearReportCaches(): void {
  activeCatalogCache = null;
  reportByIdCache.clear();
}

export async function createItemReport(
  report: Omit<ItemReport, 'createdAt' | 'updatedAt' | 'status' | 'flagCount'>,
  privateDetails?: { privateMarks: string[]; privateNotes: string },
): Promise<ItemReport> {
  const reportPath = `reports/${report.id}`;
  const docData: Record<string, unknown> = {
    id: report.id,
    reportType: report.reportType,
    ownerId: report.ownerId,
    ownerAlias: sanitizeText(report.ownerAlias, 60),
    title: sanitizeText(report.title, 120),
    category: report.category,
    description: sanitizeText(report.description, 1200),
    eventDate: sanitizeText(report.eventDate, 40),
    approximateLocation: sanitizeText(report.approximateLocation, 160),
    locationZone: sanitizeText(report.locationZone, 80),
    publicIdentifyingMarks: sanitizeStringList(report.publicIdentifyingMarks, 10, 180),
    fingerprint: report.fingerprint,
    hasPrivateVerification: Boolean(report.hasPrivateVerification),
    status: 'open',
    flagCount: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (report.imagePreviewUrl && isSafeImagePreviewUrl(report.imagePreviewUrl)) {
    docData.imagePreviewUrl = report.imagePreviewUrl.slice(0, 89000);
  }
  if (
    report.coordinates &&
    Number.isFinite(report.coordinates.lat) &&
    Number.isFinite(report.coordinates.lng)
  ) {
    docData.coordinates = {
      lat: report.coordinates.lat,
      lng: report.coordinates.lng,
    };
  }
  if (report.verificationQuestions && report.verificationQuestions.length > 0) {
    docData.verificationQuestions = report.verificationQuestions.slice(0, 5).map((q) => ({
      id: sanitizeText(q.id, 40),
      prompt: sanitizeText(q.prompt, 240),
      category: q.category,
    }));
  }
  if (report.sealedVerificationEnvelope) {
    docData.sealedVerificationEnvelope = report.sealedVerificationEnvelope.slice(0, 4500);
  }

  try {
    await setDoc(doc(db, 'reports', report.id), docData);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, reportPath);
  }

  if (privateDetails && privateDetails.privateMarks.length > 0) {
    const privPath = `reports/${report.id}/private/verification`;
    try {
      await setDoc(doc(db, 'reports', report.id, 'private', 'verification'), {
        ownerId: report.ownerId,
        reportId: report.id,
        privateMarks: sanitizeStringList(privateDetails.privateMarks, 8, 180),
        privateNotes: sanitizeText(privateDetails.privateNotes, 1000),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, privPath);
    }
  }

  const created: ItemReport = {
    ...report,
    status: 'open',
    flagCount: 0,
  };
  reportByIdCache.set(created.id, created);
  invalidateActiveReportsCache();
  return created;
}

export async function fetchReportById(
  reportId: string,
  options?: { forceRefresh?: boolean },
): Promise<ItemReport | null> {
  if (!options?.forceRefresh && reportByIdCache.has(reportId)) {
    return reportByIdCache.get(reportId)!;
  }

  const path = `reports/${reportId}`;
  try {
    const snap = await getDoc(doc(db, 'reports', reportId));
    if (!snap.exists()) return null;
    const report = snap.data() as ItemReport;
    reportByIdCache.set(report.id, report);
    return report;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function fetchOwnerPrivateVerificationDetails(
  reportId: string,
): Promise<PrivateVerificationDetails | null> {
  const path = `reports/${reportId}/private/verification`;
  try {
    const snap = await getDoc(doc(db, 'reports', reportId, 'private', 'verification'));
    if (!snap.exists()) return null;
    return snap.data() as PrivateVerificationDetails;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

/**
 * Fetches active community reports once and caches them for 45 seconds so filter
 * toggles (All/Lost/Found, Category, Search) do not re-trigger redundant Firestore reads.
 */
export async function fetchActiveReportsCatalog(options?: {
  forceRefresh?: boolean;
}): Promise<ItemReport[]> {
  if (
    !options?.forceRefresh &&
    activeCatalogCache &&
    Date.now() - activeCatalogCache.fetchedAt < CATALOG_CACHE_TTL_MS
  ) {
    return activeCatalogCache.reports;
  }

  const path = 'reports';
  try {
    const snap = await getDocs(
      query(
        collection(db, 'reports'),
        where('status', 'in', ['open', 'matched', 'verifying']),
        limit(80),
      ),
    );
    const reports = snap.docs
      .map((d) => d.data() as ItemReport)
      .sort((a, b) => {
        const diff = toMillis(b.createdAt) - toMillis(a.createdAt);
        return diff !== 0 ? diff : b.id.localeCompare(a.id);
      });

    activeCatalogCache = { reports, fetchedAt: Date.now() };
    for (const r of reports) {
      reportByIdCache.set(r.id, r);
    }
    return reports;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function fetchActiveReportsPage(options: {
  reportType?: ReportType;
  category?: ItemCategory;
  pageSize?: number;
  offset?: number;
  forceRefresh?: boolean;
}): Promise<{
  reports: ItemReport[];
  nextOffset: number;
  hasMore: boolean;
}> {
  const pageSize = Math.min(30, options.pageSize ?? 12);
  const offset = Math.max(0, options.offset ?? 0);

  const catalog = await fetchActiveReportsCatalog({ forceRefresh: options.forceRefresh });
  const filtered = catalog
    .filter((r) => !options.reportType || r.reportType === options.reportType)
    .filter((r) => !options.category || r.category === options.category);

  const reports = filtered.slice(offset, offset + pageSize);
  const nextOffset = offset + reports.length;
  const hasMore = nextOffset < filtered.length;

  return { reports, nextOffset, hasMore };
}

export async function fetchUserReports(uid: string): Promise<ItemReport[]> {
  const path = 'reports';
  try {
    const q = query(collection(db, 'reports'), where('ownerId', '==', uid), limit(40));
    const snap = await getDocs(q);
    const reports = snap.docs
      .map((d) => d.data() as ItemReport)
      .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
    for (const r of reports) {
      reportByIdCache.set(r.id, r);
    }
    return reports;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function updateOwnerReportStatus(
  reportId: string,
  status: Extract<ReportStatus, 'open' | 'matched' | 'verifying' | 'consented' | 'recovered'>,
): Promise<void> {
  const path = `reports/${reportId}`;
  try {
    await updateDoc(doc(db, 'reports', reportId), {
      status,
      updatedAt: serverTimestamp(),
    });
    reportByIdCache.delete(reportId);
    invalidateActiveReportsCache();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}
