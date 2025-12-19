# ScrapeIT Quote Calculation Guide

This guide explains how the ScrapeIT Quote Calculator turns the values you enter into engineering and proxy cost estimates. It is written for customer-facing teams, so you can walk a prospect through the math without touching code.

## 1. Inputs We Collect

| Group | Field | Purpose |
| --- | --- | --- |
| Commercial | **Currency** | Sets the formatting for every price shown in the UI and export. |
| Commercial | **Hourly rate** | The billable blended rate ScrapeIT charges for engineering hours. |
| Engineering | **Setup hours (base)** | Time to build the initial scraper before risk/complexity multipliers. |
| Engineering | **Monthly maintenance hours** | Recurring effort per month before multipliers. |
| Scale | **Expected rows** | Total target records we expect to collect. |
| Scale | **Requests per row** | How many HTTP calls we need for each row (list page + detail page, etc.). |
| Scale | **Avg response size (KB)** | Average payload per request, used to convert traffic into GB. |
| Reliability | **Retry factor (%)** | Headroom for failures/timeouts before we consider provider risk. |
| Reliability | **Block risk (0–5)** | Subjective feel for how aggressive the target is. Drives hour + retry multipliers. |
| Reliability | **Data complexity (0–5)** | Semantic difficulty of the extraction (deep nesting, JS rendering, etc.). |
| Infra | **Infra + storage** | Fixed monthly cloud/storage costs outside proxies. |
| Commercial | **Profit margin (%)** | Markup applied to both setup and recurring totals. |
| Model tuning | **Setup boost per block (%)** | How much each risk point increases setup hours. |
| Model tuning | **Setup boost per complexity point (%)** | Additional setup overhead per complexity point. |
| Model tuning | **Retry waste per block (%)** | Extra proxy traffic per block risk point. |
| Model tuning | **Monthly block lift (%)** | How block risk inflates maintenance hours. |
| Model tuning | **High-risk threshold** | Block risk level that triggers proxy penalties. |
| Model tuning | **High-risk proxy penalty (%)** | Conservative uplift applied to proxies above the threshold. |
| Providers | **Proxy model and rates** | Each provider can price per GB, per 1k requests, or a hybrid (max of the two). |

## 2. Request & Traffic Estimate

1. **Base requests**: `rows × requests_per_row`.
2. **Waste multiplier** accounts for retries and block risk: `1 + retry_factor + (block_risk × waste_per_block_boost)` where both values come from the UI (retry factor is converted to decimal first, e.g. 20% → 0.2).
3. **Total requests**: `ceil(base_requests × waste_multiplier)`.
4. **Traffic (GB)**: `total_requests × avg_kb ÷ 1024 ÷ 1024`.

This tells us how much bandwidth a proxy vendor must deliver.

## 3. Engineering Hours & Cost

1. **Risk multiplier**: `1 + (block_risk × setup_block_boost) + (complexity × complexity_boost)`.
2. **Adjusted setup hours**: `setup_hours_base × risk_multiplier`.
3. **Adjusted monthly hours**: `monthly_hours_base × (1 + block_risk × monthly_block_lift)` (maintenance sensitivity is another slider).
4. **Setup engineering cost**: `adjusted_setup_hours × hourly_rate`.
5. **Monthly engineering cost**: `adjusted_monthly_hours × hourly_rate`.
6. **Monthly baseline cost**: `monthly_engineering_cost + infra_monthly` (before proxies).

## 4. Proxy Cost Per Provider

For each enabled provider we:

1. Compute the **proxy estimate**:
   - `perGB` plans → `traffic_gb × cost_per_gb`.
   - `per1kRequests` plans → `(total_requests ÷ 1000) × cost_per_1k`.
   - `hybrid` plans → take the higher of the two numbers above to stay conservative.
2. Flag the **recommended provider** as the cheapest option, with a penalty that kicks in when the block risk crosses the configurable high-risk threshold (both threshold and penalty % are set in the Model Tuning panel).

The UI and export sheet list every provider with its estimated monthly spend and whether it is the recommended choice.

## 5. Applying Margin & Final Totals

Margin is the same percentage for setup and recurring amounts.

- **Setup total**: `setup_engineering_cost × (1 + margin)`.
- **Monthly total**: `(monthly_engineering_cost + infra_monthly + cheapest_proxy_cost) × (1 + margin)`.

We use the cheapest active proxy cost for the monthly total so that we present the most competitive plan that still satisfies the risk assumptions. The detailed provider table still shows all other options for transparency.

## 6. Export Package

When you click **Export Quotation**, the app generates a printable HTML document that includes:

- Summary header with currency, risk scores, retry factor, and timestamp.
- Three cards covering scale, engineering assumptions, and totals-with-margin.
- Full proxy comparison table with the recommended vendor flagged.
- Friendly disclaimer reminding the reader to double-check ToS/permissions.

If the browser blocks pop-ups, we automatically download a plain-text version that contains all the same figures.

## 7. Talking Points for Non-Technical Stakeholders

- **Why do risk sliders matter?** Higher block risk means more stealth engineering and more wasted proxy traffic, so both hours and proxy costs go up automatically.
- **What does “requests per row” mean?** Many scrapes need multiple pages per record (listing page + detail page). Setting this correctly prevents underestimating proxy fees.
- **Why do we show multiple proxy providers?** ScrapeIT often sources bandwidth from several partners. Listing them helps explain price differences and gives procurement optionality.
- **Why is there a margin slider?** Some engagements need extra buffer for management overhead or compliance work. Adjusting it keeps margins consistent without editing every line item.
- **Can we adjust the multipliers?** Yes—each boost (risk, complexity, waste, maintenance, proxy penalty) lives under Model Tuning so you can match historic productivity or risk appetite without redeploying code.

Keep this document handy when walking customers through the calculator—you can quote the exact formulas without opening the codebase.
