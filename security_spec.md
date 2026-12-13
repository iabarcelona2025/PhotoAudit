# PhotoAudit Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants & Master Source of Truth

- **Master Source of Truth**: `/users/{userId}` is the root profile document for each authenticated user.
- **Strict Ownership & PII Isolation**: Every user profile (`/users/{userId}`) and every subcollection (`/users/{userId}/recoverySessions/{sessionId}`, `/users/{userId}/batchPresets/{presetId}`, `/users/{userId}/savedAnalyses/{analysisId}`, `/users/{userId}/auditHistory/{eventId}`) is strictly private to `request.auth.uid == userId`. No cross-user reads or writes are allowed.
- **Master Gate**: Any subcollection read or write requires the parent `/users/{userId}` document to exist (`exists(/databases/$(database)/documents/users/$(userId))`).
- **Verified Identity Mandate**: All write operations (`create`, `update`, `delete`) require `request.auth.token.email_verified == true`.
- **Temporal Integrity**: `createdAt == request.time` on `create` and immutable on `update`; `updatedAt == request.time` on `create` and `update`.
- **Immutable Audit Trail**: `/users/{userId}/auditHistory/{eventId}` is append-only (or user-deletable) and strictly forbids updates (`allow update: if false;`).
- **Bounded Collections & Strings**: Every string has explicit `.size()` limits synchronized with `firebase-blueprint.json`; every array is bounded (`folders.size() <= 50`, `recoveryDisks.size() <= 50`, `problemItems.size() <= 120`) and type-guarded; `matchSettings` strictly validates numeric ranges (`maxDHashDistance` 2..19, `maxTopDHashDistance` 2..19, `minReplacementScalePercent` 0..100) and boolean `matchByFilename` with `hasOnly`.

## 2. The "Dirty Dozen" Adversarial Payloads (Must Return PERMISSION_DENIED)

1. **Unauthenticated Profile Read**: `GET /users/userA` with `auth = null`.
2. **Cross-User PII Leak**: `GET /users/userA` authenticated as `userB`.
3. **Unverified Email Write**: `CREATE /users/userA` with `auth.uid = 'userA'` and `auth.token.email_verified = false`.
4. **Shadow Field Injection on Profile**: `CREATE /users/userA` including ghost field `isAdmin: true`.
5. **Identity Spoofing on Preset**: `CREATE /users/userA/batchPresets/preset1` with `userId: 'userB'`.
6. **Orphaned Subcollection Write**: `CREATE /users/userA/batchPresets/preset1` when `/users/{userA}` does not exist.
7. **Resource Poisoning via Oversized Document ID**: `CREATE /users/userA/batchPresets/<200-char-invalid-id!@#>` violating `isValidId()`.
8. **Timestamp Backdating Attack**: `CREATE /users/userA/auditHistory/ev1` with client-forged `createdAt` not equal to `request.time`.
9. **Immutable Field Tampering**: `UPDATE /users/userA/batchPresets/preset1` attempting to mutate `createdAt` or `userId`.
10. **Audit History Tampering**: `UPDATE /users/userA/auditHistory/ev1` trying to alter a logged replacement event.
11. **Array Overflow / Denial of Wallet**: `CREATE /users/userA/batchPresets/preset2` with 55 folder entries (`> 50`) or oversized 2000-char preset name (`> 120`).
12. **Value Poisoning on Update**: `UPDATE /users/userA` updating whitelisted key `theme` to `"neon-purple"` or `UPDATE /users/userA/recoverySessions/sess1` setting `matchSettings.maxDHashDistance` to `999` or injecting a shadow key inside `matchSettings`.
