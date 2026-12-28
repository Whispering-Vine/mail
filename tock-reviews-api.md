# Tock Reviews API Notes

Captured from `https://dashboard.exploretock.com/app/operations/reviews` on 2026-05-12.

The reviews page uses JSON GraphQL:

```http
POST https://dashboard.exploretock.com/api/graphql/VisitFeedbackReportRoute
content-type: application/json
x-tock-path: /app/operations/reviews
x-tock-scope: {"businessId":"33084","businessGroupId":"24698"}
x-tock-authorization: <dashboard JWT>
x-tock-fingerprint: <fingerprint>
x-tock-build-number: <dashboard build>
```

Required variables:

```json
{
  "startDate": "2026-05-04",
  "endDate": "2026-05-10"
}
```

Optional variables supported by the dashboard query:

- `ticketTypeIds`
- `fivePointStarRatings`
- `mustHaveFeedback`
- `serverNames`

Response path:

```txt
data.currentBusiness.visitFeedbackReport.feedback[]
```

Each feedback row includes:

- `id`
- `rating`
- `message`
- `createdAt`
- `ratingAsFivePointStar`
- `ratingAsThreePointEmoticon`
- `visit.id`
- `visit.guest.{id,firstName,lastName,email,phone,phoneCountryCode}`
- `visit.serviceDate`
- `visit.startDateTime`
- `visit.numberOfPeoplePresent`
- `visit.servers[]`
- `visit.currentPurchase.{id,totalPrice,ticketType}`

The direct sync script is:

```sh
npm run sync:tock-reviews -- --start-date 2026-05-04 --end-date 2026-05-10 --dry-run
npm run sync:tock-reviews -- --start-date 2026-05-04 --end-date 2026-05-10
```

Required env:

```sh
SUPABASE_URL=
SUPABASE_SERVICE_KEY=
TOCK_EMAIL=
TOCK_PASSWORD=
TOCK_BUSINESS_ID=33084
TOCK_BUSINESS_GROUP_ID=24698
TOCK_FINGERPRINT=
TOCK_BUILD_NUMBER=2026-05-08RC12-00
```

`TOCK_AUTH_TOKEN` can be used instead of `TOCK_EMAIL` and `TOCK_PASSWORD`, but credentials are better for scheduled runs because the script can get a fresh JWT when needed.

## Guest Directory Export

Captured from `https://dashboard.exploretock.com/app/guests/directory` on 2026-05-12.

The page fetches paginated protobuf rows from:

```http
POST https://dashboard.exploretock.com/api/guest/profile/search
```

The full guest-book CSV download uses an export-token flow:

```http
POST https://dashboard.exploretock.com/api/guest/profile/search/export
content-type: application/octet-stream
x-tock-stream-format: proto2
x-tock-path: /app/guests/directory
x-tock-scope: {"businessId":"33084","businessGroupId":"24698"}
x-tock-authorization: <dashboard JWT>
```

The protobuf request is `tocktix.proto.dashboard.GuestProfileSearchRequest` with an empty `matchingString` for the whole directory. The response includes a short-lived JWT export token. The CSV is then downloaded with:

```http
GET https://dashboard.exploretock.com/api/guest/profile/search/export?token=<export-token>
```

The direct sync script is:

```sh
npm run sync:tock-guests -- --dry-run
npm run sync:tock-guests
```

It preserves the existing `upload-guests.js` behavior: normalize CSV headers, normalize email/phone/name fields, dedupe by `email,phone`, then upsert into the Supabase `guests` table.

## Email Opt-In Export

The marketing opt-in CSV is also available without browser automation:

```http
POST https://dashboard.exploretock.com/api/communication/optin/export
content-type: application/octet-stream
x-tock-stream-format: proto2
x-tock-path: /control-panel/marketing/email-opt-in
x-tock-scope: {"businessId":"33084","businessGroupId":"24698"}
x-tock-authorization: <dashboard JWT>
```

The protobuf request is an empty `tocktix.proto.dashboard.EmailExportRequest`. The response includes a short-lived export token. The CSV is then downloaded with:

```http
GET https://dashboard.exploretock.com/api/communication/optin/export?token=<export-token>
```

Captured CSV columns:

```txt
first_name,last_name,email,zip_code,tags,inclusion_reason,opt_in_date
```

The workflow now uses `npm run download:email-opt-in` to write `email-opt-in.csv`, then runs `upload-email-to-vine.js`. The importer accepts either `opt_in_date` or `date_opted_in` and rejects duplicate date columns. No Playwright/Chromium step is needed for this path.
