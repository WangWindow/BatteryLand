# C#

Use Microsoft's [.NET coding conventions](https://learn.microsoft.com/en-us/dotnet/csharp/fundamentals/coding-style/coding-conventions) and [identifier naming guidance](https://learn.microsoft.com/en-us/dotnet/csharp/fundamentals/coding-style/identifier-names). In existing projects, keep the applicable `.editorconfig` and analyzer settings.

- Use four-space indentation and Allman braces as the baseline. Do not treat the line width used for Microsoft documentation samples as a general application rule.
- Use `PascalCase` for types and public members, `camelCase` for ordinary parameters and locals, and an `I` prefix for interfaces. Follow Microsoft's naming guidance and the project's analyzer rules for fields and other special cases.
- Use XML doc comments (`///`) for public types and members. Describe the API in `<summary>`; use `<param>`, `<returns>`, `<exception>`, and `<remarks>` when they add information. Use `<inheritdoc/>` for unchanged inherited contracts where supported.
- Use ordinary `//` comments for file or module context when useful and for non-obvious implementation decisions. Document meaningful member units, invariants, and ownership rather than restating the field name.
