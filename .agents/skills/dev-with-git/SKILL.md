---
name: dev-with-git
description: Use when starting a project or implementing, fixing, refactoring, verifying, or delivering changes in a Git repository. Covers scoped development, behavior-based checks, and authorized Git operations without assuming a language, framework, or hosting platform.
---

# Dev with Git

Make the requested change easy to verify and review. Follow the current request and repository rules before applying these defaults. A request for analysis or a plan does not authorize implementation; implementation does not by itself authorize a commit or publication.

This skill owns the development and delivery workflow, not code style. For style decisions, use `codestyle`: follow established conventions in an existing project (including new files), and use its language baseline when scaffolding a new project. If it is unavailable, keep existing conventions and confirm any new project-wide rules rather than guessing.

## 1. Establish scope and baseline

- **Existing project:** Read the applicable instructions and contributor docs. Inspect Git status, including staged and unstaged changes, the relevant code and tests, and the project's check commands. Preserve unrelated work and note known baseline failures.
- **New project:** Establish the smallest useful entry point, required constraints, and how it will be run and verified. Reuse the agreed scaffold and add only the setup the deliverable needs. Initialize Git only when requested or part of the agreed setup.
- Define the expected outcome, the affected boundaries, and the evidence that would show it works. Ask about unresolved choices that materially change the behavior, architecture, or compatibility; resolve routine decisions from project context.
- For multi-step work, keep the existing local plan current with decisions, evidence, and the next step. Use the project's planning location if it has one. Do not stage local process notes as deliverables unless requested.
- Before creating or switching branches, read [Git delivery](references/git-delivery.md). If a branch-based workflow applies, establish the task branch before editing.

## 2. Implement in reviewable steps

- **Bug fix:** Trace the symptom through actual inputs, state changes, and outputs. When practical, reproduce it with a focused check that fails for the intended reason; fix the responsible layer rather than hiding the symptom.
- **Feature or scaffold:** Prove a representative end-to-end path before adding breadth. Keep related changes together so reviewers can see one complete outcome.
- **Refactor or rewrite:** Identify what must remain compatible and what is explicitly allowed to change. Reuse existing platform or dependency capabilities. Remove replaced code and update its callers when the change allows it; retain compatibility paths only when needed.
- Keep unrelated cleanup, reformatting, and upgrades out of the change. Keep regression tests with the change they protect. For larger work, split by outcomes that can be understood and verified independently, not by file count. This follows the reviewability principle in Google's [Small CLs](https://google.github.io/eng-practices/review/developer/small-cls.html), not a fixed line limit.

## 3. Verify and deliver

Read [Verification](references/verification.md) when choosing checks. Run focused checks first, then repository-required or risk-appropriate broader checks. Remove task-owned temporary artifacts and recheck anything affected by cleanup.

Review the final diff against the requested outcome, including tests, configuration, and generated artifacts. Follow [Git delivery](references/git-delivery.md) for authorized commits or integration. If neither is authorized, leave the verified changes in the working tree.

Report in the user's language: what changed, what was actually checked and with what result, any remaining limitations, and what happened in Git. Distinguish new failures, known baseline failures, and checks that could not run.
