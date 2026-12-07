#!/usr/bin/env bash
# Phase 6.1 (direct quote sending: WhatsApp and email, and "Reopen conversation") deploy helper. Run from Cloud Shell, one stage
# at a time, in the order of docs/PHASE6_1_PLAN.md "Rollout". Nothing here runs until the owner says so.
#   ./scripts/deploy-quote-sending.sh check      read-only: the settings file against what the live functions run with, the functions'
#                                                own access, the one-time email setup, and what "backend" would deploy. Changes nothing.
#   ./scripts/deploy-quote-sending.sh backend    the 7 new functions, and the 14 quote functions (they share the quote code that now
#                                                locks a draft while a send is prepared). Email stays as it is (the settings file decides). The live screen is unaffected.
#   ./scripts/deploy-quote-sending.sh channels   M7 only: redeploy the 3 functions that send (deliverQuote, retryQuoteDelivery, quoteChannels) so a
#                                                closed-window quote goes in the approved quotation template. Email stays as it is.
#   ./scripts/deploy-quote-sending.sh staffsend  the 6 functions through which a PERSON writes to a customer (sendReply, sendMedia, reopenConversation, deliverQuote, retryQuoteDelivery, quoteChannels): they now note "a person is
#                                                writing" on the chat BEFORE WhatsApp is contacted, so the automatic receptionist can never talk over you. What they send is unchanged. Run it with "receptionist".
#   ./scripts/deploy-quote-sending.sh webhook   ONLY the live WhatsApp webhook (finding 9C): every new customer message is stored with its number in the conversation, so two messages in the same second or
#                                                a late one are told apart. Nothing else about it changes. Without it the receptionist keeps working by message time, as before. ASK the owner first.
#   ./scripts/deploy-quote-sending.sh older      the audit fixes in the five OLDER functions (sendReply, sendMedia, startConversation, claimAccess, leadIntake): one request =
#                                                one message, a Meta 5xx is never retried by itself, and staff access that expires and is renewed.
#                                                Run it BEFORE "rules". It saves the revisions it replaces.
#   ./scripts/deploy-quote-sending.sh rules      the Firestore and Storage SECURITY RULES that refuse an expired staff claim (audit finding 5). LAST, and
#                                                only after "older" and the new screen are live (docs/PHASE6_1_PLAN.md, "Audit"): a session that has not
#                                                renewed its access loses it until the page is reloaded. Refused unless ./scripts/access-compat.sh proves it is safe.
#   ./scripts/deploy-quote-sending.sh rules-back  put the PREVIOUS security rules (before the audit fixes) back. Do this FIRST when going back to older functions.
#   ./scripts/deploy-quote-sending.sh back backend|older   redeploy those functions from the code BEFORE the audit fixes (commit 6baa6ca): the dependable way back.
#                                                Refused when it would lock staff out (new rules + an older claimAccess): run "rules-back" first.
#   ./scripts/deploy-quote-sending.sh preview    the new screen on Hosting PREVIEW channel phase61 (live data; production untouched)
#   ./scripts/deploy-quote-sending.sh mail on    switch email sending ON (writes MAIL_SEND=on, the sender and the mailer service account
#                                                to the settings file) and redeploy the 3 functions that read it. Needs setup-mailer.sh
#                                                and the Workspace approval first.
#   ./scripts/deploy-quote-sending.sh mail off   the kill switch: email sending off again.
#   ./scripts/deploy-quote-sending.sh live       the new screen on production Hosting. ONLY after the owner approved the preview.
#   ./scripts/deploy-quote-sending.sh routing    read-only: is any function's traffic PINNED to one old version (a failed restore does that)? Every stage that deploys
#                                                functions runs this check first and refuses while one is pinned (2026-10-11: it made 21 deploys fail).
#   ./scripts/deploy-quote-sending.sh routing fix   send the traffic of the pinned functions back to their newest version (routing only; no code changes).
#   ./scripts/deploy-quote-sending.sh push       Phase 8 (push notifications) backend: the 4 new functions, and the WEBHOOK and leadIntake (they now notify staff). Run it BEFORE "live".
#                                                Needs the one-time Firebase web app first (docs/PUSH.md). This one DOES redeploy the live WhatsApp webhook: ask the owner first.
#   ./scripts/deploy-quote-sending.sh projects   Phase 7 (Projects) backend: acceptQuote and reopenQuote (they now keep the quote's project), deleteCustomer (it now also erases
#                                                projects and renders) and the 7 new project functions. Run it BEFORE "live" (the screen); screens that do not know projects keep working.
#   ./scripts/deploy-quote-sending.sh ai         Phase 9 (AI assistant) backend: the assistant functions (aiChat, aiStatus, setAiSettings, aiCheckModels, aiDecide, aiSuggestReply, aiDraftOutcome, aiDismissConsult). Needs the ANTHROPIC_API_KEY secret first; asks for the owner account (the only one that may switch real customer data on). Switched OFF until the owner
#                                                switches it on in the screen. Run it BEFORE "live". No existing function is touched.
#   ./scripts/deploy-quote-sending.sh receptionist  Phase 9 R3: the automatic receptionist (receptionistOnMessage answers when a message arrives; receptionistSweep is the 5-minute backup) and pushReceipt. Run it after "ai" and BEFORE "live". It does nothing until the owner switches
#                                                it on in Assistant > Settings AND for a chat. Switch it off there at any time.
#   ./scripts/deploy-quote-sending.sh today      Phase 11 (docs/PHASE11_TODAY.md): the 2 functions behind the Today tab (saveReminder, snoozeQuote) and deleteCustomer (it now also erases reminders). Run it BEFORE "live". Does NOT deploy the webhook.
#   ./scripts/deploy-quote-sending.sh bookings   Phase 12 (docs/PHASE12_BOOKINGS.md): the evening-before visit reminder (bookingReminderSweep, resolveBookingNotice), the Installation visit (appointment, project and calendar functions) and deleteCustomer. Run it BEFORE "live". The evening reminder stays OFF.
#   ./scripts/deploy-quote-sending.sh reminders on|off   switch the automatic evening-before reminder ON or OFF (writes BOOKING_REMINDERS to the settings file and redeploys bookingReminderSweep). Needs the reminder template (elite_kitchens_consultation_reminder) approved by Meta first.
#   ./scripts/deploy-quote-sending.sh followup   Follow-up emails to leads who never replied (docs/FOLLOW_UP_EMAIL.md): TWO new staff functions (sendFollowUpEmail for leads, sendQuoteFollowUp for quotes nobody answered). Needs email sending on (it is for the quotes). Run it BEFORE "live". Sends nothing by itself.
#   ./scripts/deploy-quote-sending.sh assistantmail  The Assistant's "email all leads who never replied" (docs/FOLLOW_UP_EMAIL.md): aiChat, aiStatus, setAiSettings, aiDecide (all exist already). OFF until the owner ticks it in Assistant > Settings; then it emails only after you press Approve. Run it after "followup" and BEFORE "live".
#   ./scripts/deploy-quote-sending.sh emailin [on|off]  The email inbox (docs/EMAIL_INBOX.md): customers' email replies come into their chat and "Email" answers them. No argument: deploys emailSweep, sendEmailReply, checkEmail (and the 3 functions that now count an email reply as "they wrote"); reading stays OFF. "on" switches reading ON after the one Google Workspace approval (gmail.readonly); "off" is the kill switch. Run it BEFORE "live".
#   ./scripts/deploy-quote-sending.sh nighthold [on|off]  No welcome message at night (docs/WELCOME_QUIET_HOURS.md): a lead that arrives between midnight and 07:00 Irish time gets its welcome at 07:00. No argument: deploys leadIntake and the new welcomeSweep; "off" turns the wait off, "on" back on. Nothing is sent by this stage.
#   ./scripts/deploy-quote-sending.sh pdfshare   Share PDF (docs/QUOTES.md, "Share PDF"): ONE function that already exists (quotePdfUrl) now also hands the phone the PDF file itself. Nothing is sent to anyone. Run it BEFORE "live".
#   ./scripts/deploy-quote-sending.sh emaillist  The Emails list on the Inbox (docs/EMAIL_LIST.md): the functions that send or receive an email now also add it to the list (all exist already; nothing is sent, nothing made public). Run it BEFORE "live". Optional afterwards: node scripts/backfill-email-log.js.
#   ./scripts/deploy-quote-sending.sh followuplist  The Assistant's follow-up LIST with tick boxes and a send time (docs/FOLLOW_UP_EMAIL.md): aiChat, aiDecide, sendQuoteFollowUp (exist already) and ONE new scheduled function, followUpSweep, that sends a list you approved for later (never in the Irish night). Nothing is sent by this stage.
#   ./scripts/deploy-quote-sending.sh emailattach  View a customer's email attachments from the Emails page (docs/EMAIL_ATTACHMENTS.md): ONE new staff function, getEmailAttachment, that fetches the one file from Gmail when you click View (nothing is stored). Needs the email inbox on (emailin). Nothing is sent. Then run live.
#   ./scripts/deploy-quote-sending.sh assistantread  The Assistant can see everything (docs/AI.md, 22 Nov 2026): ONE function that already exists, aiChat, gets five more read-only look-up tools (what is in a quote, emails, what happened, the price list, find anything). Nothing is changed or sent; nothing to switch on.
#   ./scripts/deploy-quote-sending.sh phonecal [on|off]  Your phone calendar on the Calendar screen (docs/PHONE_CALENDAR.md): once a day at midnight Elite OS READS your business Google Calendar (never changes it) and shows it in purple. No argument: deploys the 2 new functions (calendarImport, refreshPhoneCalendar), switched OFF. "on" asks for the calendar's address, tells you how to share it with Elite OS, and switches it on. "off": the kill switch.
#   ./scripts/deploy-quote-sending.sh overview [on|off]  A read-only business overview page for your ChatGPT agent (docs/BUSINESS_OVERVIEW.md): one staff-free viewer account sees customer first names, stage, project, area, budget, newest quote and next visit. Never messages, phone numbers, addresses or emails. Starts with nobody allowed; "overview on" gives the viewer access, "overview off" removes it. Then run live (the page).
#   ./scripts/deploy-quote-sending.sh asap       The ⭐ "wants it as soon as possible" (docs/ASAP_STAR.md): leadIntake and updateContact (both exist already). Nothing is sent to anyone. Then run node scripts/mark-asap-leads.js for the existing leads, then "live".
#   ./scripts/deploy-quote-sending.sh welcome    The welcome switch (docs/WELCOME_SWITCH.md): leadIntake, the receptionist and 4 assistant functions. It changes NO message by itself: the standard welcome goes out until the owner picks the new one in Assistant > Settings. Run it BEFORE "live".
#   ./scripts/deploy-quote-sending.sh search     The Inbox "All" tab and the search across every customer (docs/INBOX_ALL_AND_SEARCH.md): ONE new read-only function (customerDirectory). Run it BEFORE "live". No existing function is touched; nothing is sent.
#   ./scripts/deploy-quote-sending.sh safety     Phase 10 (docs/PHASE10_SAFETY_NET.md): "do not contact" in every send, problems and rejected leads in "Needs attention", the 10-minute health check
#                                                and the delivery-tick watcher. Asks for the alert email address(es). Does NOT deploy the webhook. Run it BEFORE "live". Backups: scripts/setup-backups.sh.
# Every functions deploy first saves the revisions it replaces. ./scripts/rollback-quote-sending.sh can put them back only for about a day (Google then
# deletes old versions' files): the dependable undo is redeploying the previous code, see docs/PHASE6_1_PLAN.md "Rollback". The very
# first "backend" run also keeps the ORIGINAL revisions (before Phase 6.1) in ~/.previous-revisions-phase61.original and never overwrites
# them. A deploy that Google throttles is retried by itself (up to 3 times).
# Never deploys the webhook (except in the explicit "push" stage), calendarSweep (except in the explicit "bookings" stage) or any function not named above; changes security rules ONLY in the explicit "rules" stage; never
# changes indexes, secrets, DNS, the Google Calendar settings, Make or Meta. Do NOT use scripts/deploy-preview.sh: it deploys every function and makes them public.
set -euo pipefail
PROJECT=elite-kitchens-lead-os
REGION=europe-west1
BUCKET="$PROJECT.firebasestorage.app"
RUNTIME_SA="812360112616-compute@developer.gserviceaccount.com"
MAIL_SA="ek-mailer@$PROJECT.iam.gserviceaccount.com"
MAIL_SENDER_DEFAULT="info@elitekitchens.ie"
ENVF="functions/.env.$PROJECT"
SAVED="$HOME/.previous-revisions-phase61"               # the last Phase 6.1 functions deploy (rollback-quote-sending.sh)
ORIGINALS="$HOME/.previous-revisions-phase61.original"   # the revisions from BEFORE Phase 6.1: written once, never overwritten (rollback-quote-sending.sh --originals)
# The same lists are in rollback-quote-sending.sh.
NEW_FUNCS="reopenConversation deliverQuote retryQuoteDelivery resolveQuoteDelivery cancelQuoteSend markQuoteSent quoteChannels"
QUOTE_FUNCS="createCustomer saveQuoteSettings setQuoteNumbering createQuote saveQuoteDraft sendQuote acceptQuote declineQuote reopenQuote reviseQuote discardQuoteDraft deleteQuoteDraft setQuoteNotes quotePdfUrl"
MAIL_FUNCS="deliverQuote retryQuoteDelivery quoteChannels"          # the functions that read the MAIL_* settings
CHANNEL_FUNCS="deliverQuote retryQuoteDelivery quoteChannels"       # the functions that send (M7: they read the quotation template settings too)
WEBHOOK_FUNCS="webhook"                                                                            # the one function that stores customer messages (review of 16 Oct 2026, finding 9C)
STAFFSEND_FUNCS="sendReply sendMedia reopenConversation deliverQuote retryQuoteDelivery quoteChannels"          # the functions through which a person writes to a customer (review of 16 Oct 2026, finding 2)
OLDER_FUNCS="sendReply sendMedia startConversation claimAccess leadIntake"           # older functions that the audit fixes touch (findings 5 and 6, second audit 6); all are public already
PRE_AUDIT="${PRE_AUDIT:-6baa6ca}"                                                  # the last commit before the audit fixes: the code "back" redeploys (docs/PHASE6_1_PLAN.md, "Rollback")
BACKEND_FUNCS="$NEW_FUNCS $QUOTE_FUNCS"
PROJECT_NEW="createProject saveProject setProjectStep completeProject removeProject attachProjectRender projectRenderUrl"   # Phase 7: new, made public like the quote ones
PROJECT_CHANGED="acceptQuote reopenQuote deleteCustomer"                                                                   # Phase 7: existing functions whose code changed
PROJECT_FUNCS="$PROJECT_NEW $PROJECT_CHANGED"
PUSH_NEW="registerPushDevice unregisterPushDevice sendTestPush pushReceipt"                                                  # Phase 8: new; pushReceipt is reached through a Hosting rewrite
PUSH_CHANGED="webhook leadIntake"                                                                                           # Phase 8: they now send a push (never allowed to break or hold up the message / lead)
PUSH_FUNCS="$PUSH_NEW $PUSH_CHANGED"
AI_NEW="aiChat aiStatus setAiSettings aiCheckModels aiDecide aiSuggestReply aiDraftOutcome aiDismissConsult setReceptionist aiKnowledge aiKnowledgeTest"                                                                                      # Phase 9: new, staff-only (each checks the signed-in account); no existing function changes
AI_FUNCS="$AI_NEW"
SAFETY_NEW="setDoNotContact attentionAction healthSweep healthOnMessageWrite"                                       # Phase 10: new. The two callables are made public (each checks the signed-in staff account); healthSweep (every 10 minutes) and healthOnMessageWrite (a trigger) cannot be called from outside
SAFETY_CHANGED="sendReply sendMedia startConversation reopenConversation deliverQuote retryQuoteDelivery sendQuote leadIntake receptionistSweep receptionistOnMessage pushReceipt"   # Phase 10: "do not contact" in every send, the WhatsApp outcome, rejected leads, the receptionist's heartbeat
SAFETY_FUNCS="$SAFETY_NEW $SAFETY_CHANGED"
TODAY_NEW="saveReminder snoozeQuote dismissReply"                                                                                 # Phase 11: new staff-only callables (made public: each checks the signed-in staff account)
WELCOME_FUNCS="leadIntake receptionistOnMessage receptionistSweep setAiSettings aiStatus aiSuggestReply"                # the welcome switch: the intake sends the chosen welcome, the receptionist knows both, the settings save and show the choice (all exist already)
ASAP_FUNCS="leadIntake updateContact"                                                                                      # the ⭐ "wants it as soon as possible": a new lead gets it from its form answer, editing the Notes keeps it in step (both exist already)
FOLLOWUP_FUNCS="sendFollowUpEmail sendQuoteFollowUp"                                                              # follow-up emails: to leads who never replied, and about quotes nobody answered (new staff functions, made public: each checks the signed-in staff account itself)
ASSISTMAIL_FUNCS="aiChat aiStatus setAiSettings aiDecide"                                                          # the Assistant's follow-up emails: it prepares them (aiChat), shows the switch (aiStatus, setAiSettings) and sends after Approve (aiDecide); all exist already
EMAILIN_NEW="emailSweep sendEmailReply checkEmail"                                                                      # the email inbox: the five-minute sweep (scheduled), the reply and the manual check (staff only, made public: each checks the signed-in staff account itself)
EMAILIN_FUNCS="$EMAILIN_NEW sendFollowUpEmail sendQuoteFollowUp aiChat"                                                      # + the three that decide who "never wrote": an email reply now counts
EMAILLIST_FUNCS="emailSweep checkEmail sendEmailReply sendFollowUpEmail sendQuoteFollowUp aiDecide deliverQuote retryQuoteDelivery resolveQuoteDelivery deleteCustomer"          # the Emails list: everything that sends, receives or erases an email now also writes (or erases) its list entry
FOLLOWLIST_FUNCS="followUpSweep aiChat aiDecide sendQuoteFollowUp"                                                           # the follow-up list: the new five-minute timer (scheduled, first on purpose: it has no web address) + the Assistant and the quote follow-up that share the new code
EMAILATTACH_FUNCS="getEmailAttachment"                                                                                  # View an email attachment: the one new staff function (reads the file from Gmail when asked; nothing is stored)
AIREAD_FUNCS="aiChat"                                                                                                   # the Assistant can see everything: the one function that runs the look-up tools gets five more (read-only)
OVERVIEW_FUNCS="businessOverview"                                                                                       # the read-only business overview: one new function (made public: it checks the signed-in viewer itself, and nobody is a viewer until "overview on")
PHONECAL_FUNCS="calendarImport refreshPhoneCalendar"                                                                  # the phone calendar: the midnight check (scheduled) and the Refresh now button (staff only, made public)
PDFSHARE_FUNCS="quotePdfUrl"                                                                                           # Share PDF: the existing PDF link function can also return the file itself (the screen's Share button asks for it)
NIGHTHOLD_FUNCS="leadIntake welcomeSweep"                                                                             # no welcome at night: the live lead intake (exists) holds it, the new five-minute sweep sends it from 07:00
SEARCH_FUNCS="customerDirectory"                                                                                # the Inbox "All" tab and search: one new read-only staff function (made public: it checks the signed-in staff account itself)
BOOKING_NEW="resolveBookingNotice bookingReminderSweep"                                                                # Phase 12: resolveBookingNotice is a staff-only callable (made public: it checks the signed-in staff account; it sends nothing); bookingReminderSweep runs every 15 minutes and is not callable from outside
BOOKING_CHANGED="updateAppointment cancelAppointment saveProject removeProject deleteCustomer calendarSweep"            # Phase 12: an installation date is a calendar entry; deleteCustomer also erases the message records; calendarSweep labels the entry "Installation"
BOOKING_CALLABLES="resolveBookingNotice updateAppointment cancelAppointment saveProject removeProject deleteCustomer"
BOOKING_FUNCS="$BOOKING_NEW $BOOKING_CHANGED"
TODAY_FUNCS="$TODAY_NEW deleteCustomer"                                                                              # deleteCustomer now also erases the customer's reminders and quote notes
REC_FUNCS="receptionistSweep receptionistOnMessage pushReceipt"                                                      # Phase 9 R3: the receptionist (a message-arrival trigger plus a 5-minute backup; neither callable from outside) and pushReceipt (it now knows the "handover" notification)
# Settings shared with the functions that are already live: they must match what those run with, or a deploy would change them.
SHARED_SETTINGS="ALLOWED_EMAILS WHATSAPP_PHONE_NUMBER_ID WHATSAPP_API_VERSION GCAL_SYNC GCAL_CALENDAR_ID GCAL_SERVICE_ACCOUNT"
default_of() { case "$1" in WHATSAPP_API_VERSION) echo v21.0 ;; GCAL_SYNC) echo off ;; *) echo "" ;; esac; }
cd "$(dirname "$0")/.."
. ./scripts/lib-routing.sh

usage() { sed -n '2,64p' "$0" | sed 's/^# *//'; exit 1; }
svc() { echo "$1" | tr '[:upper:]' '[:lower:]'; }
has() { grep -qE "^$2=" "$1"; }
value() { { grep -E "^$2=" "$1" || true; } | tail -n 1 | cut -d= -f2- | tr -d '\r'; }
setting() { local f="$1" k="$2" v="$3"; if has "$f" "$k"; then sed -i "s|^$k=.*|$k=$v|" "$f"; else printf '%s=%s\n' "$k" "$v" >> "$f"; fi; }
confirm() { read -r -p "$1 Type yes: " a; [ "$a" = "yes" ] || { echo "Cancelled. Nothing was deployed."; exit 1; }; }
install() { npm --prefix functions install --omit=dev --no-audit --no-fund >/dev/null 2>&1 || npm --prefix functions install --omit=dev; }
# Google sometimes throttles a burst of function updates ("Failed to update function"): the deploy is repeated, and Firebase skips what is
# already up to date, so a repeat only does what is left.
deploy_functions() {
  local only="" f try
  for f in "$@"; do only="${only:+$only,}functions:$f"; done
  for try in 1 2 3; do
    if firebase deploy --project "$PROJECT" --only "$only"; then return 0; fi
    [ "$try" = 3 ] && break
    echo "   The deploy did not finish (try $try of 3). Waiting 60 s, then repeating what is left..."; sleep 60
  done
  echo "The deploy did not finish after 3 tries. Nothing is lost: what already deployed stays deployed. Wait a few minutes and run the same command again."; return 1
}
serving_revision() {
  { gcloud run services describe "$1" --region "$REGION" --project "$PROJECT" --format=json 2>/dev/null || true; } | node -e '
    let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
      if (!s.trim()) return;
      const t = ((JSON.parse(s).status || {}).traffic || []).filter((x) => x.revisionName).sort((a, b) => (b.percent || 0) - (a.percent || 0));
      if (t[0]) console.log(t[0].revisionName);
    });'
}
save_revisions() {
  # Never lose an earlier undo list: a stage that is repeated (or another stage) would otherwise overwrite the only way back with whatever is live at that moment.
  if [ -s "$SAVED" ]; then cp -p "$SAVED" "$SAVED.$(date +%Y%m%d-%H%M%S)"; echo "   (the previous undo list is kept as $SAVED.<date and time>)"; fi
  : > "$SAVED"
  for f in "$@"; do
    local rev; rev=$(serving_revision "$(svc "$f")")
    if [ -n "$rev" ]; then echo "$(svc "$f")=$rev" >> "$SAVED"; echo "   saved $f -> $rev"; else echo "   $f: not deployed yet (nothing to save)"; fi
  done
}
no_test_folders() { [ ! -d public/theme-lab ] || { echo "Refusing: the temporary test folder public/theme-lab is there. Remove it first."; exit 1; }; }
env_of() {
  KEY="$2" node -e '
    const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    const c = ((r.spec || {}).containers || [])[0] || {};
    const e = (c.env || []).find((x) => x.name === process.env.KEY);
    console.log(e ? (e.value == null ? "" : e.value) : "<unset>");' "$1"
}
check_settings() {
  [ -f "$ENVF" ] || { echo "Missing $ENVF (the settings file from earlier phases). Stop here."; exit 1; }
  local rev live bad="" k f l
  rev=$(serving_revision deletecustomer)
  [ -n "$rev" ] || { echo "deleteCustomer is not deployed. Phase 6.1 goes on top of Phase 6: stop here."; exit 1; }
  live=$(mktemp)
  gcloud run revisions describe "$rev" --region "$REGION" --project "$PROJECT" --format=json > "$live"
  echo "==> the settings file compared with what the live functions run with (deleteCustomer, $rev)"
  for k in $SHARED_SETTINGS; do
    if has "$ENVF" "$k"; then f=$(value "$ENVF" "$k"); else f=$(default_of "$k"); fi
    l=$(env_of "$live" "$k"); [ "$l" = "<unset>" ] && l=$(default_of "$k")
    if [ "$f" = "$l" ]; then echo "   $k: same"; else echo "   $k: DIFFERENT"; bad="$bad $k"; fi
  done
  rm -f "$live"
  if [ -n "$bad" ]; then
    echo "Refusing to deploy: $ENVF does not match the live functions for:$bad. Nothing was changed. Stop here and report which setting differs."
    exit 1
  fi
  local ms rt rl qt ql; ms=$(value "$ENVF" MAIL_SEND); rt=$(value "$ENVF" WHATSAPP_REOPEN_TEMPLATE_NAME); rl=$(value "$ENVF" WHATSAPP_REOPEN_TEMPLATE_LANG)
  qt=$(value "$ENVF" WHATSAPP_QUOTE_TEMPLATE_NAME); ql=$(value "$ENVF" WHATSAPP_QUOTE_TEMPLATE_LANG)
  echo "   email: MAIL_SEND=${ms:-(not set: off)}  (the deploy keeps it as it is; \"mail on\" switches it)"
  echo "   Reopen template: ${rt:-elite_kitchens_reopen (default)} / ${rl:-en (default)}"
  echo "   Quotation template (closed-window quotes): ${qt:-elite_kitchens_quote_document (default)} / ${ql:-en (default)}"
}
has_binding() {
  node -e '
    let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
      const p = s.trim() ? JSON.parse(s) : {};
      process.exit((p.bindings || []).some((b) => b.role === process.argv[1] && (b.members || []).includes(process.argv[2])) ? 0 : 1);
    });' "$1" "$2"
}
check_access() {
  echo "==> checking the functions' own access (the same as Phase 6)"
  local ok=1
  if gcloud storage buckets get-iam-policy "gs://$BUCKET" --project "$PROJECT" --format=json | has_binding roles/storage.objectAdmin "serviceAccount:$RUNTIME_SA"; then echo "   storage: ok"; else echo "   WARNING: roles/storage.objectAdmin on gs://$BUCKET is missing"; ok=0; fi
  if gcloud iam service-accounts get-iam-policy "$RUNTIME_SA" --project "$PROJECT" --format=json | has_binding roles/iam.serviceAccountTokenCreator "serviceAccount:$RUNTIME_SA"; then echo "   PDF links: ok"; else echo "   WARNING: roles/iam.serviceAccountTokenCreator is missing"; ok=0; fi
  [ "$ok" = 1 ] || { echo "Stop here and report the warning."; exit 1; }
}
check_reachable() {
  echo "==> checking that each function answers, and refuses a request without sign-in"
  local f code pending="$1" next
  for _ in 1 2 3 4 5 6 7 8 9; do
    next=""
    for f in $pending; do
      code=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d '{"data":{}}' "https://$REGION-$PROJECT.cloudfunctions.net/$f" || echo 000)
      if [ "$code" = 401 ]; then echo "   $f: ok"; else next="$next $f"; fi
    done
    pending="$next"; [ -z "$pending" ] && return
    sleep 10
  done
  echo "   WARNING: not answering as expected after 90 s:$pending"
  echo "   Stop here and report it. The live screen is unaffected. To go back see docs/PHASE6_1_PLAN.md, \"Rollback\"."
  exit 1
}
# check_routing FUNCTION...: refuse to deploy while a function's traffic is pinned to one old version (a deploy then fails, or succeeds without ever being served).
# Read-only. A function that is not deployed yet is fine; one that cannot be read stops the stage (the check is not guessed).
check_routing() {
  echo "==> checking that each function's traffic follows its newest version (a failed restore can leave it pinned)"
  local f out rc pinned="" unread=""
  for f in "$@"; do
    rc=0; out=$(routing_check "$(svc "$f")") || rc=$?
    case "$rc" in
      0) [ -z "$out" ] || echo "   $f: ok ($(echo "$out" | head -n 1))" ;;
      2) echo "   $f: not deployed yet" ;;
      1) echo "   $f: PINNED - $(echo "$out" | grep '^PINNED' | head -n 1)"; pinned="$pinned $f" ;;
      *) echo "   $f: could not be checked - $out"; unread="$unread $f" ;;
    esac
  done
  [ -z "$pinned$unread" ] || {
    [ -z "$pinned" ] || { echo "Refusing to deploy: the traffic of these functions is pinned to one old version, so a new version would not be served (or the deploy would fail with \"is not ready\"):$pinned"
      echo "Nothing was changed. Fix it first: $0 routing fix   (it only sends the traffic back to the newest version), then run this stage again."; }
    [ -z "$unread" ] || echo "Refusing to deploy: could not check the routing of:$unread. Nothing was changed. Run this stage again; if it repeats, report the message above."
    exit 1
  }
  echo "   routing: ok"
}
show_deployed() {
  echo "==> what is deployed now"
  local f rev
  for f in $BACKEND_FUNCS; do rev=$(serving_revision "$(svc "$f")"); echo "   $f: ${rev:-not deployed}"; done
}

echo "Deploying from $(git rev-parse --abbrev-ref HEAD) @ $(git rev-parse --short HEAD)"
git diff --quiet HEAD -- functions public firebase.json ':!functions/package-lock.json' || echo "WARNING: this checkout has local changes in functions/, public/ or firebase.json."

case "${1:-}" in
  check)
    check_settings; check_access; show_deployed
    echo "==> the one-time email setup"; ./scripts/setup-mailer.sh --check || echo "   (not finished: needed before \"mail on\", not before \"backend\")"
    echo "\"backend\" would deploy: $BACKEND_FUNCS"
    echo "Nothing was changed."
    ;;
  backend)
    check_settings; check_access; check_routing $BACKEND_FUNCS
    echo "Functions: $BACKEND_FUNCS"
    confirm "Deploy the Phase 6.1 backend to the LIVE project? Email stays as it is (see the MAIL_SEND line above)."
    install
    echo "==> saving the revisions this replaces"
    save_revisions $BACKEND_FUNCS
    if [ -s "$ORIGINALS" ]; then echo "   (keeping $ORIGINALS: the revisions from before Phase 6.1 are never overwritten)"; else cp "$SAVED" "$ORIGINALS"; echo "   (kept a copy of these as the originals: $ORIGINALS)"; fi
    deploy_functions $BACKEND_FUNCS
    echo "==> making the 7 new functions reachable (each checks the signed-in staff account itself)"
    for f in $NEW_FUNCS; do
      gcloud run services add-iam-policy-binding "$(svc "$f")" --region "$REGION" --project "$PROJECT" --member=allUsers --role=roles/run.invoker --quiet >/dev/null && echo "   public: $f"
    done
    check_reachable "$NEW_FUNCS $QUOTE_FUNCS"
    echo "Done. The live screen is unchanged (it does not call the new functions). To go back: redeploy the previous code (docs/PHASE6_1_PLAN.md, \"Rollback\"); ./scripts/rollback-quote-sending.sh works only for about a day."
    ;;
  channels)
    check_settings; check_access; check_routing $CHANNEL_FUNCS
    echo "Functions: $CHANNEL_FUNCS"
    confirm "Redeploy the 3 sending functions to the LIVE project (M7: closed-window quotes go in the approved quotation template)? Email stays as it is."
    install
    echo "==> saving the revisions this replaces"
    save_revisions $CHANNEL_FUNCS
    deploy_functions $CHANNEL_FUNCS
    check_reachable "$CHANNEL_FUNCS"
    echo "Done. The live screen is unchanged. To go back: redeploy the previous code (docs/PHASE6_1_PLAN.md, \"Rollback\"); ./scripts/rollback-quote-sending.sh works only for about a day."
    ;;
  webhook)
    check_settings; check_access; check_routing $WEBHOOK_FUNCS
    echo "Function: $WEBHOOK_FUNCS (the LIVE WhatsApp webhook)"
    echo "The only change: every NEW customer message is stored with its number in the conversation, so the receptionist can tell two messages in the same second, or a late one, apart. The signature check, the"
    echo "duplicate check by message id, the unread count and the answer to Meta are unchanged. The Meta lead intake, the sign-in check and the push functions are NOT touched."
    confirm "Redeploy the LIVE WhatsApp webhook?"
    install
    echo "==> saving the revisions this replaces"
    save_revisions $WEBHOOK_FUNCS
    deploy_functions $WEBHOOK_FUNCS
    check_reachable "$WEBHOOK_FUNCS"
    echo "Done. Send yourself one WhatsApp message and check it appears in Elite OS. To go back: redeploy the previous code (docs/PHASE6_1_PLAN.md, \"Rollback\"); ./scripts/rollback-quote-sending.sh works only for about a day."
    ;;
  staffsend)
    check_settings; check_access; check_routing $STAFFSEND_FUNCS
    echo "Functions: $STAFFSEND_FUNCS"
    echo "These are LIVE functions from earlier phases that send to customers: staff replies and files, Reopen, and quote sending. The only change: before WhatsApp is contacted they note that a person is writing on the chat,"
    echo "so the automatic receptionist can never talk over you. What they send, to whom and how is unchanged. The Meta lead intake, the sign-in check and the webhook are NOT touched."
    confirm "Redeploy these 6 sending functions to the LIVE project?"
    install
    echo "==> saving the revisions this replaces"
    save_revisions $STAFFSEND_FUNCS
    deploy_functions $STAFFSEND_FUNCS
    check_reachable "$STAFFSEND_FUNCS"
    echo "Done. To go back: redeploy the previous code (docs/PHASE6_1_PLAN.md, \"Rollback\"); ./scripts/rollback-quote-sending.sh works only for about a day."
    ;;
  older)
    check_settings; check_access; check_routing $OLDER_FUNCS
    echo "Functions: $OLDER_FUNCS"
    echo "These are LIVE functions from earlier phases: staff replies and files, starting a conversation, the staff sign-in check, and the Meta lead form intake."
    bash ./scripts/access-compat.sh allow-code || exit 1                                  # never deploy a claimAccess that the live security rules would refuse (second audit, finding 7)
    confirm "Redeploy these 5 older functions to the LIVE project?"
    install
    echo "==> saving the revisions this replaces"
    save_revisions $OLDER_FUNCS
    deploy_functions $OLDER_FUNCS
    check_reachable "$OLDER_FUNCS"
    echo "==> checking that the claimAccess now SERVING gives staff access an expiry (it is asked, not assumed: a deployment date proves nothing)"
    ok=0; for _ in 1 2 3 4 5 6; do if bash ./scripts/access-compat.sh claim-after-deploy >/dev/null 2>&1; then ok=1; break; fi; sleep 10; done
    [ "$ok" = 1 ] || { bash ./scripts/access-compat.sh claim-after-deploy; exit 1; }
    echo "   claimAccess: the new code is serving (ok)"
    echo "Done. Staff access now carries an expiry and is renewed by the new screen. Do NOT run \"rules\" until the new screen (Phase 6.1) is live and you have reloaded Elite OS once."
    echo "To go back: redeploy the previous code (docs/PHASE6_1_PLAN.md, \"Rollback\"); ./scripts/rollback-quote-sending.sh works only for about a day."
    ;;
  rules)
    [ -n "$(serving_revision claimaccess)" ] || { echo "Deploy the functions first: $0 older"; exit 1; }
    bash ./scripts/access-compat.sh allow-rules || exit 1                                 # this checkout and the LIVE claimAccess must both give the expiry (second audit, finding 7)
    echo "This publishes security rules that REFUSE a staff sign-in whose claim has expired or has no expiry (audit finding 5)."
    echo "Before you do: (1) './scripts/deploy-quote-sending.sh older' must be done; (2) the Phase 6.1 screen must be live (it renews access every 30 minutes;"
    echo "the old screen does not, so it would lose access after about 12 hours); (3) reload Elite OS once so your session carries the new kind of claim."
    echo "If you are locked out afterwards: reload the page (it asks for a new claim). To go back: $0 rules-back (docs/PHASE6_1_PLAN.md, \"Rollback\")."
    confirm "Publish the new security rules to the LIVE project?"
    firebase deploy --project "$PROJECT" --only firestore:rules,storage
    echo "Done. Reload Elite OS to confirm you can still read your conversations."
    ;;
  rules-back)
    git cat-file -e "$PRE_AUDIT^{commit}" 2>/dev/null || { echo "Cannot find the commit $PRE_AUDIT (the code before the audit fixes). Run: git fetch"; exit 1; }
    [ -z "$(git status --porcelain -- firestore.rules storage.rules)" ] || { echo "Refusing: firestore.rules or storage.rules have local changes. Discard them first: git checkout -- firestore.rules storage.rules"; exit 1; }
    echo "This publishes the PREVIOUS security rules (from $PRE_AUDIT, before the audit fixes): staff access no longer has to expire. It cannot lock staff out."
    confirm "Publish the previous security rules to the LIVE project?"
    trap 'git checkout HEAD -- firestore.rules storage.rules >/dev/null 2>&1 || true' EXIT          # your checkout goes back to the audit-fix rules, whatever happens
    git checkout "$PRE_AUDIT" -- firestore.rules storage.rules
    firebase deploy --project "$PROJECT" --only firestore:rules,storage
    echo "Done. The previous rules are live. Reload Elite OS. You can now put older functions back if you need to: $0 back older"
    ;;
  back)
    what="${2:-}"
    case "$what" in backend|older) ;; *) echo "Usage: $0 back backend|older   (redeploy those functions from the code before the audit fixes)"; exit 1 ;; esac
    git cat-file -e "$PRE_AUDIT^{commit}" 2>/dev/null || { echo "Cannot find the commit $PRE_AUDIT (the code before the audit fixes). Run: git fetch"; exit 1; }
    [ -z "$(git status --porcelain -- functions)" ] || { echo "Refusing: there are local changes in functions/. Discard them first: git checkout -- functions"; exit 1; }
    echo "Going back: the stage \"$what\" is redeployed from the code of $PRE_AUDIT (before the audit fixes). It asks you to confirm, like any stage."
    trap 'git checkout HEAD -- functions >/dev/null 2>&1 || true' EXIT                            # your checkout goes back to the audit-fix code, whatever happens
    git checkout "$PRE_AUDIT" -- functions
    "$0" "$what"                                                                                  # the same stage, with the same checks (and the staff-access check sees the OLD code)
    ;;
  projects)
    [ -f functions/lib/projects.js ] || { echo "This checkout has no Phase 7 (Projects) code. Update it first: git checkout main && git pull --ff-only"; exit 1; }
    check_settings; check_access; check_routing $PROJECT_FUNCS
    echo "Functions: $PROJECT_FUNCS"
    echo "Changed: acceptQuote and reopenQuote (they also keep the quote's project, in the same transaction), deleteCustomer (it also erases projects and renders)."
    echo "New: $PROJECT_NEW (only used by the Projects screen)."
    confirm "Deploy the Phase 7 (Projects) backend to the LIVE project?"
    install
    deploy_functions $PROJECT_FUNCS
    echo "==> making the 7 new functions reachable (each checks the signed-in staff account itself)"
    for f in $PROJECT_NEW; do
      gcloud run services add-iam-policy-binding "$(svc "$f")" --region "$REGION" --project "$PROJECT" --member=allUsers --role=roles/run.invoker --quiet >/dev/null && echo "   public: $f"
    done
    check_reachable "$PROJECT_FUNCS"
    echo "Done. The live screen is unchanged and keeps working. Next: $0 live (the Projects screen). To go back: redeploy the previous code (git checkout phase-6-2-pwa-complete -- functions, then firebase deploy --only functions:acceptQuote,functions:reopenQuote,functions:deleteCustomer); the 7 new functions are harmless without the screen."
    ;;
  push)
    [ -f functions/lib/push.js ] || { echo "This checkout has no Phase 8 (push notifications) code. Update it first: git checkout main && git pull --ff-only"; exit 1; }
    check_settings; check_access; check_routing $PUSH_FUNCS
    echo "Functions: $PUSH_FUNCS"
    echo "New: $PUSH_NEW (the staff-only ones register a device and send a test; pushReceipt is public and only records when a notification arrived)."
    echo "Changed: webhook (the live WhatsApp webhook) and leadIntake: after a NEW message or lead is stored they ask for a push. A push problem can never change their answer or lose a message (tested)."
    confirm "Deploy the Phase 8 backend, INCLUDING the live WhatsApp webhook, to the LIVE project?"
    install
    deploy_functions $PUSH_FUNCS
    echo "==> making the assistant functions reachable (the staff-only ones check the signed-in account themselves)"
    for f in $PUSH_NEW; do
      gcloud run services add-iam-policy-binding "$(svc "$f")" --region "$REGION" --project "$PROJECT" --member=allUsers --role=roles/run.invoker --quiet >/dev/null && echo "   public: $f"
    done
    check_reachable "registerPushDevice unregisterPushDevice sendTestPush webhook leadIntake"           # every one of these refuses a request without sign-in / signature / key (401)
    code=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d '{}' "https://$REGION-$PROJECT.cloudfunctions.net/pushReceipt" || echo 000)
    [ "$code" = 400 ] && echo "   pushReceipt: ok (it answers and refuses a report without the right ids)" || { echo "   WARNING: pushReceipt answered $code instead of 400. Stop here and report it."; exit 1; }
    echo "Done. Next: $0 live (the Notifications button and the service worker). To go back: git checkout phase-7-projects-complete -- functions, then firebase deploy --only functions:webhook,functions:leadIntake; the 4 new functions are harmless without the screen."
    ;;
  ai)
    [ -f functions/lib/ai.js ] || { echo "This checkout has no Phase 9 (AI assistant) code. Update it first: git checkout main && git pull --ff-only"; exit 1; }
    echo "==> the Anthropic key (a Secret Manager secret; this script never sees or prints it)"
    if gcloud secrets versions list ANTHROPIC_API_KEY --project "$PROJECT" --filter="state=ENABLED" --format='value(name)' 2>/dev/null | grep -q .; then echo "   ANTHROPIC_API_KEY: set"
    else echo "   ANTHROPIC_API_KEY is not set yet. Set it first, typing the key into Cloud Shell only (never into a chat or a file):"; echo "     firebase functions:secrets:set ANTHROPIC_API_KEY --project $PROJECT"; exit 1; fi
    check_settings; check_access; check_routing $AI_FUNCS
    echo "Functions: $AI_FUNCS (all new; no existing function is redeployed)."
    owner=$(value "$ENVF" AI_OWNER_EMAILS)
    if [ -z "$owner" ]; then read -r -p "Owner account: the ONE Google account allowed to switch real customer data on (e.g. you@gmail.com): " owner; fi
    case "$owner" in *@*.*) ;; *) echo "That does not look like an email address. Nothing was changed."; exit 1 ;; esac
    allowed=",$(value "$ENVF" ALLOWED_EMAILS | tr -d ' ' | tr 'A-Z' 'a-z'),"; me=",$(printf '%s' "$owner" | tr -d ' ' | tr 'A-Z' 'a-z'),"
    case "$allowed" in *"$me"*) ;; *) echo "$owner is not on the list of people who may use Elite OS (ALLOWED_EMAILS in $ENVF). Stop here and report it."; exit 1 ;; esac
    echo "Only $owner will be able to switch real customer data on. Everyone else on the list can use the assistant and its on/off switch."
    echo "The assistant starts OFF and with real customer data OFF: it answers nothing until the owner switches it on in the screen (Assistant > Settings)."
    confirm "Deploy the Phase 9 (AI assistant) backend to the LIVE project?"
    setting "$ENVF" AI_OWNER_EMAILS "$owner"
    install
    deploy_functions $AI_FUNCS
    echo "==> making the 4 new functions reachable (each checks the signed-in staff account itself)"
    for f in $AI_NEW; do
      gcloud run services add-iam-policy-binding "$(svc "$f")" --region "$REGION" --project "$PROJECT" --member=allUsers --role=roles/run.invoker --quiet >/dev/null && echo "   public: $f"
    done
    check_reachable "$AI_FUNCS"
    echo "Done. Next: $0 live (the Assistant screen). To go back: firebase functions:delete aiChat aiStatus setAiSettings aiCheckModels aiDecide aiSuggestReply aiDraftOutcome aiDismissConsult setReceptionist aiKnowledge aiKnowledgeTest --region $REGION --project $PROJECT (nothing else depends on them)."
    ;;
  receptionist)
    [ -f functions/lib/aiReceptionist.js ] || { echo "This checkout has no Phase 9 R3 (receptionist) code. Update it first: git checkout main && git pull --ff-only"; exit 1; }
    [ -n "$(serving_revision setreceptionist)" ] || { echo "Deploy the AI backend first: $0 ai"; exit 1; }
    check_settings; check_access
    # A Firestore trigger must run in the same region as the Firestore database, or the deploy fails (or the trigger never fires). Look it up and stop on a mismatch.
    DB_LOC="$(gcloud firestore databases describe --database="(default)" --project "$PROJECT" --format="value(locationId)" 2>/dev/null || true)"
    if [ -z "$DB_LOC" ]; then echo "Could not read the Firestore database location. Check you are logged in (gcloud auth list) and try again."; exit 1; fi
    echo "   Firestore database location: $DB_LOC (trigger region: $REGION)"
    if [ "$DB_LOC" != "$REGION" ]; then echo "STOP: the database is in $DB_LOC but the receptionist trigger is set for $REGION. Nothing was deployed. Tell Claude this location so the trigger can be set to match."; exit 1; fi
    echo "Functions: $REC_FUNCS. receptionistOnMessage (NEW) answers about 30 seconds after a customer message; receptionistSweep (NEW) is the 5-minute backup; neither can be called from outside. pushReceipt only learns the new 'handover' notification."
    echo "It does NOTHING until the owner switches 'Automatic receptionist' on in Assistant > Settings (then it handles only NEW Meta leads that arrive after that moment, never existing chats). It never runs between midnight and 7:00."
    confirm "Deploy the receptionist to the LIVE project?"
    install
    deploy_functions $REC_FUNCS
    echo "Done. Next: $0 live (the screen). To stop it: switch 'Automatic receptionist' off in Assistant > Settings, or firebase functions:delete receptionistSweep --region $REGION --project $PROJECT"
    ;;
  today)
    [ -f functions/lib/today.js ] || { echo "This checkout has no Phase 11 (Today) code. Update it first: git checkout main && git pull --ff-only"; exit 1; }
    [ -n "$(serving_revision attentionaction)" ] || { echo "Deploy the safety net first: $0 safety"; exit 1; }
    check_settings; check_access; check_routing $TODAY_FUNCS
    echo "Functions: $TODAY_FUNCS"
    echo "New: saveReminder (add, done, undo, snooze, delete a reminder), snoozeQuote (follow-up snooze) and dismissReply (hide a \"Waiting for your reply\" alert until the customer writes again): staff only, they send nothing to anyone."
    echo "Changed: deleteCustomer (it now also erases the customer's reminders and quote notes). NOT deployed: the WhatsApp webhook."
    confirm "Deploy the Phase 11 (Today) backend to the LIVE project?"
    install; save_revisions deleteCustomer; deploy_functions $TODAY_FUNCS
    echo "==> making the new staff functions reachable (each checks the signed-in staff account itself)"
    for f in $TODAY_NEW; do
      gcloud run services add-iam-policy-binding "$(svc "$f")" --region "$REGION" --project "$PROJECT" --member=allUsers --role=roles/run.invoker --quiet >/dev/null && echo "   public: $f"
    done
    check_reachable "$TODAY_FUNCS"
    echo "Done. Next: $0 live (the Today screen). To go back: git checkout 5244e73 -- functions, then firebase deploy --only functions:deleteCustomer, and firebase functions:delete $TODAY_NEW --region $REGION --project $PROJECT"
    ;;
  followup)
    [ -f functions/lib/followUp.js ] || { echo "This checkout has no follow-up email code. Update it first: git fetch origin && git checkout <the branch Claude named> && git pull"; exit 1; }
    check_settings; check_access; check_routing $FOLLOWUP_FUNCS
    echo "Functions: $FOLLOWUP_FUNCS"
    echo "New: sendFollowUpEmail (one follow-up email to a lead who never replied) and sendQuoteFollowUp (one follow-up email about a quote nobody answered), each written on screen and sent only when you press Send; staff only. It uses the same email sending as the quotes (MAIL_SEND). No existing function changes. NOT deployed: the WhatsApp webhook."
    confirm "Deploy the follow-up email backend to the LIVE project?"
    install; deploy_functions $FOLLOWUP_FUNCS
    echo "==> making the new staff function reachable (it checks the signed-in staff account itself)"
    for f in $FOLLOWUP_FUNCS; do
      gcloud run services add-iam-policy-binding "$(svc "$f")" --region "$REGION" --project "$PROJECT" --member=allUsers --role=roles/run.invoker --quiet >/dev/null && echo "   public: $f"
    done
    check_reachable "$FOLLOWUP_FUNCS"
    echo "Done. Next: $0 live (the screen). To go back: firebase functions:delete $FOLLOWUP_FUNCS --region $REGION --project $PROJECT and roll the screen back in Firebase console > Hosting."
    ;;
  assistantmail)
    [ -f functions/lib/followUpText.js ] || { echo "This checkout has no follow-up email code. Update it first: git fetch origin && git checkout <the branch Claude named> && git pull"; exit 1; }
    grep -q "propose_followup_emails" functions/lib/aiActions.js || { echo "This checkout has no Assistant follow-up email code. Update it first: git fetch origin && git checkout <the branch Claude named> && git pull"; exit 1; }
    [ -n "$(serving_revision aidecide)" ] || { echo "The Assistant is not deployed yet: run $0 ai first."; exit 1; }
    check_settings; check_access; check_routing $ASSISTMAIL_FUNCS
    echo "Functions: $ASSISTMAIL_FUNCS (all exist already; no new function, nothing made public)."
    echo "You will be able to tick \"Follow-up emails to leads who never replied\" in Assistant > Settings (it is OFF until you do). Then asking the Assistant to follow up the leads who did not reply prepares ONE card; emails go out only when you press Approve. Same email sending as the quotes (MAIL_SEND). NOT deployed: the WhatsApp webhook. Nothing is sent by this stage."
    confirm "Deploy the Assistant follow-up emails to the LIVE project?"
    install; save_revisions $ASSISTMAIL_FUNCS; deploy_functions $ASSISTMAIL_FUNCS
    echo "Done. Next: $0 live (the screen), then tick the new box in Assistant > Settings. To go back: untick it there (instant). Full undo: git checkout <the earlier commit> -- functions, then firebase deploy --only $(echo $ASSISTMAIL_FUNCS | sed 's/[^ ]*/functions:&/g; s/ /,/g') --project $PROJECT"
    ;;
  emailin)
    [ -f functions/lib/emailInbound.js ] || { echo "This checkout has no email inbox code. Update it first: git fetch origin && git checkout <the branch Claude named> && git pull"; exit 1; }
    case "${2:-}" in
      on|off)
        [ -f "$ENVF" ] || { echo "Missing $ENVF. Stop here."; exit 1; }
        check_routing emailSweep checkEmail
        [ -n "$(serving_revision emailsweep)" ] || { echo "Deploy the email inbox backend first: $0 emailin"; exit 1; }
        if [ "$2" = on ]; then
          echo "Elite OS will read the business mailbox (read-only, every 5 minutes). It looks at WHO wrote; only an email from a customer or lead it already knows is read and kept, in that customer's chat. Nothing else is stored; nothing is sent, deleted or marked as read."
          echo "This needs ONE approval in Google Workspace first (docs/EMAIL_INBOX.md):"
          echo "  1. admin.google.com > Security > Access and data control > API controls > Manage domain-wide delegation"
          echo "  2. Edit the entry for the mailer service account $MAIL_SA (the one already used for sending)"
          echo "  3. Add the scope  https://www.googleapis.com/auth/gmail.readonly  (keep the gmail.send scope) and save"
          confirm "Is that approved, and do you want email replies read into Elite OS?"
        else confirm "Switch reading customers' emails off for the live project?"; fi
        setting "$ENVF" EMAIL_IN "$2"
        install; save_revisions emailSweep checkEmail; deploy_functions emailSweep checkEmail
        echo "Reading customers' emails is $2. Kill switch: $0 emailin off"
        if [ "$2" = on ]; then echo "Wait up to 5 minutes, or open a customer's chat > Email > Check for new email. If it says Google has not allowed Elite OS to read the mailbox, the Workspace step above is not finished yet."; fi
        ;;
      "")
        check_settings; check_access; check_routing $EMAILIN_FUNCS
        echo "Functions: $EMAILIN_FUNCS"
        echo "New: emailSweep (every 5 minutes), sendEmailReply and checkEmail (staff only). Reading customers' emails stays OFF until you run: $0 emailin on (after the Google Workspace approval, see docs/EMAIL_INBOX.md). Existing: sendFollowUpEmail, sendQuoteFollowUp and aiChat now count an email reply as 'they wrote'. NOT deployed: the WhatsApp webhook."
        confirm "Deploy the email inbox backend to the LIVE project?"
        install; save_revisions sendFollowUpEmail sendQuoteFollowUp aiChat; deploy_functions $EMAILIN_FUNCS
        echo "==> making the new staff functions reachable (each checks the signed-in staff account itself)"
        for f in sendEmailReply checkEmail; do
          gcloud run services add-iam-policy-binding "$(svc "$f")" --region "$REGION" --project "$PROJECT" --member=allUsers --role=roles/run.invoker --quiet >/dev/null && echo "   public: $f"
        done
        check_reachable "sendEmailReply checkEmail"
        echo "Done. Next: $0 live (the screen), then the Google Workspace approval, then $0 emailin on. To go back: firebase functions:delete $EMAILIN_NEW --region $REGION --project $PROJECT"
        ;;
      *) usage ;;
    esac
    ;;
  nighthold)
    [ -f functions/lib/welcomeHold.js ] || { echo "This checkout has no night-hold code. Update it first: git fetch origin && git checkout <the branch Claude named> && git pull"; exit 1; }
    case "${2:-}" in
      on|off)
        [ -f "$ENVF" ] || { echo "Missing $ENVF. Stop here."; exit 1; }
        check_routing leadIntake
        [ -n "$(serving_revision welcomesweep)" ] || { echo "Deploy the night-hold backend first: $0 nighthold"; exit 1; }
        if [ "$2" = off ]; then echo "A lead that arrives at night will get its welcome message AT ONCE again (any hour)."; else echo "A lead that arrives between midnight and 07:00 Irish time will get its welcome message at 07:00."; fi
        confirm "Switch the night wait $2 for the live project?"
        setting "$ENVF" WELCOME_NIGHT_HOLD "$([ "$2" = on ] && echo on || echo off)"
        install; save_revisions leadIntake; deploy_functions leadIntake
        echo "The night wait is $2. $0 nighthold $([ "$2" = on ] && echo off || echo on) undoes it."
        ;;
      "")
        check_settings; check_access; check_routing $NIGHTHOLD_FUNCS
        echo "Functions: $NIGHTHOLD_FUNCS"
        echo "leadIntake (the live endpoint Make calls; it exists already) now holds a NEW lead's welcome message when the lead arrives between midnight and 07:00 Irish time; welcomeSweep (new, every 5 minutes) sends the held ones from 07:00, after checking the customer has not written, been contacted or been deleted. The team is still alerted at once. Nothing is sent to any customer by this stage. NOT deployed: the WhatsApp webhook."
        confirm "Deploy the night hold to the LIVE project?"
        install; save_revisions leadIntake; deploy_functions $NIGHTHOLD_FUNCS
        check_reachable "leadIntake"
        echo "Done. Switch it off at any time: $0 nighthold off. To go back fully: git checkout <the earlier commit> -- functions, then firebase deploy --only functions:leadIntake --project $PROJECT and firebase functions:delete welcomeSweep --region $REGION --project $PROJECT"
        ;;
      *) usage ;;
    esac
    ;;
  emaillist)
    [ -f functions/lib/emailLog.js ] || { echo "This checkout has no Emails list code. Update it first: git fetch origin && git checkout <the branch Claude named> && git pull"; exit 1; }
    [ -n "$(serving_revision sendemailreply)" ] || { echo "The email inbox is not deployed yet: run $0 emailin first."; exit 1; }
    [ -n "$(serving_revision deliverquote)" ] || { echo "The quote functions are not deployed yet: run $0 backend first."; exit 1; }
    check_settings; check_access; check_routing $EMAILLIST_FUNCS
    echo "Functions: $EMAILLIST_FUNCS (all exist already; no new function, nothing made public). Each answers exactly as before; it also adds the email to the list."
    echo "After this, run $0 live: the Emails button (left rail, or the section buttons on a phone) opens the Emails list. Optional: node scripts/backfill-email-log.js (adds the emails already in chats)."
    confirm "Deploy the Emails list functions to the LIVE project?"
    install; save_revisions $EMAILLIST_FUNCS; deploy_functions $EMAILLIST_FUNCS
    check_reachable "${EMAILLIST_FUNCS#emailSweep }"                                # emailSweep runs on a schedule and has no web address to ask: only the callable ones are checked
    echo "Done. Next: $0 live (the screen). To go back: git checkout <the earlier commit> -- functions, then firebase deploy --only functions:<each name above> --project $PROJECT (the list simply stops filling; nothing else is affected)."
    ;;
  followuplist)
    grep -q "propose_follow_ups" functions/lib/aiActions.js || { echo "This checkout has no follow-up list code. Update it first: git fetch origin && git checkout <the branch Claude named> && git pull"; exit 1; }
    [ -n "$(serving_revision aidecide)" ] || { echo "The Assistant is not deployed yet: run $0 ai first."; exit 1; }
    [ -n "$(serving_revision sendquotefollowup)" ] || { echo "The quote follow-up is not deployed yet: run $0 followup first."; exit 1; }
    check_settings; check_access; check_routing $FOLLOWLIST_FUNCS
    echo "Functions: $FOLLOWLIST_FUNCS (aiChat, aiDecide and sendQuoteFollowUp exist already; followUpSweep is new and runs on a timer: nothing made public)."
    echo "Asking the Assistant to follow up shows ONE list: who got a quote and never answered, and leads who never replied, each with how long it has been and a tick box. Quotes over two weeks old start ticked; younger ones start unticked and you can tick them yourself. You also choose WHEN to send (now, 09:00 tomorrow, or a time): a later send waits on the timer, is checked again when it goes, can be cancelled, and never goes out between midnight and 07:00. Uses the same two Settings tickboxes as before; no new switch. Nothing is sent by this stage."
    confirm "Deploy the follow-up list to the LIVE project?"
    install; save_revisions aiChat aiDecide sendQuoteFollowUp; deploy_functions $FOLLOWLIST_FUNCS
    check_reachable "${FOLLOWLIST_FUNCS#followUpSweep }"                            # followUpSweep runs on a timer and has no web address to ask: only the callable ones are checked
    echo "Done. Next: $0 live (the screen). To go back: git checkout <the earlier commit> -- functions, then firebase deploy --only functions:aiChat,functions:aiDecide,functions:sendQuoteFollowUp --project $PROJECT and firebase functions:delete followUpSweep --region $REGION --project $PROJECT (the Assistant then goes back to its old follow-up cards)."
    ;;
  emailattach)
    [ -f functions/lib/emailAttachment.js ] || { echo "This checkout has no email attachment code. Update it first: git fetch origin && git checkout <the branch Claude named> && git pull"; exit 1; }
    [ -n "$(serving_revision checkemail)" ] || { echo "The email inbox is not deployed yet: run $0 emailin first."; exit 1; }
    check_settings; check_access; check_routing $EMAILATTACH_FUNCS
    echo "Function: $EMAILATTACH_FUNCS (new; staff only: it checks the signed-in staff account itself). It uses the same read-only mailbox sign-in as the email inbox (no new Google approval)."
    echo "On the Emails page each file that came with an email gets a View button: PDFs and pictures open in a new tab, anything else downloads. The file is fetched from Gmail at that moment and is NOT stored in Elite OS. Each open is noted in the audit log (who and which customer, never the file name). Nothing is sent, changed or deleted."
    confirm "Deploy the email attachment viewer to the LIVE project?"
    install; deploy_functions $EMAILATTACH_FUNCS                                      # a new function: there is no earlier revision to save
    echo "==> making the new staff function reachable (it checks the signed-in staff account itself)"
    for f in $EMAILATTACH_FUNCS; do
      gcloud run services add-iam-policy-binding "$(svc "$f")" --region "$REGION" --project "$PROJECT" --member=allUsers --role=roles/run.invoker --quiet >/dev/null && echo "   public: $f"
    done
    check_reachable "$EMAILATTACH_FUNCS"
    echo "Done. Next: $0 live (the screen: the View buttons). To go back: firebase functions:delete $EMAILATTACH_FUNCS --region $REGION --project $PROJECT (the buttons then say the file could not be fetched; open the email in Gmail)."
    ;;
  assistantread)
    grep -q "find_records" functions/lib/aiTools.js || { echo "This checkout has no Assistant look-up code. Update it first: git fetch origin && git checkout <the branch Claude named> && git pull"; exit 1; }
    [ -n "$(serving_revision aichat)" ] || { echo "The Assistant is not deployed yet: run $0 ai first."; exit 1; }
    check_settings; check_access; check_routing $AIREAD_FUNCS
    echo "Function: $AIREAD_FUNCS (exists already; no new function, nothing made public). It keeps answering exactly as before; it can also look up what is in a quote, a customer's emails, what happened on a day, the price list, and any other record. Read-only: nothing is changed or sent, and every change it proposes still needs your Approve. Nothing to switch on."
    confirm "Deploy the Assistant look-up tools to the LIVE project?"
    install; save_revisions $AIREAD_FUNCS; deploy_functions $AIREAD_FUNCS
    check_reachable "$AIREAD_FUNCS"
    echo "Done. To go back: git checkout <the earlier commit> -- functions, then firebase deploy --only functions:aiChat --project $PROJECT (the Assistant then has its earlier twelve tools)."
    ;;
  phonecal)
    [ -f functions/lib/calendarImport.js ] || { echo "This checkout has no phone calendar code. Update it first: git fetch origin && git checkout <the branch Claude named> && git pull"; exit 1; }
    [ -f "$ENVF" ] || { echo "Missing $ENVF. Stop here."; exit 1; }
    case "${2:-}" in
      on|off)
        check_routing $PHONECAL_FUNCS
        [ -n "$(serving_revision calendarimport)" ] || { echo "Deploy the phone calendar functions first: $0 phonecal"; exit 1; }
        if [ "$2" = on ]; then
          sa=$(value "$ENVF" GCAL_SERVICE_ACCOUNT); [ -n "$sa" ] || { echo "GCAL_SERVICE_ACCOUNT is not in $ENVF: the appointments calendar has to be set up first (scripts/deploy-appointments.sh)."; exit 1; }
          cur=$(value "$ENVF" GCAL_IMPORT_CALENDAR_ID); read -r -p "The address of the Google Calendar your phone shows (your business account's email${cur:+, Enter keeps $cur}): " cal; cal="${cal:-$cur}"
          printf '%s' "$cal" | grep -qE '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' || { echo "That does not look like an email address. Stop here."; exit 1; }
          echo "Elite OS will READ that calendar once a day at midnight (Irish time): the title, place and time of each event, 2 weeks back to 6 months ahead. It never changes, adds or deletes anything in it."
          echo "This needs ONE step from you first, in Google Calendar (on a computer: calendar.google.com, signed in as $cal):"
          echo "  1. In the left list, hover over your calendar > the three dots > Settings and sharing"
          echo "  2. Under \"Share with specific people or groups\" choose Add people and groups"
          echo "  3. Paste this address:  $sa"
          echo "  4. Set the permission to  See all event details  (NOT \"make changes\") and press Send"
          confirm "Is it shared like that, and do you want Elite OS to read it every midnight?"
          setting "$ENVF" GCAL_IMPORT_CALENDAR_ID "$cal"; setting "$ENVF" GCAL_IMPORT on
        else confirm "Switch reading your phone calendar off? (what is already copied stays on the screen until the next midnight check is switched back on)"; setting "$ENVF" GCAL_IMPORT off; fi
        install; save_revisions $PHONECAL_FUNCS; deploy_functions $PHONECAL_FUNCS
        echo "The phone calendar is $2. Kill switch: $0 phonecal off"
        if [ "$2" = on ]; then
          gcloud scheduler jobs run "firebase-schedule-calendarImport-$REGION" --location "$REGION" --project "$PROJECT" >/dev/null 2>&1 && echo "   The first check has been started. Open Appointments in a minute." || echo "   Open Appointments and press Refresh now to run the first check (or wait for midnight)."
          echo "If it says the calendar is not shared yet, the sharing step above is not finished."
        fi
        ;;
      "")
        check_settings; check_access; check_routing $PHONECAL_FUNCS
        has "$ENVF" GCAL_IMPORT || setting "$ENVF" GCAL_IMPORT off; has "$ENVF" GCAL_IMPORT_CALENDAR_ID || setting "$ENVF" GCAL_IMPORT_CALENDAR_ID ""
        echo "Functions: $PHONECAL_FUNCS"
        echo "New: calendarImport (once a day at midnight Irish time) and refreshPhoneCalendar (the Refresh now button; staff only). Both stay OFF until you run: $0 phonecal on. They only READ Google Calendar, with the same Google access as the appointments calendar. NOT deployed: the WhatsApp webhook. Nothing is sent to any customer."
        confirm "Deploy the phone calendar functions (switched off) to the LIVE project?"
        install; deploy_functions $PHONECAL_FUNCS
        echo "==> making the new staff function reachable (it checks the signed-in staff account itself)"
        gcloud run services add-iam-policy-binding "$(svc refreshPhoneCalendar)" --region "$REGION" --project "$PROJECT" --member=allUsers --role=roles/run.invoker --quiet >/dev/null && echo "   public: refreshPhoneCalendar"
        check_reachable "refreshPhoneCalendar"
        echo "Done. Next: $0 live (the screen), then $0 phonecal on. To go back: firebase functions:delete $PHONECAL_FUNCS --region $REGION --project $PROJECT"
        ;;
      *) usage ;;
    esac
    ;;
  overview)
    [ -f functions/lib/businessOverview.js ] || { echo "This checkout has no business overview code. Update it first: git fetch origin && git checkout <the branch Claude named> && git pull"; exit 1; }
    [ -f "$ENVF" ] || { echo "Missing $ENVF. Stop here."; exit 1; }
    case "${2:-}" in
      on|off)
        check_routing $OVERVIEW_FUNCS
        [ -n "$(serving_revision businessoverview)" ] || { echo "Deploy the overview function first: $0 overview"; exit 1; }
        if [ "$2" = on ]; then
          echo "The viewer is a SEPARATE Google account (not one of your staff logins). It must have signed in once at https://$PROJECT.web.app/business-overview.html (the page says it is not approved yet, that is expected)."
          echo "Then find its User UID: Firebase console > Authentication > Users > the viewer's row > the User UID column."
          read -r -p "The viewer's User UID: " uid
          printf '%s' "$uid" | grep -qE '^[A-Za-z0-9]{20,40}$' || { echo "That does not look like a User UID (20 to 40 letters and numbers). Stop here."; exit 1; }
          echo "That account will be able to READ, through the overview page only: customer first names, stage, project, area, budget, newest quote (number, status, total), next visit, and quote and booking lists. Never messages, phone numbers, addresses, emails or notes. It can change nothing."
          confirm "Give that account read-only access to the overview?"
          setting "$ENVF" OVERVIEW_VIEWER_UID "$uid"
        else confirm "Switch the overview off? (nobody can open it until you run overview on again)"; setting "$ENVF" OVERVIEW_VIEWER_UID ""; fi
        install; save_revisions $OVERVIEW_FUNCS; deploy_functions $OVERVIEW_FUNCS
        echo "The overview is $2. Switch it off any time: $0 overview off  (to cut the account off at once, also disable it in Firebase console > Authentication)."
        ;;
      "")
        check_settings; check_access; check_routing $OVERVIEW_FUNCS
        has "$ENVF" OVERVIEW_VIEWER_UID || setting "$ENVF" OVERVIEW_VIEWER_UID ""
        echo "Function: $OVERVIEW_FUNCS (new). It checks the signed-in viewer itself and READS only. Nobody is a viewer yet (OVERVIEW_VIEWER_UID is empty): it answers 'not approved' to everyone until you run: $0 overview on"
        confirm "Deploy the business overview function (nobody allowed yet) to the LIVE project?"
        install; deploy_functions $OVERVIEW_FUNCS                                      # a new function: there is no earlier revision to save
        echo "==> making the new function reachable (it checks the signed-in viewer itself)"
        for f in $OVERVIEW_FUNCS; do
          gcloud run services add-iam-policy-binding "$(svc "$f")" --region "$REGION" --project "$PROJECT" --member=allUsers --role=roles/run.invoker --quiet >/dev/null && echo "   public: $f"
        done
        check_reachable "$OVERVIEW_FUNCS"
        echo "Done. Next: $0 live (the page /business-overview.html), then $0 overview on. To go back: firebase functions:delete $OVERVIEW_FUNCS --region $REGION --project $PROJECT"
        ;;
      *) usage ;;
    esac
    ;;
  pdfshare)
    grep -q "SHARE_MAX" functions/lib/quotes.js || { echo "This checkout has no Share PDF code. Update it first: git fetch origin && git checkout <the branch Claude named> && git pull"; exit 1; }
    [ -n "$(serving_revision quotepdfurl)" ] || { echo "The quote functions are not deployed yet: run $0 backend first."; exit 1; }
    check_settings; check_access; check_routing $PDFSHARE_FUNCS
    echo "Functions: $PDFSHARE_FUNCS (exists already; no new function, nothing made public). It keeps answering exactly as before unless the screen asks for the file."
    echo "After this, run $0 live: Sent versions get a Share button, and the Send box a Share PDF button, which open the phone's share sheet with the PDF named EliteKitchens-EK-0110-v1.pdf."
    confirm "Deploy Share PDF (quotePdfUrl) to the LIVE project?"
    install; save_revisions $PDFSHARE_FUNCS; deploy_functions $PDFSHARE_FUNCS
    check_reachable "$PDFSHARE_FUNCS"
    echo "Done. Next: $0 live (the screen). To go back: git checkout <the earlier commit> -- functions, then firebase deploy --only functions:quotePdfUrl --project $PROJECT (the screen's Share button then says it could not get the file; everything else is unaffected)."
    ;;
  asap)
    [ -f functions/lib/asap.js ] || { echo "This checkout has no asap code. Update it first: git fetch origin && git checkout <the branch Claude named> && git pull"; exit 1; }
    check_settings; check_access; check_routing $ASAP_FUNCS
    echo "Functions: $ASAP_FUNCS (both exist already; no new function, nothing made public)."
    echo "leadIntake gives a NEW lead the star when its lead-form answer says asap; updateContact keeps the star in step when someone edits the Notes. NOT deployed: the WhatsApp webhook. Nothing is sent to any customer."
    confirm "Deploy the asap star to the LIVE project?"
    install; save_revisions $ASAP_FUNCS; deploy_functions $ASAP_FUNCS
    if [ -f functions/lib/contactTime.js ]; then echo "The same two functions also keep each lead's \"best time to contact\" (shown on the Pipeline's New lead card). For the leads you already have, run node scripts/mark-contact-times.js (shows what it would change), then the same with --apply, before $0 live."; fi
    echo "Done. Next: node scripts/mark-asap-leads.js (shows what it would change), then the same with --apply for the existing leads, then $0 live (the screen)."
    echo "To go back: git checkout <the earlier commit> -- functions, then firebase deploy --only functions:leadIntake,functions:updateContact --project $PROJECT"
    ;;
  welcome)
    [ -f functions/lib/welcome.js ] || { echo "This checkout has no welcome switch code. Update it first: git checkout main && git pull --ff-only"; exit 1; }
    [ -n "$(serving_revision receptionistonmessage)" ] || { echo "The receptionist is not deployed yet: run $0 ai and $0 receptionist first."; exit 1; }
    check_settings; check_access; check_routing $WELCOME_FUNCS
    echo "Functions: $WELCOME_FUNCS (all exist already; no new function, nothing made public)."
    echo "leadIntake sends the welcome you choose in Assistant > Settings (Standard until you change it) and falls back to the Standard one if WhatsApp refuses the new one."
    echo "The receptionist treats both welcomes as ours. NOT deployed: the WhatsApp webhook. Nothing is sent to any customer by this stage."
    confirm "Deploy the welcome switch to the LIVE project?"
    install; save_revisions $WELCOME_FUNCS; deploy_functions $WELCOME_FUNCS
    echo "Done. Next: $0 live (the screen). The Standard welcome keeps going out until you choose the new one."
    echo "To go back: choose Standard in Assistant > Settings (instant). Full undo: git checkout 50bcd13 -- functions, then firebase deploy --only $(echo $WELCOME_FUNCS | sed 's/[^ ]*/functions:&/g; s/ /,/g') --project $PROJECT"
    ;;
  search)
    [ -f functions/lib/directory.js ] || { echo "This checkout has no Inbox search code. Update it first: git checkout main && git pull --ff-only"; exit 1; }
    check_settings; check_access; check_routing $SEARCH_FUNCS
    echo "Functions: $SEARCH_FUNCS"
    echo "New: customerDirectory (the compact list of every customer behind the Inbox All tab and search; staff only; it only READS). Nothing is sent to anyone and no existing function changes. NOT deployed: the WhatsApp webhook."
    confirm "Deploy the Inbox search backend to the LIVE project?"
    install; deploy_functions $SEARCH_FUNCS
    echo "==> making the new staff function reachable (it checks the signed-in staff account itself)"
    gcloud run services add-iam-policy-binding "$(svc customerDirectory)" --region "$REGION" --project "$PROJECT" --member=allUsers --role=roles/run.invoker --quiet >/dev/null && echo "   public: customerDirectory"
    check_reachable "$SEARCH_FUNCS"
    echo "Done. Next: $0 live (the screen). To go back: firebase functions:delete customerDirectory --region $REGION --project $PROJECT (the old screen does not use it) and roll the screen back in Firebase console > Hosting."
    ;;
  bookings)
    [ -f functions/lib/bookingNotices.js ] || { echo "This checkout has no Phase 12 (bookings) code. Update it first: git checkout main && git pull --ff-only"; exit 1; }
    [ -n "$(serving_revision attentionaction)" ] || { echo "Deploy the safety net first: $0 safety"; exit 1; }
    check_settings; check_access; check_routing $BOOKING_FUNCS
    echo "Functions: $BOOKING_FUNCS"
    echo "New: bookingReminderSweep (the evening-before reminder, every 15 minutes; it does nothing until you switch reminders on: $0 reminders on) and resolveBookingNotice (\"it arrived\" / \"it did not arrive\" for a reminder WhatsApp gave no answer to; sends nothing)."
    echo "Changed: updateAppointment, cancelAppointment, saveProject, removeProject (an installation date is one calendar entry), deleteCustomer (also erases the message records) and calendarSweep (labels the entry Installation). NOT deployed: the WhatsApp webhook."
    echo "Nothing is sent to any customer by this stage."
    confirm "Deploy the Phase 12 (bookings) backend to the LIVE project?"
    install; save_revisions $BOOKING_CHANGED; deploy_functions $BOOKING_FUNCS
    echo "==> making the new staff function reachable (it checks the signed-in staff account itself)"
    gcloud run services add-iam-policy-binding "$(svc resolveBookingNotice)" --region "$REGION" --project "$PROJECT" --member=allUsers --role=roles/run.invoker --quiet >/dev/null && echo "   public: resolveBookingNotice"
    check_reachable "$BOOKING_CALLABLES"
    echo "Done. Next: $0 live (the screen). The evening reminder is OFF; switch it on only after the reminder template is approved and you have tested: $0 reminders on"
    echo "To go back: git checkout f074b8c -- functions, then firebase deploy --only functions:updateAppointment,functions:cancelAppointment,functions:saveProject,functions:removeProject,functions:deleteCustomer,functions:calendarSweep --project $PROJECT, and firebase functions:delete resolveBookingNotice bookingReminderSweep --region $REGION --project $PROJECT"
    ;;
  reminders)
    case "${2:-}" in
      on|off)
        [ -f "$ENVF" ] || { echo "Missing $ENVF. Stop here."; exit 1; }
        check_routing bookingReminderSweep
        [ -n "$(serving_revision bookingremindersweep)" ] || { echo "Deploy the bookings backend first: $0 bookings"; exit 1; }
        if [ "$2" = on ]; then echo "Every customer with a consultation or site visit tomorrow gets one reminder, by itself, the evening before (17:00 to 19:30 Irish time). Outside the 24-hour window it needs the approved reminder template."; fi
        confirm "Switch the evening reminders $2 for the live project?"
        setting "$ENVF" BOOKING_REMINDERS "$2"
        install; save_revisions bookingReminderSweep; deploy_functions bookingReminderSweep
        echo "Evening reminders are $2. Kill switch: $0 reminders off"
        ;;
      *) usage ;;
    esac
    ;;
  safety)
    [ -f functions/lib/health.js ] || { echo "This checkout has no Phase 10 (safety net) code. Update it first: git checkout main && git pull --ff-only"; exit 1; }
    [ -n "$(serving_revision receptionistsweep)" ] || { echo "Deploy the receptionist first: $0 receptionist"; exit 1; }
    check_settings; check_access; check_routing $SAFETY_FUNCS
    # healthOnMessageWrite is a Firestore trigger: it must run in the database's region (the same check as the receptionist stage).
    DB_LOC="$(gcloud firestore databases describe --database="(default)" --project "$PROJECT" --format="value(locationId)" 2>/dev/null || true)"
    [ -n "$DB_LOC" ] || { echo "Could not read the Firestore database location. Check you are logged in (gcloud auth list) and try again."; exit 1; }
    [ "$DB_LOC" = "$REGION" ] || { echo "STOP: the database is in $DB_LOC but the trigger is set for $REGION. Nothing was deployed. Report this location."; exit 1; }
    echo "Functions: $SAFETY_FUNCS"
    echo "New: setDoNotContact and attentionAction (the screen's buttons; staff only), healthSweep (the health check, every 10 minutes) and healthOnMessageWrite (notes that WhatsApp still reports back)."
    echo "Changed: every way a message is sent refuses a customer marked \"do not contact\"; the lead intake keeps rejected leads for \"Needs attention\"; the receptionist says when it ran."
    echo "NOT deployed: the WhatsApp webhook (unchanged). Nothing is sent to any customer by this stage."
    emails=$(value "$ENVF" ALERT_EMAILS)
    if [ -z "$emails" ]; then read -r -p "Email address(es) for problem alerts, comma-separated (press Enter for none: phone alerts and the screen only): " emails; fi
    emails=$(printf '%s' "$emails" | tr -d ' ')
    for e in $(printf '%s' "$emails" | tr ',' ' '); do case "$e" in *@*.*) ;; *) echo "\"$e\" does not look like an email address. Nothing was changed."; exit 1 ;; esac; done
    if [ -n "$emails" ]; then echo "Problem alerts by email to: $emails (sent from $MAIL_SENDER_DEFAULT while email sending is on: MAIL_SEND=$(value "$ENVF" MAIL_SEND))."; else echo "No alert emails (phone alerts and the screen only)."; fi
    confirm "Deploy the Phase 10 safety net to the LIVE project? (the webhook is NOT redeployed)"
    [ -z "$emails" ] || setting "$ENVF" ALERT_EMAILS "$emails"
    install; save_revisions $SAFETY_CHANGED; deploy_functions $SAFETY_FUNCS
    echo "==> making the 2 new staff functions reachable (each checks the signed-in staff account itself)"
    for f in setDoNotContact attentionAction; do
      gcloud run services add-iam-policy-binding "$(svc "$f")" --region "$REGION" --project "$PROJECT" --member=allUsers --role=roles/run.invoker --quiet >/dev/null && echo "   public: $f"
    done
    check_reachable "setDoNotContact attentionAction sendReply sendMedia startConversation reopenConversation deliverQuote retryQuoteDelivery sendQuote leadIntake"
    echo "Done. Next: $0 live (the screen: Needs attention and the Do not contact button). Backups are separate: ./scripts/setup-backups.sh status"
    echo "To go back: git checkout ead6662 -- functions, then firebase deploy --only $(for f in $SAFETY_CHANGED; do printf 'functions:%s,' "$f"; done | sed 's/,$//'), and firebase functions:delete $SAFETY_NEW --region $REGION --project $PROJECT"
    ;;
  preview)
    [ -n "$(serving_revision deliverquote)" ] || { echo "Deploy the backend first: $0 backend"; exit 1; }
    no_test_folders
    firebase hosting:channel:deploy phase61 --expires 30d --project "$PROJECT"
    echo "The preview uses LIVE data and the LIVE backend. Use a test customer who is your own number and email (docs/PHASE6_1_PLAN.md,"
    echo "\"Testing the preview\"). Production Hosting, the live screen, is unchanged."
    ;;
  mail)
    case "${2:-}" in
      on)
        [ -f "$ENVF" ] || { echo "Missing $ENVF. Stop here."; exit 1; }
        ./scripts/setup-mailer.sh --check >/dev/null || { echo "The one-time email setup is not finished: run ./scripts/setup-mailer.sh and do the Workspace approval first."; exit 1; }
        check_routing $MAIL_FUNCS
        echo "Email will be sent as $MAIL_SENDER_DEFAULT through $MAIL_SA (send-only)."
        confirm "Switch email sending ON for the live functions?"
        setting "$ENVF" MAIL_SEND on; setting "$ENVF" MAIL_SENDER "$MAIL_SENDER_DEFAULT"; setting "$ENVF" MAIL_SERVICE_ACCOUNT "$MAIL_SA"
        install; save_revisions $MAIL_FUNCS; deploy_functions $MAIL_FUNCS
        echo "Email sending is ON. Kill switch: $0 mail off"
        ;;
      off)
        [ -f "$ENVF" ] || { echo "Missing $ENVF. Stop here."; exit 1; }
        check_routing $MAIL_FUNCS
        confirm "Switch email sending OFF for the live functions?"
        setting "$ENVF" MAIL_SEND off
        install; save_revisions $MAIL_FUNCS; deploy_functions $MAIL_FUNCS
        echo "Email sending is OFF. Quotes can still be sent by WhatsApp and by hand."
        ;;
      *) usage ;;
    esac
    ;;
  live)
    [ -n "$(serving_revision deliverquote)" ] || { echo "Deploy the backend first: $0 backend"; exit 1; }
    # Phase 7: a screen that has Projects calls functions that must exist first (the screen would show errors otherwise).
    if [ -f functions/lib/projects.js ] && [ -z "$(serving_revision createproject)" ]; then echo "Deploy the Projects backend first: $0 projects"; exit 1; fi
    if [ -f functions/lib/push.js ] && [ -z "$(serving_revision pushreceipt)" ]; then echo "Deploy the push notifications backend first: $0 push"; exit 1; fi        # Phase 8: the screen and the /pushReceipt rewrite need these functions
    if [ -f functions/lib/ai.js ] && [ -z "$(serving_revision aichat)" ]; then echo "Deploy the AI assistant backend first: $0 ai"; exit 1; fi
    if [ -f functions/lib/directory.js ] && [ -z "$(serving_revision customerdirectory)" ]; then echo "Deploy the Inbox search backend first: $0 search"; exit 1; fi        # the Inbox All tab and search call customerDirectory
    if [ -f functions/lib/bookingNotices.js ] && [ -z "$(serving_revision resolvebookingnotice)" ]; then echo "Deploy the bookings backend first: $0 bookings"; exit 1; fi        # Phase 12: the screen calls resolveBookingNotice
    if [ -f functions/lib/today.js ] && [ -z "$(serving_revision savereminder)" ]; then echo "Deploy the Today backend first: $0 today"; exit 1; fi        # Phase 11: the screen calls saveReminder and snoozeQuote
    if [ -f functions/lib/followUp.js ] && [ -z "$(serving_revision sendfollowupemail)" ]; then echo "Deploy the follow-up email backend first: $0 followup"; exit 1; fi        # the Email button calls sendFollowUpEmail
    if [ -f functions/lib/quoteFollowUp.js ] && [ -z "$(serving_revision sendquotefollowup)" ]; then echo "Deploy the follow-up email backend first: $0 followup"; exit 1; fi        # the Email button on a Today quote card calls sendQuoteFollowUp
    if [ -f functions/lib/emailInbound.js ] && [ -z "$(serving_revision sendemailreply)" ]; then echo "Deploy the email inbox backend first: $0 emailin"; exit 1; fi        # the Email button calls sendEmailReply and checkEmail
    if grep -q dismissReply functions/index.js && [ -z "$(serving_revision dismissreply)" ]; then echo "Deploy the Today backend first: $0 today"; exit 1; fi        # the Dismiss button on a reply alert calls dismissReply
    if [ -f functions/lib/health.js ] && [ -z "$(serving_revision attentionaction)" ]; then echo "Deploy the safety net backend first: $0 safety"; exit 1; fi        # Phase 10: the screen calls attentionAction and setDoNotContact
    if [ -f functions/lib/aiReceptionist.js ] && [ -z "$(serving_revision receptionistsweep)" ]; then echo "Deploy the receptionist backend first: $0 receptionist"; exit 1; fi        # Phase 9 R3: the chat button calls setReceptionist; the check itself runs in receptionistSweep        # Phase 9: the Assistant screen calls these functions
    no_test_folders
    echo "This publishes the screen files of this checkout (the commit shown at the top) to everyone who uses Elite OS. Hosting only: no function, rule or setting changes."
    confirm "Publish the screen to PRODUCTION Hosting? Only with the owner's approval."
    firebase deploy --project "$PROJECT" --only hosting
    echo "Done. Reload Elite OS. Undo: Firebase console > Hosting > Release history > Rollback."
    ;;
  routing)
    case "${2:-}" in
      "")
        check_routing $BACKEND_FUNCS $OLDER_FUNCS
        echo "Nothing was changed."
        ;;
      fix)
        pinned=""; unread=""
        echo "==> looking for functions whose traffic is pinned to one old version"
        for f in $BACKEND_FUNCS $OLDER_FUNCS; do
          rc=0; out=$(routing_check "$(svc "$f")") || rc=$?
          case "$rc" in
            1) echo "   $f: PINNED - $(echo "$out" | grep '^PINNED' | head -n 1)"; pinned="$pinned $f" ;;
            0|2) ;;
            *) echo "   $f: could not be checked - $out"; unread="$unread $f" ;;
          esac
        done
        [ -z "$unread" ] || { echo "Could not check:$unread. Nothing was changed. Run this again."; exit 1; }
        [ -n "$pinned" ] || { echo "Nothing is pinned. Nothing was changed."; exit 0; }
        echo "This sends the traffic of these functions back to their NEWEST version. It changes only where requests go (no code, no settings, no data):$pinned"
        echo "If you put one of them back to an old version ON PURPOSE (a restore by revision), this ends that: it runs the newest version again."
        confirm "Send the traffic of these functions back to their newest version?"
        failed=""
        for f in $pinned; do
          if routing_reset "$(svc "$f")"; then echo "   $f: following the newest version"; else echo "   $f: NOT fixed"; failed="$failed $f"; fi
        done
        [ -z "$failed" ] || { echo "NOT FIXED:$failed. Report the messages above; nothing else was changed."; exit 1; }
        echo "Done. The traffic of these functions follows their newest version again."
        ;;
      *) usage ;;
    esac
    ;;
  *) usage ;;
esac
