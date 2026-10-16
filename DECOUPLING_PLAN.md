# Decoupling Plan — MaggotClaw Suite

This plan describes the architectural separation of the **MaggotClaw Reader** and **Voice Companion** into standalone binaries within the same suite.

## 1. Modular Architecture (Shared Foundation)
We will move shared logic from `src/` to `shared/`.
- `shared/types.ts`: Core data structures.
- `shared/storage.ts`: Persistence logic.
- `shared/mcp.ts`: Shared communication layer.
- `shared/permissions.ts`: Access control.

## 2. Refactor Implementation
- **Reader App (`/src-reader`):** 
    - Remains the primary interface for content.
    - Removes all `TalkScreen`, `desktop_companion.rs`, and native speech references.
- **Companion App (`/src-companion`):**
    - New dedicated Tauri project (or secondary window).
    - Contains only `TalkScreen`, `nativeSpeech`, `desktopConversation`, `voiceSettings`.
    - Communicates with the Reader/Main App via Tauri IPC or local socket events.

## 3. Deployment
- Unified installer creates `maggotclaw-reader.exe` and `maggotclaw-companion.exe`.
- Companion bar floats as a separate process, enhancing stability (if the Reader crashes, the Companion keeps listening/typing).

## 4. Risks & Verification
- **UIA Integrity:** The `desktop_companion.rs` must maintain the same UIA access handles to the IDE chat.
- **Microphone Routing:** Verify `WindowsDictation.cs` behavior in the new process isolation.
- **Performance:** Ensure IPC overhead for "Talk" events does not introduce latency.

---
**Status:** SUPERSEDED 2026-10-13. The owner chose the two-repo model instead (one program, one repo, one installer) - see `instar Blueprint.md` section 6. Kept for history; do not build from this plan.
