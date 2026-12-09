import {
  collection,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase.ts';
import type {
  ItemReport,
  ModerationFlag,
  ModerationReason,
  ReportStatus,
} from '../../shared/types.ts';
import { sanitizeText } from '../../shared/validation.ts';
import { invalidateActiveReportsCache } from './reportsRepo.ts';
import { generateSafeId } from './utils.ts';

export async function createModerationFlag(params: {
  reportId: string;
  reporterId: string;
  reason: ModerationReason;
  details: string;
}): Promise<void> {
  const id = generateSafeId('flg');
  const path = `moderationFlags/${id}`;
  try {
    await setDoc(doc(db, 'moderationFlags', id), {
      id,
      reportId: params.reportId,
      reporterId: params.reporterId,
      reason: params.reason,
      details: sanitizeText(params.details, 600),
      status: 'open',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function fetchAllModerationFlags(): Promise<ModerationFlag[]> {
  const path = 'moderationFlags';
  try {
    const q = query(collection(db, 'moderationFlags'), orderBy('createdAt', 'desc'), limit(40));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as ModerationFlag);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function fetchAdminReports(): Promise<ItemReport[]> {
  const path = 'reports';
  try {
    const q = query(collection(db, 'reports'), orderBy('createdAt', 'desc'), limit(40));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as ItemReport);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function resolveModerationAction(params: {
  flagId: string;
  reportId: string;
  flagStatus: 'reviewed' | 'dismissed' | 'action_taken';
  reportStatus: ReportStatus;
  nextFlagCount: number;
  adminDecision: string;
}): Promise<void> {
  const cleanDecision = sanitizeText(params.adminDecision, 500);
  const batch = writeBatch(db);

  batch.update(doc(db, 'moderationFlags', params.flagId), {
    status: params.flagStatus,
    adminDecision: cleanDecision,
    updatedAt: serverTimestamp(),
  });
  batch.update(doc(db, 'reports', params.reportId), {
    status: params.reportStatus,
    flagCount: params.nextFlagCount,
    moderationNotes: cleanDecision,
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
    invalidateActiveReportsCache();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `moderationFlags/${params.flagId}`);
  }
}
