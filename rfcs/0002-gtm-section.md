# RFC 0002: A `gtm` section for routing rules that run before a model

- Status: accepted on 2026-12-13
- Author: the policyascode maintainers
- Spec version it changes: 0.2, adding one optional front matter section
- Pull request: the one that adds this file

## Summary

A spec 0.2 file may hold a `gtm` section in its front matter: routing rules that a sales tool
runs in code before any model call. Each rule has an `id`, a `version`, a `match` and an
`action`. A new target, `salesascode`, compiles the section to the rule set the Sales as Code
router reads. The owner decided on 2026-12-13 that GTM routing rules live in POLICY.md
(PromptReports plan, `wp-207` task 1.1), so they are versioned and reviewed with the org's other
agent rules.

## Problem

A sales agent that drafts with a model lets the model decide things a person already decided. An
account with an open opportunity belongs to its owner; a competitor gets no reply; three touches
and outreach stops. When these live in a prompt, the model can get them wrong and nobody can tell
which rule applied. When they live in the tool's code, changing one needs a developer, and no one
sees what the change would have done to last month's leads.

## Proposal

````md
---
policy: sales-team
spec: "0.2"
gtm:
  schema: gtm/v1
  lists:
    competitor_domains: [rival.example]
  rules:
    - id: competitor-domain-dropped
      version: 1
      match:
        item: "*"
        when: "item.person.email_domain in lists.competitor_domains"
      action: { type: drop }
    - id: open-opportunity-to-owner
      version: 1
      match:
        item: inbound
        when: "item.account.open_opportunity"
      action: { type: route, to: opportunity_owner }
  tests:
    - item: { kind: inbound, account: { known: true, open_opportunity: true } }
      expect: open-opportunity-to-owner
---
````

### The section

| Field | Holds |
|---|---|
| `schema` | `gtm/v1`. The section's own version, so it can change without a new spec version. |
| `lists` | Named lists of values, such as competitor domains, that a `when` reads as `lists.<name>`. |
| `rules` | The rules, checked in order. The first that matches decides the item. |
| `tests` | Cases of `{ name?, item, expect }`, where `expect` is a rule id or `model`. |

### A rule

- `id`: lower case letters, digits, `_` and `-`. The router shows it on the draft and writes it to
  the run record.
- `version`: a whole number. It rises whenever the rule's match, its action or a list it reads
  changes. `build` compares each rule with the file it built before and refuses a changed rule that
  kept its version, or a version that went down. A change to `note` needs no new version.
- `match.item`: `inbound`, `outbound` or `*`.
- `match.when`: the `when` grammar of 0.2, over two names: `item`, the facts the router fills in,
  and `lists`. A path under `item` that is not a known fact is an error, so a typing mistake cannot
  leave a rule that never fires. A tool's own fields go under `item.fields.<name>`.
- `action.type`: `route` (with `to`), `reply` (with `template`), `nurture` (with an optional
  `program`), `merge`, `drop`, `hold_enrichment` or `stop`. No action sends anything on its own:
  `route` hands the item to a person, and `reply` and `nurture` go to the send path, which waits
  for a person.
- `note`: up to 200 characters.

An item that a rule decides gets that rule's action and no model call. An item that no rule
decides goes on to the model.

### Overlays only tighten

A folder file may add rules, and they are checked before the org file's. It may use only `merge`,
`drop`, `hold_enrichment` and `stop`, which send nothing and spend nothing, so a folder rule can
make the router do less and never more. A list is defined once in a chain, so a folder file cannot
change what an org rule reads. A rule id is unique in the chain.

## How tools read it

- The CLI checks the section's shape and each `when`, merges it across the chain, and runs its
  tests in `policyascode test`. It is in the digest, because the router acts on it.
- The `salesascode` target writes `.policyascode/salesascode-rules.json`, described by
  [schema/gtm-v1.json](https://policyascode.com/schema/gtm-v1.json). Each rule carries its id,
  version and a fingerprint of what decides its outcome. The target is built only when named or
  when its file is already there, and it carries none of the agent rules.
- The package exports `routeItem`, `routeOrModel` and `replayGtm`: the reference router, a wrapper
  that calls the caller's model only for an undecided item, and the replay that lists the past
  items two versions of the rules route differently. The Sales as Code `/rules` page runs that
  replay over the last 30 days before a rule change merges.
- The hub (PromptCompute) does not read the section yet and refuses a file with a section it does
  not know, so `validate --for-push` reports it as an error.

## Older files

A file without `gtm` reads and decides as before, and its digest does not change. A 0.1 file with
`gtm` gets the warning it got before: the key needs spec 0.2. A CLI before this change warns that
`gtm` is an unknown key and ignores it.

## Enforced or advice

The agent targets do not carry the section. For the Sales as Code router every gtm rule is
enforced: it decides in code, before the model.

## Other options

- **A fenced `gtm` block in the prose.** It would sit next to the prose that explains it, but a
  new block kind changes the parser for every tool that reads the file. Front matter is where the
  other sections are.
- **The rules in the sales tool's database.** Changes would skip review and the replay, and the
  rules would sit apart from the org's other agent rules.
- **A new spec version.** The section is optional and changes no decision about an agent action,
  and `schema: gtm/v1` versions it on its own.

## Open questions

None for this version. The item facts are the ones the nine starter rules need; a later
`gtm/v2` can add more.
