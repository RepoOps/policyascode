---
policy: shared-reading-fixture
spec: "0.2"
rules:
  - id: ask-before-rm-rf
    match: shell.exec
    when: args.command.contains('rm -rf')
    effect: require_approval
roles:
  schema: roles/v1
  team_owners: [dana]
  holders:
    approver: [dana, jo]
    factory-orchestrator: [dana]
    go-to-market-engineer: [dana]
    context-steward: [dana]
    governor: [dana]
    sponsor: [dana]
orchestration:
  schema: orchestration/v1
  level: orchestration
  scope: machine
  max_workers: 2
work:
  schema: work/v1
  workers: 2
  budget_minutes: 45
  pr_cap: 4
  risky_words: [invoice]
factory:
  schema: factory/v1
  sources: [ci]
  tuner: suggest
models:
  schema: models/v1
  providers: [anthropic]
  default: { model: sonnet, provider: anthropic }
  floor: { model: opus, provider: anthropic }
  routes:
    - { risk: low, model: haiku, provider: anthropic }
  context: { window_tokens: 200000, max_share: 0.6, cost_per_turn_multiple: 3, max_restarts: 2 }
---

# Shared reading fixture

Value file: `openspec/value.json`
