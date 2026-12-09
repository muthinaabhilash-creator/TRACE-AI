# TRACE AI — Lost & Found Detective Platform

TRACE AI is a full-stack lost-and-found investigation and recovery platform built with **React**, **TypeScript**, **Node.js (Express)**, **Gemini API (`@google/genai`)**, **Firebase Authentication**, **Cloud Firestore**, and **Google Cloud Run**.

## Core Architecture

1. **Multimodal Visual Fingerprinting (`/api/analyze-image`)**: Uses server-side Gemini (`gemini-4-hydrogen`) with strict `responseSchema` JSON validation to extract observable attributes (category, color, shape, visible brand, accessories, distinctive marks) while explicitly separating visual uncertainties (obscured logos, dim lighting, occluded sides).
2. **Explainable Hybrid Matching Engine (`src/shared/matchingEngine.ts`)**: Deterministic scoring across category (20%), visual fingerprint (28%), marks & description (27%), approximate location (13%), and timestamp plausibility (12%). Actively penalizes contradictory unique attributes (brand conflicts, opposing colors, numeric spec conflicts like `32oz` vs `16oz`, opposite-side wear, and impossible chronology). Scores represent attribute alignment only — never ownership probability.
3. **Server-Sealed Private Ownership Verification (`/api/verification/seal`, `/api/verification/evaluate`)**: Owner-only private details are stored in an owner-only Firestore subcollection (`reports/{reportId}/private/verification`) and sealed server-side using **AES-256-GCM** (`VERIFICATION_ENCRYPTION_KEY`). Finders never receive expected answers; blind submissions are evaluated in server memory and signed with HMAC-SHA256.
4. **Controlled Autonomous Recovery Agent (`/api/agent/run`)**: Uses Gemini function calling bound strictly to an allowlist of approved backend tools (`analyze_fingerprint_gaps`, `search_and_rank_candidates`, `request_private_verification`, `update_recovery_stage`). Automatically blocks verification requests on contradicted matches and enforces mutual consent before handoff.
5. **Mutual-Consent Handoff & Admin Moderation (`firestore.rules`)**: Contact exchange documents under `matches/{matchId}/handoff/{participantId}` are strictly blocked by Firestore security rules until BOTH `lostOwnerConsent == true` AND `foundOwnerConsent == true`. Suspicious reports can be flagged and moderated by verified administrators.
6. **Isolated Fictional Demo Sandbox (`src/data/demoCases.ts`)**: Three clearly labelled fictional sample cases (Strong Candidate Match, Contradictory Match, Uncertain Match) run live through the deterministic matching engine completely isolated from Firestore user reports.

## Required Environment Variables

See `.env.example` for the template (never commit real keys):

| Variable | Required | Description |
| :--- | :--- | :--- |
| `GEMINI_API_KEY` | Yes (Server) | Google Gemini API key kept strictly in server environment / Secret Manager. |
| `PORT` | Yes (Cloud Run injects `8080`) | HTTP listen port (`0.0.0.0:$PORT`). Defaults to `3000` locally. |
| `NODE_ENV` | Production | Set to `production` on Cloud Run to serve compiled `dist/` assets. |
| `APP_URL` | Recommended | Public Cloud Run service URL for strict CORS origin allowlisting. |
| `FIREBASE_PROJECT_ID` | Optional | Overrides `projectId` from `firebase-applet-config.json` for ID token verification. |
| `VERIFICATION_ENCRYPTION_KEY` | Strongly Recommended (Production) | 64-char hex (32-byte) AES-256-GCM key for persistent sealed verification envelopes across Cloud Run cold starts and revisions. |
| `ADMIN_EMAILS` | Optional | Comma-separated verified admin emails for server moderation access. |

## Local Development & Testing

```bash
# 1. Install dependencies
npm install

# 2. Copy environment template and configure GEMINI_API_KEY
cp .env.example .env

# 3. Start full-stack Express + Vite dev server (http://0.0.0.0:3000)
npm run dev

# 4. Run automated unit, security rules, and API integration tests
npm test

# 5. Audit Firestore security rules with @firebase/eslint-plugin-security-rules
npm run lint:rules

# 6. Type-check, build, and smoke-test production server
npm run lint
npm run build
NODE_ENV=production PORT=8080 npm start
```

## Google Cloud Run Deployment (Single Service)

```bash
# 1. Authenticate and target your Google Cloud project
gcloud auth login
gcloud config set project YOUR_GCP_PROJECT_ID

# 2. Enable required Google Cloud APIs
gcloud services enable \
  run.googleapis.com \
  cloudbuild.googleapis.com \
  artifactregistry.googleapis.com \
  secretmanager.googleapis.com

# 3. Store secrets securely in Secret Manager
printf '%s' "YOUR_GEMINI_API_KEY" | gcloud secrets create trace-ai-gemini-key --data-file=-
openssl rand -hex 32 | gcloud secrets create trace-ai-verification-key --data-file=-

# 4. Deploy TRACE AI as a single public Cloud Run service (builds via Dockerfile)
gcloud run deploy trace-ai \
  --source . \
  --region us-central1 \
  --allow-unauthenticated \
  --port 8080 \
  --set-env-vars "NODE_ENV=production,FIREBASE_PROJECT_ID=splendid-coyote-c1w5c" \
  --set-secrets "GEMINI_API_KEY=trace-ai-gemini-key:latest,VERIFICATION_ENCRYPTION_KEY=trace-ai-verification-key:latest"

# 5. Capture the live Cloud Run URL and configure APP_URL
SERVICE_URL=$(gcloud run services describe trace-ai --region us-central1 --format='value(status.url)')
gcloud run services update trace-ai \
  --region us-central1 \
  --update-env-vars "APP_URL=${SERVICE_URL}"

# 6. Authorize the Cloud Run domain for Firebase Google Sign-In
# Open Firebase Console -> Authentication -> Settings -> Authorized domains
# Add the hostname from $SERVICE_URL (without https://)

# 7. Verify live endpoints
curl -sf "${SERVICE_URL}/api/health"
curl -sfI "${SERVICE_URL}/"
curl -sfI "${SERVICE_URL}/recovery"
```
