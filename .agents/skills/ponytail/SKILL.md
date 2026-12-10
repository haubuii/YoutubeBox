---
name: ponytail
description: >-
  The 'laziest senior developer' skill. Enforces a 7-step decision ladder to write minimal,
  clean, maintainable code, avoiding unnecessary dependencies and over-engineering while
  strictly protecting security, robustness, and typing.
---

# Ponytail Skill: The Pragmatic Senior Developer Philosophy

> *"The best code is the code you never have to write or maintain."*

## The 7-Step Decision Ladder
Before writing any new function, installing a package, or designing a complex abstraction, step through this hierarchy:

1. **YAGNI (You Aren't Gonna Need It):** Does this feature or abstraction strictly need to exist right now? If not, delete it from scope.
2. **Reuse Existing Logic:** Can we solve this using components, utilities, or patterns already in the codebase?
3. **Standard Library / Language Primitives:** Does TypeScript / JavaScript standard library already provide this? (e.g. native Array methods, `URL`, `fetch`, `crypto`, `Intl`).
4. **Platform Native Capabilities:** Can the host platform (React Native, Browser, OS) handle this without external packages?
5. **Leverage Installed Dependencies:** Can existing packages already installed in `package.json` do the job before adding another package?
6. **One-Liner / Simple Expression:** Can this be solved with a clean, readable one-to-three line expression instead of a 50-line utility?
7. **Minimal Viable Implementation:** If code must be written, write only the minimum lines needed to fulfill the requirements cleanly.

---

## Non-Negotiable Safety Invariants
Being "lazy" about code volume NEVER means compromising on:
- **TypeScript strictness:** No `any` escapes in core logic; define strict types & interfaces.
- **Error Handling & Resilience:** Always handle edge cases (network drops, dead streams, expired URLs).
- **Security:** Never expose secret keys in client bundles, sanitize inputs, enforce authentication checks.
