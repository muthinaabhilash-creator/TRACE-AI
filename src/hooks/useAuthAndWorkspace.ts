import { useCallback, useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { auth, isAdminEmail, signInWithGoogle, signOutUser } from '../lib/firebase.ts';
import {
  clearReportCaches,
  clearUserPrivateContactCache,
  fetchUserReports,
  subscribeUserMatches,
  subscribeUserNotifications,
  syncUserProfile,
} from '../lib/firestoreService.ts';
import { formatAppError } from '../lib/errorUtils.ts';
import type { CandidateMatch, ItemReport, NotificationItem } from '../shared/types.ts';

export function useAuthAndWorkspace() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [userReports, setUserReports] = useState<ItemReport[]>([]);
  const [matches, setMatches] = useState<CandidateMatch[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);

  const isAdmin = Boolean(user?.emailVerified && isAdminEmail(user.email));
  const unreadNotifications = useMemo(
    () => notifications.filter((n) => !n.read),
    [notifications],
  );
  const unreadCount = unreadNotifications.length;
  const latestUnread = unreadNotifications[0] ?? null;

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (nextUser) {
        void syncUserProfile(nextUser).catch((err) => {
          console.error('Profile sync failed:', err);
        });
      }
    });
    return unsubscribe;
  }, []);

  const refreshUserReports = useCallback(async (uid: string) => {
    try {
      const list = await fetchUserReports(uid);
      setUserReports(list);
    } catch (err) {
      console.error('Failed loading user reports:', err);
    }
  }, []);

  // Gate all Firestore listeners strictly on authReady && user.uid
  const uid = user?.uid ?? null;
  useEffect(() => {
    if (!authReady || !uid) {
      setUserReports([]);
      setMatches([]);
      setNotifications([]);
      return;
    }

    void refreshUserReports(uid);

    const unsubMatches = subscribeUserMatches(
      uid,
      (nextMatches) => setMatches(nextMatches),
      (err) => console.error('Matches listener error:', err),
    );
    const unsubNotifs = subscribeUserNotifications(
      uid,
      (nextNotifs) => setNotifications(nextNotifs),
      (err) => console.error('Notifications listener error:', err),
    );

    return () => {
      unsubMatches();
      unsubNotifs();
    };
  }, [authReady, uid, refreshUserReports]);

  const handleSignIn = useCallback(async () => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      setAuthError(
        formatAppError(err, 'Google sign-in was cancelled or blocked by popup settings.'),
      );
    } finally {
      setAuthBusy(false);
    }
  }, []);

  const handleSignOut = useCallback(async (onAfterSignOut?: () => void) => {
    setAuthBusy(true);
    try {
      await signOutUser();
      clearReportCaches();
      clearUserPrivateContactCache();
      onAfterSignOut?.();
    } finally {
      setAuthBusy(false);
    }
  }, []);

  return {
    authReady,
    user,
    isAdmin,
    authBusy,
    authError,
    setAuthError,
    userReports,
    matches,
    notifications,
    unreadCount,
    latestUnread,
    refreshUserReports,
    handleSignIn,
    handleSignOut,
  };
}
