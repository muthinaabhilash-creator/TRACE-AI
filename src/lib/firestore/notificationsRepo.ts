import {
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase.ts';
import type { NotificationItem, NotificationType } from '../../shared/types.ts';
import { sanitizeText } from '../../shared/validation.ts';
import { generateSafeId, toMillis } from './utils.ts';

export async function dispatchNotification(params: {
  recipientId: string;
  senderId: string;
  matchId?: string;
  reportId?: string;
  type: NotificationType;
  title: string;
  message: string;
}): Promise<void> {
  const id = generateSafeId('ntf');
  const path = `notifications/${id}`;
  const docData: Record<string, unknown> = {
    id,
    recipientId: params.recipientId,
    senderId: params.senderId,
    type: params.type,
    title: sanitizeText(params.title, 140),
    message: sanitizeText(params.message, 600),
    read: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  if (params.matchId) docData.matchId = sanitizeText(params.matchId, 128);
  if (params.reportId) docData.reportId = sanitizeText(params.reportId, 128);

  try {
    await setDoc(doc(db, 'notifications', id), docData);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export function subscribeUserNotifications(
  uid: string,
  onUpdate: (items: NotificationItem[]) => void,
  onError: (error: Error) => void,
): () => void {
  const q = query(collection(db, 'notifications'), where('recipientId', '==', uid), limit(30));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => d.data() as NotificationItem)
        .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
      onUpdate(items);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, 'notifications');
      } catch (e) {
        onError(e as Error);
      }
    },
  );
}

export async function markNotificationRead(notificationId: string): Promise<void> {
  const path = `notifications/${notificationId}`;
  try {
    await updateDoc(doc(db, 'notifications', notificationId), {
      read: true,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function markAllNotificationsRead(notificationIds: string[]): Promise<void> {
  if (notificationIds.length === 0) return;
  const batch = writeBatch(db);
  for (const id of notificationIds.slice(0, 400)) {
    batch.update(doc(db, 'notifications', id), {
      read: true,
      updatedAt: serverTimestamp(),
    });
  }
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, 'notifications');
  }
}

export async function deleteNotification(notificationId: string): Promise<void> {
  const path = `notifications/${notificationId}`;
  try {
    await deleteDoc(doc(db, 'notifications', notificationId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}
