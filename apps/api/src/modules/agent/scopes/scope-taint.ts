// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Scope taint on writes. A turn that has touched scoped data (its accumulated requiredScopes is
// non-empty) may write only into a sink whose reads enforce requiredScopes. Writing anywhere else
// (projects, tickets, contacts, files, mail, skills, routines, ...) would launder scoped data past
// the visibility gate, so the write is refused and surfaced through the withheld-capability
// mechanism, never silently allowed.
//
// The call site is the `execute:` closure in tool-bridge.ts, which runs checkToolScopeTaint
// before the tool is invoked. It fails CLOSED: on a tainted turn a tool passes only when it
// declares a write target that checkScopeTaint allows, or when it is marked readOnly. A tool
// with neither counts as a write to an unknown table and is refused.
//
// WHAT THE RULE PROTECTS, AND AGAINST WHOM (2026-09-22). Data read under scope S must not
// flow into a sink readable by someone who lacks S. The audience that matters is the SINK's,
// never the room's: a ticket, a project task or a contact is readable by everyone in the org
// who holds that app's read scope, whoever sat in the conversation, and a message (the
// enforcing sink) is filtered per reader by its own requiredScopes. So the room never makes
// a domain write safe, and a room member lacking S is already handled by the message sink.
// Three consequences, each pinned by a test:
//
//   1. A READ is never a sink. A tool that only reads is `readOnly`, even when the platform
//      writes bookkeeping around the call that carries none of the turn's data: the audit row
//      of the call itself (the database connector's rows hold the read's name, a row count and
//      a SQL hash), the viewer's own participant row on a thread they may already read (what
//      opening a task in the UI does), a usage counter (memory_search's recall counter), a
//      result cache. Refusing those refused every read after the first one: from the second
//      scoped read of a turn, and from the first read of every later turn of the same thread
//      (its history carries the earlier reply's requiredScopes), kpi_run, db_read and
//      projects.get all came back E_SCOPE_TAINT_BLOCKED, even in a DM with an admin.
//   2. A GATED write is not refused here (rule 8 widens this): the tool bridge and the MCP
//      gateway pass it to the dispatch (`executeToolCore`), which parks it for a human when
//      everyone the approval will be shown to holds the turn's scopes (the requester, every
//      human member of the conversation it surfaces in; the notify audience is narrowed to
//      approvers holding them), and refuses it with this same error otherwise. It never executes inline from a
//      tainted turn: auto-approval is off for it. Approving it is a disclosure decided by a
//      person who holds S, the same principle as "Share anyway" (spec-security.md D4). A
//      shared-surface draft (a ticket or mail reply) is judged by its draft readers (rule 6b);
//      a sequenced @ref step is judged by its bundle head's audience (rule 8f).
//   3. The refusal names what the turn read and where it would have gone, never "room
//      members", because room members are not what it checks.
//   4. An ungated write to a table whose readers are BOUNDED is judged by those readers
//      (2026-09-23). A tool may declare, next to its `writesToTable`, the `sinkReadScope`
//      every reader of that table must hold (the kpi app's comment feed is read only under
//      kpi:comments:read). The tool bridge and the MCP gateway pass it to the dispatch, which
//      lets it run when every user of the org who can read the table (hasScope on the read
//      scope or its write sibling, which the generated RLS also lets SELECT; any account
//      status, since a reactivated account reads the table as it then stands) also holds
//      every scope the turn read, and refuses it otherwise. An unknown taint is held by
//      nobody. The judgement is POINT IN TIME, like an approval's audience: a later grant of
//      the read scope, a new member or an accepted invitation exposes rows written earlier,
//      which is an admin's disclosure decision as granting any read scope is. Dimension
//      grants are ignored (latent: the kpi app has none); see sinkReadersHoldTaint. The Oracle's everyday flow
//      (read a metric, then record the argument on its feed) was refused without it.
//
// TAINT IS A DATA CLASSIFICATION, AND ONE AUDIENCE RULE JUDGES EVERY WRITE (2026-10-07).
// Rules 5 to 7 supersede the "unbounded" refusal of consequence 2 and generalize consequence 4.
// What the rule protects is unchanged: data read under S never reaches a person lacking S.
//
//   5. The taint holds no write or action scope. Every scope entering a taint or a record's
//      requiredScopes stamp is classified by its ACTION, failing closed (taint-read-scopes.ts):
//      a `:read` scope is kept; a scope whose action is a write or action verb
//      (WRITE_ACTION_VERBS: write, create, update, delete, close, reply, forward, send, nudge,
//      merge, set, assign, archive, approve, decide) is projected onto its read sibling
//      `<app>:<resource>:read` when the registered scope catalog has it, and dropped otherwise
//      (the inverse of the one read/write sibling rule the readers check uses); every other
//      scope is kept as it is (an app tool's `:run` scope, an `:admin` or `:spawn` scope gating
//      a read-only tool, an unknown action; a grant wildcard is expanded onto the read scopes it
//      covers, rule 10b). It applies wherever a scope enters: a
//      tool call, history injection, the lost-record fallback of a turn's end stamp (rule 12),
//      compaction
//      summaries, caller and sub-run taint, approved re-entries, the MCP connection window, the
//      write-scope fallbacks, and the stamp of a reply produced on a machine (local session or
//      node job), which is what Liaison handed that turn (its tool calls, the agent's definition,
//      the conversation: local-context-scopes.ts), never the turn's whole effective scope, which
//      is `*` for an admin whose agent's ceiling is `*` (2026-10-08). Without it one abnormal turn stamped its reply with the
//      requester's whole effective scope, every later turn re-read it as history, and the
//      conversation's taint could only grow.
//   6. A write on a tainted turn proceeds when EVERY human who will be able to read what it
//      writes holds every taint scope (holdsEveryScope), and is refused otherwise
//      (taint-approval-audience.ts, readersTaintGap):
//      a. an app-schema table with no declared sinkReadScope defaults to the readers its
//         generated RLS admits, `<app>:<rlsScope entity>:read` (derivedSinkReadScope, vouched
//         like a declared one); readers are judged on their grants widened by the app's own
//         runtime scope aliases. A table whose readers cannot be derived (outside the app's
//         schema, undeclared in its manifest, RLS owned by a migration, UNDECLARED) is refused;
//      b. a gated shared-surface draft (ticket or mail reply, nudge, close, forward) is judged
//         by every holder of the surface's draft read scope and of its deciding scope; it may
//         park for approval only then, and never auto-approves. A sequenced @ref step is
//         judged by its bundle head's audience (rule 8f);
//      c. requester, member and participants audiences keep their checks (a shared-surface
//         draft meets them too, since its card surfaces in the conversation);
//      d. a write whose only reader is the acting user (`sinkReadersSelf`: notify_user, an
//         attention item and a push for that user alone) is judged by that user's own grants
//         (2026-10-07, S28: a routine's brief notifying its owner). The routine tick's taint
//         always carries its whole effective scope (the tick prompt's stamp), so without this
//         no routine could ever notify its owner.
//      e. a write whose only readers are the requester and the participants of the conversation
//         it is made in (`sinkReadersConversation`: request_secret, whose row the secret_requests
//         RLS policy shows to exactly them) is judged by those people, the audience rule 6c
//         already applies to a card in that conversation (2026-10-27: every Connect card in an
//         org with members parked, because the old declaration counted every member who reads
//         threads as a reader).
//      f. a write that carries the turn's data ONLY through declared free-text parameters
//         (`contentParams`) and is called with every one of them absent or blank writes none
//         of the turn: a status change on the caller's own row (approval_withdraw with no
//         reason: the requester retracts the request they raised). It is not judged at all
//         (2026-10-13: the demo cleanup's second withdraw on one MCP connection was refused,
//         because the first withdraw's own scope had tainted the connection window). Called
//         with one of them filled, the write is judged as before, and the refusal says the
//         same call without them runs. approval_withdraw now declares none (2026-10-24): its
//         reason is posted only in the approval's threads, stamped with the turn's taint, and
//         kept off the row on a tainted turn, so withdrawing one's own request never parks.
//      g. a call to a tool of MCP connection S, on a turn whose EVERY taint scope lies in S's
//         own namespace (`mcp:S` or `mcp:S:<tool>`), is not judged (returnsToOwnMcpServer,
//         2026-10-25): what the turn read came from S, and the call sends it back to S alone,
//         so nothing Liaison holds is disclosed. A fetch of a page a search on the same server
//         returned parked as an approval. Any other taint (another server, knowledge, a ticket,
//         the unknown sentinel) leaves the call judged exactly as before.
//      h. The outside-content hold (taint.ts) is lifted for a READ on MCP server S when every
//         source of the thread's outside text is S itself (mcpReadOfOwnServer, 2026-10-25, owner
//         ruling that MCP reads are not gated). A read is what the server annotates readOnlyHint
//         and not destructiveHint, by the connection policy's own function (isAnnotatedReadOnly),
//         never a per-tool "Allowed" override. An injected page can then at most make the agent
//         read more of the same server, and the results land only in the same thread. A write or
//         destructive tool still parks under every policy, "Allow everything" included, and so
//         does any read once the thread also holds text from elsewhere (web, mail, knowledge,
//         another server) or from an unnamed source (`tainted_sources` NULL, every mark set
//         before migration 0199).
//      i. (Superseded 2026-10-29 by rule 9: a web read is never judged here, whatever the turn
//         read.)
//      Unknown taint stays held by nobody; every judgement is point in time.
//      j. a write whose readers are those of one shared resource (`sinkReadersResource`:
//         tables_rows_write, whose rows follow the dashboard table's sharing) is judged by them:
//         its owner, everyone when the whole org sees it, the people and role members granted.
//      l. A write of first-party app A, on a turn whose EVERY taint scope is a read scope of A's
//         own namespace (`A:<resource>:read`), that the tool declares as returning to its own app
//         (`taintReturnsToOwnApp`) and that is not outward for this call (no `outwardWhen` value
//         matches its arguments), is not judged (returnsToOwnApp, 2026-11-28). It is rule 6g for
//         an app: what the turn read came from A, and the call writes it back into A, through the
//         requester's own write access to A, so no reader outside A's own readers is added. The
//         calendar's create/update/delete_event after the agent's own list_events parked every time,
//         and the card said approving "shares" data that went back into the calendar it came from.
//         Only a vouched app (core or the image's catalog artifact) may declare it (contract.ts);
//         a call that sends anything outward (the calendar's `sendUpdates: "all"`, which emails
//         the guests) is judged as before, and so is a turn holding any other scope (mail,
//         tickets, finance, another app, the unknown sentinel, a wildcard): one foreign scope and
//         its data could ride the write into A and out through A's own sync. Residual, accepted:
//         the taint is per app, not per row, so data from one of A's records may land in another
//         record of A the requester can write (a personal calendar's event copied onto the team
//         calendar), as the requester could do by hand in the app; rule 15 still judges a
//         restricted resource the turn read, and the app's own gates (an invitation, a delete)
//         still park.
//   7. The refusal names the missing scope(s) and HOW MANY of the people who would see the
//      write lack them, never who. It names the only remedies (a person holding the scopes
//      acts in the app, or an admin adjusts scopes) and says a new conversation is not
//      possible and must never be suggested: a model left to guess invented that remedy.
//
// NOTHING IS IMPOSSIBLE: A WRITE THE AUDIENCE RULE WOULD REFUSE PARKS FOR APPROVAL (2026-10-20,
// owner decision). A support agent that read a ticket, the customer's order and its shipments
// could not draft the ticket's reply: some ticket reader lacked a shipping scope, so rule 6b
// refused `tickets:reply`, an approval-gated tool that cannot reach anyone before a person
// approves it. Every action that touches the outside world is approval gated, so a tainted turn
// can do no harm through one; the approval IS the disclosure decision (the "Share anyway"
// principle, spec-security.md D4). Rule 8 supersedes the readers refusals of rules 6a, 6b, 6d
// and the undeclared and unknown-readers refusals, wherever the call reaches the
// dispatch (the chat tool bridge and the MCP gateway now defer every write to it):
//
//   8. a. A gated write on a tainted turn ALWAYS parks for a person: never inline, never
//         auto-approved (rule 2 already; an auto-approve policy or capability grant does not
//         answer it), whatever its readers hold.
//      b. An UNGATED write the taint would refuse is gated for that call (computeSkipGate sees it
//         as gated) and parks exactly like one: same card, same `proposing_turn_scopes`, same
//         approved re-entry, which runs the tool's own handler under the proposing turn's scopes.
//         A write its readers all hold (6a, 6d) or the same-resource allowance passes runs
//         inline as before.
//      c. The approval is narrowed to people holding every taint scope: the notified approvers
//         (createApprovalRequest), and, for a shared-surface draft whose row every reader of the
//         ticket or conversation could otherwise read, the row itself (`metadata.
//         taintAudienceMustHold`, enforced by RLS from migration 0167, which decide, edit, the
//         ticket's pending drafts and the ticket-mode list all read through). A reader lacking
//         the taint does not see the pending body; once approved, the sent reply is theirs to read.
//      d. It is refused only when NOBODY may decide it: no holder of the deciding scope (and its
//         dimension) also holds the taint, or the routed owner lacks it. The refusal names the
//         deciding scope and the remedy (an admin adjusts scopes), never who.
//      e. The card says why, in one plain line, when readers of the target lack the taint:
//         "Drafted after reading <apps> data that some people who can read <surface> cannot see:
//         approving shares it with them" (taintDisclosureLine). A custom app's write that can
//         land only in the app's own data (no outside host, connection, cross-app call or
//         capability writing elsewhere: `taintCardAppReaders`, runtime.ts) still parks, but its
//         card carries the line only when someone holding one of the app's scopes lacks what the
//         turn read: a write back into the data's own app, read by the same people, shares
//         nothing (2026-11-27).
//      f. Kept as they were: the requester and the conversation's members are still judged (rule
//         6c: the card shows the payload to them before anyone decides), a sequenced @ref step
//         parks only within its bundle head's audience: every head it cites is the same
//         requester's pending request whose `taintAudienceMustHold` already holds everything the
//         step's turn read, and the requester and the conversation's members hold it too; the
//         step then shows to the head's audience and carries its demand (2026-10-30: a routine's
//         CRM record, quote and reply could never form one request, since a routine tick is
//         always tainted). Otherwise it is refused. Reads into the messages sink and the
//         per-reader message filtering are unchanged (an AGENT POST some other reader could
//         not see parks since 2026-11-03, rule 11, as does a new thread's title or references;
//         rule 14 covers direct messages and standing disclosures),
//         and the human-typed-turn and untrusted-content rules (taint.ts) are untouched.
//      g. Rewriting a PENDING approval is not itself a disclosure: the edited payload stays
//         pending and is decided by that same approval. So `kernel__approval_update_payload`
//         (`taintEditsPendingApproval`) is not judged at the dispatch, and a tainted gated call
//         whose dedupe key matches the SAME requester's pending row restages it; both update the
//         row IN PLACE, never a second approval (approvals/taint-narrow.ts): the turn's taint
//         unions into `proposing_turn_scopes` and `taintAudienceMustHold`, the notified audience
//         is re-narrowed to holders of the union, the card line is rebuilt, and the edit-diff
//         message is stamped with the union, never unscoped. Refused (the no-decider message)
//         only when the requester lacks the union or nobody who may decide the row holds it.
//         Another requester's pending row is still never restaged (approval_already_pending).
//      h. An UNGATED write parked ONLY by the taint (8b: no host or per-param gate, no outside-content
//         hold, no org approval policy, no @ref step, not a routine's request) is a disclosure
//         decision and nothing more: it would have run inline on a clean turn. It is decided by
//         holding every taint scope, never by `<app>:approve` (2026-10-27: a support analyst's
//         memory note and bug report parked as `kernel:approve`, the admin-grade scope of role
//         edits, so she could not decide her own card and it landed in every admin's feed). The row
//         persists the first taint scope as `approve_scope` and all of them in `metadata.
//         taintAudienceMustHold` (approvals/authority.ts, taintDisclosureAuthority), with no
//         dimension constraint. It is routed to the REQUESTER ALONE (2026-12-01: a person's own
//         days per week, parked after the turn read approvals, went to all 22 members with a read
//         scope as the decider): the write is one they may make alone and they hold what the turn
//         read (6c), so the disclosure is theirs to consent to, with no org-wide audience. They
//         decide it on LIVE grants (approvals/decider.ts): every taint scope and the tool's own
//         required scopes, so access revoked since the call cannot decide it. A write whose
//         handler would refuse the requester is refused before anything is staged, by the tool's
//         preflight, naming the access it needs. A shared resource's write (6j) stays with that
//         resource's deciders. A gated write keeps its own deciding scope plus 8c, and so does a `conditionalGate` write
//         (its handler parks some calls itself and runs them on any approval of the call: a
//         credit note decided by a contacts read scope was issued by a reader, 2026-11).
//
// A WEB READ NEVER PARKS; GUARDRAILS BOUND WHAT IT CARRIES (2026-10-29, owner ruling: "web search
// is a SEARCH, so it's 100% a read"). Rule 6i held web_fetch and web_search once the turn read org
// data, so a support routine that read the ticket parked its very first search.
//
//   9. a. A web read (web_search, web_fetch: `outboundWebRead`) is neither judged by the scope
//         taint nor held by the outside-content rule (taint.ts), on every surface (chat, routines,
//         sub-runs, the MCP gateway) and whatever the turn read (execute-tool.ts, `isWebRead`).
//         Nothing about it parks; there is no org setting that gates it (none existed, so none is
//         added). The org fetch allowlist and blocklist, the SSRF guard, the demo egress rules and
//         the web-search spend counters still apply, before any of this.
//      b. Taint MARKING is unchanged: web content is outside, untrusted text, the thread is marked
//         by it, and every write after it (gated, ungated outward, or refused by the taint) is
//         judged and parked exactly as before. The approval of a write remains the disclosure
//         decision; a read discloses only through its request.
//      c. That request is bounded in code, refused inline with the limit it hit, never parked
//         (web-read-guardrails.ts, at the dispatch, so every surface gets it). SHAPE, always: a
//         query of 200 characters at most, a URL of 512 with a query string of 150, no userinfo.
//         PAYLOAD, on a turn that read org data (`readInternalData`), or whose reads are unknown
//         because the live frame was lost on a hop (fail closed): no long opaque run (32+
//         characters of base64, hex or digits, raw or decoded), no run of 11+ escaped ASCII
//         characters, no email address, IBAN, card-like (Luhn) or "+"-prefixed phone number, no
//         secret-shaped token, and in a query no run of 9+ digits. RATE, always: 20 web reads per
//         turn, 12 in a row with no other tool call between, 10 distinct fetched hosts per turn
//         (per turn, in the turn's accumulator), 60 per conversation per rolling hour (Redis, so
//         a sub-run, a resumed run or an MCP client is bounded too). Every limit is an env var.
//      d. Why this is enough, adversarially. An injected page can make the agent compose a URL or
//         a query, but a URL cannot carry an address, an account number, a token or an encoded
//         blob, and the rate caps bound what slips through in plain words to a few hundred
//         characters per read and a few dozen reads an hour. Payload checks are not applied on a
//         turn that read no org data: it holds nothing to leak (rule 6i's argument), and
//         content-addressed pages (a commit, a shared document) are legitimately opaque. A fetch
//         of exactly one of this turn's own search results skips SHAPE and PAYLOAD (the provider
//         produced it; claimSearchResultFetch keeps its old bounds: once per URL, three per
//         search, nothing new read since), and counts toward RATE. Residual risk, accepted by
//         the ruling: plain-word paraphrase of org data inside the caps.
//      e. Removed with it, as redundant: the sender's-home-page exemption (a mail-started run's
//         fetch of the sender's bare https root) and the org-allowlist hold exemption
//         (`taintExempt`): a web fetch is never held, so neither had anything left to exempt.
//
// A WRITE ON THE CALLER'S OWN RESOURCE PARKS FOR THE CALLER; NO STAMP HOLDS A WILDCARD
// (2026-11-03). A personal agent read its owner's mail, invoicing documents, orders and the
// database, staged a proforma (it parked), then replied from its owner's own mailbox with the
// proforma's PDF as a sequenced @ref step. The reply was refused as "unbounded": the turn had
// read more after staging the head than the head demanded, so rule 8f's "every head already
// demands it" failed, and nothing narrowed the head. The same turn's taint held `*`: an earlier
// abnormal turn's widening to its `*` ceiling, re-read as history, re-stamped every later reply,
// and a teammate holding `clevel` but not `*` could not see a reply addressed to them.
//
//  10. a. A sequenced @ref step whose turn read more than its heads demand WIDENS those heads in
//         place, when each is the same requester's pending request (widenSequencedStepHeads,
//         execute-tool.ts): exactly a restage under rule 8g (narrowPendingApprovalForTaint): the
//         union becomes `taintAudienceMustHold`, the notified audience is re-narrowed to holders
//         of it, never widened, and the requester and somebody who may decide the head must hold
//         it. The step then parks within its heads' audience (8f). An owner-routed head (the
//         caller's own mailbox) is decided by its owner alone, who is the requester here. Refused
//         only when nobody could decide the widened head (the no-decider message, 8d), or when a
//         cited head is not the requester's own pending request; that refusal says the @ref cites
//         someone else's action, never that "everyone who may decide it" would see it.
//      b. Rule 5, amended: a grant wildcard (`*`, `<app>:*`, any scope with a `*` segment) is a
//         pattern over grants, never a data classification, so it never enters a taint or a
//         requiredScopes stamp. It is EXPANDED onto the catalogued read scopes it covers
//         (taint-read-scopes.ts, readScopesCoveredByWildcard, hasScope's rule), which keeps an
//         over-approximation as wide in what it classifies and never fails open; sendMessage
//         expands any wildcard it is handed (a requester's own grant set, an effective scope).
//         A stored stamp that already holds `*` is expanded when it is re-read as history, so it
//         no longer re-stamps `*`; an approval failure notice's requester-scope stamp
//         (failureContextRequiredScopes) is expanded the same way. Rows stored before are repaired
//         by migration 0252 only where that can never widen who reads them: an agent turn's
//         reply (not an external client's post) in an org whose every wildcard-bearing message is
//         such a reply loses its wildcard entries and keeps the explicit ones, which by
//         induction over the org's turns cover every read. System rows (failure notices quote
//         handler errors under the requester's whole grant set) and every row of an org holding
//         one stay as they were, hidden (fail closed), as does a row that would be left empty.
//      c. (Superseded the same day by rule 11: a post some participant cannot read parks.)
//
// AN AGENT POST NOBODY TOLD THE ROOM ABOUT IS NEVER WRITTEN HIDDEN (2026-11-03, owner decision).
// The agent's reply to a teammate's DM carried the turn's taint, the teammate lacked one scope of
// it, and the message was silently invisible to the very person it was addressed to. Rule 8f
// kept writes into the messages sink unjudged, since the sink filters per reader; that left the
// requester no say in whether the data reached the room. Superseded, for agent posts:
//
//  11. a. An agent post into a kernel thread (threads_reply into a thread, threads_create's first
//         message, title or references: a tool's `taintPostAudience`) on a tainted turn, read by
//         someone OTHER than the requester who lacks a scope the turn read, parks for approval
//         (rule 8b) instead of landing hidden. It is a disclosure decision only (rule 8h): the
//         requester, who holds the taint, decides it; nobody else is notified of the pending body.
//         The card says "<N> people in this conversation cannot see <apps> data this conversation
//         read: approving shares this message with them" (taintPostDisclosureLine).
//      b. Approved, the post is written with the turn's stamp AND the people it would have
//         reached when it parked (`metadata.taintDisclosureAudience`, the snapshot the card
//         counted), still in the thread at approval, on its disclosure list: the approval is the
//         disclosure decision, as for every other rule-8 write, and those people read it whatever
//         they hold. Someone who joined after the park, or joins later, and lacks the taint does
//         not see it.
//      c. A post every other reader can read runs inline exactly as before. A requester who lacks
//         the taint cannot decide it: the post is then refused with the room audience message.
//         A gap that cannot be counted (an id that is no account, an unknown taint, a failed
//         lookup) is left to the handler's own checks, which refuse it. A contact discussion
//         (threads_reply with contactId) is not judged here: its readers are the contact's.
//
//  12. A turn's end stamp is what the turn READ (2026-11-03, owner decision; supersedes the
//      spec-security A2 widening). An abnormal end used to be stamped with the agent's whole
//      effective scope, which put the ceiling (and `*`) on any turn that ended without text; the
//      next turns re-read it as history and every later reply carried it. The accumulator records
//      each tool call before it runs, so it is the faithful record: the stamp is its snapshot,
//      abnormal end or not. Only when no record survived (no accumulator) does it fall back to the
//      effective scope, else the requester's scopes, projected (wildcards expanded, rule 10b).
//
// EVERY APPROVAL A TAINTED TURN PARKS IS NARROWED; A WRITE TO ONE'S OWN RESOURCE IS ONE'S OWN TO
// DECIDE (2026-11-03). A personal agent read its owner's mail, invoicing documents, orders and
// the database, then wrote a memory note about a customer. Memory is an enforcing sink, so the
// taint let the write through and set no audience; the outside-content hold then parked it with
// the tool's own deciding scope (`kernel:agent:memory`, held by every Full Member) and no
// `taintAudienceMustHold`, so six teammates were notified of, and could read and decide, a body
// made of invoicing and Shopify data. The proforma staged in the same turn was narrowed: only
// taint-forced approvals (rule 8b) carried the audience.
//
//  13. a. Every approval a judged tainted turn parks is narrowed to holders of every scope the
//         turn read (rule 8c), whatever parked it: the taint (8b), the outside-content hold, a
//         host or per-param gate, a gated tool, an org policy. The dispatch carries the turn's
//         taint as `audienceMustHold` (the notified approvers, `metadata.taintAudienceMustHold`
//         for decide and edit), restages only the same requester's pending row, and refuses the
//         call now, naming the remedy, when nobody who may decide it holds the taint (8d).
//         `createApprovalRequest` applies the same narrowing to a caller that names no audience
//         (a handler asking for approval itself), from the proposing turn's known scopes. The
//         deciding scope is unchanged: only rule 8h replaces it.
//      b. A write to the requester's own resource is decided by its owner alone, notified to
//         nobody else, and its pending body is readable by nobody else (`resource_owner_id`, the
//         owner-routed approval: RLS, decide, edit, list). Declared per tool in
//         `approvalResourceOwnerRegistry`: `actingAgentTree` for the memory writes (the acting
//         agent's tree: a personal agent's owner, the requester when no agent acts; a role or
//         system agent's memory, read by everyone who uses it, keeps the org's deciders, narrowed
//         by 13a), `requesterAlways` for the user's own notification settings and thread mutes.
//         Skills are not one's own resource in this sense: a personal skill is still decided by
//         `kernel:skills:approve` (a governance decision), narrowed by 13a.
//
// A POST IS NEVER WRITTEN HIDDEN FROM THE PEOPLE IT ADDRESSES, WHATEVER CLIENT MADE IT (2026-11-12,
// owner decision). A person signed in on an external client (an MCP connection bound to no agent)
// posted to a teammate. The gateway opened no frame for such a connection, so the post was stamped
// with the caller's whole grant (`*` expanded onto every catalogued read scope), rule 11 saw no
// taint and never ran, and the message was written hidden from the teammate it was addressed to.
//
//  14. a. A connection bound to no agent gets the gateway frame (`mcpGateway`, no `agentId` nor
//         `agentCeiling`), its accumulator and the persisted sliding window of what it read
//         THROUGH LIAISON, like an agent-bound one; rules 6, 8, 11 and 13 judge its posts (only
//         its posts since 14f). Its
//         window is keyed by the CONNECTION (`connectionTaintWindowId`), never by the person, so
//         one login's reads never stamp another login's posts; an agent-bound connection keeps
//         its per-agent key. For every "is the person asking" check the frame reads as no frame
//         did (`isPersonClientFrame`): its posts stay the person's external-client posts, and a
//         sandboxed app's `ctx.messages.post` from it is stamped [] as before (`personClient`).
//         Only a requester who holds every scope of a post's stamp may disclose it: a routine or
//         agent turn can read past its owner's grants, and such a post is refused (audience
//         "poster"), in a direct message too, never parked for nobody and never written hidden.
//      b. Its posts are stamped with what the window read, never with the caller's grant (its
//         other writes carry the empty stamp, 14f).
//      c. A DIRECT MESSAGE never parks: a post acting for the requester into a plain conversation
//         (not titled, discoverable, pinned or created from an entity) of the requester and exactly
//         one other person (agents do not count), or an untitled threads_create of one participant,
//         is the requester's own choice to tell that person. It is written inline
//         with both of them on its disclosure list, its stamp unchanged; someone who joins later
//         and lacks the taint does not read it (the list is fixed at write time).
//      d. ONE APPROVAL IS ENOUGH. An approved rule-11 post is a standing disclosure of the
//         requester for that thread: the post carries its approval (`metadata.
//         taintDisclosureApprovalId`). The grant is PER PERSON (post-disclosure.ts): an approved
//         post with stamp T disclosed to people P grants each of them T. A later post of the SAME
//         requester into the SAME thread, from any surface, is written inline only when every
//         reader lacking its stamp was granted all of it, by posts disclosed to that reader, with
//         them on its disclosure list. A scope a reader was not granted, or a newcomer lacking the
//         taint, parks again; approving that widens the grant of the people it was disclosed to,
//         never anyone else's (A shown to X and B to Y never shows A+B to Y). Another
//         requester's posts never inherit it, and a removed participant drops out because the
//         list is the thread's people at write time. Only posts into kernel threads (threads_reply, threads_create's message,
//         title and references) use it; other writes keep their per-call approvals. A new thread's
//         title and references (unstamped, read by every later member) never take the direct-message
//         or standing shortcut: only an approval discloses them. A titled or forced create writes a
//         thread of its own, so no other thread's standing disclosure applies to it. Only approved,
//         live (not deleted) posts count.
//      e. Defense in depth, in the handlers (`resolvePostVisibility`, chat-tools.ts): a post that
//         reaches threads_reply or threads_create without an approved disclosure, whose stamp
//         would hide it from another person of the conversation that neither 14c nor 14d covers,
//         or whose taint is unknown, is REFUSED with `post_would_be_hidden`, never written. An
//         approved re-entry is refused the same way when someone who joined after the post parked
//         lacks what it carries (they were not part of the decision; sending again asks again). A
//         reply in a reply thread keeps, on its disclosure list, the approved readers who read its
//         root by scope rather than by the root's list (inheritVisibility). A
//         contact discussion keeps rule 11c. The parked result tells the model, in plain words,
//         that the post is not sent, why, that the requester decides on the card, and that one
//         approval covers later posts of the same kind (postDisclosureRelay).
//      f. A PERSON'S OWN CLIENT IS JUDGED ON ITS POSTS ONLY (2026-11-12, owner ruling). Judging
//         every write of a connection bound to no agent parked the person's own dashboard edits
//         (create, share, edit, delete) for approval, which never happened before rule 14: such a
//         client is the person acting, as in the web UI. So for a person-client frame
//         (`isPersonClientFrame`, or a sandbox hop captured from one) every write OTHER than a post
//         into a kernel thread (a tool without `taintPostAudience`) is not judged
//         (`personClientWriteUnjudged`): no rule 6/8b parking or refusal, no rule-13 narrowing of
//         its approvals, and what it writes into scope-tagged sinks (memory, knowledge, files,
//         config) carries the empty stamp a UI write carries, never the window, so nothing it
//         writes is hidden. A gated tool keeps its own gate and deciding scope. The window is
//         still RECORDED (reads accumulate) so its posts are judged by 14a-e unchanged.

// A BUG REPORT ABOUT LIAISON IS NEVER JUDGED (2026-11-09, owner ruling: no friction on internal
// actions; gate only outbound data, money and customer sends). `kernel:report_bug` files into
// the org's own Bug Reports inbox, or, where reports go only to the Liaison team, prepares a
// draft that leaves only on its reporter's own click on the exact payload. Neither is judged
// here (`taintUnjudgedWrite`), and the tool declares no outward effect, so neither the scope
// taint nor the outside-content hold (taint.ts) parks it: a member's agent filed two reports
// after reading Boxtal documents and both waited for an admin's approval.

// Sink identifiers are the real table, schema-qualified, with the UNPREFIXED base schema name:
//   kernel.messages          (db/schema/kernel/threads.ts)
//   kernel.agent_memory      (db/schema/kernel/agent-memory.ts)
//   app_knowledge.documents  (apps/knowledge, via schemaRef("app_knowledge"))
// SCHEMA_PREFIX is applied to schema names at runtime only; it is never part of the identifier,
// so the answer does not depend on it. P2a-T18, which adds the `writesToTable` annotation to the
// tool registry entry type (modules/apps/app-registries.ts), must annotate every tool with
// exactly this form: an enforcing-sink tool with one of the three strings above, character for
// character, and every other write tool with its own `schema.table`.
//
// A RESTRICTED RESOURCE'S READ NARROWS THE TURN (2026-11-12). A dashboard table follows its own
// sharing, below any scope: everyone holds `kernel:dashboards:read`, few may read the payroll
// table. Judged on scopes alone, copying its rows into an org-wide table ran at once.
//
//  15. a. A read of a shared resource declares the resource TYPE as its `readsFromTable` (a
//         SHAREABLE_RESOURCES key, `kernel.dashboard_table` for tables_query) and its id as the
//         row: the read files it as an origin, like A46b, and never authorizes a write (no tool
//         writes to a resource type).
//      b. Every write of that turn (execute-tool.ts, after rules 6 to 14, whatever the scope taint
//         holds: `kernel:dashboards:read` is every member's, so it classifies nothing) has readers: the
//         target resource's (`sinkReadersResource`), the acting user (`sinkReadersSelf`), the
//         conversation's (`sinkReadersConversation`), a post's thread (`taintPostAudience`), else
//         unbounded. It runs at once only when every reader also reads every restricted resource
//         the turn read (resourceReadsGap); a resource the whole org sees narrows nothing.
//      c. Otherwise it parks for the REQUESTER alone (the approval is owner-routed to them, who
//         read the resource): never inline, never refused silently, never notified to the org's
//         deciders, who may not read the resource. A call no person asked for is refused.
//      d. The record is per turn (the live origin store, forwarded across a hop like A46b): the
//         reply stamp carries the scopes only, so a later turn is judged by its own reads.
//      e. THE ROOM FLOOR REACHES IT. The agent's own answer is the turn's widest write: it lands in
//         the conversation, and the reply stamp says `kernel:dashboards:read`, which everyone
//         holds. So the room floor (effective-scope.ts) is applied to the resource's readers: in a
//         turn whose room counts people (`roomPeople` on the frame: a conversation's people, the
//         requester alone in a DM with the agent), a read of a restricted resource some of them
//         may not read is withheld by the room, the same as a scope the floor took away
//         (execute-tool.ts, `roomWithheldResourceRead`). The call returns "not read here", the
//         resource's scope joins the turn's `withheld`, and the requester's card offers "Continue
//         in a DM" and "Share anyway": the rerun bypasses the floor (no `roomPeople`) and writes
//         the answer with the room's people on its disclosure list, audited. A routine tick has
//         no floor. Later turns: the read never happened in that room, and a turn floored by
//         another room replays only that room's history.
//      f. A RESTRICTED RECORD IS FLOORED THE SAME WAY (2026-12-03). A read whose result holds a
//         record closed to the organization (`restrictedRows`, stamped `restricted:<kind>:<id>`)
//         in a room where someone is off that record's list is withheld by the room through the
//         same `roomWithheldResourceRead`, judged on the result (which record a read returns is
//         known only then), before the model sees it; the record kind's read scope joins
//         `withheld`, so the requester gets the same card. Rule 11 judges tool posts only, so
//         without this the answer itself carried the record into the room. It applies to every
//         tool declaring restricted rows, whatever its `readOnly` says, and on an approved call's
//         result posted into the conversation (restricted-room-floor.ts): a list keeps the rows
//         everyone there reads and, in a room, gives no total and one neutral note; a one-record
//         read is withheld whole; a write stands, reported done without the record and never
//         retried. A contact read leaves such records out of its linked records. The history
//         drops an earlier message whose stamp carries such a record (room-resource-history.ts),
//         and the reason given is the record's reader list, or that it could not be checked.
//
// SAME-RESOURCE ALLOWANCE (A46). The taint also records WHERE it came from: per table, the row
// ids the turn's scoped reads RETURNED (A46b: filed after the read succeeded, never from its
// arguments alone, so a failed, refused, empty or scope-free read files nothing). A write outside the enforcing sinks is allowed when the
// tool declares its target table AND its target row, and every target row is among that table's
// origin rows. A different row, a different table, a declared table with no target row, or an
// undeclared target is refused through the same withheld-capability path as before.
//
// The match is exact and literal. No schema stripping, prefix stripping, case folding, trimming
// or prefix matching: app_mail.messages shares the base name "messages" with the kernel table,
// so any normalization would let a mail write pass as an enforcing sink. A bare, prefixed,
// unknown or differently spelled name is therefore non-enforcing (fail closed).

import { isAnnotatedReadOnly } from "~/apps/mcp-manager/default-policy"
import type { McpToolAnnotations } from "~/apps/mcp-manager/types"
import { resolveRequiredScopes } from "~/modules/agent/scopes/required-scopes"
import { isExactOnlyScope } from "~/modules/agent/scopes/scope-coverage"
import { approvalResourceOwnerRegistry, entityRegistry } from "~/modules/apps/app-registries"
import { connectionToolNamespace, isValidSlug } from "~/modules/mcp-client/naming"
import { accessRouteSentence, missingAccessError } from "~/modules/permissions/missing-access"
import { refusalText } from "~/modules/permissions/refusal"
import { isRestrictedScope, RESTRICTED_SCOPE_PREFIX } from "~/modules/permissions/restricted-scope"

// The three enforcing sinks, named so a tool registration's `writesToTable` imports the exact
// string instead of retyping it.
export const SINK_KERNEL_MESSAGES = "kernel.messages"
export const SINK_KERNEL_AGENT_MEMORY = "kernel.agent_memory"
export const SINK_APP_KNOWLEDGE_DOCUMENTS = "app_knowledge.documents"

// The closed list of requiredScopes-enforcing sinks. Extending it is a spec change, not an
// implementation choice.
export const TAINT_ENFORCING_SINKS: ReadonlySet<string> = new Set([
  SINK_KERNEL_MESSAGES,
  SINK_KERNEL_AGENT_MEMORY,
  SINK_APP_KNOWLEDGE_DOCUMENTS,
])

// KERNEL CONTROL-PLANE SINKS. spec-security.md "Scope taint on writes" names what the rule
// protects: record types with no `requiredScopes`-aware read predicate, "projects, tickets,
// contacts, files, mail, skills, routines". The kernel's own control-plane rows are not of that
// kind. They carry no business record and are never read back as one:
//
//   kernel.agent_runs             a sub-run dispatched by `spawn_agent`. The child is not an
//                                 escape hatch: `spawnAgent` hands it `parentTaintScopes` and
//                                 `subrun-worker` seeds the child accumulator with them, so the
//                                 child starts AT LEAST as tainted as its parent and every write
//                                 it attempts meets this same rule.
//   kernel.sub_agent_definitions  a reusable ROLE (slug, whenToUse, scope ceiling, tool lists).
//                                 A role definition is configuration; its ceiling is already
//                                 bounded by the author's own grantable scopes.
//   kernel.scope_requests         a request for access, readable only by the admins who decide
//                                 it, and the whole point of the row is to be shown to them.
//
// Refusing these three made the rule self-defeating: a tainted turn could neither delegate the
// work to a narrower-scoped sub-agent nor ASK for the scope it was missing, which is exactly the
// pressure A46 identified as pushing people to widen scopes instead. Allowing them changes no
// domain-write answer: a ticket, contact or file write from the same tainted turn is refused
// exactly as before. Extending this list, like extending TAINT_ENFORCING_SINKS, is a spec change.
export const SINK_KERNEL_AGENT_RUNS = "kernel.agent_runs"
export const SINK_KERNEL_SUB_AGENT_DEFINITIONS = "kernel.sub_agent_definitions"
export const SINK_KERNEL_SCOPE_REQUESTS = "kernel.scope_requests"
//
// A person's own notification settings (spec S17/S18, 2026-09-28): the grid and work hours
// (kernel.user_preferences), per-app rules (kernel.attention_subscriptions) and thread mutes
// (kernel.user_thread_state). Each row belongs to the person whose turn it is and is read back
// only by them, and the tools that write them (notifications_set, notification_rules_set,
// thread_mute_set) take enums, booleans, ids and an IANA zone, no free text. Nothing scoped can
// be carried to anyone else through them. Refusing them meant an agent whose turn had recalled a
// memory could not honour "don't notify me on my phone for tickets".
export const SINK_KERNEL_USER_PREFERENCES = "kernel.user_preferences"
export const SINK_KERNEL_ATTENTION_SUBSCRIPTIONS = "kernel.attention_subscriptions"
export const SINK_KERNEL_USER_THREAD_STATE = "kernel.user_thread_state"
//
// Away days (kernel.away_ranges, `set_away`): dates, weekdays and member ids, no free text and
// never a reason, so nothing scoped a turn read can be carried in one. Who may write which
// person's range is the tool's own rule (outside text and non-person turns park it).
export const SINK_KERNEL_AWAY_RANGES = "kernel.away_ranges"

export const TAINT_CONTROL_PLANE_SINKS: ReadonlySet<string> = new Set([
  SINK_KERNEL_AGENT_RUNS,
  SINK_KERNEL_SUB_AGENT_DEFINITIONS,
  SINK_KERNEL_SCOPE_REQUESTS,
  SINK_KERNEL_USER_PREFERENCES,
  SINK_KERNEL_ATTENTION_SUBSCRIPTIONS,
  SINK_KERNEL_USER_THREAD_STATE,
  SINK_KERNEL_AWAY_RANGES,
])

// LOW-SENSITIVITY SINKS (owner decision, 2026-09-30). Project tasks, their checklist items and
// their dependencies are work tracking: a tainted turn may create or change them, and what the
// agent writes there on the user's instruction is the user's responsibility. Refusing them meant
// that after any ordinary scoped read in a conversation nobody could file a task or tick a
// checklist item. The list is narrow on purpose: a project itself, its statuses and every other
// app table keep the rule, and extending it is a product decision, like the lists above.
export const SINK_APP_PROJECTS_TASKS = "app_projects.tasks"
export const SINK_APP_PROJECTS_TASK_CHECKLIST_ITEMS = "app_projects.task_checklist_items"
export const SINK_APP_PROJECTS_TASK_DEPENDENCIES = "app_projects.task_dependencies"

export const TAINT_LOW_SENSITIVITY_SINKS: ReadonlySet<string> = new Set([
  SINK_APP_PROJECTS_TASKS,
  SINK_APP_PROJECTS_TASK_CHECKLIST_ITEMS,
  SINK_APP_PROJECTS_TASK_DEPENDENCIES,
])

// CONTROL-PLANE ROWS THAT CARRY FREE TEXT. A scope request's reason and a sub-agent role's text
// (whenToUse, system prompt) are read by the admins who decide or edit them, and an admin holding
// `*` does not hold an exact-only scope or a record closed to the organization. So the
// control-plane allowance covers them only for a taint every role can share: after a read
// narrower than any role (`taintNarrowerThanRoles`), the write is judged by its readers like any
// other sink. An ordinary taint keeps the allowance, and a call refused before it ran (a missing
// access) taints nothing, so asking for the access one lacks still works.
export const TAINT_CONTROL_PLANE_TEXT_SINKS: ReadonlySet<string> = new Set([
  SINK_KERNEL_SUB_AGENT_DEFINITIONS,
  SINK_KERNEL_SCOPE_REQUESTS,
])

/**
 * A taint narrower than any role: it holds a restricted record's scope (`restricted:`, a record
 * closed to the organization, read only by its list) or an exact-only scope (a margin, a cost
 * rate, a timesheet, a bare marker such as `clevel`: held only by its exact grant, never by a
 * wildcard). The low-sensitivity allowance above was decided for ordinary work data that most of
 * the org reads anyway; it never covers such a taint, since a task title or checklist line copied
 * from a record shared with two people is read by everyone on the project (2026-11-19). The write
 * is then judged by its readers like every other sink: it runs when they all hold the taint, and
 * parks for the requester otherwise (rule 8b).
 */
export function taintNarrowerThanRoles(taintScopes: readonly string[]): boolean {
  return taintScopes.some(
    (s) => isRestrictedScope(s) || (!UNKNOWN_TURN_TAINT.includes(s) && isExactOnlyScope(s)),
  )
}

// What a tool call refused by scope taint returns in place of the tool's normal result. The
// call was admitted to the catalog and refused mid-execution, so it is a runtime error shape of
// its own, distinct from the spawn-time subset codes.
export type ScopeTaintBlockedError = {
  ok: false
  code: "E_SCOPE_TAINT_BLOCKED"
  writeTargetTable: string
  reason: "scope_taint_blocked"
  /** What the model must tell the user: the refusal rides on the result, where it is read. */
  message: string
  /** Its way forward, and the access the person lacks when the refusal is theirs (D348). */
  details?: Record<string, unknown>
}

/**
 * Who the refused write would have exposed the turn's data to.
 *   sink       the target table, readable by people not required to hold the scopes
 *   requester  the approval a gated write would create: the person asking lacks them
 *   member     the same approval: a human member of the conversation it surfaces in lacks them
 *   unbounded  a sequenced @ref step citing an action that is not the requester's own pending
 *              request, so the bundle's audience cannot be narrowed by this turn (rule 8f)
 *   readers    the target table's declared readers (`sinkReadScope`): one of them lacks them
 *   participants  a new thread's title or references, read by its participants: one lacks them
 *   poster     a post made for the requester, who does not hold them (rule 14a): nobody entitled
 *              can share it, and it is never written hidden
 */
export type ScopeTaintAudience =
  | "sink"
  | "requester"
  | "member"
  | "unbounded"
  | "readers"
  | "participants"
  | "poster"

function describeTaintScopes(taintScopes: readonly string[]): string {
  const real = taintScopes.filter((s) => !UNKNOWN_TURN_TAINT.includes(s))
  if (real.length === 0) return "data whose required scopes could not be determined"
  return `data that requires ${real.join(", ")}`
}

/** Who lacks what, counted, never named (the refusal must not reveal who holds what). */
export type ScopeTaintGap = { missingScopes: readonly string[]; lacking: number | null }

function describeAudience(
  writeTargetTable: string,
  audience: ScopeTaintAudience,
  sinkReadScope?: string,
): string {
  switch (audience) {
    case "readers":
      return `${writeTargetTable} can be read by everyone holding ${sinkReadScope ?? "its read scope"} or write access to it, whatever their account status, and at least one of them does not hold all of those scopes`
    case "requester":
      return "the approval this gated action would create would be shown to you, the requester, and you do not hold all of those scopes"
    case "member":
      return "the approval this gated action would create would surface in this conversation, and at least one human member of it does not hold all of those scopes"
    case "participants":
      return "the title and references of the new thread are shown to every participant (you and the people you added), and at least one of them does not hold all of those scopes"
    case "poster":
      return "this message is posted for you, and you do not hold all of those scopes yourself, so nobody entitled can share it with this conversation and it is never written where its readers could not see it"
    case "unbounded":
      return "this gated action cites an earlier action (@ref) that is not your own pending request, so its approval cannot be limited to people who hold those scopes"
    default:
      return writeTargetTable === UNDECLARED_WRITE_TARGET
        ? "this tool does not declare what it writes, so its target counts as readable by people who are not required to hold those scopes"
        : `${writeTargetTable} is readable by people who are not required to hold those scopes`
  }
}

/** Who the counted people are, per audience, for "N <who> lack ...". */
function lackingNoun(audience: ScopeTaintAudience, n: number): string {
  const one = n === 1
  switch (audience) {
    case "requester":
    case "poster":
      return one ? "person (you)" : "people"
    case "member":
      return one ? "member of this conversation" : "members of this conversation"
    case "participants":
      return one ? "participant" : "participants"
    default:
      return one ? "reader" : "readers"
  }
}

function describeGap(
  taintScopes: readonly string[],
  audience: ScopeTaintAudience,
  gap?: ScopeTaintGap,
): string {
  const real = taintScopes.filter((s) => !UNKNOWN_TURN_TAINT.includes(s))
  const missing = gap && gap.missingScopes.length > 0 ? gap.missingScopes : real
  const named = missing.length > 0 ? missing.join(", ") : "scopes that could not be determined"
  if (gap && typeof gap.lacking === "number" && gap.lacking > 0) {
    const verb = gap.lacking === 1 ? "lacks" : "lack"
    return `Missing scope(s): ${named}; ${gap.lacking} ${lackingNoun(audience, gap.lacking)} who would see what it writes ${verb} them.`
  }
  return `Missing scope(s): ${named}; how many of the people who would see what it writes lack them could not be counted.`
}

/**
 * The refusal the model reads. A bare `{ ok: false, code }` was answered with
 * "I have replied to the ticket" on the Flash Lite bench: nothing in the result
 * said the write did not happen. The rule lives here, at the moment it applies.
 *
 * It names WHAT the turn read and WHERE the write would have taken it. It used to
 * say "some room members lack" the scopes, which the check never looked at, so the
 * one DM where every member held everything read as a platform bug.
 *
 * It names the MISSING scopes and HOW MANY of the people who would see the write lack
 * them, never who (rule 7). And it states the only real remedies, because a model
 * left to guess invented one the product does not have ("open a fresh direct
 * conversation"): a person holding the scopes acts in the app, or an admin adjusts
 * scopes. A new conversation is not a remedy and must never be suggested.
 */
export const SCOPE_TAINT_BLOCKED_MESSAGE = (
  writeTargetTable: string,
  taintScopes: readonly string[],
  audience: ScopeTaintAudience = "sink",
  sinkReadScope?: string,
  gap?: ScopeTaintGap,
): string =>
  refusalText(
    `NOT EXECUTED: this conversation has read ${describeTaintScopes(taintScopes)}, and ${describeAudience(writeTargetTable, audience, sinkReadScope)}, so the write to ${writeTargetTable} could disclose it. ${describeGap(taintScopes, audience, gap)} Reads are not affected. Nothing was sent, created or changed. Tell the user the action was blocked by scope taint and why, in the past tense of the attempt ("my attempt to reply was blocked"), never as done; do not retry it this turn. Starting a new conversation is NOT possible: it does not clear this, so never suggest a new, fresh or separate conversation.`,
    taintWayForward(taintScopes, audience, gap),
  )

/**
 * The scopes the PERSON asking lacks, when the refusal is theirs (they are the audience that
 * lacks what the turn read): what they can ask an administrator for. Empty otherwise.
 */
export function taintRequesterMissing(
  taintScopes: readonly string[],
  audience: ScopeTaintAudience,
  gap?: ScopeTaintGap,
): string[] {
  if (audience !== "requester" && audience !== "poster") return []
  const real = taintScopes.filter((s) => !UNKNOWN_TURN_TAINT.includes(s))
  const missing = gap && gap.missingScopes.length > 0 ? gap.missingScopes : real
  return [...missing].filter((s) => !isRestrictedScope(s))
}

/**
 * The way forward of a taint refusal, per who lacks what the turn read (D348): the person
 * asking lacks it (they may request it), the person asking holds it but someone else who would
 * see the write does not (they can act in the app themselves), or the write's readers lack it.
 */
export function taintWayForward(
  taintScopes: readonly string[],
  audience: ScopeTaintAudience,
  gap?: ScopeTaintGap,
): string {
  const own = taintRequesterMissing(taintScopes, audience, gap)
  if (own.length > 0) {
    return `the person you act for does not hold ${own.join(", ")}, so they cannot share it. ${accessRouteSentence(own)} Offer to request it for them; once granted, the action can be asked again. Or a person who holds it performs the action themselves in the app.`
  }
  if (audience === "member" || audience === "participants") {
    return "the person you act for holds this access, so they can perform the action themselves in the app; or an admin adjusts scopes (grants the missing scope(s) to the people lacking them)."
  }
  return "a person who holds the missing scope(s) performs the action themselves in the app, or an admin adjusts scopes (grants the missing scope(s) to the people lacking them, or removes their access to where this would be written)."
}

/**
 * The details a taint refusal carries (refusal.ts): its way forward, and the access the person
 * asking lacks with its request route (missing-access.ts) when the refusal is theirs.
 */
export function taintRefusalDetails(
  taintScopes: readonly string[],
  audience: ScopeTaintAudience,
  gap?: ScopeTaintGap,
): Record<string, unknown> {
  const own = taintRequesterMissing(taintScopes, audience, gap)
  const refusal = { kind: "taint", wayForward: taintWayForward(taintScopes, audience, gap) }
  return own.length > 0 ? { ...missingAccessError({ scopes: own }).details, refusal } : { refusal }
}

/**
 * The one refusal left for a tainted gated write's audience (rule 8): nobody who may decide it
 * holds what the turn read. Same remedies as rule 7; it names the deciding scope, never who.
 */
export const SCOPE_TAINT_NO_DECIDER_MESSAGE = (
  taintScopes: readonly string[],
  approveScope: string,
): string =>
  refusalText(
    `NOT EXECUTED: this conversation has read ${describeTaintScopes(taintScopes)}, so this action needs the approval of someone who holds those scopes, and nobody holding ${approveScope} (who may approve it) holds all of them. No approval was created. Nothing was sent, created or changed. Tell the user the action was blocked by scope taint and why, in the past tense of the attempt, never as done; do not retry it this turn. Starting a new conversation is NOT possible: it does not clear this, so never suggest a new, fresh or separate conversation.`,
    `the only remedy is that an admin adjusts scopes: grants those scopes to an approver, or ${approveScope} to someone who holds them.`,
  )

/**
 * A write gated on its own after the turn read a restricted record or a shared resource only some
 * people see (rule 15): nobody who holds its deciding scope may also read what the turn read, so
 * no card can be parked. Says who must approve it and how the user can go on (D348: no refusal
 * the user cannot understand).
 */
export const SCOPE_TAINT_NO_SOURCE_DECIDER_MESSAGE = (
  taintScopes: readonly string[],
  approveScope: string,
): string =>
  refusalText(
    `NOT EXECUTED: this action needs the approval of someone who holds ${approveScope} and may also read ${describeTaintScopes(taintScopes)} that this conversation read, which only some people may read. Nobody holds both, so no approval could be created. Nothing was sent, created or changed. Tell the user plainly, in the past tense of the attempt: approving it takes ${approveScope} and access to what was read; do not retry it this turn.`,
    `an admin grants ${approveScope} to someone who may read it, or the user asks for ${approveScope} (offer to request it with kernel__request_scope) and then asks again.`,
  )

/** The apps a taint's data came from, in plain words ("shopify, shipping, contacts"). */
export function taintSourceApps(taintScopes: readonly string[]): string[] {
  const apps = new Set<string>()
  for (const scope of taintScopes) {
    if (UNKNOWN_TURN_TAINT.includes(scope)) continue
    // A restricted record's scope names its app in its kind (`restricted:agreements.agreement:<id>`).
    if (scope.startsWith(RESTRICTED_SCOPE_PREFIX)) {
      const app = scope.slice(RESTRICTED_SCOPE_PREFIX.length).split(".")[0]
      if (app) apps.add(app)
      continue
    }
    const [app, resource] = scope.split(":")
    // A kernel scope names its resource (contacts, agent memory), which is what a person reads.
    const name = app === "kernel" ? resource : app
    if (name && name !== "*") apps.add(name)
  }
  return [...apps].sort()
}

/** A manifest entity, as the surface label reads it: its name and its physical table. */
export interface TaintSurfaceEntity {
  name: string
  tableName?: string
}

/**
 * What a tainted proposal's card calls the place it writes to (rule 8): the app entity whose
 * table the write lands in ("this ticket", "this conversation"), read from the app's own
 * manifest entities, else the write target's table name. `targetTables` are the tables the
 * tool declares it writes to or acts on (writesToTable, resourceOwner table), schema-qualified
 * or bare.
 */
export function taintSurfaceLabel(
  targetTables: ReadonlyArray<string | undefined>,
  entities: readonly TaintSurfaceEntity[],
): string {
  for (const target of targetTables) {
    if (!target) continue
    const bare = target.includes(".") ? target.slice(target.lastIndexOf(".") + 1) : target
    const onTable = entities.filter((e) => e.tableName === bare)
    // Several entities over one table (a document and its PDF): the one named for the table.
    const entity = onTable.find((e) => e.name === bare || `${e.name}s` === bare) ?? onTable[0]
    if (entity) return `this ${entity.name.replace(/_/g, " ")}`
  }
  const table = targetTables.find((t): t is string => !!t)
  return table ? tableInWords(table) : "where it is written"
}

/**
 * A table no manifest entity names, in the words a person reads: its record kind and its app
 * (`app_projects.days_off` is "days off in projects"), never the table's own name.
 */
function tableInWords(table: string): string {
  const dot = table.lastIndexOf(".")
  const schema = dot === -1 ? "" : table.slice(0, dot)
  const kind = (dot === -1 ? table : table.slice(dot + 1)).replace(/_/g, " ").trim()
  const app = schema.startsWith("app_") ? schema.slice(4).replace(/_/g, " ") : ""
  if (!kind) return "where it is written"
  return app ? `${kind} in ${app}` : kind
}

/** {@link taintSurfaceLabel} for a registered tool, from the live registry of its org. */
export function taintSurfaceLabelForTool(
  orgId: string,
  toolName: string,
  writesToTable?: string,
): string {
  const sep = toolName.indexOf(":")
  const appName = sep === -1 ? toolName : toolName.slice(0, sep)
  const shortName = sep === -1 ? "" : toolName.slice(sep + 1)
  const entities: TaintSurfaceEntity[] = []
  for (const [[, regApp, name], decl] of entityRegistry.entriesOf(orgId)) {
    if (regApp === appName) entities.push({ name, tableName: decl.tableName })
  }
  const owner = approvalResourceOwnerRegistry.get([orgId, appName, shortName])
  const ownerTable = owner && "table" in owner ? owner.table : undefined
  return taintSurfaceLabel([writesToTable, ownerTable], entities)
}

/**
 * The card line of a tainted proposal some readers of its target cannot see (rule 8): approving
 * it is the disclosure, so the card says so, briefly, naming apps and never people or data.
 */
export function taintDisclosureLine(taintScopes: readonly string[], surface: string): string {
  const apps = taintSourceApps(taintScopes)
  const from = apps.length > 0 ? `${apps.join(", ")} data` : "data"
  const line = `Drafted after reading ${from} that some people who can read ${surface} cannot see: approving shares it with them.`
  return line.length <= 200
    ? line
    : `Drafted after reading data some people who can read ${surface} cannot see: approving shares it with them.`
}

/**
 * The card line of an agent post that some people of the conversation it goes to cannot read
 * (rule 11): approving it shares the message with them. `hidden` null: not countable.
 */
export function taintPostDisclosureLine(
  taintScopes: readonly string[],
  hidden: number | null,
): string {
  const apps = taintSourceApps(taintScopes)
  const from = apps.length > 0 ? `${apps.join(", ")} data` : "data"
  const who = hidden === null ? "Some people" : hidden === 1 ? "1 person" : `${hidden} people`
  const line = `${who} in this conversation cannot see ${from} this conversation read: approving shares this message, and later ones like it here, with them.`
  return line.length <= 200
    ? line
    : `${who} in this conversation cannot see data this conversation read: approving shares this message, and later ones like it here, with them.`
}

/**
 * What the model is told about a post parked by rule 11 (rule 14): it is not sent, why, who
 * decides and where, and that one approval covers later posts of the same kind in this
 * conversation. Plain words, read by small models.
 */
export function postDisclosureRelay(taintScopes: readonly string[], hidden: number | null): string {
  const apps = taintSourceApps(taintScopes)
  const from = apps.length > 0 ? `${apps.join(", ")} data` : "data"
  const who = hidden === null ? "Some people" : hidden === 1 ? "1 person" : `${hidden} people`
  return `This message is NOT sent yet. ${who} in this conversation cannot see ${from} read in this session, so posting it would share that data with them. The user you act for decides: they approve or decline it on the approval card (approvalHandle). Tell them that. Once they approve, it is posted, and later posts with the same kind of data in this conversation go through without asking again. Nothing is ever posted hidden. Do not retry the call.`
}

export function toScopeTaintBlockedError(
  writeTargetTable: string,
  taintScopes: readonly string[],
  audience: ScopeTaintAudience = "sink",
  gap?: ScopeTaintGap,
): ScopeTaintBlockedError {
  return {
    ok: false,
    code: "E_SCOPE_TAINT_BLOCKED",
    writeTargetTable,
    reason: "scope_taint_blocked",
    message: SCOPE_TAINT_BLOCKED_MESSAGE(writeTargetTable, taintScopes, audience, undefined, gap),
    details: taintRefusalDetails(taintScopes, audience, gap),
  }
}

/**
 * THE PLATFORM'S OWN TAINT REFUSAL, told apart from a handler that merely says so.
 *
 * A call the platform refused by scope taint never ran, so the MCP gateway records nothing of
 * its own scopes into the per-(org, agent) window (recording the refused write's `:write` scope
 * renewed the block on every retry). The code alone cannot say who refused: any handler,
 * sandboxed ones included, can return `{ error: { code: "E_SCOPE_TAINT_BLOCKED" } }` after
 * reading, and matching the code let such a read escape the taint (security review, PoC 5).
 * The dispatch's own refusal is marked with this module-private symbol, which a handler cannot
 * produce: a sandboxed result crosses a serialisation boundary, and `normalizeToolErrorResult`
 * rebuilds every handler error object field by field.
 */
const PLATFORM_TAINT_REFUSAL: unique symbol = Symbol("liaison.platformTaintRefusal")

/** Mark an error object (or a thrown Error) as the platform's own taint refusal. */
export function markPlatformTaintRefusal<T extends object>(value: T): T {
  Object.defineProperty(value, PLATFORM_TAINT_REFUSAL, { value: true, enumerable: false })
  return value
}

/** True only for a refusal marked by `markPlatformTaintRefusal`. */
export function isPlatformTaintRefusal(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { [PLATFORM_TAINT_REFUSAL]?: unknown })[PLATFORM_TAINT_REFUSAL] === true
  )
}

/**
 * A CALL THE PLATFORM TURNED DOWN BEFORE ITS HANDLER RAN read nothing, so it adds nothing to a
 * turn's taint. A person without the scope, or arguments that fail the schema: recording the
 * tool's scopes for those tainted the session with what the person may not read, and every later
 * write was refused for scopes nobody had touched.
 *
 * Marked as the taint refusal above is, so a handler cannot claim it. The mark names the tool
 * refused: a handler that ran and lets a nested call's refusal reach its caller carries the
 * nested tool's name, and its own read still counts.
 */
const REFUSED_BEFORE_RUN: unique symbol = Symbol("liaison.refusedBeforeRun")

/** Mark an error object (or a thrown Error) as `toolName`'s refusal before its handler ran. */
export function markRefusedBeforeRun<T extends object>(value: T, toolName: string): T {
  Object.defineProperty(value, REFUSED_BEFORE_RUN, { value: toolName, enumerable: false })
  return value
}

/** True only when `toolName` itself was marked by `markRefusedBeforeRun`. */
export function wasRefusedBeforeRun(value: unknown, toolName: string): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { [REFUSED_BEFORE_RUN]?: unknown })[REFUSED_BEFORE_RUN] === toolName
  )
}

/**
 * Where a turn's scoped reads came from: for each table, the row ids the turn read out of it.
 * The same-resource allowance (A46) is decided against this map and nothing else.
 */
export type TaintOriginRows = Readonly<Record<string, readonly string[]>>

/**
 * The turn's live origin store: what it has filed so far, and the way a read files more. The
 * per-turn accumulator is the implementation; the type exists so a caller that has crossed a
 * hop losing the run frame (the sandbox bridge) can forward the STORE rather than a snapshot
 * of it, which is what lets an in-sandbox read file an origin at all.
 */
export type TaintOriginStore = {
  originRows: () => TaintOriginRows
  recordOriginRows: (table: string, rowIds: readonly string[]) => void
  /** Adds scopes a read's result carried (a tool's `resultTaintWhen`) to the turn's set. */
  recordInjected: (requiredScopes: string[]) => void
  /** The same, remembered as read just now, so a window that stamps read times can stamp them. */
  recordResultScopes: (requiredScopes: string[]) => void
}

/** How deep `resultHoldsField` looks; a part nested deeper counts as held (fail closed). */
const RESULT_FIELD_DEPTH = 8

/**
 * Does a successful result hold one of `fields` with a value (not null), at any depth? A tool's
 * `resultTaintWhen` asks this of what it returned: the parts it names are classified by a
 * narrower read scope than the tool's own. A result nested past the walk counts as holding one.
 */
export function resultHoldsField(result: unknown, fields: readonly string[], depth = 0): boolean {
  if (result === null || typeof result !== "object") return false
  if (depth > RESULT_FIELD_DEPTH) return true
  if (Array.isArray(result)) return result.some((item) => resultHoldsField(item, fields, depth + 1))
  const row = result as Record<string, unknown>
  for (const field of fields) {
    if (Object.hasOwn(row, field) && row[field] !== null && row[field] !== undefined) return true
  }
  return Object.values(row).some((child) => resultHoldsField(child, fields, depth + 1))
}

/**
 * The SAME-RESOURCE ALLOWANCE (A46, an amendment to A3). A tainted turn that read ticket A and
 * replies to ticket A is the everyday support routine, and refusing it pushed people towards
 * widening scopes to dodge the taint, which is worse than a narrow allowance. So a write is also
 * allowed when it stays on the rows the taint itself came from: the tool must declare its target
 * TABLE and the target ROW, the table must be one the turn read, and every target row must be
 * among that table's origin rows. A different row, a different table, an empty target row list or
 * an undeclared target is refused exactly as before.
 */
function isSameResourceWrite(
  writeTargetTable: string,
  writeTargetRowIds: readonly string[] | undefined,
  originRows: TaintOriginRows | undefined,
): boolean {
  if (!originRows || !writeTargetRowIds || writeTargetRowIds.length === 0) return false
  const origins = originRows[writeTargetTable]
  if (!origins || origins.length === 0) return false
  const allowed = new Set(origins)
  return writeTargetRowIds.every((id) => allowed.has(id))
}

export function checkScopeTaint(
  accumulatedRequiredScopes: string[],
  writeTargetTable: string,
  sameResource?: { rowIds?: readonly string[]; originRows?: TaintOriginRows },
): { allowed: boolean; reason?: string } {
  if (
    accumulatedRequiredScopes.length === 0 ||
    TAINT_ENFORCING_SINKS.has(writeTargetTable) ||
    (TAINT_CONTROL_PLANE_SINKS.has(writeTargetTable) &&
      !(
        TAINT_CONTROL_PLANE_TEXT_SINKS.has(writeTargetTable) &&
        taintNarrowerThanRoles(accumulatedRequiredScopes)
      )) ||
    (TAINT_LOW_SENSITIVITY_SINKS.has(writeTargetTable) &&
      !taintNarrowerThanRoles(accumulatedRequiredScopes))
  ) {
    return { allowed: true }
  }
  if (isSameResourceWrite(writeTargetTable, sameResource?.rowIds, sameResource?.originRows)) {
    return { allowed: true }
  }
  return { allowed: false, reason: "scope_taint_blocked" }
}

// The write target reported for a refused tool that declares none. Not a `schema.table`, so it
// can never be mistaken for a real table.
export const UNDECLARED_WRITE_TARGET = "undeclared"

/**
 * The stand-in for a turn whose accumulated scope set could not be determined:
 * a frame with no accumulator, a persisted set that would not parse. Non-empty,
 * so every check below reads it as a TAINTED turn and an undeclared write is
 * refused; not a real scope string, so it can never be mistaken for one. An
 * empty array is the opposite claim -- "this turn touched no scoped data" --
 * which is precisely what an unreadable value cannot assert.
 *
 * Unknown taint blocks LAUNDERING, it does not stop a turn answering: the three
 * enforcing sinks and a readOnly tool still pass.
 */
export const UNKNOWN_TURN_TAINT: readonly string[] = ["scope_taint:unknown"]

export type ToolTaintDeclaration = {
  readOnly?: boolean
  /** A statically gated tool: judged at the dispatch, where the approval's audience is known
   *  (see the header, consequence 2). */
  gated?: boolean
  writesToTable?: string
  /** The scope every reader of `writesToTable` must hold (consequence 4): the write is judged
   *  at the dispatch against that audience instead of refused here. */
  sinkReadScope?: string
  /** The acting user is the write's only reader (rule 6d): judged at the dispatch by that
   *  user's grants instead of refused here. */
  sinkReadersSelf?: boolean
  /** The requester and the conversation's participants are the write's only readers (rule 6e):
   *  judged at the dispatch by their grants instead of refused here. */
  sinkReadersConversation?: boolean
  /** The readers of one shared resource are the write's readers (rule 6j): judged at the
   *  dispatch by their grants instead of refused here. */
  sinkReadersResource?: { type: string; idParam: string }
  /** The table this READ tool reads its rows from, schema-qualified like `writesToTable`. It is
   *  what makes the read an origin for the same-resource allowance; it never authorizes a write
   *  (a tool declaring it and no `writesToTable` is still judged by `readOnly`). */
  readsFromTable?: string
  /** The parameter naming the row this call targets, in the table the tool declares
   *  (`writesToTable` for a write, `readsFromTable` for a read). The value may be a single id or
   *  an array of ids. Without it a write has no row to compare and the allowance cannot apply. */
  targetRowParam?: string
  /** Where the row ids live in this READ tool's RESULT (A46b): a dot path, walked through arrays,
   *  ending either on the ids themselves or on objects carrying an `id`. Absent, the default path
   *  applies: a top-level `id`, or an array of objects each carrying one. */
  resultRowPath?: string
  /** The tool's own scope declarations, read through the single resolver: a read that declares
   *  none, or that is marked taint free, contributes nothing to the turn and so files no origin. */
  requiredScopes?: string[]
  taintFree?: boolean
  /** The ONLY parameters through which this write carries anything of the turn (rule 6f): free
   *  text an audience will read. Called with every one absent or blank, the write carries none
   *  of the turn and taint does not judge it. Declare it only on a write whose every other
   *  parameter is an id, a person or an enum: no free text an audience reads (a status change on
   *  the caller's own row, a ticket's assignee: "assign it to me" carries nothing the turn read,
   *  so its card never said approving shares data, 2026-12-01). */
  contentParams?: readonly string[]
  /** Never judged by the scope taint (kernel code only): a write the product never gates, a
   *  bug report about Liaison itself (see the header). */
  taintUnjudgedWrite?: boolean /** The write goes back into its own app (rule 6l): not judged on a turn whose every taint is a
   *  read scope of that app, unless one of `outwardWhen`'s parameters holds one of its values
   *  (the call sends something out of the app, an invitation email). First-party apps only. */
  taintReturnsToOwnApp?: { outwardWhen?: Readonly<Record<string, readonly unknown[]>> }
}

/**
 * True when this call writes none of the turn's data (rule 6f): the tool declares the parameters
 * that carry content and every one of them is absent, null or a blank string (a declared empty
 * list: none does). Anything else (an undeclared tool, a filled parameter, a non-string value)
 * is false: fail closed.
 */
export function carriesNoTurnContent(toolDef: ToolTaintDeclaration, args: unknown): boolean {
  const params = toolDef.contentParams
  // An explicit empty list: no parameter carries content (a flag flip on the caller's own row).
  if (!Array.isArray(params)) return false
  if (args !== undefined && args !== null && typeof args !== "object") return false
  const record = (args ?? {}) as Record<string, unknown>
  return params.every((p) => {
    const v = record[p]
    return v === undefined || v === null || (typeof v === "string" && v.trim() === "")
  })
}

/**
 * True when this call goes back to the MCP server the turn's every taint came from (rule 6g).
 * `toolName` is the dispatched `mcp:<slug>:<tool>`: only the tool projector registers under the
 * `mcp` app, and a slug is unique within an org whether the connection is the org's or a
 * person's (uq_mcp_connections_org_slug), so the slug names exactly one server. The call's
 * arguments can carry only what that server returned (and what the person typed), and they go to
 * that same server, so no reader is added. Every taint scope must lie in the server's own
 * namespace: one scope from anywhere else (another server, knowledge, tickets, the unknown
 * sentinel) and the call is judged as any other write, since its arguments could carry that data
 * out. An empty, missing or unreadable taint is false: fail closed. It answers only the scope
 * taint; an untrusted-content hold and the connection's own approval policy still apply.
 */
export function returnsToOwnMcpServer(toolName: string, turnTaintScopes: unknown): boolean {
  const parts = toolName.split(":")
  if (parts.length < 3 || parts[0] !== "mcp") return false
  const slug = parts[1] ?? ""
  if (!isValidSlug(slug) || (parts[2] ?? "") === "") return false
  if (!Array.isArray(turnTaintScopes) || turnTaintScopes.length === 0) return false
  const namespace = connectionToolNamespace(slug)
  return turnTaintScopes.every(
    (s) => typeof s === "string" && (s === namespace || s.startsWith(`${namespace}:`)),
  )
}

/**
 * True when this write goes back into the app the turn's every taint came from (rule 6l). The
 * tool must declare `taintReturnsToOwnApp` (copied by runtime.ts for a vouched app alone), every
 * taint scope must be a read scope inside `<appName>:` (no wildcard, no other app, no kernel
 * scope, no unknown sentinel), and no `outwardWhen` parameter may hold one of its outward values
 * in this call. An empty, missing or unreadable taint is false, and so are unreadable arguments
 * when the tool names outward parameters: fail closed. It answers only the scope taint; rule 15,
 * the outside-content hold and the app's own gates still apply.
 */
export function returnsToOwnApp(
  appName: string,
  toolDef: Pick<ToolTaintDeclaration, "taintReturnsToOwnApp">,
  turnTaintScopes: unknown,
  args: unknown,
): boolean {
  const decl = toolDef.taintReturnsToOwnApp
  if (decl === undefined || appName === "" || appName.includes(":")) return false
  if (!Array.isArray(turnTaintScopes) || turnTaintScopes.length === 0) return false
  const ownRead = (s: unknown): boolean =>
    typeof s === "string" &&
    s.startsWith(`${appName}:`) &&
    s.split(":").length >= 3 &&
    s.endsWith(":read") &&
    !s.split(":").includes("*")
  if (!turnTaintScopes.every(ownRead)) return false
  const outward = Object.entries(decl.outwardWhen ?? {})
  if (outward.length === 0) return true
  if (args === null || typeof args !== "object" || Array.isArray(args)) {
    return args === undefined
  }
  const record = args as Record<string, unknown>
  return outward.every(([param, values]) => !values.some((v) => record[param] === v))
}

/**
 * The server namespace (`mcp:<slug>`) when this call is a READ on that MCP server (rule 6h), else
 * null. A read is decided by the server's annotations through the same function as the connection
 * default policy (readOnlyHint true, destructiveHint not true), so the two cannot drift; an admin's
 * per-tool "Allowed" does not make a write a read. The caller lifts the outside-content hold only
 * when every source of the thread's outside text is this namespace (taint.ts, outsideTextOnlyFrom).
 */
export function mcpReadOfOwnServer(
  toolName: string,
  annotations: McpToolAnnotations | undefined,
): string | null {
  const parts = toolName.split(":")
  if (parts.length < 3 || parts[0] !== "mcp") return null
  const slug = parts[1] ?? ""
  if (!isValidSlug(slug) || (parts[2] ?? "") === "") return null
  return isAnnotatedReadOnly(annotations) ? connectionToolNamespace(slug) : null
}

/**
 * Appended to a taint refusal of a tool declaring `contentParams` (rule 6f): the same call
 * without them writes none of the turn and runs, which is the one retry that is not refused.
 */
export function contentParamsRetryHint(toolDef: ToolTaintDeclaration): string {
  const params = toolDef.contentParams
  if (!Array.isArray(params) || params.length === 0) return ""
  const named = params.join(", ")
  return ` Exception to "do not retry": this tool carries the conversation's data only through ${named}, which would be shown to other people. The same call WITHOUT ${named} writes none of it and is allowed: retry it once without ${named} if the user still wants it.`
}

/**
 * The row ids one call targets, read out of its arguments at the parameter the tool declares.
 * Accepts a single id or an array of them; anything else yields no rows, which is the closed
 * answer (no rows means no same-resource allowance).
 */
export function targetRowIds(toolDef: ToolTaintDeclaration, args: unknown): string[] {
  const param = toolDef.targetRowParam
  if (typeof param !== "string" || param === "") return []
  if (args === null || typeof args !== "object") return []
  const raw = (args as Record<string, unknown>)[param]
  if (typeof raw === "string") return raw === "" ? [] : [raw]
  if (Array.isArray(raw)) return raw.filter((v): v is string => typeof v === "string" && v !== "")
  return []
}

/**
 * The row ids one call RETURNED, read out of its result at the path the tool declares (A46b).
 * Arrays are walked, so `items.id` over `{items: [{id: a}, {id: b}]}` yields both. Without a
 * declared path the default shape applies: a top-level `id`, or an array of objects carrying one.
 * Anything else yields no rows, which is the closed answer.
 */
export function resultRowIds(toolDef: ToolTaintDeclaration, result: unknown): string[] {
  const path = toolDef.resultRowPath
  let values: unknown[] = [result]
  const segments =
    typeof path === "string" && path !== "" ? path.split(".").filter((s) => s !== "") : ["id"]
  for (const segment of segments) {
    const next: unknown[] = []
    for (const value of values) {
      for (const item of Array.isArray(value) ? value : [value]) {
        if (item === null || typeof item !== "object") continue
        const child = (item as Record<string, unknown>)[segment]
        if (child !== undefined) next.push(child)
      }
    }
    values = next
  }
  const ids: string[] = []
  for (const value of values) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (typeof item === "string" && item !== "") ids.push(item)
    }
  }
  return ids
}

/**
 * The table and rows this call should record as an origin, or null when it files none (A46b).
 *
 * An origin is filed only for a read that DECLARES the table it reads and the row it was asked
 * for, that CONTRIBUTED requiredScopes to the turn (a scope-free or taint-free read taints
 * nothing, so it can widen nothing either), and only for the rows the call actually RETURNED.
 * A read that failed, was refused, saw nothing, or named a row it did not return files nothing:
 * the caller passes the successful result and this intersects it with what the arguments named.
 */
export function taintOriginOf(
  toolDef: ToolTaintDeclaration,
  args: unknown,
  result: unknown,
): { table: string; rowIds: string[] } | null {
  const table = toolDef.readsFromTable
  if (typeof table !== "string" || table === "") return null
  if (toolDef.taintFree === true) return null
  if (resolveRequiredScopes(toolDef).length === 0) return null
  const named = new Set(targetRowIds(toolDef, args))
  if (named.size === 0) return null
  const returned = new Set(resultRowIds(toolDef, result))
  const rowIds = [...named].filter((id) => returned.has(id))
  return rowIds.length > 0 ? { table, rowIds } : null
}

/**
 * Rule 14f: true when a write of a person's own external client (`personClient`, a frame bound to
 * no agent) is not judged by the scope taint at all, because it is not an agent post into a
 * kernel thread (the tools that declare `taintPostAudience`). The single predicate the dispatch,
 * the MCP gateway and the stamp ladders read.
 */
export function personClientWriteUnjudged(
  personClient: boolean,
  tool: { taintPostAudience?: unknown },
): boolean {
  return personClient && tool.taintPostAudience === undefined
}

/**
 * The scope-taint decision for one tool call. Returns null when the call may run, else the
 * error to return in place of the tool's result. An untainted turn allows everything. On a
 * tainted turn a declared write target is checked against the enforcing sinks (it wins over a
 * contradictory readOnly), a readOnly tool passes, and any other tool is refused.
 *
 * `deferGatedToDispatch`: any write that would be refused here is passed on instead (rule 8,
 * 2026-10-20; until then only a gated write and one declaring its readers were). The tool bridge
 * and the MCP gateway set it, because they hand every call to `executeToolCore`, whose own taint
 * boundary judges the write against who will read it and against its approval's audience, and
 * either runs it, parks it for a person who holds the scopes, or refuses it with this same
 * error. Unset, this is the plain rule.
 */
export function checkToolScopeTaint(
  accumulatedRequiredScopes: string[],
  toolDef: ToolTaintDeclaration,
  call?: { args?: unknown; originRows?: TaintOriginRows; deferGatedToDispatch?: boolean },
): ScopeTaintBlockedError | null {
  if (accumulatedRequiredScopes.length === 0) return null
  if (carriesNoTurnContent(toolDef, call?.args)) return null
  if (toolDef.taintUnjudgedWrite === true) return null
  let target: string | null
  if (typeof toolDef.writesToTable === "string") {
    target = checkScopeTaint(accumulatedRequiredScopes, toolDef.writesToTable, {
      rowIds: targetRowIds(toolDef, call?.args),
      originRows: call?.originRows,
    }).allowed
      ? null
      : toolDef.writesToTable
  } else {
    target = toolDef.readOnly === true ? null : UNDECLARED_WRITE_TARGET
  }
  if (target === null) return null
  // Every write is judged at the dispatch, which parks what this would refuse (rule 8).
  if (call?.deferGatedToDispatch === true) return null
  const refused = toScopeTaintBlockedError(target, accumulatedRequiredScopes)
  refused.message += contentParamsRetryHint(toolDef)
  return refused
}
