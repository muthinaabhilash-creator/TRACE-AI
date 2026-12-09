# TRACE AI — Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Default Deny**: All unmatched paths deny read and write by default.
2. **PII Isolation**: User profiles (`/users/{userId}`), private contact preferences (`/users/{userId}/private/{docId}`), and private owner-only verification details (`/reports/{reportId}/private/{docId}`) are readable ONLY by the document owner or a verified admin.
3. **Hidden Verification Answers**: A finder can NEVER read the lost-item owner's `/reports/{reportId}/private/{docId}` document. Only opaque server-sealed ciphertexts (`sealedAnswerEnvelope`) and question prompts are stored on `/matches/{matchId}`.
4. **Mutual Consent Gate (Master Gate)**: Contact handoff documents under `/matches/{matchId}/handoff/{participantId}` can ONLY be read by the counterparty after the parent `/matches/{matchId}` document has BOTH `lostOwnerConsent == true` AND `foundOwnerConsent == true`.
5. **Verified Identity & Immutability**: All write operations require `request.auth.token.email_verified == true`. Document IDs, `ownerId`, and `createdAt` are immutable after creation; timestamps MUST equal `request.time`.
6. **Terminal State Locking**: Matches in terminal stages (`recovered`, `dismissed`) and reports in `removed` cannot be mutated by non-admin users.
7. **Admin Protection**: Only verified admins (`admins/{uid}` or bootstrapped verified admin email `muthinaabhilash@gmail.com`) can moderate reports, list all flags, or resolve flags. Self-assignment of admin privileges is forbidden.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Shadow Field Injection on Report Create**: Creating `/reports/rep1` with extra ghost field `isAdminApproved: true` -> MUST be denied by `hasOnly(...)`.
2. **Identity Spoofing on Report Create**: User A creating `/reports/rep2` with `ownerId: "user_b"` -> MUST be denied by `incoming().ownerId == request.auth.uid`.
3. **Private Verification Answer Snooping**: Finder reading `/reports/lost1/private/verification` owned by Victim -> MUST be denied by owner-only gate.
4. **Premature Contact Handoff Read (Consent Bypass)**: Finder reading `/matches/m1/handoff/ownerA` while `lostOwnerConsent == false` -> MUST be denied by Master Gate `get()` on parent match.
5. **Email Spoofing Attack**: Attacker with `email: "muthinaabhilash@gmail.com"` and `email_verified: false` attempting admin read on `/moderationFlags` -> MUST be denied by `email_verified == true`.
6. **Self-Assigned Admin Escalation**: Regular user creating `/admins/{ownUid}` -> MUST be denied (`allow write: if false`).
7. **ID Poisoning / Resource Exhaustion**: Creating `/reports/{200-char-id}` or injecting `$invalid!` characters in document ID -> MUST be denied by `isValidId()`.
8. **Backdated Timestamp Tampering**: Creating a report with client-fabricated `createdAt` instead of `request.time` -> MUST be denied by `incoming().createdAt == request.time`.
9. **State Shortcutting on Match Update**: Participant directly jumping `stage` from `'candidate'` to `'recovered'` or mutating `foundOwnerConsent` as the `lostOwnerId` -> MUST be denied by tiered participant action branches.
10. **Terminal State Re-Opening**: Non-admin updating a match whose existing `stage == 'recovered'` -> MUST be denied by terminal state lock.
11. **Value Poisoning on Allowed Key**: Updating `status` on `/reports/rep1` with an invalid type (boolean `true`) or unauthorized value (`'removed'`) -> MUST be denied by `isValidItemReport(incoming())`.
12. **Blanket List Scraping**: Listing `/notifications` or `/matches` without filtering to `request.auth.uid` -> MUST be denied by `resource.data` checks on `allow list`.
