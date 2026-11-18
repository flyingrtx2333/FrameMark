# Repository Guidelines

## Project Structure & Module Organization

FrameMark includes an iOS app with an Xcode project in `FrameMark.xcodeproj` and a desktop client in `desktop/`. The current desktop development goal is to build the FrameMark desktop client for macOS and Windows. Desktop-specific instructions are in `desktop/AGENTS.md`; run its npm commands from `desktop/`. App entry points and screens live in `FrameMark/App` and `FrameMark/Features`; shared state, persistence, and media logic live in `FrameMark/Core`, with data types in `FrameMark/Models`. Localized strings are in the `*.lproj` folders, images in `FrameMark/Assets.xcassets`, and the Live Activity target in `FrameMarkLiveActivity`. Swift regression tests are under `Tests/FrameMarkCoreTests`; repository tooling tests are under `Tests/Python`. Design notes and release instructions live in `design/`, `docs/`, and `TESTFLIGHT.md`.

## Build, Test, and Development Commands

- Open `FrameMark.xcodeproj` in Xcode to run the `FrameMark` scheme on an iOS simulator.
- `swift test --scratch-path build/swift-tests` runs the isolated `FrameMarkCore` regression suite defined in `Package.swift`.
- `python3 -B -m unittest discover -s Tests/Python -v` runs repository tooling tests.
- `rtk proxy python3 -B scripts/verify.py` runs the project's combined checks and writes reports to `build/verification/`. Add `--configuration Debug` or `--configuration Release` to include a simulator build.

## Coding Style & Naming Conventions

Use four spaces for Swift and Python indentation. Follow existing Swift naming: `UpperCamelCase` for types and `lowerCamelCase` for properties and functions. Keep screen-specific code under its feature folder and reusable behavior in `Core` or `Features/Shared`. Name Swift test files `*Tests.swift` and Python tests `test_*.py`. No repository-wide formatter or linter is configured; keep changes consistent with neighboring files and check whitespace with `git diff --check`.

## Testing Guidelines

Add regression tests for changed persistence, generation, and media behavior. `Package.swift` selects portable core sources for offline tests; changes to app-only UIKit or Live Activity code also need an Xcode build. Run the verification script before a pull request. Simulator checks do not establish real-device performance or background scheduling behavior.

## Commit & Pull Request Guidelines

Recent commits use prefixes such as `feat:`, `fix:`, `test:`, `docs:`, `ci:`, and `chore:` followed by a short imperative summary. Keep each commit focused. Pull requests should describe the behavior changed, link the relevant issue, report verification performed, and include screenshots or recordings for visible UI changes. Do not run `scripts/release_testflight.sh` as a routine check: it changes the build number, commits, and uploads a release.
