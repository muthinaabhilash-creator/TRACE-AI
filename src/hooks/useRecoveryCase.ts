import { useCallback, useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import type {
  AgentStepLog,
  CandidateMatch,
  ItemReport,
  MatchHandoffContact,
} from '../shared/types.ts';
import {
  fetchMatchAgentEvents,
  fetchMutualHandoffContacts,
  fetchReportById,
  getUserPrivateContact,
} from '../lib/firestoreService.ts';

/**
 * Loads and caches linked reports, agent audit logs, mutual-consent handoff contacts,
 * and saved private contact preferences for the active recovery case without redundant reads.
 */
export function useRecoveryCase(
  user: User | null,
  activeMatch: CandidateMatch | null,
  userReports: ItemReport[],
) {
  const [lostReport, setLostReport] = useState<ItemReport | null>(null);
  const [foundReport, setFoundReport] = useState<ItemReport | null>(null);
  const [agentEvents, setAgentEvents] = useState<AgentStepLog[]>([]);
  const [handoffContacts, setHandoffContacts] = useState<MatchHandoffContact[]>([]);
  const [savedContactPref, setSavedContactPref] = useState<{
    preferredContact: string;
    preferredHandoffZone: string;
  } | null>(null);

  const uid = user?.uid ?? null;
  const matchId = activeMatch?.id ?? null;
  const lostReportId = activeMatch?.lostReportId ?? null;
  const foundReportId = activeMatch?.foundReportId ?? null;
  const mutualConsent = Boolean(activeMatch?.lostOwnerConsent && activeMatch?.foundOwnerConsent);

  // Fetch user's private contact preference once per signed-in user (backed by cache)
  useEffect(() => {
    if (!uid) {
      setSavedContactPref(null);
      return;
    }
    let cancelled = false;
    void getUserPrivateContact(uid)
      .then((pref) => {
        if (!cancelled) setSavedContactPref(pref);
      })
      .catch(() => {
        if (!cancelled) setSavedContactPref(null);
      });
    return () => {
      cancelled = true;
    };
  }, [uid]);

  // Fetch linked Lost & Found reports only when report IDs change (reusing local userReports first)
  useEffect(() => {
    if (!uid || !lostReportId || !foundReportId) {
      setLostReport(null);
      setFoundReport(null);
      return;
    }
    let cancelled = false;

    const localLost = userReports.find((r) => r.id === lostReportId) ?? null;
    const localFound = userReports.find((r) => r.id === foundReportId) ?? null;

    if (localLost) setLostReport(localLost);
    if (localFound) setFoundReport(localFound);

    void Promise.all([
      localLost ? Promise.resolve(localLost) : fetchReportById(lostReportId).catch(() => null),
      localFound ? Promise.resolve(localFound) : fetchReportById(foundReportId).catch(() => null),
    ]).then(([lostDoc, foundDoc]) => {
      if (!cancelled) {
        setLostReport(lostDoc);
        setFoundReport(foundDoc);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [uid, lostReportId, foundReportId, userReports]);

  // Fetch agent events when matchId changes
  const refreshEvents = useCallback(async (targetMatchId: string) => {
    try {
      const updated = await fetchMatchAgentEvents(targetMatchId);
      setAgentEvents(updated);
    } catch {
      // Non-blocking
    }
  }, []);

  useEffect(() => {
    if (!uid || !matchId) {
      setAgentEvents([]);
      return;
    }
    let cancelled = false;
    void fetchMatchAgentEvents(matchId)
      .then((events) => {
        if (!cancelled) setAgentEvents(events);
      })
      .catch(() => {
        if (!cancelled) setAgentEvents([]);
      });
    return () => {
      cancelled = true;
    };
  }, [uid, matchId]);

  // Fetch handoff contacts strictly when mutual consent is active
  useEffect(() => {
    if (!uid || !matchId || !mutualConsent) {
      setHandoffContacts([]);
      return;
    }
    let cancelled = false;
    void fetchMutualHandoffContacts(matchId)
      .then((contacts) => {
        if (!cancelled) setHandoffContacts(contacts);
      })
      .catch(() => {
        if (!cancelled) setHandoffContacts([]);
      });
    return () => {
      cancelled = true;
    };
  }, [uid, matchId, mutualConsent]);

  return {
    lostReport,
    foundReport,
    agentEvents,
    handoffContacts,
    setHandoffContacts,
    savedContactPref,
    refreshEvents,
  };
}
