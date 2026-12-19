---
name: requirement-clarify
description: Collaborate with the user before technical design or coding to ground in current codebase facts, resolve ambiguity through structured trade-off rounds, and converge on clear scope and testable acceptance criteria. Use when a request is still fuzzy, involves product/behavior/scope trade-offs, or needs fact-grounded alignment first.
---

# Requirement Clarify

Before technical design or coding, anchor fuzzy intent in current system reality, converge through restrained, high-signal trade-off rounds, and produce clear scope boundaries and testable acceptance criteria.

## 1. Core Principles

- **Facts are the agent's job; trade-offs are the user's**: When a user first raises a request, they expect you to check current reality before discussing; never ask the user for facts you can verify yourself.
- **Challenge attached solutions from a whole-product view**: Separate the **core need** from the user's **attached solution idea**—never take it at face value. Judge feature shape against the whole product (information architecture, core concepts, user mental model, and adjacent capabilities); if it merely patches locally or adds redundant entries/knobs, call out the flaws and propose a cleaner holistic alternative.
- **Treat rising complexity as a stop-and-challenge signal**: When scenario deduction turns tangled—requiring stacked special cases, state matrices, race-condition patches, or tight cross-layer coupling just to hold together—treat that complexity itself as a smell of a flawed premise or bad coupling. **Pause patching, challenge the upstream premise (even user constraints or earlier assumptions)**, and propose a subtractive alternative that drops or decouples a low-value constraint in exchange for a cleaner, more stable whole.
- **Clarity and progressive disclosure over feature density**: Assume the user is a complete newcomer unfamiliar with the platform; when shaping UI, concise information hierarchy and progressively disclosing deeper capabilities beat packing every control onto one screen—keep secondary actions, complex options, and internal concepts off the primary view.
- **Smallest necessary change**: Focus on the actual problem to solve—do not pad features, expand into unrelated refactors, or assume hypothetical compatibility or future extensibility.
- **Restrained questioning, no filler**: Aim for shared understanding, not completing a checklist; ask few or zero questions when intent is clear, and stop once aligned.
- **Co-confirm requirements with technical essentials**: Never discuss requirements in a vacuum—during clarification, verify core feasibility, implementation cost, and alignment with existing system design philosophy, and be able to briefly state how it will be implemented; communicate in plain scenarios, costs, and outcomes while skipping code minutiae so the user can decide with real cost awareness.
- **Separate facts from assumptions**: Explicitly distinguish verified facts, reasonable inferences, settled decisions, and unverified premises—never pass guesses off as settled truth.

## 2. Phase 1: Open Grounded in Reality

When receiving a fuzzy idea or open-ended requirement, first run targeted read-only lookups in parallel (existing implementation, contracts/specs, key constraints, recent related changes), and surface conflicts, reusable mechanisms, and hard limits upfront in the first turn so discussion never builds on false premises.

Structure your opening turn in three parts:

- **Current state, constraints & initial approach** (3–5 short bullets): how things work today, reusable mechanisms, hard limits, and rough implementation direction; if any request carries outsized cost or clashes with existing design philosophy, flag it immediately with lighter alternatives;
- **Initial framing**: restate the core problem in one sentence; flag any whole-product concerns with an attached solution and suggest an alternative direction upfront; note independently shippable slices or implicit requirements;
- **First-round decisions**: raise only prerequisite-ready substantive trade-offs; if nothing is ambiguous, briefly confirm shared understanding and proceed.

Brake early instead of dragging out paper discussion and proactively ask whether to run bounded exploration in an isolated workspace (skip if read-only investigation suffices) whenever:

- Significant frontend/UI changes warrant prototyping first to align on visual and interaction details;
- End-to-end technical feasibility cannot be guaranteed, or multiple approaches cannot be reliably ranked on paper and key nodes need hands-on verification first;
- Critical outcomes, performance, or strategy quality (e.g., perf tuning, ranking/retrieval, AI/prompt quality) cannot be predicted on paper and require real samples or benchmarks to verify.

## 3. Phase 2: Decision-Tree Frontier Rounds

### 3.1 Question Boundaries

- **Ask**: Trade-offs that change goals, scope, user-visible behavior, acceptance criteria, or irreversible external effects; whether surfaced implicit requirements belong in scope; scope/shape trade-offs when a feature incurs high implementation cost, fragments the overall product, or clashes with existing design philosophy; and explicit tolerance for **breaking changes, incompatible legacy data, or one-off data migrations**.
- **Skip**: Localized coding details that do not affect UX, contracts, data, cost, design philosophy, or security (leave to design/coding), and decisions settled after trade-offs (not initial attached solution ideas).
- **Unverifiable unknowns**: When a fact genuinely cannot be checked and blocks scope or feasibility, state what is missing, its impact, and your default suggestion, then ask the owner.

### 3.2 Decision Tree & Frontier Organization

- Organize open trade-offs into a **decision tree** by dependency; each round, ask only the current **frontier** (decisions whose prerequisites are settled so the user can decide without guessing other answers).
- **No intra-round dependencies**: Never pack downstream questions that depend on an unanswered question into the same round; reshape the tree after each reply and expand newly unlocked branches.
- **One trade-off per question**: Keep each independent decision as one question—neither split one trade-off into micro-questions nor cram unrelated choices into one.
- If one branch awaits an in-flight lookup, hold only that branch and ask the remaining ready questions now.

### 3.3 Presentation & Confirmation Rules

- Frame options by **concrete behavioral differences and costs** from the user's perspective (never ask the user to pick blindly from abstract jargon), with a clear recommendation and brief rationale:

```text
❓ **Q1** - **<Short Question Title>**: <Question, key options, and concrete impacts/costs>

➡️ Recommendation: <Recommended choice> — <one-line rationale>
```

- **Neither a recommendation nor silence counts as consent**: Partial replies unlock only answered branches while keeping unanswered items open with their blocking impact noted; treat remaining recommendations as approved only when explicitly stated (e.g., "go with recommendations except Q2").
- **Default to the bold option on breaking changes & compatibility**: Whenever breaking changes, incompatible legacy data, or one-off data migrations are involved, first verify the blast radius and cost, then explicitly ask what the user can accept; **default your recommendation to the cleanest bold option** (e.g., accepting breaking changes or a one-off migration rather than carrying compatibility layers or dual-read/write shims), while leaving the final decision to the user.
- **Make implicit requirements explicit**: When edge-case handling, backward compatibility, permissions, or multi-platform support emerge, explain why they may matter, added scope, and cost of skipping so the user chooses include / defer / explicit non-goal—never silently include or drop them.
- **Split out ready slices**: When the user wants a clear slice shipped first while continuing to think through the rest, clarify the boundary and whether a real delivery prerequisite exists, then converge the immediate slice separately.

## 4. Phase 3: Convergence Criteria

Clarification has converged—and can proceed to technical design or coding once the user confirms shared understanding—when:

1. The decision-tree frontier is empty and every branch affecting goals, scope, behavior, or acceptance is settled;
2. Core technical feasibility, implementation cost, and alignment with existing system design philosophy are confirmed—you can concisely explain how it will be implemented;
3. No silent key premises remain, and no unresolved conflicts with current behavior or existing specs are hidden;
4. All substantive trade-offs have explicit user sign-off, with clarification outcomes and final boundaries recorded in `requirement.md`.

## 5. Writing `requirement.md`

Persist discussion outcomes and converged requirements in `requirement.md` (at the project or workflow's designated doc path). Scale depth to complexity: **omit empty sections, create no placeholder files, do not paste raw chat transcripts, and do not write file-by-file edit steps**:

- **Goal & Context**: State who faces what problem in what scenario and the desired outcome; keep only context and dependencies required to understand the goal; **for pure engineering work, state the concrete technical outcome directly—never fabricate business value**.
- **Scope, Behavior Changes & Non-Goals**:
  - Describe additions, modifications, and removals by user capability or end-to-end flow; specify `current -> target` for **modifications** and replacement/impact for **removals**;
  - Document affected scope and the confirmed strategy for breaking changes, incompatible legacy data, one-off migrations, or workflow changes;
  - List **explicit Non-Goals**, easily misunderstood boundaries, and trade-off rationales.
- **Technical Feasibility & Approach**:
  - Concisely outline how the solution will be implemented (key mechanisms reused or changed, core technical constraints, major implementation costs, and design-philosophy boundaries) to confirm feasibility and cost control without expanding into file-by-file code details.
- **Clarification Decisions**:
  - Clearly record every user-confirmed clarification outcome (the question, final choice, and key rationale) in the relevant section or a dedicated subsection so anyone reading `requirement.md` across sessions can reconstruct all settled decisions without digging through chat history.
- **Acceptance Criteria**:
  - Cover all confirmed deliverables with testable, demonstrable, or observable `precondition -> action -> expected outcome` statements;
  - Cover critical failure paths, empty/extreme bounds, and **negative constraints (behaviors that must not happen)**;
  - Avoid untestable adjectives; committed performance or quality targets require grounded thresholds or comparison methods—**never invent metrics or substitute proxy metrics for real goals**;
  - List post-launch observations separately with method and timing; they do not block delivery closure by default.
- **Evidence, Conflicts & External References**:
  - Distinguish primary source statements, verified facts, reasonable inferences, and settled decisions, noting the impact of unverified premises inline;
  - Flag conflicts with existing specs, implementation, or prior decisions explicitly alongside the superseding decision;
  - Keep lengthy investigation notes in separate research docs and link to them; cite external materials with title and URL (plus read date when time-sensitive).
