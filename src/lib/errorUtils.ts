/**
 * Formats Firestore structured JSON errors, API errors, and unknown exceptions
 * into concise, user-friendly plain-English messages without exposing raw internals.
 */
export function formatAppError(err: unknown, fallback: string): string {
  if (!(err instanceof Error)) {
    return fallback;
  }

  const raw = err.message.trim();
  if (!raw) return fallback;

  // Handle structured Firestore error JSON produced by handleFirestoreError()
  if (raw.startsWith('{') && raw.endsWith('}')) {
    try {
      const parsed = JSON.parse(raw) as {
        error?: string;
        operationType?: string;
        path?: string;
      };
      if (parsed.error) {
        const lower = parsed.error.toLowerCase();
        if (lower.includes('permission')) {
          return 'You do not have permission to access or update this record. Please ensure you are signed in with a verified account.';
        }
        if (lower.includes('quota exceeded') || lower.includes('resource-exhausted')) {
          return 'Quota exceeded: daily database usage limit was reached. Please try again after the quota resets tomorrow.';
        }
        if (lower.includes('client is offline') || lower.includes('unavailable')) {
          return 'Database connection is temporarily unavailable. Check your network and try again.';
        }
        return `Unable to complete ${parsed.operationType ?? 'database'} operation: ${parsed.error}`;
      }
    } catch {
      // Fall through to raw message
    }
  }

  const lowerRaw = raw.toLowerCase();
  if (lowerRaw.includes('quota exceeded') || lowerRaw.includes('resource-exhausted')) {
    return 'Daily service usage quota was reached. Please try again later.';
  }
  if (lowerRaw.includes('client is offline')) {
    return 'Database connection is currently offline. Check your connection and try again.';
  }

  if (err.name === 'AbortError') {
    return 'The request timed out. Please try again.';
  }

  return raw;
}
