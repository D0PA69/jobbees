# Step 2 — Website Developer & UX Designer Tool-Assignment Blueprint (`includetool.txt`)

> Complete mapping of **all 20 tools** and the **4-step delegated application workflow** from `includetool.txt` onto a unified, luxury-editorial web application without SaaS clutter.

---

## 1. Information Architecture: Three Connected Surfaces

Following `blueprint.txt` Section 5 ("Public Company Website", "Customer Software", "Internal Administration System") and luxury editorial UX principles, the website unifies three seamless views under one shared visual language and persistent state engine:

1. **Surface A — Editorial Maison (`/`, Public Showcase)**
   - Art-directed luxury narrative alternating Warm Ivory (`#F5F0E5`), Soft Sand (`#D5C7AD`), and Deep Espresso (`#17120F`) sections with Muted Bronze (`#C6A77B`) accents.
   - Presents the brand thesis, 3D sculptural hero, 4-step delegation choreography, live interactive module folio, transparent regional pricing, international support routing, legal governance, and conversion actions.

2. **Surface B — Client Atelier (`Customer Software`)**
   - Accessed via `Client Workspace` in the top navigation or any onboarding CTA (`Build Career Profile`, `Open Dashboard`).
   - Structured into **5 focused workspaces** (progressive disclosure—no 20-button soup) so every tool lives in its exact cognitive moment of the job search.

3. **Surface C — Specialist Desk (`Human Career Specialist Dashboard`)**
   - Accessed via `Specialist Desk` mode toggle (representing the internal operations portal).
   - Wired directly to the **same live data store** as the Client Atelier so delegating a role in Surface B appears immediately in Surface C for specialist preparation, evidence capture, and status feedback.

---

## 2. Complete 20-Tool + 4-Step Assignment Matrix

| # | Tool Name (`includetool.txt`) | Primary Surface & Workspace | UX Pattern & Interaction Design | Verification / Guardrail |
|---|---|---|---|---|
| **1** | **User registration and login** | Global Header + Native `<dialog>` Auth Modal | Email/password Sign In, Account Creation, Recovery hint, Demo Reviewer quick-entry; post-interaction `:user-invalid` validation & password reveal toggle | Synced `aria-invalid`, live region error announcements, zero premature errors |
| **2** | **Career profile** | Client Atelier → `Profile & Intelligence` | Structured single-column editorial form: target roles, YoY experience, preferred hubs (`India`, `Remote`, `UAE`, `UK`, `SG`), compensation floor, confirmed chronology | Explicit separation between confirmed fields and AI suggestions |
| **3** | **Resume upload** | Client Atelier → `Profile & Intelligence` | Accessible dropzone + file picker (`.txt`, `.md`, `.pdf` metadata parsing), sample tech resume loader, private-storage badge, and one-click Delete Resume control | Size/type validation + full customer deletion capability |
| **4** | **AI resume analysis** | Client Atelier → `Profile & Intelligence` | Extracts skills, domain signals, seniority, and bullet phrasing; marks each item `Confirmed` vs `AI Draft` with inline edit/approve controls | Never invents employers, credentials, or numbers |
| **5** | **Job application tracker** | Client Atelier → `Opportunities & Delegation` | Responsive `@container` data table + stage filter (`Saved`, `Preparing`, `Delegated`, `Applied`, `Assessment`, `Interview`, `Offer`, `Closed`), sticky headers, version & evidence columns | Keyboard-scrollable `role="region"`, mobile card stacking |
| **6** | **Job matching** | Client Atelier → `Opportunities & Delegation` | Paste JD text or job URL + curated tech openings; generates explainable breakdown (`Matched Skills`, `Missing Evidence`, `Uncertainty Notes`) | Explicitly notes fit is decision support, not hiring probability |
| **7** | **Resume and cover letter drafts** | Client Atelier → `Opportunities & Delegation` | Dual-pane draft composer per role with version history selector (`v1.0`, `v1.1`, etc.) and mandatory **Customer Approval** toggle before submission | Customer must review & approve before final use |
| **8** | **Customer dashboard** | Client Atelier → `Overview` | Editorial command bar showing Profile Readiness, Active Pipeline counts, Delegated Queue state, and Next Priority Action | Clean hairline metrics—no cluttered card spam |
| **9** | **AI interview practice** | Client Atelier → `Interview Studio` | Role-linked behavioral (STAR) & technical question runner, response timer, answer composer, and structured coaching feedback (Clarity, Evidence, Depth, Next Refinement) | Presented strictly as coaching guidance |
| **10** | **LinkedIn profile recommendations** | Client Atelier → `Profile & Intelligence` | Side-by-side Current vs Recommended Headline, About summary, and Featured Achievements calibrated to target roles | Copy-to-clipboard with clear verification notice |
| **11** | **Career roadmap** | Client Atelier → `Profile & Intelligence` | Phased 30-Day / 90-Day / 180-Day transition architecture connecting current title to target role milestones | Grounded in realistic skill and market sequencing |
| **12** | **Skill-gap analysis** | Client Atelier → `Profile & Intelligence` & `Job Matching` | Visual competency gap matrix highlighting confirmed strengths vs missing proof points, with concrete portfolio/artifact recommendations | No fabricated skills added automatically |
| **13** | **Job-specific resume tailoring** | Client Atelier → `Opportunities & Delegation` | Side-by-side bullet emphasis & keyword alignment tailored to a selected JD while highlighting strictly verified source bullets | Audit trail linking every tailored line to confirmed history |
| **14** | **Notifications and reminders** | Global Header Popover + `Overview` | Native `popover="auto"` reminder drawer + Overview timeline (`Follow up in 48h`, `Mock interview prep`, `Specialist submission receipt`), mark read / snooze | Accessible live status announcement on state change |
| **15** | **Human career specialist dashboard** | Surface C → `Specialist Desk` | Operator queue showing delegated jobs, SLA timers, client brief slice (scoped privacy), document QA checklist, submission evidence URL/timestamp entry, and client handback | Role-scoped access notice + audit timestamp logging |
| **16** | **Subscription billing** | Public Maison (`Pricing`) + `Concierge & Billing` + Modal | Transparent INR / AED / GBP / SGD plan comparison, revision limits, interactive `<dialog>` checkout/plan-switch simulation, renewal & one-click cancel/refund terms | Exact pricing, zero hidden traps or dark patterns |
| **17** | **Expert consultations** | Public Maison (`Services`) + `Concierge & Billing` | Book 1:1 Resume Review, Career Strategy, Mock Interview, or Offer Evaluation with specialist roster, time-slot picker, and clear deliverable summary | Published delivery SLA & revision caps |
| **18** | **Customer progress reports** | Client Atelier → `Overview` | Curated weekly executive report compiling activity delta, interview conversion, specialist notes, and printable/downloadable summary export | Real computed metrics from live tracker state |
| **19** | **International customer support** | Public Maison (`Footer / Support`) + `Concierge & Billing` | Multi-region desk (`India IST`, `UAE GST`, `UK GMT`, `Singapore SGT`), realistic SLA expectations, inquiry routing, and **Data Export / Account Deletion** requests | Full privacy & compliance transparency |
| **20** | **Advanced analytics** | Client Atelier → `Overview` | Pipeline stage velocity chart, role-fit bracket vs callback correlation, tailoring lift analysis (pure SVG editorial charts + accessible data table fallback) | Explicit statistical-context note (no hiring predictions) |

---

## 3. End-to-End 4-Step Concierge Workflow Choreography

Every step of the `"You chill, we apply"` flow from `includetool.txt` works **both narratively on the Public Maison and functionally across Client Atelier ↔ Specialist Desk**:

1. **Step 01 — Share Profile & Boundaries**
   - *Where*: Public hero CTA → Auth Registration → `Profile & Intelligence` (`Career profile` + `Resume upload` + `AI resume analysis`).
   - *Action*: Upload or load resume, verify extracted skills/experience, confirm locations, role levels, and compensation floor.
2. **Step 02 — Select or Delegate Jobs**
   - *Where*: `Opportunities & Delegation` (`Job matching` + `Skill-gap analysis`).
   - *Action*: Inspect specialist-matched roles or paste a JD URL; review explainable fit breakdown and click **"Delegate to Specialist"** (or tailor yourself).
3. **Step 03 — Assistant Prepares & Applies**
   - *Where*: `Specialist Desk` (`Human career specialist dashboard`) + `Job-specific resume tailoring` + `Resume and cover letter drafts`.
   - *Action*: The delegated job enters the Specialist Desk queue. The specialist verifies the tailored resume & cover letter, completes the application without hoarding portal passwords, attaches verifiable submission evidence, and marks it **Submitted**.
4. **Step 04 — Track Progress & Communicate**
   - *Where*: `Job application tracker` + `Notifications and reminders` + `Customer progress reports` + `AI interview practice`.
   - *Action*: Client immediately receives a notification, inspects the submission receipt in their tracker, reviews the updated weekly progress report, and launches role-specific interview rehearsal if invited to interview.
