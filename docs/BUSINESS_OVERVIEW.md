# Read-only business overview (for your ChatGPT agent)

A separate page, `/business-overview.html`, on the existing Elite OS site. One extra Google account (the **viewer**, never one of your staff logins) can sign in to it and read a short summary of the business. It calls one function (`businessOverview`) each time the page loads or **Refresh** is pressed. Nothing is copied anywhere, nothing can be changed, and it keeps its own Google sign-in, separate from the main app. The viewer must never be in `ALLOWED_EMAILS`.

## What it shows
**Customers (most recent activity)**: one row per customer, newest activity first, up to 80:
* name, stage (New lead, Booked, Quoted, Won, Closed), project, area, budget
* who sent the last WhatsApp message (the customer or you), and when the customer last replied (WhatsApp or email)
* whether a consultation is **waiting to be booked**
* the newest quote (number, status, total including VAT) and the next scheduled visit (type and time)

**Recent quotes** (number, customer, status, total including VAT, sent date) and **Upcoming bookings** (customer, start, end), up to 80 each.

## What it never shows
Message text, phone numbers, addresses, Eircodes, email addresses, notes, files, internal IDs, or a customer's own typed words beyond a short label. Specifically:
* **Project** and **area** are short free-text fields. Only plain words pass (at most 60 characters). Anything that looks like a phone number, an email address, a web address or markup is dropped, and an **area** is also dropped if it contains a house number, an Eircode or a street name ("Swords" and "Dublin 15" pass; "12 Main Street" does not). A dropped value shows as a dash.
* **Budget** is shown only when it reads cleanly as a figure (for example "€15,000–€20,000"). What the customer typed is never repeated.
* Customers are found internally by phone number; the number is never part of the answer.

It is a limited view, not a full audit or a totals report: the latest 80 customers, the latest 80 quotes and the next 80 booking records (cancelled ones are hidden afterwards). When a list is cut, the page says so.

## Putting it live (you run these in Cloud Shell, after `firebase login --reauth --no-localhost`)
1. `./scripts/deploy-quote-sending.sh overview`: deploys the function with **nobody allowed**. Then `./scripts/deploy-quote-sending.sh live` (the page).
2. Choose a Google account that only the viewer uses (not a staff account). Open `https://elite-kitchens-lead-os.web.app/business-overview.html` and sign in once. It will say the account has not been approved: that is expected, it just creates the account.
3. Firebase console > Authentication > Users: copy that account's **User UID**.
4. `./scripts/deploy-quote-sending.sh overview on`: asks for the UID, shows what the account will be able to read, asks you to type `yes`, writes it to `functions/.env.elite-kitchens-lead-os` (which is not in git), and redeploys the function. Refresh the page: the overview appears.

The UID is never committed. Use a dedicated account; give the agent a private, supervised sign-in on that account only. **Never paste passwords, recovery codes or tokens into any chat.**

## Switching it off
* `./scripts/deploy-quote-sending.sh overview off`: empties the UID and redeploys. Nobody can open the overview.
* To cut the account off at once, also disable it in Firebase console > Authentication. The function checks on every load that the account still exists, is enabled and signed in after any revocation, so an old sign-in stops working immediately.
* Go back fully: `firebase functions:delete businessOverview --region europe-west1 --project elite-kitchens-lead-os`.

## Who can open it
Only the account whose UID is set, signed in with Google with a verified email, that is not a staff account and not on `ALLOWED_EMAILS`. A different account, a signed-out visitor or a staff account gets "not approved" and no data. The page and script are served with `no-store`, `noindex` and no-frame headers.

## Tests
`functions/test/businessOverview.test.js` (6): who may view and revocation; what each projection keeps; that free text is reduced to labels (addresses, Eircodes, numbers, emails, links and markup are dropped); that every read is limited and projected, contacts are read in one batch, and the answer contains no IDs or numbers; and that each customer's newest quote and next scheduled visit are the right ones (cancelled and past visits skipped). `functions/test/scripts.test.js` covers the deploy stage (starts with nobody allowed; the UID is shape-checked and never written to a tracked file).
