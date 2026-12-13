---
policy: sales-team
spec: "0.2"
applies_to: [salesascode]
gtm:
  schema: gtm/v1
  lists:
    competitor_domains: [rival.example, other-rival.example]
  rules:
    - id: competitor-domain-dropped
      version: 1
      match:
        item: "*"
        when: "item.person.email_domain in lists.competitor_domains"
      action: { type: drop }
      note: A competitor gets no reply and no outreach.
    - id: same-person-merged
      version: 1
      match:
        item: inbound
        when: "item.person.days_since_last_item <= 30"
      action: { type: merge }
      note: A second form fill within 30 days joins the first thread with no new reply.
    - id: support-topics-to-support
      version: 1
      match:
        item: inbound
        when: "item.topic in ['bug', 'billing', 'login']"
      action: { type: route, to: support }
    - id: open-opportunity-to-owner
      version: 1
      match:
        item: inbound
        when: "item.account.open_opportunity"
      action: { type: route, to: opportunity_owner }
      note: The model does not get to decide an account that is already in a deal.
    - id: customer-to-success
      version: 1
      match:
        item: inbound
        when: "item.account.customer"
      action: { type: route, to: customer_success }
    - id: free-email-no-company-to-nurture
      version: 1
      match:
        item: inbound
        when: "item.person.free_email && !item.account.known"
      action: { type: nurture, program: newsletter }
    - id: below-size-floor-self-serve
      version: 1
      match:
        item: inbound
        when: "item.account.employees < 20"
      action: { type: reply, template: self_serve }
    - id: three-touches-then-stop
      version: 1
      match:
        item: outbound
        when: "item.touches >= 3"
      action: { type: stop }
    - id: no-contact-data-below-fit
      version: 1
      match:
        item: outbound
        when: "item.account.fit < 40"
      action: { type: hold_enrichment }
      note: Buy no contact data for an account below the fit cutoff.
  tests:
    - name: a competitor is dropped
      item: { kind: inbound, person: { email_domain: rival.example }, account: { known: true, open_opportunity: true } }
      expect: competitor-domain-dropped
    - name: the same person within 30 days is merged
      item: { kind: inbound, person: { email_domain: acme.example, days_since_last_item: 12 }, account: { known: true, employees: 400 } }
      expect: same-person-merged
    - name: the same person after 30 days is not merged
      item: { kind: inbound, person: { email_domain: acme.example, days_since_last_item: 45 }, account: { known: true, employees: 400 } }
      expect: model
    - name: a login problem goes to support
      item: { kind: inbound, topic: login, person: { email_domain: acme.example }, account: { known: true, customer: true } }
      expect: support-topics-to-support
    - name: an open opportunity goes to its owner
      item: { kind: inbound, channel: form, person: { email_domain: acme.example }, account: { known: true, open_opportunity: true, employees: 400 } }
      expect: open-opportunity-to-owner
    - name: a customer goes to customer success
      item: { kind: inbound, person: { email_domain: acme.example }, account: { known: true, customer: true, employees: 400 } }
      expect: customer-to-success
    - name: free email with no company goes to nurture
      item: { kind: inbound, person: { email_domain: mail.example, free_email: true } }
      expect: free-email-no-company-to-nurture
    - name: free email from a known company is left to the model
      item: { kind: inbound, person: { email_domain: mail.example, free_email: true }, account: { known: true, employees: 400 } }
      expect: model
    - name: below the size floor gets the self-serve reply
      item: { kind: inbound, person: { email_domain: tiny.example }, account: { known: true, employees: 8 } }
      expect: below-size-floor-self-serve
    - name: the fourth touch is stopped
      item: { kind: outbound, touches: 3, account: { known: true, fit: 90 } }
      expect: three-touches-then-stop
    - name: no contact data below the fit cutoff
      item: { kind: outbound, touches: 0, account: { known: true, fit: 25 } }
      expect: no-contact-data-below-fit
    - name: a good account with no history goes to the model
      item: { kind: outbound, touches: 1, account: { known: true, fit: 80 } }
      expect: model
---

# Sales team routing

This policy is for a sales team whose tools draft replies and outreach with a model. The
`gtm` section in the front matter holds the hard rules: they run in code before any model
call, and an item a rule decides never reaches a model. Build it with
`policyascode build --target salesascode` and point the router at
`.policyascode/salesascode-rules.json`.

## How the rules read

Rules are checked in order and the first that matches decides. Put a rule that must win, such
as dropping a competitor, above the rules it must beat.

Each rule has a `version`. Raise it whenever you change the rule's match, its action, or a
list it reads. `policyascode build` refuses a rule that changed and kept its version, so every
draft names the exact rule that fired, and the replay of the last 30 days can compare the old
version with the new one before the change merges.

## What stays with people

A rule never sends anything. `route` hands the item to a person, `reply` and `nurture` draft
for the send path, which still waits for a person. The other actions send nothing at all.
