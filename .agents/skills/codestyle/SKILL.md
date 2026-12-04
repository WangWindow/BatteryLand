---
name: codestyle
description: Use when creating a project or writing, reviewing, formatting, or documenting C++, C#, TypeScript, JavaScript, Python, or Rust code. Preserve existing project style, and use the language baseline when establishing a new one.
---

# Code Style

Keep formatting, naming, and comments consistent within the relevant project or component. This skill governs source style; `dev-with-git` governs development, verification, and authorized Git operations.

## Choose the applicable style

1. **Current request:** Follow explicit style instructions within their scope. If they conflict with enforced project rules, flag the conflict before changing tooling or expanding the diff.
2. **Existing project:** Follow the instructions, formatter and linter configuration, and CI checks that apply to the component. Use nearby maintained code for choices those rules leave open. A new file or feature in an existing project follows the same conventions. Use the language baseline only where the project is silent; do not replace settings or reformat unrelated code. If project rules conflict and ownership is unclear, flag the conflict rather than choosing a new rule.
3. **New project:** Start with the applicable language baseline below. Where setup is in scope, align the scaffold and its formatter or linter settings with that baseline before adding source files; preserve any explicitly required template or framework constraints. Use one consistent set of rules for each language, rather than layering competing tools or presets.

Do not infer personal preferences from a tool default, sample file, or upstream example. Where neither the project nor the chosen baseline settles a choice, ask before making it a project-wide rule. Do not block a local edit on a choice that can follow nearby code.

## Read the relevant reference

| Language | Baseline |
| --- | --- |
| [C++](references/cpp.md) | Microsoft-style formatting |
| [C#](references/csharp.md) | Microsoft .NET conventions |
| [TypeScript / JavaScript](references/typescript-javascript.md) | Google guides for the respective language |
| [Python](references/python.md) | Google Python Style Guide |
| [Rust](references/rust.md) | rustfmt and Rust API Guidelines |

Use the [Google Style Guides](https://google.github.io/styleguide/) for the languages listed with a Google baseline. Do not use another guide to silently fill in unsettled Microsoft or Rust preferences.

## Write and review

- Read [Comments and API documentation](references/comments.md). Write comments and API documentation in English by default; follow explicit or established project language requirements.
- Keep style changes focused. Do not change behavior or rename a public API merely to make it match a default.
- Run the project's applicable formatting and lint checks on the changed scope where possible. Review the diff for unrelated formatting, mixed conventions, and comments that no longer match the code.
