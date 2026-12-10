---
name: mem0
description: >-
  Long-term persistent context and memory layer for multi-agent software development.
  Maintains project conventions, decisions, technical invariants, and milestone progress.
---

# Mem0 Skill: Persistent Project Context & Memory

## Memory Categories
1. **Semantic Memory (Core Invariants & Configs):**
   - Supabase project URL & public keys.
   - Clean Architecture directory structure (`/src/screens`, `/src/components`, `/src/services`, `/src/hooks`, `/src/types`).
   - YouTube audio stream strategy (custom `yt-dlp` API server, no Google API keys).
   - Realtime multi-device sync table (`playback_sessions`).
2. **Episodic Memory (Completed Milestones & Decisions):**
   - Records past decisions, rationale for chosen audio libraries (`expo-av`), and resolved bugs.
3. **Procedural Memory (Agent Workflows):**
   - How tasks flow from Architect $\rightarrow$ Dev Subagents $\rightarrow$ QA Reviewer $\rightarrow$ Verification.
