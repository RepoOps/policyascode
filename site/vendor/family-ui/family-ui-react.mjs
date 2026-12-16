// The org menu as a React component (wp-82-family-org-pivot task 2.5), for the
// family sites built on React. It renders the same markup as orgMenu() in
// family-ui.mjs, from the same model, so the two forms cannot drift; a test in
// PromptReports checks that.
//
// It imports no React of its own. Pass the site's React in once:
//
//   import * as React from "react";
//   import { createOrgMenu } from "./vendor/family-ui/family-ui-react.mjs";
//   const OrgMenu = createOrgMenu(React);
//   <OrgMenu orgs={session.orgs} activeOrgId={session.orgId} returnTo="https://example.com/settings" />
//
// No hooks and no state: the menu is a <details> element, so it works before
// hydration and with script off.

import { accountMenuModel, orgMenuModel, orgMismatchModel, orgSubline } from "./family-ui.mjs";

export function createOrgMenu(React) {
  if (!React || typeof React.createElement !== "function") throw new Error("[family-ui] createOrgMenu needs React");
  const h = React.createElement;
  return function OrgMenu(props) {
    const m = orgMenuModel(props);
    const items = m.items.map((i) => {
      const kids = [i.name];
      if (i.role) kids.push(h("span", { key: "r", className: "fui-fine" }, i.role));
      const inner = i.current
        ? h("span", { className: "fui-org", "aria-current": "true" }, ...kids)
        : h("a", { className: "fui-org", href: i.href }, ...kids);
      return h("li", { key: i.id }, inner);
    });
    return h(
      "details",
      { className: "fui fui-orgmenu" },
      h("summary", null, h("span", { className: "fui-lbl" }, "Org"), h("b", null, m.label)),
      h("div", { className: "fui-orgpop" }, h("ul", { "aria-label": "Your orgs" }, ...items), h("a", { className: "fui-orgall", href: m.allHref }, m.allText)),
    );
  };
}

// The account and org control (wp-91-org-context task 3.1): the same markup as
// accountMenu() in family-ui.mjs, from the same model.
//
//   const AccountMenu = createAccountMenu(React);
//   <AccountMenu email={session.email} orgs={session.orgs} activeOrgId={session.orgId} returnTo="https://example.com/settings" />
export function createAccountMenu(React) {
  if (!React || typeof React.createElement !== "function") throw new Error("[family-ui] createAccountMenu needs React");
  const h = React.createElement;
  const mark = (m) => (m.logo ? h("img", { className: "fui-mark", src: m.logo, alt: "" }) : h("span", { className: "fui-mark", "aria-hidden": "true" }, m.initial));
  return function AccountMenu(props) {
    const m = accountMenuModel(props);
    const orgs = m.orgs.map((i) => {
      const sub = orgSubline(i);
      const who = h("span", { className: "fui-who" }, h("b", null, i.name), sub ? h("span", null, sub) : null);
      const inner = i.current
        ? h("span", { className: "fui-org", "aria-current": "true" }, mark(i.mark), who)
        : h("a", { className: "fui-org", href: i.href }, mark(i.mark), who);
      return h("li", { key: i.id }, inner);
    });
    const kids = [
      h("p", { key: "l", className: "fui-lbl" }, `Orgs for ${m.email}`),
      h("ul", { key: "o", "aria-label": "Your orgs" }, ...orgs),
      h("a", { key: "s", className: "fui-acctact", href: m.switchHref }, m.switchText),
    ];
    if (m.accounts.length) {
      kids.push(h("p", { key: "al", className: "fui-lbl" }, "Other accounts"));
      kids.push(h("ul", { key: "a", "aria-label": "Other accounts" }, ...m.accounts.map((a) => h("li", { key: a.email }, h("a", { className: "fui-acct", href: a.href }, a.email)))));
    }
    kids.push(h("a", { key: "n", className: "fui-acctact", href: m.anotherHref }, m.anotherText));
    return h(
      "details",
      { className: "fui fui-acctmenu" },
      h("summary", null, mark(m.mark), h("span", { className: "fui-who" }, h("b", null, m.label), h("span", null, m.line))),
      h("div", { className: "fui-acctpop" }, ...kids),
    );
  };
}

// The mismatch page body (wp-91 tasks 2.2 and 4.2): the same markup as orgMismatch().
// A read page whose model kind is "switch" redirects before rendering, so this throws then.
export function createOrgMismatch(React) {
  if (!React || typeof React.createElement !== "function") throw new Error("[family-ui] createOrgMismatch needs React");
  const h = React.createElement;
  return function OrgMismatch(props) {
    const m = orgMismatchModel(props);
    if (m.kind === "switch") throw new Error("[family-ui] a read page switches: redirect to the model's href instead of rendering");
    return h(
      "section",
      { className: "fui fui-mismatch" },
      h("h1", null, m.title),
      h("p", null, m.body),
      h("div", { className: "fui-mmacts" }, ...m.actions.map((a, n) => h("a", { key: n, className: a.primary ? "fui-mmact fui-primary" : "fui-mmact", href: a.href }, a.text))),
    );
  };
}

// "Switched to <org>." (wp-91 task 2.2): the same markup as switchedNotice().
export function createSwitchedNotice(React) {
  if (!React || typeof React.createElement !== "function") throw new Error("[family-ui] createSwitchedNotice needs React");
  const h = React.createElement;
  return function SwitchedNotice({ orgName }) {
    if (typeof orgName !== "string" || !orgName.trim()) throw new Error("[family-ui] the notice needs the org name");
    return h("p", { className: "fui fui-notice", role: "status" }, "Switched to ", h("b", null, orgName.trim()), ".");
  };
}
