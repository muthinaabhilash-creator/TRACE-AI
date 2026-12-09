import type { User } from 'firebase/auth';
import { doc, getDoc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase.ts';
import { sanitizeText } from '../../shared/validation.ts';

export interface UserPrivateContactPreference {
  preferredContact: string;
  preferredHandoffZone: string;
}

const contactCache = new Map<string, UserPrivateContactPreference | null>();

export function clearUserPrivateContactCache(uid?: string): void {
  if (uid) {
    contactCache.delete(uid);
  } else {
    contactCache.clear();
  }
}

export async function syncUserProfile(user: User): Promise<void> {
  const ref = doc(db, 'users', user.uid);
  const path = `users/${user.uid}`;
  const safePhotoUrl =
    user.photoURL && user.photoURL.startsWith('https://')
      ? sanitizeText(user.photoURL, 500)
      : '';

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      const payload: Record<string, unknown> = {
        uid: user.uid,
        displayName: sanitizeText(user.displayName || 'TRACE Member', 100),
        email: sanitizeText(user.email || '', 200),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (safePhotoUrl) {
        payload.photoUrl = safePhotoUrl;
      }
      await setDoc(ref, payload);
    } else {
      await updateDoc(ref, {
        displayName: sanitizeText(user.displayName || 'TRACE Member', 100),
        photoUrl: safePhotoUrl,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function getUserPrivateContact(
  uid: string,
  options?: { forceRefresh?: boolean },
): Promise<UserPrivateContactPreference | null> {
  if (!options?.forceRefresh && contactCache.has(uid)) {
    return contactCache.get(uid) ?? null;
  }

  const path = `users/${uid}/private/contact`;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'private', 'contact'));
    if (!snap.exists()) {
      contactCache.set(uid, null);
      return null;
    }
    const data = snap.data();
    const pref: UserPrivateContactPreference = {
      preferredContact: String(data.preferredContact ?? ''),
      preferredHandoffZone: String(data.preferredHandoffZone ?? ''),
    };
    contactCache.set(uid, pref);
    return pref;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function saveUserPrivateContact(
  uid: string,
  preferredContact: string,
  preferredHandoffZone: string,
): Promise<void> {
  const path = `users/${uid}/private/contact`;
  const cleanContact = sanitizeText(preferredContact, 240);
  const cleanZone = sanitizeText(preferredHandoffZone, 160);
  try {
    await setDoc(doc(db, 'users', uid, 'private', 'contact'), {
      userId: uid,
      preferredContact: cleanContact,
      preferredHandoffZone: cleanZone,
      updatedAt: serverTimestamp(),
    });
    contactCache.set(uid, {
      preferredContact: cleanContact,
      preferredHandoffZone: cleanZone,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}
