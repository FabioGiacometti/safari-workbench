# VENUE_OVERRIDE Rule Audit

**Date:** 2026-07-19 · Read-only audit of `canonical_rules` in Supabase project `zvtpamjbiqsfrmiuyidl`
**Method:** full read-only pull of `canonical_rules` (249 rows), `venues` (2,196), `events` (51,001); matching computed with the rule engine's own normalization (`lowercase+trim`, mirroring `rule-registry.js buildKey`). Runtime `venue_hint` equals persisted `events.venue_name` `[C]` (normalizers set `venueName = venue_hint` source string). No writes of any kind were performed.
**Labels:** `[C]` confirmed · `[SI]` strongly inferred · `[U]` unknown.

---

## 1. Executive summary

- **207 VENUE_OVERRIDE rules** exist (of 249 total; 42 GEO_OVERRIDE). **All 207 are global scope** (`match_provider=''`) — zero provider-scoped venue rules. `[C]`
- **All 207 are currently dead letters** (D1 re-confirmed at HEAD `d5fd46a`: the only `lookupRule` call passes `raw_location`, a city string; no code path evaluates `venue_hint` against rules). `[C]`
- **Rule hygiene is better than the 2026-07-17 audit projected:** 0 rules target tombstones, 0 point at missing venues, 0 merged_into chains >1 hop, 0 cycles, 0 rule-key collisions. Every rule already targets the active merge winner. `[C]`
- **But naive activation would be dangerous:** 192/207 rules match currently-observed venue names, and activating them with winner-routing semantics would change **~3,289 event→venue assignments — ~3,283 of them Ticketmaster events** (≈6 non-TM). The rules were created to heal *scraped*-source fragmentation; almost their entire firing surface is the structured provider that doesn't need them. `[C]` (change counts computed against current `events` table; see §6)
- **At least one rule is provably harmful if activated:** rule 282 (`TEATRO SERGIO MAGAÑA`) would re-route 57 TM events to the venue labeled city="Córdoba (AR)" (CDMX coords, AR geo_entity) while the correctly-labeled `::mexico` twin exists. `[C]`
- Bonus D2 finding: of the **35 provider-scoped GEO_OVERRIDE rules** that would become reachable if D2 were fixed, **~8 point at visibly wrong geo entities** (e.g. `new norfolk → geo::city::new-york-au`, `campbelltown → geo::city::cape-town-au`, `isernhagen → geo::city::vancouver-de`, `cabras (oristano) → geo::city::buenos-aires-it`, `vejle → geo::city::seraing-dk`, `bernalda (matera) → geo::city::sandvika-it`, `naantali → geo::city::raisio-fi`, `lahti → geo::city::hameenlinna-fi`). These look like mis-confirmed ORPHAN_CITY resolutions against auto-seeded TM entities with wrong country suffixes. They must be repaired or disabled **before** D2 activation. `[C]` for the rule contents; `[SI]` for the mis-confirmation mechanism.

---

## 2. Totals and breakdowns

### Risk category breakdown (each rule exactly one primary category)

| Category | Count | Meaning |
|---|---|---|
| SAFE_GLOBAL | **152** | Global rule; targets a single active winner; no same-name active twin; no cross-country spread; ≤20 projected assignment changes. Safe to activate for scraped providers after dry-run. |
| SAFE_PROVIDER_SCOPED | **0** | (No provider-scoped VENUE_OVERRIDE rules exist.) |
| NEEDS_RETARGET_TO_WINNER | **0** | Rule points at a merged venue; would need repointing to the active winner. None found — all rules already target winners. |
| AMBIGUOUS_NAME | **2** | ≥2 *active* venues share the rule's matched name; routing all events to one of them is a judgment call. Rules **282** (TEATRO SERGIO MAGAÑA, 57 changes) and **286** (Centro Cultural Teatro II, 11 changes). |
| CONFLICTING_RULE | **0** | No two rules collide on the engine's normalized key or text. |
| DEAD_RULE | **0** | Text matches no current venue name/alias *and* no current event. None strictly qualify because every merge unions the loser's name into the winner's aliases, keeping the name "alive"; the 15 rules with **zero current event matches** are the practical near-dead set (listed in appendix, `event_matches=0`). |
| MISSING_VENUE | **0** | venue_id null or row absent. None. |
| CROSS_COUNTRY_RISK | **2** | Matching active venues sit >500 km apart: rule **213** (`Centro Cultural Teatro I`, 6,774 km spread, 29 changes) and **258** (`Teatro Milán`, 6,080 km spread, **110 changes**). Same-name venues on different continents; a global rule cannot be safe here. |
| REQUIRES_OPERATOR_REVIEW | **51** | 2 case-study specials (**267** Club Paraguay, **284** CC Bula) + 49 rules whose activation would change >20 assignments (top: 155 Aztlán 117, 264 Williams Center 116, 251 Auditorio Nacional 102, 277 Teatro Tepeyac 102 — all ≥90% TM). High blast radius demands per-rule review even where the target looks right. |

Classification precedence applied: MISSING_VENUE → NEEDS_RETARGET → CONFLICTING → CROSS_COUNTRY (>500 km) → AMBIGUOUS (active twin) → DEAD → REQUIRES_OPERATOR_REVIEW (special-case or >20 changes) → SAFE_*.

### Provider scope

| Scope | VENUE_OVERRIDE | GEO_OVERRIDE |
|---|---|---|
| Global (`''`) | 207 | 7 |
| Provider-scoped | 0 | 35 |

### Target integrity

| Check | Result |
|---|---|
| Rules targeting active venues | **207 / 207** |
| Rules targeting tombstones (`merged_into` set) | 0 |
| Rules with missing venue_id / dangling FK | 0 |
| merged_into chains >1 hop encountered | 0 |
| Cycles encountered (visited-set guard) | 0 |
| Rule-key collisions (engine-normalized) | 0 |

### Firing surface

| Metric | Value |
|---|---|
| Rules whose text matches a current venue name/alias | 207 (aliases keep loser names alive) |
| Rules matching ≥1 current event `venue_name` | 192 |
| Rules with zero current event matches | 15 |
| Rules already consistent (0 projected changes) | 45 |
| **Total projected assignment changes if all activated** | **≈3,289 events** |
| — of which Ticketmaster | ≈3,283 |
| — non-TM (scraped/manual) | ≈6 |

Interpretation of "projected change": matching events whose current `venue_id` differs from the rule's target. Many TM changes are plausibly *corrections* (consolidating `::mexico` vs `::ciudad-de-mexico` fingerprint twins onto the merge winner) — but at least the AMBIGUOUS/CROSS_COUNTRY rules would be *mis*-corrections, and no rule's 100+-event change set has been human-verified. Hence the mandatory dry-run stage. `[SI]` on the correction-vs-error split; per-rule verification is exactly what the dry-run exists to produce.

---

## 3. Special-attention cases

| Rule | Match | Target (winner) | Assessment |
|---|---|---|---|
| **267** | `Club Paraguay` | `ce7431a4` Club Paraguay / Córdoba — **coords −26.185,−58.167 (Formosa, wrong ~900 km, geo_conf 0.97)** | Target is active and unique, 10 event matches (alpogo 2, edenentradas 8), 0 projected changes — but the venue's coordinates are wrong, and pending candidate `4f01b81a` proposes merging the *correct* 41-event Güemes venue into it. Activating 267 before fixing coords/deciding that merge would cement the wrong record as the routing destination. **REQUIRES_OPERATOR_REVIEW.** `[C]` |
| **284** | `CC Bula` | `93b069b2` CC Bula / Buenos Aires (BA-centroid coords) | Structurally safe (single active target, 6 changes, all alpogo) — flagged only because the target's coords are the shared BA centroid; routing is fine, coordinates still need Loop-1 repair. `[C]` |
| **282** | `TEATRO SERGIO MAGAÑA` | `34ca9b26` — city label "Córdoba" (AR), `geo::state::cordoba-province-ar`, CDMX coords | **Would misroute 57 TM events** away from the correctly-labeled `78b5ea1f` (::mexico) twin. AMBIGUOUS_NAME; must be retargeted to the México-labeled venue (or the two actives merged) before activation. `[C]` |
| **286** | `Centro Cultural Teatro II` | `75cbbcce` México (correct label) | Twin `9ff7a51f` (city "Córdoba", CDMX coords) still active; 11 changes. Rule target is the *right* one; the AR-labeled twin should be merged/fixed, then this becomes safe. `[C]` |
| **213** | `Centro Cultural Teatro I` | México | Cross-country spread 6,774 km among matching actives — same-name collision across countries; global scope unsafe. `[C]` |
| **258** | `Teatro Milán` | México | 6,080 km spread, 110 projected changes — the largest single-rule risk in the set. There are Teatro Milán-named venues far apart (MX + elsewhere); a global name rule cannot arbitrate. `[C]` |

---

## 4. Rules pointing to merged venues / retarget needs

None today `[C]`. Two mechanisms explain the cleanliness: `merge_venue_pair` always writes the rule pointing at the *keep* venue, and `rollback_venue_merge` deletes the rule it created (`rule_was_created` flag). The one rolled-back candidate (`be3a4560`) correctly has no surviving rule. This **corrects the 2026-07-17 audit's speculation** that stale rules might point at tombstones — they don't, today. The retarget logic in the loop plan is therefore a *guard for the future* (rules can outlive later merges of their target), not a present cleanup task.

## 5. Conflicting rules & cross-country ambiguity

- No key collisions under the engine's `lower(trim(text))::provider` normalization — the DB unique constraint `(match_raw_location, match_provider)` is case-sensitive, so case-variant duplicates were possible in principle; none exist. `[C]`
- Cross-country ambiguity is concentrated in TM's Mexico-vs-elsewhere theater names (§3). The structural fix (per the ADR) is provider-venue-ID identity, not name rules; until then these rules stay disabled or provider/country-scoped.

## 6. Projected assignment changes — how measured

For each rule: `events` rows where `lower(trim(venue_name))` equals the rule's normalized text, whose `venue_id ≠` the rule's target (already the active winner in all 207 cases). This is exactly what a D1-fixed engine with winner-routing semantics would do on next full re-ingest of those events (note: only events still present in provider `latest.json` files get re-upserted, so realized changes would phase in per feed freshness `[C]` via `upsertEvents` onConflict semantics).

## 7. D2 activation set (provider-scoped GEO rules) — bonus scope

35 provider-scoped GEO_OVERRIDE rules become reachable when D2 is fixed. 27 look sane (city string → plausibly correct entity; e.g. `killeen→austin-us`, `west allis→milwaukee-us`, `québec→quebec-ca`, `west yorkshire→leeds-gb`). **8 are suspect** (listed in §1) — geo entities whose slugs contradict their country suffix, consistent with auto-seeded TM entities + hurried ORPHAN_CITY confirmations. Recommendation: repair/disable these 8 before enabling provider context; full list with ids in appendix B. `[C]` contents / `[SI]` cause.

## 8. Corrections to the 2026-07-17 audit

1. **No rules target tombstones and no events currently link to tombstones (0/51,001).** The prior audit presented D4 as an active contaminator; it is a confirmed *mechanism* (`syncVenuesShadow` has no `merged_into` filter + `upsertEvents` full-row upsert would repoint even existing events `[C]`) whose damage has **not yet materialized**, most likely because merged-away names have mostly aged out of provider feeds `[SI]`. D4 remains worth fixing as a regression guard, with lower urgency than previously implied.
2. **D1's blast radius is quantified and TM-dominated** (3,283 of 3,289 potential changes) — the prior audit framed dead rules mainly as a scraped-source recreation problem; in fact activating them would barely touch scraped sources and mostly reshuffle TM.
3. **The public venue page already follows merged_into chains with cycle protection** (`api/venue.js resolveVenueChain`, visited-set + MAX_HOPS) — a compensating control the prior audit under-credited. Event feeds and genre enrichment still lack it.
4. Cycles cannot be created via the merge RPC: G4 (`keep.merged_into IS NULL`) + G5 (`drop.merged_into IS NULL`) make every would-be cycle require a keep that is already merged, which G4 rejects. Multi-hop *chains* (A→B, later B→C) **are** constructible. None exist today. `[C]`

---

## Appendix A — Per-rule detail (CSV-compatible, 207 rows)

Columns: `rule_id, match_raw_location, provider_scope, venue_id, winner_city, venue_exists, venue_merged, chain_hops, matches_names, event_matches, event_providers, projected_changes, max_km, category`

```csv
rule_id,match_raw_location,provider_scope,venue_id,winner_city,venue_exists,venue_merged,chain_hops,matches_names,event_matches,event_providers,projected_changes,max_km,category
13,"Gorge Amphitheatre",(global),ea0911a0-3c0f-4346-aea8-0922c11a203f,"George",true,false,0,true,2,"{'ticketmaster':2}",0,0,SAFE_GLOBAL
14,"Grand Sierra Resort and Casino",(global),9c7eba1b-2022-49e3-bfae-d318eeb8dfc7,"Reno",true,false,0,true,3,"{'ticketmaster':3}",2,0,SAFE_GLOBAL
15,"Helen DeVitt Jones Theater at The Buddy Holly Hall",(global),440776f2-8ec1-4c23-9db3-f00eb524f74b,"Lubbock",true,false,0,true,10,"{'ticketmaster':10}",5,0,SAFE_GLOBAL
16,"Alliant Energy PowerHouse",(global),c4a88159-d030-41fb-ac1f-4eb0f107e1db,"Cedar Rapids",true,false,0,true,2,"{'ticketmaster':2}",1,0,SAFE_GLOBAL
17,"Cape Playhouse",(global),0e117892-7378-42d7-ad8b-5a87dea88621,"Dennis",true,false,0,true,6,"{'ticketmaster':6}",5,0,SAFE_GLOBAL
18,"The Ellis Theater",(global),76223333-7952-4483-83c5-6e69e54abf1a,"Philadelphia",true,false,0,true,8,"{'ticketmaster':8}",6,0,SAFE_GLOBAL
19,"Brewsky's",(global),abccaf0c-8263-4f9f-a598-774ca46ce9ff,"Hattiesburg",true,false,0,true,4,"{'ticketmaster':4}",2,0,SAFE_GLOBAL
20,"Soul Kitchen",(global),82d26f6b-eb5c-4a48-a5cf-a9e7d1a38988,"Mobile",true,false,0,true,2,"{'ticketmaster':2}",1,0,SAFE_GLOBAL
21,"Copper Blues Oxnard Resturant",(global),06ee435f-d133-49b8-bf0e-2e8856e5cc44,"Oxnard",true,false,0,true,3,"{'ticketmaster':3}",2,0,SAFE_GLOBAL
22,"Hard Rock Live Biloxi",(global),4bd69f41-592f-4716-a110-a3ddb20ab0ab,"Biloxi",true,false,0,true,5,"{'ticketmaster':5}",0,0,SAFE_GLOBAL
23,"Teatro del Bicentenario",(global),bb9723e0-b9f0-4ecc-bc59-decdb65244bf,"Leon",true,false,0,true,4,"{'ticketmaster':4}",3,0,SAFE_GLOBAL
24,"Snug Harbor Jazz Bistro",(global),e751abfd-e073-4840-9189-da7cb394eac1,"New Orleans",true,false,0,true,66,"{'ticketmaster':66}",37,0,REQUIRES_OPERATOR_REVIEW
25,"Prospera Place",(global),5e514925-2e26-4038-b032-94567d1b6958,"Kelowna",true,false,0,true,2,"{'ticketmaster':2}",2,0,SAFE_GLOBAL
26,"Eldorado Showroom at Eldorado Casino Reno",(global),fb87ba5d-2be4-4560-8b58-de1a35e6380f,"Reno",true,false,0,true,11,"{'ticketmaster':11}",2,0,SAFE_GLOBAL
27,"Pabellón del Palacio de los Deportes",(global),3ac29f9b-d362-4ef4-a59a-d259c2c7daac,"México",true,false,0,true,11,"{'ticketmaster':11}",9,0,SAFE_GLOBAL
28,"Arena México",(global),14d91562-4775-4b70-b797-d8b639a930e4,"México",true,false,0,true,66,"{'ticketmaster':66}",45,0,REQUIRES_OPERATOR_REVIEW
29,"The Cabaret at Caesars Republic Lake Tahoe",(global),0eb3f1cf-5e38-4bf6-84d0-010cb7a6a58e,"Lake Tahoe",true,false,0,true,10,"{'ticketmaster':10}",2,0,SAFE_GLOBAL
30,"Estadio Nacional del Peru",(global),525fa6c4-daa6-4b0a-a187-f20f7a453690,"Lima",true,false,0,true,5,"{'ticketmaster':5}",4,0,SAFE_GLOBAL
31,"Comerica Park",(global),570b0b7e-0745-4749-8731-743e1dc52b43,"Detroit",true,false,0,true,13,"{'ticketmaster':13}",8,0,SAFE_GLOBAL
32,"Estadio GNP Seguros",(global),f502b91e-68a1-4973-8821-b4968e093384,"Ciudad de México",true,false,0,true,26,"{'ticketmaster':26}",24,0,REQUIRES_OPERATOR_REVIEW
33,"Estadio Ciudad de los Deportes",(global),29eec96e-3939-4e42-8f63-412cf00405d8,"México",true,false,0,true,1,"{'ticketmaster':1}",0,0,SAFE_GLOBAL
34,"Sala Silvestre Revueltas",(global),fdd5e378-20d4-4286-9505-7c622260f1f1,"México",true,false,0,true,35,"{'ticketmaster':35}",27,0,REQUIRES_OPERATOR_REVIEW
35,"Arena Coliseo de Guadalajara",(global),6ef8426c-c54c-42d8-86ae-d24b151f1723,"Guadalajara",true,false,0,true,20,"{'ticketmaster':20}",13,0,SAFE_GLOBAL
36,"Foro Corona Monterrey",(global),e7b82c50-a6f7-4177-8437-833879b47fef,"Col. Centro Monterrey",true,false,0,true,43,"{'ticketmaster':43}",28,0,REQUIRES_OPERATOR_REVIEW
37,"Bo's Bar & Stage",(global),4457fb52-c880-4c48-8583-328c78f4c420,"Red Deer",true,false,0,true,15,"{'ticketmaster':15}",9,0,SAFE_GLOBAL
38,"Espaço Unimed -  AVCB nº774465-Alvará de Funcionamento 2024/05734-00",(global),9d2b72f4-f56f-46ee-9202-0908f11be170,"São Paulo",true,false,0,true,9,"{'ticketmaster':9}",8,0,SAFE_GLOBAL
39,"Paycom Center",(global),6090e7f6-ce4a-44e4-9394-511c19c5f275,"Oklahoma City",true,false,0,true,3,"{'ticketmaster':3}",1,0,SAFE_GLOBAL
40,"Woodlands Tavern",(global),72c1586f-c899-4c40-93a4-d235f8af8a64,"Columbus",true,false,0,true,11,"{'ticketmaster':11}",5,0,SAFE_GLOBAL
41,"Estadio Alfredo Harp Helú",(global),3ccda3f5-14e6-4194-a933-878417908a6d,"Ciudad de México",true,false,0,true,39,"{'ticketmaster':39}",22,0,REQUIRES_OPERATOR_REVIEW
42,"Paducah – McCracken County Convention & Expo Center",(global),a8c488ba-5050-4bcb-ae0e-f38c349b6cec,"Paducah",true,false,0,true,1,"{'ticketmaster':1}",0,0,SAFE_GLOBAL
43,"Centre Videotron",(global),a9f3b132-0a4d-45fd-93d1-96c60c30f8c5,"Quebec",true,false,0,true,20,"{'ticketmaster':20}",9,0,SAFE_GLOBAL
44,"The Hall",(global),ae0b82a0-82e3-4a47-8bfb-9a4a67c90a33,"Little Rock",true,false,0,true,9,"{'ticketmaster':9}",2,0,SAFE_GLOBAL
45,"Santos Convention Center",(global),4572978d-e893-4486-a3fd-b0a00b16c0a9,"São Paulo",true,false,0,true,2,"{'ticketmaster':2}",2,0,SAFE_GLOBAL
46,"Teatro Jorge Negrete",(global),047e3e5f-7122-451a-a1b5-ad26706f32be,"México",true,false,0,true,16,"{'ticketmaster':16}",8,0,SAFE_GLOBAL
47,"City Bar",(global),aa925a32-caa6-4e9d-b6bb-59aa63c22445,"martinez",true,false,0,true,0,"{}",0,0,SAFE_GLOBAL
48,"Teatro SOGEM Wilberto Cantón",(global),2c260412-b76d-4c2f-af9d-29a0609dc242,"México",true,false,0,true,114,"{'ticketmaster':114}",90,0,REQUIRES_OPERATOR_REVIEW
49,"Teatro Rafael Solana",(global),e9edff62-b9da-470c-99f0-4dee8c523884,"México",true,false,0,true,13,"{'ticketmaster':13}",9,0,SAFE_GLOBAL
50,"Teatro Hidalgo",(global),63fe8e12-b8d7-4256-84bc-6e764549d859,"México",true,false,0,true,67,"{'ticketmaster':67}",43,0,REQUIRES_OPERATOR_REVIEW
52,"Howlin' Wolf",(global),508c7a27-4c28-4920-a24c-35c74fc90c22,"New Orleans",true,false,0,true,12,"{'ticketmaster':12}",10,0,SAFE_GLOBAL
53,"Vibra São Paulo",(global),486ee7cf-10c9-42f7-b064-aae2e279b4ba,"São Paulo",true,false,0,true,0,"{}",0,0,SAFE_GLOBAL
54,"El Lunario del Auditorio Nacional",(global),c3d4c3bb-0945-4b42-8149-93854f6da52d,"Ciudad de México",true,false,0,true,62,"{'ticketmaster':62}",52,0,REQUIRES_OPERATOR_REVIEW
55,"Alley Theatre-Neuhaus Stage",(global),9677aecb-74b0-4133-8ed4-2d54d1c23d46,"Houston",true,false,0,true,6,"{'ticketmaster':6}",0,0,SAFE_GLOBAL
56,"Wagener Field at Kendrick Family Ballpark",(global),326666be-7892-4b3f-a04e-605fb240a61f,"Morgantown",true,false,0,true,1,"{'ticketmaster':1}",0,0,SAFE_GLOBAL
57,"ABC Supply Stadium",(global),c2005d00-60be-4157-afe3-071ae604190f,"Beloit",true,false,0,true,1,"{'ticketmaster':1}",0,0,SAFE_GLOBAL
58,"Plaza De Toros Nuevo Progreso",(global),228cb770-6f2e-4e2a-860a-ea674a9f29b5,"Guadalajara",true,false,0,true,0,"{}",0,0,SAFE_GLOBAL
120,"Antone's Nightclub",(global),e1770faa-e6ad-4b3c-ad42-465bff1f0790,"Austin",true,false,0,true,29,"{'ticketmaster':29}",15,0,SAFE_GLOBAL
121,"Morrison Center for the Performing Arts",(global),69176798-9622-4941-9d8e-630c6ddf9883,"Boise",true,false,0,true,9,"{'ticketmaster':9}",7,0,SAFE_GLOBAL
122,"The Winchester",(global),1ae7e641-bc17-4faa-b017-424f044fb500,"Lakewood",true,false,0,true,24,"{'ticketmaster':24}",11,0,SAFE_GLOBAL
123,"Rio Grande Credit Union Field at Isotopes Park",(global),b9a07c2c-c2ca-4125-b7f4-6d8454aff912,"Albuquerque",true,false,0,true,15,"{'ticketmaster':15}",8,0,SAFE_GLOBAL
124,"The Armory at MGM Springfield",(global),900a6733-2782-4f2d-aaaa-f407e5dfe6e3,"Springfield",true,false,0,true,5,"{'ticketmaster':5}",0,0,SAFE_GLOBAL
125,"Hop Springs",(global),8cc15f13-5231-4514-b43d-1abc5cd31608,"Murfreesboro",true,false,0,true,11,"{'ticketmaster':11}",8,0,SAFE_GLOBAL
126,"Foro Stelaris Fiesta Americana Reforma",(global),7dc4a807-bb3d-4037-919f-2750ace29537,"Ciudad de México",true,false,0,true,27,"{'ticketmaster':27}",24,0,REQUIRES_OPERATOR_REVIEW
127,"Teatro Renacimiento (CTMF)",(global),503c4d50-10a4-4c9f-ac89-112c83dfff06,"México",true,false,0,true,71,"{'ticketmaster':71}",60,0,REQUIRES_OPERATOR_REVIEW
128,"Regency Furniture Stadium",(global),9f7f59a6-9f33-4dc1-b90d-1a1074246ec0,"Waldorf",true,false,0,true,13,"{'ticketmaster':13}",6,0,SAFE_GLOBAL
129,"Lowbrow Palace",(global),6a409ccd-60aa-408e-8a8b-ffb1ca89434d,"El Paso",true,false,0,true,5,"{'ticketmaster':5}",2,0,SAFE_GLOBAL
130,"Victory Field",(global),cb5a7eab-12e5-450a-9ce6-f32a0681a27a,"Indianapolis",true,false,0,true,5,"{'ticketmaster':5}",0,0,SAFE_GLOBAL
131,"9th St. Parallel at Knitting Factory",(global),6605617f-4845-4f5f-ad91-d6d1e2e35eec,"Boise",true,false,0,true,3,"{'ticketmaster':3}",0,0,SAFE_GLOBAL
132,"Distrito Anhembi",(global),c106b381-a02e-4a7d-b10d-3e6d20109076,"São Paulo",true,false,0,true,0,"{}",0,0,SAFE_GLOBAL
133,"Shopping Eldorado",(global),e165b11b-7f71-47df-abaf-922d796586c7,"São Paulo",true,false,0,true,9,"{'ticketmaster':9}",3,0,SAFE_GLOBAL
134,"Foro Puebla",(global),3bfb9352-2c46-472c-ab61-2acb26c2be43,"México",true,false,0,true,13,"{'ticketmaster':13}",6,0,SAFE_GLOBAL
135,"Parque Ibirapuera",(global),c0c8e246-78f5-4572-a18b-c6300a86e04a,"São Paulo",true,false,0,true,0,"{}",0,0,SAFE_GLOBAL
136,"Qualistage",(global),b741df4d-ab48-4566-a0d5-0303109035a5,"Rio de Janeiro",true,false,0,true,14,"{'ticketmaster':14}",13,0,SAFE_GLOBAL
137,"Teatro Coyoacán Enrique Lizalde",(global),f93cc1cd-6b44-4850-bf7a-5865f57b6cf3,"Ciudad de México",true,false,0,true,74,"{'ticketmaster':74}",61,0,REQUIRES_OPERATOR_REVIEW
138,"Jackson Field",(global),10b8e939-e45e-4de6-ae59-67e64e0b806e,"Lansing",true,false,0,true,6,"{'ticketmaster':6}",0,0,SAFE_GLOBAL
139,"Roger Dean Chevrolet Stadium",(global),00d94bf3-a97b-4d04-b908-372cde99abec,"Jupiter",true,false,0,true,14,"{'ticketmaster':14}",7,0,SAFE_GLOBAL
140,"Sala Manuel M. Ponce - Palacio de Bellas Artes",(global),6a5247f0-85f4-4609-806b-8983ef84709e,"México",true,false,0,true,43,"{'ticketmaster':43}",28,0,REQUIRES_OPERATOR_REVIEW
141,"Hale Center Theatre at Mountain America",(global),61bc9f81-09af-40dd-ab3a-fb1eb1c86721,"Sandy",true,false,0,true,17,"{'ticketmaster':17}",5,0,SAFE_GLOBAL
142,"Fifth Third Field - Toledo",(global),992a67e4-07fc-4502-987c-4051b66ecbeb,"Toledo",true,false,0,true,3,"{'ticketmaster':3}",1,0,SAFE_GLOBAL
143,"The Charleston Music Hall",(global),693bb417-57f9-4d02-ab7f-e6778c52ed57,"Charleston",true,false,0,true,0,"{}",0,0,SAFE_GLOBAL
144,"Jackson Hole Rodeo",(global),a93b9c69-7056-4d2e-85b5-582defff5296,"Jackson",true,false,0,true,4,"{'ticketmaster':4}",1,0,SAFE_GLOBAL
145,"Middle Ages Music Hall",(global),20749475-758c-410d-ab58-0806820d02d0,"Syracuse",true,false,0,true,24,"{'ticketmaster':24}",19,0,SAFE_GLOBAL
146,"Riddle Pace Field",(global),1ba35718-b4f1-432f-b190-dc9ca858f4e3,"Troy",true,false,0,true,3,"{'ticketmaster':3}",0,0,SAFE_GLOBAL
147,"Payne Arena",(global),40496333-4044-4a9b-aac5-2044cd6a5210,"Hidalgo",true,false,0,true,9,"{'ticketmaster':9}",2,0,SAFE_GLOBAL
148,"xBk Live",(global),7a4280c9-1bf0-4d5d-bccf-107d51de95a2,"Des Moines",true,false,0,true,13,"{'ticketmaster':13}",3,0,SAFE_GLOBAL
149,"Turtle Creek Stadium",(global),5244e8d6-4514-443b-b3cb-6faa3ee9a15a,"Traverse City",true,false,0,true,5,"{'ticketmaster':5}",3,0,SAFE_GLOBAL
150,"Estadio Centenario",(global),f7e61b4a-9cb5-4a9f-8026-d83e15329135,"Cuernavaca",true,false,0,true,2,"{'ticketmaster':2}",2,0,SAFE_GLOBAL
151,"Al Chile Bar Y Restaurante La Familia Grande",(global),00c6bc5a-d3fd-4121-88d9-95a19d2db9b7,"Ciudad de México",true,false,0,true,1,"{'ticketmaster':1}",1,0,SAFE_GLOBAL
152,"Arena de Eventos - Parque Ibirapuera (Portão 10)",(global),9dfd636c-bd15-41f0-907c-4f3f6071d580,"São Paulo",true,false,0,true,10,"{'ticketmaster':10}",10,0,SAFE_GLOBAL
153,"Sala Pepsi Black",(global),1096021f-d03e-4d78-a778-8ea62aa78440,"Ciudad de México",true,false,0,true,6,"{'ticketmaster':6}",6,0,SAFE_GLOBAL
154,"Teatro de los Insurgentes",(global),04d62fac-b929-4eb4-a728-ebfb390d3490,"México",true,false,0,true,95,"{'ticketmaster':95}",72,0,REQUIRES_OPERATOR_REVIEW
155,"Aztlán Feria de Chapultepec",(global),c6d74247-4ca7-4d9f-a701-8d53521ae661,"Ciudad de México",true,false,0,true,159,"{'ticketmaster':159}",117,0,REQUIRES_OPERATOR_REVIEW
156,"Palacio de los Deportes",(global),99f1367c-a22d-4ce8-987e-73b54ef94baf,"Ciudad de México",true,false,0,true,40,"{'ticketmaster':40}",31,0,REQUIRES_OPERATOR_REVIEW
157,"Nuevo Teatro Libanés",(global),fc45e5e3-bc13-4c44-aa5f-e356c40739fe,"México",true,false,0,true,110,"{'ticketmaster':110}",78,0,REQUIRES_OPERATOR_REVIEW
158,"The Mercury Music Lounge",(global),92b4f341-adc0-4a9c-b6e6-09fc6eb9be6f,"Lakewood",true,false,0,true,36,"{'ticketmaster':36}",22,0,REQUIRES_OPERATOR_REVIEW
159,"Arrow",(global),c0075073-de2e-4b47-a1bd-34b63e2fb9ad,"Allentown",true,false,0,true,6,"{'ticketmaster':6}",1,0,SAFE_GLOBAL
160,"Erlanger Park",(global),bc4b0d95-83d5-427c-8187-cb450c1c6b49,"Chattanooga",true,false,0,true,4,"{'ticketmaster':4}",0,0,SAFE_GLOBAL
161,"Truist Stadium - Winston Salem",(global),17204c1e-e6b1-4915-81ec-c71d3b22e3ae,"Winston Salem",true,false,0,true,9,"{'ticketmaster':9}",1,0,SAFE_GLOBAL
162,"Harbor Park",(global),3fec4e43-4633-400b-8242-24b34f9add8e,"Norfolk",true,false,0,true,15,"{'ticketmaster':15}",10,0,SAFE_GLOBAL
163,"Palacio de Bellas Artes",(global),360e1448-cfb8-4127-935d-8fb372915441,"México CDMX",true,false,0,true,104,"{'ticketmaster':104}",66,0,REQUIRES_OPERATOR_REVIEW
164,"Jewel Box at Hale Centre Theatre Sandy",(global),1eb8db75-096c-4ee6-8cb9-0283423699f9,"Sandy",true,false,0,true,29,"{'ticketmaster':29}",10,0,SAFE_GLOBAL
165,"Sarofim Hall- Hobby Center",(global),a1fd5289-b9a1-452c-83bd-89bc26ea3200,"Houston",true,false,0,true,6,"{'ticketmaster':6}",0,0,SAFE_GLOBAL
166,"WakeMed Soccer Park",(global),c91af41f-66ee-485b-a550-e7c76b389171,"Cary",true,false,0,true,15,"{'ticketmaster':15}",0,0,SAFE_GLOBAL
167,"The Tuacahn Amphitheatre",(global),abdbb4d5-25dd-463a-99ad-34ed5498d6df,"Ivins",true,false,0,true,11,"{'ticketmaster':11}",1,0,SAFE_GLOBAL
168,"Beaver Dam Amphitheater",(global),c9345d98-94ca-4ab6-be18-b7c682286671,"Beaver Dam",true,false,0,true,0,"{}",0,0,SAFE_GLOBAL
169,"Durango & Silverton Narrow Gauge Railroad",(global),2636da57-3546-4092-9e46-d4433087a659,"Durango",true,false,0,true,4,"{'ticketmaster':4}",0,0,SAFE_GLOBAL
170,"The Cove at River Spirit Casino Resort",(global),33bdc5b0-c798-4bd4-b71b-f9b68e83d924,"Tulsa",true,false,0,true,7,"{'ticketmaster':7}",0,0,SAFE_GLOBAL
171,"Slowdown",(global),cb5b6b36-c009-430c-af2f-59e5e44880f3,"Omaha",true,false,0,true,12,"{'ticketmaster':12}",5,0,SAFE_GLOBAL
172,"Plainsman Park",(global),b509e5c8-993f-47ce-a610-43ce515f99d6,"Auburn University",true,false,0,true,4,"{'ticketmaster':4}",3,0,SAFE_GLOBAL
173,"Road America Raceway",(global),88210c7c-d3b4-4175-986d-85fa8d50e764,"Plymouth",true,false,0,true,4,"{'ticketmaster':4}",0,0,SAFE_GLOBAL
174,"Dow Event Center",(global),a81f9f41-461f-458c-94bc-422f69881e01,"Saginaw",true,false,0,true,13,"{'ticketmaster':13}",6,0,SAFE_GLOBAL
175,"Slush Puppie Place",(global),62b19c84-3e56-483b-9b1f-c382b8087c64,"Kingston",true,false,0,true,15,"{'ticketmaster':15}",6,0,SAFE_GLOBAL
176,"Hollywood Casino Bangor",(global),d0fb9b56-fc53-4597-b233-fdf45ea39940,"Bangor",true,false,0,true,5,"{'ticketmaster':5}",3,0,SAFE_GLOBAL
177,"Aggie Theater",(global),a8803e7d-81ff-44f3-bef1-4571aa1a7101,"Fort Collins",true,false,0,true,8,"{'ticketmaster':8}",0,0,SAFE_GLOBAL
178,"The Premier",(global),703e6881-145a-416d-a76d-7da8eebdd19b,"Hickory",true,false,0,true,26,"{'ticketmaster':26}",22,0,REQUIRES_OPERATOR_REVIEW
179,"The Machine Shop",(global),65619278-6ce3-4399-8487-978f336fe124,"Sault Ste Marie",true,false,0,true,0,"{}",0,0,SAFE_GLOBAL
180,"Lee Health Sports Complex",(global),36cd8e06-54ee-4e73-8226-919faf32db7b,"Fort Myers",true,false,0,true,7,"{'ticketmaster':7}",2,0,SAFE_GLOBAL
181,"Forum de Mundo Imperial",(global),a4e14dc2-2993-4510-a62e-c0877e5d6f3d,"Acapulco",true,false,0,true,3,"{'ticketmaster':3}",0,0,SAFE_GLOBAL
182,"La Marakita",(global),e2c7e3f1-97ae-4adb-8739-cecc8ff0b106,"Ciudad de México",true,false,0,true,1,"{'ticketmaster':1}",0,0,SAFE_GLOBAL
183,"Teatro de la Ciudad Esperanza Iris",(global),9b85284a-5ec2-47e1-90d3-8137f0e03643,"Mexico",true,false,0,true,43,"{'ticketmaster':43}",30,0,REQUIRES_OPERATOR_REVIEW
184,"Foro Rodolfo Usigli",(global),27d99635-6edd-4135-b3b1-81dd57cd2587,"Mexico",true,false,0,true,11,"{'ticketmaster':11}",9,0,SAFE_GLOBAL
185,"Auditorio Telmex",(global),e71e3407-2408-484d-b1ad-aa6a86b8081b,"Zapopan",true,false,0,true,41,"{'ticketmaster':41}",30,0,REQUIRES_OPERATOR_REVIEW
186,"Tokio Marine Hall",(global),62e45383-ebc0-4dc5-a0da-a239a4cb3c29,"São Paulo",true,false,0,true,11,"{'ticketmaster':11}",11,0,SAFE_GLOBAL
187,"Mambo Cafe Insurgentes",(global),d70d4ef7-cd74-494e-9ba6-751233ea38a8,"México",true,false,0,true,3,"{'ticketmaster':3}",3,0,SAFE_GLOBAL
188,"Monumental Plaza De Toros México",(global),0f07efa9-6f45-4977-bad3-c6c5a421538f,"México",true,false,0,true,2,"{'ticketmaster':2}",0,0,SAFE_GLOBAL
189,"El Cantoral ",(global),4deff658-7cb2-4414-9070-7e4802c926c9,"Mexico",true,false,0,true,11,"{'ticketmaster':11}",6,0,SAFE_GLOBAL
190,"The Cavern Club",(global),c2e10553-d386-4bae-8759-d7c8b3f53bfe,"São Paulo",true,false,0,true,3,"{'ticketmaster':3}",3,0,SAFE_GLOBAL
191,"Auditorio Banamex",(global),0dd2ead0-e2d2-4931-8652-aa649585a37f,"Monterrey",true,false,0,true,20,"{'ticketmaster':20}",16,0,SAFE_GLOBAL
192,"Suhai Music Hall",(global),b9866dfc-e2ff-4325-b6e4-9adc9744ec99,"São Paulo",true,false,0,true,8,"{'ticketmaster':8}",8,0,SAFE_GLOBAL
193,"Foro Red Access",(global),2ff699a9-fd93-4fbd-b226-6f673facd8ba,"México",true,false,0,true,70,"{'ticketmaster':70}",55,0,REQUIRES_OPERATOR_REVIEW
194,"Arena Multiuso São José",(global),abdaf767-acc8-4685-93e9-ea81fe156b13,"Florianópolis",true,false,0,true,4,"{'ticketmaster':4}",4,0,SAFE_GLOBAL
195,"Teatro Diana (GDL)",(global),58dbb732-6cb1-4ffa-b6c9-2bd974bb7fbf,"Guadalajara",true,false,0,true,16,"{'ticketmaster':16}",14,0,SAFE_GLOBAL
196,"Riocentro",(global),27a49958-111f-47b9-a682-a6ebe396b05d,"Rio de Janeiro",true,false,0,true,0,"{}",0,0,SAFE_GLOBAL
197,"Camping Los Nogales",(global),ff5aff8f-cb0b-4d2c-92c4-e3b85abee6d2,"jesús maría",true,false,0,true,1,"{'alpogo':1}",0,0,SAFE_GLOBAL
198,"Teatro Varsovia",(global),10540ce6-3449-46b4-a14d-81d1cc11072c,"Ciudad de Mexico",true,false,0,true,50,"{'ticketmaster':50}",42,0,REQUIRES_OPERATOR_REVIEW
199,"Pedreira Paulo Leminski",(global),c7f9c0e9-8935-41de-b9ca-5f2ee365f4ea,"Curitiba",true,false,0,true,3,"{'ticketmaster':3}",3,0,SAFE_GLOBAL
200,"Estadio Borregos",(global),9023c533-e25b-4295-bf80-3d283f5d1478,"Monterrey",true,false,0,true,2,"{'ticketmaster':2}",2,0,SAFE_GLOBAL
201,"Estadio Olimpico Universitario",(global),9f6ded21-859c-4f99-8361-b75461493192,"México",true,false,0,true,2,"{'ticketmaster':2}",2,0,SAFE_GLOBAL
202,"Teatro San Jerónimo Independencia",(global),0fa49aa8-b6aa-4510-b080-c7a337e4c10b,"México",true,false,0,true,40,"{'ticketmaster':40}",24,0,REQUIRES_OPERATOR_REVIEW
203,"Arena Puebla",(global),89620ad8-092a-4597-8b72-4fe3cdceb212,"Puebla",true,false,0,true,12,"{'ticketmaster':12}",11,0,SAFE_GLOBAL
204,"Sala Los leones",(global),30ec0caa-915e-41c9-8f0f-ad95ea9d30e6,"recoleta - santiago de chile",true,false,0,true,1,"{'alpogo':1}",0,0,SAFE_GLOBAL
205,"La Maraka",(global),e1c71fd6-61da-4c22-888f-f730c46ccdf5,"México",true,false,0,true,42,"{'ticketmaster':42}",34,0,REQUIRES_OPERATOR_REVIEW
206,"Anfiteatro del Parque de la Exposición",(global),02c8963c-8319-4f90-948d-d3e6c016b935,"Lima",true,false,0,true,4,"{'ticketmaster':4}",4,0,SAFE_GLOBAL
207,"James M Robb-Colorado River State Park-Fruita Section",(global),587bc657-8fe0-4630-9f98-8b8012ffe41d,"Fruita",true,false,0,true,4,"{'ticketmaster':4}",0,0,SAFE_GLOBAL
208,"Farmasi Arena",(global),0c556e54-e299-4221-84dc-1e881909cbb5,"Rio de Janeiro",true,false,0,true,2,"{'ticketmaster':2}",2,0,SAFE_GLOBAL
209,"Arena Opus",(global),9d948383-43cb-4fd1-ac40-6418a98bd642,"Florianópolis",true,false,0,true,0,"{}",0,0,SAFE_GLOBAL
210,"Live Curitiba",(global),6ceaa481-0d7a-4ed0-a16b-6c1855d59c0c,"Curitiba",true,false,0,true,0,"{}",0,0,SAFE_GLOBAL
211,"Teatro Mexico (CTMF)",(global),22dbda8a-2ad7-4b5a-b602-a21ed71f1096,"México",true,false,0,true,72,"{'ticketmaster':72}",49,0,REQUIRES_OPERATOR_REVIEW
212,"Mercado Livre Arena Pacaembu",(global),f0fcf89b-e54d-480b-a578-c64b39042972,"São Paulo",true,false,0,true,4,"{'ticketmaster':4}",4,0,SAFE_GLOBAL
213,"Centro Cultural Teatro I",(global),43df2396-16a9-47e9-9757-2b3112e98ced,"México",true,false,0,true,40,"{'ticketmaster':40}",29,6774,CROSS_COUNTRY_RISK
214,"Allianz Parque",(global),462a190d-3161-42b7-8a9e-497e03721817,"São Paulo",true,false,0,true,1,"{'ticketmaster':1}",1,0,SAFE_GLOBAL
215,"Hipodromo De Las Americas",(global),f7623651-452e-41f8-8dd7-3a55f19e1531,"México",true,false,0,true,47,"{'ticketmaster':47}",31,0,REQUIRES_OPERATOR_REVIEW
216,"Autódromo de Interlagos",(global),d54164d7-c1a5-46d3-a629-f2614ea9e771,"São Paulo",true,false,0,true,3,"{'ticketmaster':3}",3,0,SAFE_GLOBAL
217,"Arena 1",(global),7df6d2e3-2f8e-4ec2-ba91-c64e594c150e,"Lima",true,false,0,true,8,"{'ticketmaster':8}",8,0,SAFE_GLOBAL
218,"Teatro Ricardo Blume",(global),43cc47e0-b913-4dcc-8c89-16861fbec7ee,"Lima",true,false,0,true,1,"{'ticketmaster':1}",1,0,SAFE_GLOBAL
219,"Parque de la Exposicion",(global),7e073e79-c406-43c0-975f-f309b0fafdb0,"Lima",true,false,0,true,1,"{'ticketmaster':1}",1,0,SAFE_GLOBAL
220,"Explanada Parque de la Exposición",(global),1710e036-fef1-4ab2-8d17-c9fec6d949e4,"Lima",true,false,0,true,2,"{'ticketmaster':2}",2,0,SAFE_GLOBAL
221,"Cine Lido",(global),75a22089-9f42-49b2-9580-9231e38bf3a1,"Curitiba",true,false,0,true,9,"{'ticketmaster':9}",9,0,SAFE_GLOBAL
222,"Tork n' Roll",(global),92adcbf9-b131-41b3-8dbe-526d01a670c0,"Curitiba",true,false,0,true,0,"{}",0,0,SAFE_GLOBAL
223,"MorumBis",(global),2841ddd7-15d8-4540-9afa-8c61b336384b,"São Paulo",true,false,0,true,2,"{'ticketmaster':2}",2,0,SAFE_GLOBAL
224,"Teatro Ofelia",(global),24613c9f-e297-4afe-aabd-1c1fc1e40fe1,"México",true,false,0,true,56,"{'ticketmaster':56}",34,0,REQUIRES_OPERATOR_REVIEW
225,"Casa Natura Musical",(global),a3a9f7a4-1fe1-4d6e-8206-b0b3272b5c4b,"São Paulo",true,false,0,true,2,"{'ticketmaster':2}",2,0,SAFE_GLOBAL
226,"Arena Coliseo",(global),5c4232d3-7d73-4f6a-ba87-59d2c7fa67ed,"México",true,false,0,true,15,"{'ticketmaster':15}",10,0,SAFE_GLOBAL
227,"Estádio Nilton Santos (Engenhão)",(global),c7b349eb-de8e-464b-a896-bac58f539fab,"Rio de Janeiro",true,false,0,true,0,"{}",0,0,SAFE_GLOBAL
228,"Circo Voador",(global),93184474-367c-4630-85c3-1ba06a27a398,"Rio de Janeiro",true,false,0,true,1,"{'ticketmaster':1}",1,0,SAFE_GLOBAL
229,"Arena 1 Park",(global),c28b653a-12e8-4776-8d51-28b78e84a0c4,"Lima",true,false,0,true,15,"{'ticketmaster':15}",15,0,SAFE_GLOBAL
230,"BeFly Hall",(global),d8e1ac97-2d98-4bf2-90c4-34b321187273,"Belo Horizonte",true,false,0,true,1,"{'ticketmaster':1}",1,0,SAFE_GLOBAL
231,"Centro de Convenciones Barranco",(global),110622db-8066-4c6b-bb6c-a5febbba9b69,"Lima",true,false,0,true,6,"{'ticketmaster':6}",6,0,SAFE_GLOBAL
232,"Vivo Rio",(global),1b4385dd-2f2e-40e6-b574-cb9dd179cb30,"Rio de Janeiro",true,false,0,true,6,"{'ticketmaster':6}",6,0,SAFE_GLOBAL
233,"Foro Polanco Moliere",(global),1dd218a7-10b2-4901-a0a7-d1c640732b90,"México",true,false,0,true,16,"{'ticketmaster':16}",7,0,SAFE_GLOBAL
234,"Estadio San Marcos",(global),fba3d54f-b6d8-4a3d-aa2a-0913f7cc73c3,"Lima",true,false,0,true,15,"{'ticketmaster':15}",15,0,SAFE_GLOBAL
235,"Multiplan Hall Park Shopping São Caetano",(global),ab3a77d1-43d6-4ba8-ba77-4874b168f632,"São Paulo",true,false,0,true,2,"{'ticketmaster':2}",2,0,SAFE_GLOBAL
236,"Maracanãzinho",(global),ce6d7ee8-0422-44ce-8fb5-50149e958a88,"Rio de Janeiro",true,false,0,true,3,"{'ticketmaster':3}",3,0,SAFE_GLOBAL
237,"Mister Rock",(global),17537a2a-85c2-4905-bec9-6523b0b8cf11,"Belo Horizonte",true,false,0,true,0,"{}",0,0,SAFE_GLOBAL
238,"Cine Joia",(global),6980d72e-4e42-4b5e-81ea-03cedc1415fb,"São Paulo",true,false,0,true,0,"{}",0,0,SAFE_GLOBAL
239,"Centro de Convenciones Maracana",(global),30b6c30f-cc42-4b7d-b47a-37022167d875,"Lima",true,false,0,true,4,"{'ticketmaster':4}",4,0,SAFE_GLOBAL
240,"Arena MRV",(global),7ecca663-9e90-421b-b6d5-008e61bf4c98,"Belo Horizonte",true,false,0,true,2,"{'ticketmaster':2}",2,0,SAFE_GLOBAL
241,"Audio",(global),fd7740c7-517b-4542-b590-95d1b755b80d,"São Paulo",true,false,0,true,14,"{'ticketmaster':14}",14,0,SAFE_GLOBAL
242,"Teatro Fernando Soler (CTMF)",(global),4128c081-9bea-47de-9e30-4172ad306381,"México",true,false,0,true,64,"{'ticketmaster':64}",43,0,REQUIRES_OPERATOR_REVIEW
243,"Manouche",(global),5f44c748-6ae0-472f-95ed-16a3eb2ddd6d,"Rio de Janeiro",true,false,0,true,7,"{'ticketmaster':7}",2,0,SAFE_GLOBAL
244,"Velodromo",(global),44d3ecd2-6cc7-4dbf-8edb-e4862a79bc15,"Ciudad de México",true,false,0,true,1,"{'ticketmaster':1}",0,0,SAFE_GLOBAL
245,"Teatro Centenario Coyoacan",(global),e63dcb01-7a2e-4f22-9b7a-1ae6aa701399,"Ciudad de Mexico",true,false,0,true,73,"{'ticketmaster':73}",62,0,REQUIRES_OPERATOR_REVIEW
246,"Auditorio Mateo Herrera",(global),dbf0f02b-dfac-4b34-b69d-9183e3c9b0c6,"León",true,false,0,true,7,"{'ticketmaster':7}",7,0,SAFE_GLOBAL
247,"Teatro Telcel",(global),24e33b30-4cf7-49e1-819f-99a056a64a41,"México",true,false,0,true,71,"{'ticketmaster':71}",60,0,REQUIRES_OPERATOR_REVIEW
248,"Teatro Galerías",(global),308310f8-ea73-4633-852e-75b55f27cc8e,"Zapopan",true,false,0,true,5,"{'ticketmaster':5}",5,0,SAFE_GLOBAL
249,"C4 CONCERT HOUSE",(global),5a02ea70-9270-4b32-a6e4-611f6f355e08,"Zapopan",true,false,0,true,1,"{'ticketmaster':1}",1,0,SAFE_GLOBAL
250,"Teatro Benito Juárez",(global),7cc17a39-8616-4037-bdf9-00a8b11eb5c4,"México",true,false,0,true,61,"{'ticketmaster':61}",42,0,REQUIRES_OPERATOR_REVIEW
251,"Auditorio Nacional",(global),321e897b-763f-4802-b942-fc34f74263af,"Ciudad de México",true,false,0,true,111,"{'ticketmaster':111}",102,0,REQUIRES_OPERATOR_REVIEW
252,"Auditorio Luis Elizondo",(global),e3ca0782-ec1f-4dde-808e-adf013d7fe56,"Monterrey",true,false,0,true,19,"{'ticketmaster':19}",4,0,SAFE_GLOBAL
253,"Teatro 11 de Julio",(global),396ae662-1adb-4d60-8722-4edc53504c49,"México",true,false,0,true,74,"{'ticketmaster':74}",64,0,REQUIRES_OPERATOR_REVIEW
254,"FORO A POCO NO",(global),44c7794f-5dbe-4dda-a3d7-8e9394c2d356,"México",true,false,0,true,78,"{'ticketmaster':78}",66,0,REQUIRES_OPERATOR_REVIEW
255,"Teatro Virginia Fábregas",(global),022c93f1-7f3b-462b-97f3-195c842bf66f,"México",true,false,0,true,79,"{'ticketmaster':79}",59,0,REQUIRES_OPERATOR_REVIEW
256,"Teatro San Rafael (CTMF)",(global),bde05c64-2e62-4ce8-8c90-6c0c187568cd,"México",true,false,0,true,53,"{'ticketmaster':53}",36,0,REQUIRES_OPERATOR_REVIEW
257,"Escenario GNP Seguros",(global),2088632a-0084-47e1-a06a-b630ef9fa59f,"Monterrey",true,false,0,true,34,"{'ticketmaster':34}",23,0,REQUIRES_OPERATOR_REVIEW
258,"Teatro Milán",(global),67009b5f-993d-480b-bc62-56a0a6d08d3a,"México",true,false,0,true,142,"{'ticketmaster':142}",110,6080,CROSS_COUNTRY_RISK
259,"Teatro Xola Julio Prieto",(global),5462e210-d29e-4893-a32e-758f0b86fb17,"México",true,false,0,true,106,"{'ticketmaster':106}",82,0,REQUIRES_OPERATOR_REVIEW
260,"Teatro Metropolitan",(global),b2287bc7-c7ce-4a39-bf0e-3db5dfccade5,"México",true,false,0,true,49,"{'ticketmaster':49}",38,0,REQUIRES_OPERATOR_REVIEW
261,"Salon Pueyrredon",(global),9f6781a4-6125-4fad-9d2c-496e6cce95eb,"Buenos Aires",true,false,0,true,9,"{'alpogo':9}",0,0,SAFE_GLOBAL
262,"Fenway Park",(global),290698bc-d4fe-42e4-a4ba-ad9cd1bd529a,"Houston",true,false,0,true,4,"{'ticketmaster':4}",0,0,SAFE_GLOBAL
263,"The Pyramid Scheme",(global),820e2ce8-f6b2-48f5-9862-1521d734f0ec,"Grand Rapids",true,false,0,true,97,"{'ticketmaster':97}",77,0,REQUIRES_OPERATOR_REVIEW
264,"Williams Center - Cinema Underground - Rutherford",(global),3f2aea40-a13e-4fca-90bc-47fa724f01dd,"New York",true,false,0,true,160,"{'ticketmaster':160}",116,0,REQUIRES_OPERATOR_REVIEW
267,"Club Paraguay",(global),ce7431a4-ea85-4be2-bed6-56cf656cf69e,"Córdoba",true,false,0,true,10,"{'alpogo':2,'edenentradas':8}",0,0,REQUIRES_OPERATOR_REVIEW
268,"Teatro Royal Pedregal",(global),b58da011-d8c8-4066-ab38-0bb63722f60a,"México",true,false,0,true,103,"{'ticketmaster':103}",73,0,REQUIRES_OPERATOR_REVIEW
270,"Bank of the James Stadium",(global),e591c93b-8519-4330-830a-a52c1cb035b3,"Lynchburg",true,false,0,true,4,"{'ticketmaster':4}",1,0,SAFE_GLOBAL
271,"The Complex - UT",(global),07e65bdf-b026-4e88-bdc6-dd138699c9cb,"Salt Lake City",true,false,0,true,19,"{'ticketmaster':19}",6,0,SAFE_GLOBAL
272,"River Center",(global),d59d5ebe-96a4-4672-adfa-723c39882ba5,"Davenport",true,false,0,true,1,"{'ticketmaster':1}",0,0,SAFE_GLOBAL
273,"Northeast Community Credit Union Ballpark",(global),bc913b49-9ee5-4d94-ad2e-2f1b7f2e39df,"Elizabethton",true,false,0,true,6,"{'ticketmaster':6}",1,0,SAFE_GLOBAL
274,"Cocodrilo Verde",(global),70bd8200-0bb7-48dc-ba70-274019f37d1f,"Lima",true,false,0,true,2,"{'ticketmaster':2}",2,0,SAFE_GLOBAL
275,"Autodromo Hnos. Rodriguez",(global),ac1d1342-d04c-41ce-85c1-3a4247389362,"México",true,false,0,true,21,"{'ticketmaster':21}",5,0,SAFE_GLOBAL
276,"Foro Lucerna",(global),c775fb08-9e35-41f4-85f6-a2f0e22472fd,"México",true,false,0,true,91,"{'ticketmaster':91}",74,0,REQUIRES_OPERATOR_REVIEW
277,"Teatro Tepeyac",(global),2fcc0b4a-a111-4a34-8b11-13094051ed4c,"México",true,false,0,true,142,"{'ticketmaster':142}",102,0,REQUIRES_OPERATOR_REVIEW
278,"Teatro Aldama",(global),1aa1650f-a437-4904-bbf5-452cdaa14f0d,"México",true,false,0,true,68,"{'ticketmaster':68}",56,0,REQUIRES_OPERATOR_REVIEW
279,"Pepsi Center",(global),ad009859-c111-4772-8d78-523e89696438,"México",true,false,0,true,38,"{'ticketmaster':38}",30,0,REQUIRES_OPERATOR_REVIEW
282,"TEATRO SERGIO MAGAÑA",(global),34ca9b26-1d9d-4fee-bcb4-43c58e566e6b,"Córdoba",true,false,0,true,64,"{'ticketmaster':64}",57,0,AMBIGUOUS_NAME
283,"Boshamer Stadium",(global),9100caa5-9465-40dd-910b-4dd390a42eb5,"Durban",true,false,0,true,5,"{'ticketmaster':5}",1,0,SAFE_GLOBAL
284,"CC Bula",(global),93b069b2-b919-47c4-bb6f-d0626e1a912d,"Buenos Aires",true,false,0,true,29,"{'alpogo':29}",6,0,REQUIRES_OPERATOR_REVIEW
285,"Algonquin Commons Theatre",(global),54e9b9ff-f9d5-4f0d-b795-68d02a30be32,"Nepean",true,false,0,true,43,"{'ticketmaster':43}",24,0,REQUIRES_OPERATOR_REVIEW
286,"Centro Cultural Teatro II",(global),75cbbcce-3c47-494a-8209-293d0f3b41be,"México",true,false,0,true,20,"{'ticketmaster':20}",11,0,AMBIGUOUS_NAME
```

## Appendix B — Provider-scoped GEO_OVERRIDE rules (D2 activation set)

```csv
rule_id,match_raw_location,provider,geo_entity_id,assessment
6,"buenos aires",alpogo,geo::city::buenos-aires-ar,plausible
7,"sede ciudad universitaria",alpogo,geo::city::cordoba-ar,plausible
1,"córdoba",autoentrada,geo::city::cordoba-ar,plausible
10,"Rio Tercero",alpogo,geo::city::rio-tercero-ar,plausible
61,"villa dolores",edenentradas,geo::city::caba-ar,plausible
63,"killeen",ticketmaster,geo::city::austin-us,plausible
62,"rio de janeiro",ticketmaster,geo::city::rio-de-janeiro-br,plausible
64,"ciudad de mexico",ticketmaster,geo::city::ciudad-de-mexico-mx,plausible
51,"villafranca di verona",ticketmaster,geo::city::villafranca-di-verona-it,plausible
71,"méxico cdmx",ticketmaster,geo::city::mexico-cdmx-mx,plausible
76,"lima",ticketmaster,geo::city::lima-pe,plausible
83,"naantali",ticketmaster,geo::city::raisio-fi,SUSPECT — repair/disable before D2 activation
78,"monterrey",ticketmaster,geo::city::monterrey-mx,plausible
87,"cabras (oristano)",ticketmaster,geo::city::buenos-aires-it,SUSPECT — repair/disable before D2 activation
82,"west allis",ticketmaster,geo::city::milwaukee-us,plausible
88,"moorabbin",ticketmaster,geo::city::st-kilda-au,plausible
89,"lilienthal",ticketmaster,geo::city::bremen-de,plausible
86,"hockenheim",ticketmaster,geo::city::heidelberg-de,plausible
85,"aydın",ticketmaster,geo::city::ayd-n-tr,plausible
90,"grapevine",ticketmaster,geo::city::mckinney-us,plausible
105,"lahti",ticketmaster,geo::city::hameenlinna-fi,SUSPECT — repair/disable before D2 activation
106,"east fremantle",ticketmaster,geo::city::fremantle-au,plausible
108,"bernalda (matera)",ticketmaster,geo::city::sandvika-it,SUSPECT — repair/disable before D2 activation
109,"vejle",ticketmaster,geo::city::seraing-dk,plausible
110,"québec",ticketmaster,geo::city::quebec-ca,plausible
111,"west yorkshire",ticketmaster,geo::city::leeds-gb,plausible
112,"losheim am see",ticketmaster,geo::city::trier-de,plausible
113,"marina di mancaversa",ticketmaster,geo::city::corigliano-d-otranto-it,plausible
114,"barnsley",ticketmaster,geo::city::sheffield-gb,plausible
115,"new norfolk",ticketmaster,geo::city::new-york-au,SUSPECT — repair/disable before D2 activation
116,"campbelltown",ticketmaster,geo::city::cape-town-au,SUSPECT — repair/disable before D2 activation
117,"newington",ticketmaster,geo::city::wellington-nz,plausible
118,"isernhagen",ticketmaster,geo::city::vancouver-de,SUSPECT — repair/disable before D2 activation
119,"randers",ticketmaster,geo::city::aarhus-c-dk,SUSPECT — repair/disable before D2 activation
69,"allinge",ticketmaster,geo::city::allinge-dk,plausible
```
