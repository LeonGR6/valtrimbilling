# Email to the Superintendent when a date changes

Calendar → From Hyphen: confirming a new date saves it unconfirmed and opens the email that asks the Job's Jobsite
Superintendent to confirm it. A person reads it and sends it, or closes it. The answer comes back from a signed link:
**Confirm** marks the event Confirmed; **Choose another date** moves it. The Calendar lists the last 30 days.

| Piece | Where |
|---|---|
| Records, answers | migration `20270107122100_production_date_notices.sql` |
| Preview and send | function `production-date-notice-email` |
| Answer (no account) | function `builder-follow-up-response`, `kind: 'DATE_CHANGE'` |
| Page of the answer | `/follow-up/respond?kind=date-change` |

It leaves from the mailbox of the Job's Scheduling contact (`_shared/schedulingSender.ts`), like the DM reminder.

## Turning it on

1. Apply the migration, then deploy `production-date-notice-email` and `builder-follow-up-response`, then the frontend.
2. Secrets: `FOLLOW_UP_RESPONSE_SECRET` (32 bytes or more), `FOLLOW_UP_PUBLIC_APP_URL`, `FOLLOW_UP_FROM_EMAIL`.
3. Try one real email to an address of the team.
4. `DATE_CHANGE_EMAIL_MODE=LIVE`. Without it the email can be read and not sent.

`DATE_CHANGE_EMAIL_MODE=LOCAL` records the email without sending it and shows the answer link. It only works while
`FOLLOW_UP_PUBLIC_APP_URL` is `http://localhost`.
