# Security Specification & Payload-First TDD

## 1. Data Invariants
1. **Owner-Bound Uploads (`/uploadedFiles/{fileId}`)**: An uploaded file metadata document cannot exist without `ownerId == request.auth.uid`, a valid Storage path `uploads/<ownerId>/...`, an `https://` download URL, a bounded positive `sizeBytes <= 26214400` (25 MB), and an allowlisted `category`.
2. **PII Isolation (`/users/{userId}/private/{docId}`)**: User email and private auth metadata are strictly isolated from `/users/{userId}/public/{docId}` and may only be read or written by `request.auth.uid == userId`.
3. **Owner-Scoped Operational Collections (`/users/{userId}/batches|students|attendanceRecords|projectRecords|dailyTasks|taskCompletions|ragKeywords/{docId}`)**: Every document belongs to the parent path `userId`, enforces `ownerId == request.auth.uid`, strict field allowlists, bounded string and keyword array sizes, and server `request.time` timestamps.
4. **Safe Shared File URLs on Tasks**: `dailyTasks.downloadUrl`, when present, must use `https://` or `/api/tasks/files/` (blocking `javascript:` and `data:` URIs).
5. **Verified Identity & Immutable Ownership**: All Firestore writes require `request.auth != null && request.auth.token.email_verified == true`. `uid`, `ownerId`, `storagePath`, and `createdAt` cannot be modified after creation.

## 2. The "Dirty Dozen" Attack Payloads
1. **Unauthenticated Write**: Create `/uploadedFiles/file1` with `request.auth == null` -> `PERMISSION_DENIED`.
2. **Unverified Email Write**: Create `/users/userA/dailyTasks/task1` with `email_verified: false` -> `PERMISSION_DENIED`.
3. **Identity Spoofing on Create**: User A creates `/users/userA/attendanceRecords/rec1` with `ownerId: "userB"` -> `PERMISSION_DENIED`.
4. **Ghost / Shadow Field Injection**: User A creates `/users/userA/dailyTasks/task1` with extra `isAdmin: true` -> `PERMISSION_DENIED`.
5. **Document ID Poisoning**: Create `/users/userA/students/bad$id..1500chars` -> `PERMISSION_DENIED` by `isValidId()`.
6. **Oversized String / Denial of Wallet**: Create `/users/userA/dailyTasks/task1` with `notes` > 2000 chars or `keywords` array > 25 items -> `PERMISSION_DENIED`.
7. **Arbitrary / Invalid URL Scheme**: Create `/users/userA/dailyTasks/task1` with `downloadUrl: "javascript:alert(1)"` -> `PERMISSION_DENIED`.
8. **Cross-User Storage Path Hijack**: User A creates `/uploadedFiles/file1` with `storagePath: "uploads/userB/secret.pdf"` -> `PERMISSION_DENIED`.
9. **Client Timestamp Forgery**: Create `/users/userA/taskCompletions/tc1` with backdated `createdAt` != `request.time` -> `PERMISSION_DENIED`.
10. **PII / Cross-User Subcollection Leak Read**: User B calls `get` or `list` on `/users/userA/private/info` or `/users/userA/students` -> `PERMISSION_DENIED`.
11. **Unscoped List Query Scraping**: User B calls `list` on `/uploadedFiles` without `where("ownerId", "==", "userB")` -> `PERMISSION_DENIED`.
12. **Immutable Field / Enum Poisoning Update**: User A updates `/users/userA/taskCompletions/tc1` changing `ownerId` or passing invalid `status: "Hacked"` -> `PERMISSION_DENIED`.
