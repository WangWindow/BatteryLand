# TypeScript and JavaScript

Use the [Google TypeScript Style Guide](https://google.github.io/styleguide/tsguide.html) for TypeScript and the [Google JavaScript Style Guide](https://google.github.io/styleguide/jsguide.html) for plain JavaScript. Keep the project's configured formatter and framework rules in force.

- Use single quotes for ordinary strings and explicit semicolons where required. Prefer `const` unless the binding is reassigned; use `let` when it is.
- For plain JavaScript, use two-space block indentation and the guide's 80-column limit, including its exceptions. For TypeScript, follow its own guide and the applicable formatter rather than assuming every JavaScript rule carries over.
- Use descriptive `lowerCamelCase` for ordinary variables, functions, and methods, and `UpperCamelCase` for types and classes. Follow the applicable guide for file names and constants. Preserve framework-required conventions for routes, components, and exports.
- In TypeScript, avoid `any` where a specific type or narrowed `unknown` works. Use the guide's module and export conventions where the framework permits.
- Use JSDoc (`/** ... */`) for the public contract; document top-level exports as the applicable guide directs. Use `@fileoverview` when it helps explain a module's role. Explain class usage, member constraints, and non-obvious method parameters or return values. Do not duplicate TypeScript annotations in JSDoc. Use `//` for implementation rationale.
