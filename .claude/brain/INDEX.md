# policyascode-1 - repository brain

Stack: node-generic.

- [Decisions](decisions.md), [Errors](errors.md), [Anti-patterns](anti-patterns.md), [Where things are](files.md).
- [Lessons](lessons/lessons.jsonl): verified fixes and recurrence checks.
- [Integration metadata](repoops-integration.json): version and source revisions.

Add reference pages as evidence becomes available. Optional AI enrichment is separate from setup.

## Source order

When two sources disagree, the higher row wins.

| Rank | Source | Why it ranks here |
|---|---|---|
| 1 | The code and its tests | What runs today. A brain page that disagrees is stale: say so and propose the fix. |
| 2 | `decisions.md`, newest approved entry first | A recorded choice and its reason. |
| 3 | Reviewed lessons and `anti-patterns.md` | Verified fixes and what this repo deliberately avoids. |
| 4 | Other brain pages (`files.md`, `schema.md`, reference pages) | Descriptions of the code that can lag behind it. |
| 5 | `sessions/` entries | History and context, not rules. |
| 6 | Generated suggestions and unreviewed drafts | Proposals until a person approves them. |

## Answer rules

1. Newest approved wins. When two approved entries disagree, follow the newer one. An entry marked superseded is history, not a rule.
2. Follow the source order. When two sources disagree, the higher row in the Source order table in `.claude/brain/INDEX.md` wins. Say which one you followed.
3. Say what you could not find. When the brain does not answer the question, say so and name where you looked. Do not fill the gap with a plausible answer.
4. Never turn a guess into knowledge. Write only verified facts to the brain, each with its source. A guess stays in the conversation or goes in as a proposal for a person to review.
