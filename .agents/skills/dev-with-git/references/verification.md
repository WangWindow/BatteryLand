# Verification

Pick checks that can distinguish a correct outcome from the original failure or an incomplete fix. Use the repository's test layout and established commands. Exercise supported interfaces for behavioral claims; do not widen visibility just to reach private implementation.

| Change | Evidence to prefer |
| --- | --- |
| Bug fix | A focused reproduction fails for the reported reason before the fix and passes after it. If automation is impractical, record repeatable steps and the observed result. |
| New feature or project | Exercise the promised entry point with representative input. Check visible output or side effects and relevant error paths, not just compilation. |
| Behavior-preserving refactor | Run checks for the same observable contract before and after, covering the boundaries that moved. |
| UI or interactive flow | Walk the relevant flow, including persistence or lifecycle transitions if affected. A successful build does not verify interaction. |
| Performance | Compare a baseline and the change on representative input under comparable conditions. Report measurements separately from hypotheses. |
| Documentation only | Review content, references, paths, and commands. Do not invent a behavioral test for wording changes. |

## Choose the breadth

- Start with the closest check that can fail for the right reason. Expand to related tests, build, type checking, lint, or CI according to project requirements and the risk of the affected interfaces. A shared API, migration, or dependency change usually needs wider coverage than a local fix.
- For dependency changes, check the actual version and supported platforms; compare relevant behavior before removing a workaround or claiming equivalence.
- Record the exact commands or manual steps and their outcomes. Separate failures caused by the change from pre-existing failures; if the baseline is unknown, say so. Report blocked or skipped checks instead of implying they passed.

## Clean up before handoff

Remove only temporary traces, probes, or disposable fixtures created for this task. Keep required runtime resources, migration files, checked-in fixtures, and useful regression tests. Follow this repository's conventions for generated files, tests, and lockfiles; do not carry ignore rules from another project. Recheck affected behavior if cleanup changes the delivered result.
