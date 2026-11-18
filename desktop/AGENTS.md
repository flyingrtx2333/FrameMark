# FrameMark Desktop

This directory is the desktop module of the FrameMark repository. The project goal is to develop the FrameMark desktop client for macOS and Windows, with local projects, scripts, assets, storyboards, generation and editing. Use 帧章 as the user-facing Chinese app name, FrameMark as the English brand and technical identity, and share brand assets with iOS. Keep desktop data separate from iOS data; cross-device synchronization is not implemented.

Use the existing Vue UI and styles. Keep all user projects and media local. Never commit credentials, local data, installers or acceptance screenshots. Bind the local server to 127.0.0.1 only; keep Electron nodeIntegration off, contextIsolation and sandbox on. Run npm test and npm run build before a release. macOS and Windows packages require separate runtime verification; do not call a cross-built Windows installer Windows-tested.
