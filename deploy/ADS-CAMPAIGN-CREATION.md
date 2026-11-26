# Paused Google Ads campaign creation

This extension uses the existing Node MCP service and Google Ads OAuth credentials.
It adds `ads_get_campaign_config`, `ads_prepare_campaign`, and `ads_create_campaign`.
This document covers only the optional paused-campaign draft workflow.
General editing, activation, removal and all other provider-exposed operations
are available separately through `ads_api_request`; see the README's Google Ads
configuration section. Draft budget caps and confirmation do not apply to that tool.
No existing campaign is updated by the three draft workflow tools.

## Deployment

Build from this repository with `npm ci`, `npm run typecheck`, `npm test`, and
`npm run build`. Deploy the resulting build through the existing release procedure
to `/opt/mcp-marketing/`; do not edit `dist` manually. Keep writes disabled
until the authenticated deployment and the intended customer have been checked.

Add these settings to the protected server environment file:

```dotenv
GOOGLE_ADS_WRITE_ENABLED=true
GOOGLE_ADS_MAX_DAILY_BUDGET=10
GOOGLE_ADS_DRAFT_DIR=/var/lib/mcp-marketing/ads-drafts
```

Install the updated systemd unit and run `systemctl daemon-reload` before restart.
The unit provisions `/var/lib/mcp-marketing` for the service user with
directory mode 0700; the application creates its `ads-drafts` subdirectory. It
must survive releases and restarts and be writable under any systemd filesystem
restrictions. All instances serving this account must share the same directory;
independent draft directories are unsupported. Files contain campaign plans,
not credentials. Back up submitted and result files for reconciliation. The
service never retries a submitted draft, including after crashes or timeouts.
A permanent .submitted.json snapshot is created with exclusive filesystem creation
before the provider call. The original prepared .json remains for audit; its
presence does not mean the draft is reusable. Never delete submission records to
retry a draft. Instances must use a filesystem with atomic exclusive creation;
independent volumes cannot provide this guarantee.

Bearer authentication is supported. OAuth deployments must set
`MCP_OAUTH_REQUIRED_SCOPE=marketing:write`, configure this permission in the
authorization provider and obtain a token with that scope. Enabling writes with
`marketing:read` or `AUTH_MODE=none` fails startup validation. Changing the
required scope affects all MCP tools, so reconnect the client after deployment.
Restart `mcp-marketing.service` and verify the three tools in `tools/list`.

## Workflow

Supply your own reviewed campaign JSON and an optional existing campaign ID:

```bash
npm run ads:preflight -- --plan=/path/to/campaign.json --campaign-id=CAMPAIGN_ID
```

The plan must match `campaignPlanSchema` in `src/tools/ads/campaign-drafts.ts`.
The probe reads the configured account, optionally reads that campaign, and
validates the supplied plan with `validateOnly=true`. It never creates resources.
No campaign, location, destination URL or advertising copy is preselected.

1. Read `ads_get_campaign_config` with `campaign_id="YOUR_CAMPAIGN_ID"`. The response
   includes bidding, networks, geo criteria, schedules, keywords, ads and budget.
   Check `partial` and `scope`; shared assets, shared negative lists, campaign
   conversion goals and account-level settings are not included. This is a
   configuration reference, not an automatic complete clone.
2. Supply a reviewed plan to `ads_prepare_campaign`: account currency, average
   daily budget, language constant IDs, proximity coordinates and radius,
   bidding, schedules, ad groups, localized keywords and responsive Search ads.
   Empty schedules mean all day. The initial supported bids are manual CPC,
   maximize clicks with a CPC ceiling, and maximize conversions. Other bid
   strategies require explicit adaptation and review. Display the returned
   complete plan, customer ID, expiry and budget before requesting approval.
3. Preparation calls `GoogleAdsService.Mutate` with `validateOnly=true` and
   `partialFailure=false`. Validation checks API authorization and resource
   constraints without creating resources. Provider permission errors must be
   resolved in the Google Ads account/project; do not assume read access permits
   writes. Validation does not guarantee later success or ad policy approval.
4. Only after the human approves that plan, call `ads_create_campaign` with the
   exact returned `draft_id` and `confirmation`. The server binds confirmation
   to the customer and immutable plan; it expires after 30 minutes and can be
   used once. Confirmation is a client-mediated approval mechanism: the server
   cannot independently prove that a human gave approval. Restrict authenticated
   client access accordingly.
5. Creation uses one atomic mutation with a new non-shared budget and a PAUSED
   campaign. Then it reads back the campaign and verifies PAUSED. Saved result
   files retain resource names if read-back fails. On any ambiguous error, inspect
   the Google Ads account and submitted/result files before preparing anything
   again. The tools do not activate campaigns.

The cap is per campaign's average daily budget in the configured account's
currency. It is not an account aggregate cap, a hard daily charge ceiling, or a
limit on promotional credit. Google may spend above the average daily budget.
No production mutation or validation is performed by the automated tests.

API references: [bulk mutations and validation](https://developers.google.com/google-ads/api/docs/mutating/bulk-mutate)
and [temporary resource names](https://developers.google.com/google-ads/api/docs/mutating/best-practices).
