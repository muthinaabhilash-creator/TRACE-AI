import type { User } from 'firebase/auth';
import { sanitizeText } from '../../shared/validation.ts';

export function toMillis(value: unknown): number {
  if (!value) return 0;
  if (typeof value === 'number') return value;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  if (typeof value === 'object') {
    const obj = value as { toMillis?: () => number; seconds?: number };
    if (typeof obj.toMillis === 'function') return obj.toMillis();
    if (typeof obj.seconds === 'number') return obj.seconds * 1000;
  }
  return 0;
}

export function generateSafeId(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 14)
      : Math.random().toString(36).slice(2, 14);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

export function buildNonPiiAlias(user: User): string {
  const display = user.displayName?.trim();
  if (display) {
    const parts = display.split(/\s+/);
    if (parts.length >= 2) {
      return sanitizeText(`${parts[0]} ${parts[1][0]}.`, 60);
    }
    return sanitizeText(parts[0], 60);
  }
  const emailPrefix = user.email?.split('@')[0] ?? 'Member';
  return sanitizeText(emailPrefix.slice(0, 12), 60);
}
