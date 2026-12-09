import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
const blueprintPath = path.resolve(process.cwd(), 'firebase-blueprint.json');
const rulesText = fs.readFileSync(rulesPath, 'utf8');
const blueprint = JSON.parse(fs.readFileSync(blueprintPath, 'utf8'));

describe('Firestore Security Rules & Blueprint Invariants (Security Audit Verification)', () => {
  it('starts with default-deny global catch-all', () => {
    expect(rulesText).toMatch(/match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;/);
  });

  it('covers every collection path declared in firebase-blueprint.json', () => {
    const requiredMatches = [
      'match /users/{userId}',
      'match /private/{docId}',
      'match /admins/{adminUid}',
      'match /reports/{reportId}',
      'match /matches/{matchId}',
      'match /handoff/{participantId}',
      'match /agentEvents/{eventId}',
      'match /notifications/{notificationId}',
      'match /moderationFlags/{flagId}',
    ];
    for (const block of requiredMatches) {
      expect(rulesText).toContain(block);
    }
    expect(Object.keys(blueprint.firestore)).toHaveLength(10);
  });

  it('prevents email spoofing by requiring email_verified == true across reads and admin checks', () => {
    expect(rulesText).toContain('request.auth.token.email_verified == true');
    expect(rulesText).toMatch(/function isAdmin\(\)\s*\{\s*return isVerifiedUser\(\)/);
    // All sensitive collection reads require verified email, not bare isSignedIn()
    expect(rulesText).not.toMatch(/allow get:\s*if isSignedIn\(\)/);
    expect(rulesText).not.toMatch(/allow list:\s*if isSignedIn\(\)/);
  });

  it('blocks self-assignment of admin privileges', () => {
    expect(rulesText).toMatch(/match \/admins\/\{adminUid\}[\s\S]*?allow create, update, delete: if false;/);
  });

  it('restricts imagePreviewUrl to base64 jpeg/png/webp data URLs and photoUrl to HTTPS', () => {
    expect(rulesText).toContain("data.photoUrl.matches('^https://.*')");
    expect(rulesText).toContain(
      "data.imagePreviewUrl.matches('^data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$')",
    );
  });

  it('isolates private verification answers strictly to report owner or admin', () => {
    expect(rulesText).toContain('match /private/{docId}');
    expect(rulesText).toContain("docId == 'verification'");
    expect(rulesText).toContain(
      'get(/databases/$(database)/documents/reports/$(reportId)).data.ownerId == request.auth.uid',
    );
  });

  it('blocks linking flagged/removed or mismatched-type reports when creating a match', () => {
    expect(rulesText).toContain('incoming().lostReportId != incoming().foundReportId');
    expect(rulesText).toContain(".data.reportType == 'lost'");
    expect(rulesText).toContain(".data.reportType == 'found'");
    expect(rulesText).toContain(".data.status in ['flagged', 'removed']");
  });

  it('prevents verification challenge overwrite and forged verification pass transitions', () => {
    // Action A: only when verificationStatus == 'none' and owned by verificationSourceReportId owner
    expect(rulesText).toContain("existing().verificationStatus == 'none'");
    expect(rulesText).toContain('existing().verificationQuestions.size() == 0');
    expect(rulesText).toContain(
      'get(/databases/$(database)/documents/reports/$(incoming().verificationSourceReportId)).data.ownerId == request.auth.uid',
    );

    // Action B: requires existing sealed challenge and server-signed HMAC format
    expect(rulesText).toContain("existing().verificationStatus in ['pending', 'failed']");
    expect(rulesText).toContain('existing().sealedAnswerEnvelope.size() >= 20');
    expect(rulesText).toContain(
      "incoming().verificationSignature.matches('^v1\\\\.[0-9]{10,16}\\\\.[A-Za-z0-9_\\\\-]{40,64}$')",
    );
  });

  it('prevents cross-user notification spoofing and unauthorized moderation alerts', () => {
    expect(rulesText).toContain("(incoming().type != 'moderation_alert' || isAdmin())");
    expect(rulesText).toContain(
      'exists(/databases/$(database)/documents/matches/$(incoming().matchId))',
    );
  });

  it('enforces mutual consent Master Gate before reading counterparty handoff contact', () => {
    expect(rulesText).toContain('data.lostOwnerConsent == true');
    expect(rulesText).toContain('data.foundOwnerConsent == true');
    expect(rulesText).toContain(
      "incoming().foundOwnerConsent == true ? incoming().stage == 'handoff_ready' : incoming().stage == 'awaiting_consent'",
    );
    expect(rulesText).toContain(
      "incoming().lostOwnerConsent == true ? incoming().stage == 'handoff_ready' : incoming().stage == 'awaiting_consent'",
    );
  });

  it('enforces ID poisoning guards, strict timestamps, terminal state locks, and zero blanket lists', () => {
    expect(rulesText).toContain("id.matches('^[a-zA-Z0-9_\\\\-]+$')");
    expect(rulesText).toContain('incoming().createdAt == request.time');
    expect(rulesText).toContain('incoming().updatedAt == request.time');
    expect(rulesText).toContain("!(existing().stage in ['recovered', 'dismissed'])");
    expect(rulesText).not.toMatch(/allow list:\s*if isSignedIn\(\);/);
    expect(rulesText).not.toMatch(/allow list:\s*if isVerifiedUser\(\);/);
  });

  it('validates optional coordinates, visual comparison payload, and verificationSourceReportId', () => {
    expect(rulesText).toContain('function isValidCoordinates(coords)');
    expect(rulesText).toContain('function isValidVisualComparison(vc)');
    expect(rulesText).toContain("'verificationSourceReportId'");
    expect(rulesText).toContain("'visualComparison', 'agentSummary', 'updatedAt'");
  });
});
