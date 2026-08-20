# 26 — Passline Collector: Blocked (Cloudflare bot-management challenge)

Investigation only. No collector code written for Passline. `collector/ticketpass.js` was completed separately in the same session (see below) and is unaffected by this finding.

## Context

Requested alongside a new ticketPass collector: a scraper for `https://home.passline.com/home` (Passline, a multi-country ticketing platform). Following the same investigate-before-building approach used for Alpogo (report 21), Quality Center (report 22), and Plaza de la Música (report 23).

## What was found

`home.passline.com` sits behind two layers, not one:

1. **Queue-it virtual waiting room** — plain HTTP requests (`curl`, `fetch`) are 302-redirected to `passline.queue-it.net` before ever reaching the site. This layer turned out to be a red herring: a real browser (Playwright/Chromium) passes through it transparently — no queue, no redirect — landing directly on the country-picker page (`home.passline.com/home`, "Elige tu país y accede a los mejores eventos").
2. **Cloudflare managed challenge, triggered on interaction** — the country-picker page itself loads fine and is fully readable. But clicking a country (`button.btn-country-init[data-slug="argentina"]`, the actual entry point into the event catalog) immediately serves a Cloudflare interstitial: *"Performing security verification — This website uses a security service to protect against malicious bots."*

This is not a timing issue or a headless-specific fingerprint check:
- Waited 15s on the challenge page — it does not auto-resolve.
- Repeated the same click with a **headed** (non-headless) Chromium instance — same challenge, same result.

The separate `www.passline.com` apex domain (linked from the country picker for event creation, e.g. `/crear-evento-seleccion.php`) independently serves Cloudflare's "Just a moment..." managed JS challenge to plain HTTP clients, confirming this is a site-wide Cloudflare bot-management posture, not a one-off page rule.

## Why this blocks a collector — of any kind

The catalog only becomes reachable *after* the country-selection interaction, and that exact interaction is what Cloudflare's bot-management challenges. Getting past it would require stealth/fingerprint-evasion tooling (spoofed automation signals, canvas/WebGL noise, residential proxy rotation, or manual CAPTCHA solving) built specifically to defeat an active security service — not a parsing or navigation problem. That is the same class of blocker this loop's governing rule anticipates: **stop and document, do not invent a bot-evasion fallback.**

## Verdict

**BLOCKED — Passline's event catalog is gated behind a Cloudflare managed challenge triggered on the country-selection action itself, both on `home.passline.com` and `www.passline.com`. No collector was built.**

No further action taken. Revisit only if Passline exposes a public API, RSS/JSON feed, or the challenge posture changes — not by adding evasion techniques to a browser collector.

## Companion work this session

`collector/ticketpass.js` (ticketpass.com.ar) was built successfully and wired into `collector/run.js`. No bot protection: the homepage embeds a `__NEXT_DATA__` JSON blob with the full event catalog (19 events at time of writing across "Eventos" and "Congresos"), and each event's detail page (`/event/:id`) carries precise `Location.{FullAddress,Latitude,Longitude}` — no geocoding needed downstream, same shape as Ticketmaster's contract. Detail-page payloads also embed the organizer's live MercadoPago public key/authorize token; the collector deliberately does not persist those fields to `data/raw/ticketpass/latest.json`, keeping only what the pipeline needs (event/organizer identity + geo).
