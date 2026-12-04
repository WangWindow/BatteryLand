# Python

Use the [Google Python Style Guide](https://google.github.io/styleguide/pyguide.html). Its baseline uses four spaces and an 80-character line limit with documented exceptions. If the project configures a different formatter or width, follow that configuration.

- Use `snake_case` for modules, variables, functions, and methods; use `CapWords` for classes and `UPPER_CASE` for module constants. Follow the guide's import grouping.
- Use triple-double-quoted docstrings. Start modules with a summary of purpose and usage; omit a test module's docstring when it adds nothing.
- Document classes and their public data attributes with `Attributes:` where relevant. Document properties at their definitions.
- Document public or nontrivial functions and methods. Use `Args:`, `Returns:` (or `Yields:`), and `Raises:` when needed to describe the contract. Mention input mutation when callers need to know.
- Use `#` comments for the rationale behind non-obvious implementation details.
