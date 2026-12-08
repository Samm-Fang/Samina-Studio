# Repository Guidelines

## Scope

Lumina Studio is a Python + React/TypeScript multi-material FDM color workflow built around `api/` + `api_server.py` + `frontend/` (FastAPI `:8000` + Vite `:4174`).

- `core/`: conversion logic and the S01–S12 pipeline coordinated by `core/pipeline/coordinator.py`.
- `api/`: validation, sessions, file lifecycle, and worker orchestration.
- `frontend/src/`: React, TypeScript, Zustand, and Three.js; `electron/`: desktop host.
- `machine_registry/`, `assets/`, `lut-preset/`: device and runtime data; native 3MF configuration comes from FatCat.

## Working on Changes

- Samina project refactor requirements and acceptance IDs live in `plan.md`; current execution evidence lives in `docs/samina-refactor-progress.md`. Preserve the editor receipt and SVG coordinate contracts during migration. A passing geometry baseline does not establish slicer correctness or completion of the multi-object workflow.

- Follow the current user's language and requested format. Comments, documentation, commit bodies, and PR descriptions do not require bilingual text.
- Ordinary work does not require spreadsheet registration, a PRD, an issue, fixed triage labels, or a separate review round. Use `.scratch/` for useful local notes and GitHub Issues when requested.
- Historical plans and reports describe past work; their team procedures, maintainer names, and old workspace paths are not requirements for a new task. Read relevant background through [CONTEXT-MAP.md](CONTEXT-MAP.md).
- Keep changes focused and preserve public API signatures and behavior during refactors. Prefer existing code, canonical enums/config, and small helpers with actual callers; avoid unused infrastructure.
- Use descriptive names and explicit Python type hints. Prefer NumPy/vectorized operations in hot paths.
- Read, edit, and save text as UTF-8; prefer `apply_patch` and re-read changed non-ASCII text to catch encoding damage.

## Shared Workspace: Codex and Antigravity Gemini

- Samm has authorized both collaborators to use the same working directory and Git branch. The exact location, current assignments, and handoff state are in `plan.md` section 0.4. Use that checkout; do not switch branches or create another implementation worktree for this collaboration without a new user instruction.
- Antigravity leads implementation, verification, and routine topic-branch delivery across the full plan. Codex joins for requested independent reviews, integration issues, or specific tasks. Coordinate ownership by task and file. The current workspace and handoff are in `plan.md` section 0.4.
- Before starting or resuming, read this file and the plan, then inspect `git status --short --branch`, HEAD, the working diff, and the staged diff. Uncommitted and untracked files may belong to the other collaborator or a sub-agent. Preserve them and re-read files changed since your last observation.
- Register the task and exact files in the plan's coordination table before editing; take an unclaimed task autonomously. Hand off overlapping files before writing them, and coordinate shared API/schema changes with affected callers. Apply these rules to sub-agents too. The table is a handoff record, not a filesystem lock: do not edit the same file concurrently, even different sections of a plan, translation file, or test. If another writer changes a file, read the new diff and preserve its intent. Resolve routine ownership with the collaborator; ask Samm only when the actual action warrants it.
- The Git index is shared. Antigravity is the default staging and commit coordinator for ongoing work. Sub-agents leave their changes unstaged and provide file lists plus verification evidence. Transfer coordination explicitly when needed. Only one coordinator operates the index at a time. Stage explicit owned paths or reviewed hunks, inspect the complete staged diff, and commit verified independent steps regularly. Do not sweep unrelated changes into a commit with `git add .` or `git add -A`. Local commit permission does not authorize a push or release.
- Do not reset, clean, stash, discard, or amend another collaborator's work to obtain a clean checkout. Do not remove an `index.lock` solely because it exists; first establish whether its owning Git operation is still active. A changed HEAD is expected on this shared branch: inspect the new commits before continuing.
- Before starting or stopping API/Vite/browser processes, inspect the actual listener/process state and coordinate the current owner. Reuse a healthy service when suitable; restart only after checking ownership, ongoing validation, and the code version needed. Record the port, process/session identity, and outcome. Stop only task-owned processes; avoid broad kill/restart commands while sharing the workspace. Use separate browser profiles and distinct report/temp paths per task.
- Keep requirement changes in `plan.md` and actual commands, artifacts, failures, skips, and limits in `docs/samina-refactor-progress.md`; serialize writes to shared documents. A handoff states its files, contract changes, checks actually run, remaining work, and whether its file ownership is released. Do not report the other collaborator's proposed work or historical checks as newly completed verification.
- Codex detail/browser sub-agents use GPT-6.1 Sol with high reasoning as requested by Samm, never ultra. Gemini runs through Antigravity; record the actual model variant if supplied, otherwise state that its exact version is unknown.

## Pull Requests and AI Assistance

- Use the [PR template](.github/PULL_REQUEST_TEMPLATE.md). Explain the problem, the resulting behavior, and the checks actually run. Keep routine descriptions short; include more detail when needed to assess correctness or risk.
- Every PR must state whether AI was used. This includes help with investigation, implementation, tests, documentation, translation, review, or the PR description itself. If no AI was used, write `None` in the AI assistance section.
- When AI was used, name each actual model and the tool used to access it. A tool or provider name alone (such as Codex, ChatGPT, or Copilot) is not a model identity. Use the identity supplied by the runtime or contributor; if the exact model or variant is unavailable, say `Unknown (via <tool>)` or identify the known model family and state that the exact variant is unknown. Do not guess.
- Describe each model's role concretely: for example, investigating the failure, implementing a named fix, writing regression tests, reviewing the diff, or drafting the description. Distinguish AI assistance from work checked by the contributor.
- Explain how the AI-assisted output was verified. Report actual commands, manual checks, outcomes, and any checks not run; an AI review alone is not evidence that the change works. Refer to the Validation section rather than repeating test logs.
- An agent drafting or updating a PR must fill in this disclosure for its own contribution and other known AI contributions. Keep it accurate as the scope changes. Do not invent another model's identity, a human review, or a passing test. Do not include private prompts or chat transcripts.
- The person submitting the PR remains responsible for understanding and reviewing the full diff, checking the result, and responding to review. Maintainers may request missing disclosure or verification before proceeding with review.

## Architecture and Data

- Keep reusable business logic in `core/`, validation/session handling/error translation in API routes, and CPU-heavy work in workers. Worker entry points must be top-level and picklable; pass scalars and file paths across processes.
- Raise domain errors in `core/`, not `HTTPException`; map them at API boundaries through `api.errors.to_http_exception()`. Keep broad catches at explicit boundaries.
- Validate uploads, LUT/mode compatibility, coordinates, required session/cache keys, and optional dependencies with actionable errors. Use timeouts for external operations and preserve optional-feature fallbacks.
- Register temporary files for cleanup, preserve state before destructive cache mutations, and prevent stale preview/download caching. `user_settings.json` may be missing or partial.
- Final downloads (`.3mf`, `.zip`, recipes, share cards) must survive source-session closure until their TTL expires; preview/cache files may remain session-bound.

## Frontend

- Follow [DESIGN.md](DESIGN.md) and the MD3 semantic token system in `frontend/src/index.css` for light/dark appearance.
- **Visual Tokens & Color Discipline**:
  - Use Whisper-Warm Gray MD3 tonal surfaces (`--md-surface*`, `--md-outline-variant`, `--md-on-surface*`) with independent light and dark mappings.
  - Reserve Brand Crimson (`--md-primary`) strictly for the brand mark and primary commit CTAs (`Button variant="primary"` / `.action-control-primary`); use Dusty Rose tonal tokens (`--md-pink`, `--md-primary-container`) for active navigation pills, segmented switches, selected cards, and tonal buttons.
  - Do not introduce legacy blue accent utilities (`bg-blue-*`, `text-blue-*`, `bg-sky-*`) outside explicit slicer brand buttons (`SlicerSelector`) or semantic status tokens, and avoid muted gray text on colored/tinted backgrounds (`gray-on-color`).
  - **Artwork Color Immunity**: light/dark theme switching must only restyle UI chrome; never invert, dim, or color-shift source artwork, filament swatches, or predicted print colors.
  - Maintain flat MD3 tonal hierarchy (at most one bordered card level per surface, zero decorative drop shadows). Because `index.css` globally suppresses `box-shadow` on `shadow-*` classes, keep `shadow-*` off interactive controls so Tailwind `ring-*` focus indicators are not stripped; prefer `outline` / `--focus-ring` focus-visible styles.
- **Layout, Viewport & Information Density**:
  - Keep the desktop app shell locked to `100dvh` with zero outer page scroll (`min-h-0` on flex/grid containers, internal scroll areas with `overscroll-behavior: contain`).
  - Keep regular UI strings in `frontend/src/i18n/translations.ts` with synchronized supported languages. Put low-frequency explanations in shared `HelpDot` / `WikiTooltip` / `HeaderTooltip` instead of native `title` tooltips or filler prose; keep blocking errors and active constraints visible inline.
  - Workbench right inspector preserves the 5-tab layout (`基础` / `高级` / `颜色` / `配置` / `预览`) with `全局设置` / `对象设置` scope switching. The `配置` tab uses hairline dividers and flat tonal wells (`ExportPresetsPanel`), where `backing_infill_density` (default `96%`) and 3MF Backing Process overrides live under the process preset; `separate_backing` defaults to `true` in `useConverterStore`.
- **Unified Motion & Animation Guidelines**:
  - Source all CSS timing and easing from `frontend/src/index.css` (`--motion-ease-standard: cubic-bezier(0.2, 0, 0, 1)`, `--motion-ease-exit: cubic-bezier(0.4, 0, 1, 1)`, `--motion-duration-press: 90ms`, `--motion-duration-fast: 120ms`, `--motion-duration-normal: 150ms`, `--motion-duration-panel: 160ms`) and all Framer Motion transitions from `frontend/src/utils/motion.ts` (`MD3_EASE_STANDARD`, `MD3_PILL_SPRING`, `MD3_POPOVER_TRANSITION`, `MD3_PANEL_TRANSITION`).
  - Keep motion purposeful and snappy (90–160ms for micro-interactions, popovers, tab/panel reveals, and modal dialogs; never exceed 250ms for routine UI feedback). Never use bounce or elastic easing curves, and never add decorative page-load choreography.
  - Use Framer Motion `layoutId` with `MD3_PILL_SPRING` for sliding indicators on navigation tabs, segmented switches, inspector tabs, and filter pill bars.
  - Reuse shared CSS entrance utilities (`.md3-pop-in`, `.md3-reveal`, `.md3-fade-in`, `.md3-badge-in`) and rely on the global `[role="dialog"][aria-modal="true"]` entrance rule for modal dialogs instead of per-modal ad-hoc animations.
  - Avoid animating layout-driving properties (`width`, `height`, `top`, `left`) casually; never scale or transform `<img>` elements on hover (indicate hover on image containers via border or surface tint instead).
  - Respect `@media (prefers-reduced-motion: reduce)` for entrance and press micro-animations while preserving functional feedback choreography documented in `DESIGN.md` (`TransientBanner` exit collapse, `DisclosureChevron`, selection marching ants).
- **State, Persistence & Contracts**:
  - Keep resource URLs relative in state/domain logic. Components handle presentation and local interaction; API clients and Zustand stores handle orchestration.
  - Use fine-grained Zustand selectors, explicit async request snapshots with epoch/generation guards, single-step undo commits on gesture end, and deterministic `URL.revokeObjectURL` cleanup.
  - Preserve settings persistence and best-effort backend sync.
  - New modes, parameters, printers, or slicers must update their relevant validation, UI, translations, and persisted settings together.
  - Image-conversion parameters must round-trip through share-card schema/export/import and relevant tests.

## Converter Contracts

- LUT changes must preserve all supported formats (`.npy`, keyed `.json`, `.npz`, `.msgpack`) and their RGB, metadata, palette, color mode, base channel, layer order, and recipe stacks.
- Placeholder/all-Air stacks are missing recipes. Standard-size LUTs (`32`, `1024`, `1296`, `2468`, `2738`) must rebuild absent/placeholder recipes while preserving real keyed JSON recipes.
- Canonicalize color-mode aliases consistently across loading, extraction, API validation, preview, and generation.
- Preserve material identity through source selection, mesh metadata, auxiliary meshes, and slicer templates. Do not infer all slots from template row 0 or assume base channel 0/English palette names.
- Cover the raster, vector/native SVG, LUT-backed, and material-archive paths affected by a change; unsupported combinations need a deterministic API error.
- Derive irregular/transparent image outlines from alpha or color geometry, not backing meshes altered by magnet cavities or auxiliary parts.
- Before changing bug-report assembly, attachments, cleanup, or captured conversion parameters, read [bug-report-reproducibility.md](docs/bug-report-reproducibility.md) and preserve ticket-based reproduction.
- Before editing announcements or their history semantics, read [announcement-maintenance.md](docs/announcement-maintenance.md); announcement text keeps the product's supported languages.

### Material-archive color matching

- Preserve the black/white gradient-card workflow, the archive schema and the meanings of existing `E`, `k`, and `C0` parameters. The color-matching optimization does not authorize calibration/model migrations or a guessed TD-to-`k` conversion.
- Predict every accepted recipe with the unchanged canonical forward model, actual layer height, white/black optical substrate and Bottom-to-Top layer order. Dynamic matching scores the full padded print stack; lock its backing prefix during refinement.
- Perceptual refinement uses CIEDE2000 and may only accept a strict improvement over the original match. Explicit hue protection must also remain no worse. Fixed solver diagnostics retain their existing CIE76 field meaning.
- Dynamic layer-cap results remain cumulative and non-increasing in error. Choose the shortest option within the configured tolerance, with the original selected error as an additional ceiling. Do not label bounded local search as a global optimum over all recipes.
- Result-preserving candidate optimizations must retain canonical material mapping, pinned rows, first-appearance RGB order, shortest-depth tie breaking and maximum-depth reachability. Keep existing optical candidate caches compatible when their contents have not changed.
- Refinement reuse must be bounded and keyed by actual ordered `E/k`, targets, starting recipes, layer height, substrate, locked padding and hue settings. Return independent arrays; names/display colors alone cannot identify optical inputs.
- Run the material, P03 raster, native vector, dynamic catalog and Stage A tests. Use `scripts/benchmark_material_matching.py` against the original and changed checkouts with identical parameters; record target/candidate fingerprints, per-target error, cold and warm latency. Model-generated targets measure search error, not physical print accuracy. See the scoped implementation record in section 25 of [plan.md](plan.md).

## Logging

- Use `from api.structured_logging import get_logger` with specific `extra={"event": "<snake_case>", ...}` fields on API/worker paths, rather than business `print(...)` or tagged message prefixes.
- WARNING/ERROR records need actionable context; routine progress belongs at DEBUG. Keep pipeline `*_init` → `*_done` / `*_failed` events.
- Child processes inherit `LUMINA_LOG_PATH` and `LUMINA_LOG_INIT_BY_PARENT=1`; file logs remain JSON Lines.
- Logging usage and checks are described in [logging-guide.md](docs/logging-guide.md). Update relevant checks for actual logging changes; do not add event inventories, frozen count baselines, or governance procedures.

## Setup and Checks

- Use Python 3.12 for the current native SVG dependency. Install backend dependencies with `python -m pip install -r requirements.txt`; native 3MF setup is in [desktop-electron.md](docs/desktop-electron.md).
- Tests additionally need `python -m pip install -r requirements-dev.txt`. PostgreSQL is optional and uses `api/requirements-postgres.txt`; ordinary local runs do not need a database.
- Use pnpm, pinned by `packageManager`, for `frontend/` and `electron/`; enable it with `corepack enable`. Do not use npm/yarn.
- Start with `python api_server.py` or `python start_all.py`; frontend development uses `pnpm dev`.
- Backend tests use pytest/Hypothesis; all backend files named `test_*.py` are collected, including integration tests. Frontend tests use Vitest/fast-check.
- Test real behavior and known failure paths, not copies of implementation, helper existence, or arbitrary test-count targets. Use existing regression coverage and add focused tests for meaningful gaps; documentation-only changes need no new runtime tests.
- Run relevant tests for the change. Use `python scripts/run_smoke_tests.py` for a smoke gate and `python scripts/run_full_tests.py` when full regression is requested or needed by the affected behavior.
- Run non-watch frontend tests through `python scripts/run_vitest.py <args>`; frontend build/lint use `pnpm build` / `pnpm lint` from `frontend/`.
- Session cleanup, download URLs, or generate-response changes need regression coverage that fetches the final download after closing/switching its source session.
- Logging/exception changes need `python -m pytest tests/test_api_errors_unit.py tests/test_structured_logging_unit.py tests/test_logger_unit.py -v` and the relevant `log_quality_check.py` workflow; use `--mode full` for full logging validation.
- For performance changes, use `scripts/profile_stage3.py` + `scripts/check_perf_regression.py` with reproducible warm runs. Do not manufacture a new historical baseline from current outputs.

## Git and Local Processes

- Keep secrets, machine-local settings, generated caches, logs, and transient artifacts out of commits. Use Conventional Commits for titles; no fixed language order is required.
- Preserve unrelated dirty work. Before destructive Git operations, save an external backup including untracked files; do not rely on stash alone. Execute and verify such operations separately; get agreement before overwriting someone else's work.
- When publishing changes, use a fresh topic branch named `<author>/<type>/<description>`: the contributor's GitHub handle, a Conventional Commits type, and a short kebab-case description (for example `MIn/feat/studio-startup-animation`). Use the contributor's handle rather than a tool or agent name. Target `main` for public `Lumina-Layers` PRs and `dev-refactor` for private `Lumina-studio` PRs, unless a maintainer explicitly specifies another target. Never push or force-push directly to `dev-refactor` or `main`; use `--force-with-lease` for any necessary topic-branch force-push.
- Stop long-running processes started by the task unless the user wants them kept running. Use the project wrappers (`start_all.py --kill`, `scripts/run_vitest.py`) where appropriate, check for leftovers, and leave unrelated processes alone.
