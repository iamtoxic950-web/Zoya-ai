# NEC

Open-source, local-first personal voice assistant that runs on phones (Android APK), tablets, browsers, and desktops — with **no login or signup required**.

## Features

- **Zero Login / Local-First Privacy**: Memories, chat history, reminders, and settings are stored strictly on each user's own device (browser `localStorage` + private app storage backup on Android APK). Export/import JSON backups anytime from Settings.
- **Real-Time Voice + White Planet UI**: Opens directly to the living white planet in deep space with state-reactive bubble waves (idle, listening, thinking, speaking). Tap once to activate.
- **Cross-Device Optimization**: Automatically adapts rendering quality (resolution, particle count, mesh detail, bloom, and camera framing) for low-end phones, high-end smartphones, tablets, and desktops. Respects `prefers-reduced-motion`.
- **Direct MacroDroid Pairing (Android APK)**: Pair NEC with MacroDroid via **Settings → MacroDroid Pairing** to trigger permitted safe phone actions (`OPEN_APP`, `OPEN_URL`, `OPEN_SETTINGS`, `SET_VOLUME`, `SET_BRIGHTNESS`, `PLAY_MEDIA`, `PAUSE_MEDIA`, `TOGGLE_FLASHLIGHT`, `CREATE_REMINDER`, `READ_NOTIFICATION_STATUS`, `GET_BATTERY_STATUS`).

## Pairing MacroDroid

1. Install **MacroDroid** on Android and open **NEC → Menu → Settings → MacroDroid Pairing**.
2. In MacroDroid, create a Macro with Trigger → **Connectivity → Intent Received** and paste action:
   `com.zoya.app.ACTION_MACRODROID_COMMAND`
3. Read extras `action`, `target`, `value`, and `text` in your macro, then tap **Test Connection** inside NEC.

## Building & Self-Hosting

1. Copy `.env.example` to `.env` and configure your server-side `GEMINI_API_KEY` (never put secret keys in the Android APK).
2. Run locally or deploy the Node/Express server (`server.ts`):
   ```bash
   npm install
   npm run build
   npm start
   ```
3. For Android APK builds, set `VITE_API_URL` to your deployed HTTPS backend URL and build using Capacitor / GitHub Actions (`.github/workflows/android.yml`):
   ```bash
   npm run build
   npx cap sync android
   cd android && ./gradlew assembleDebug
   ```
