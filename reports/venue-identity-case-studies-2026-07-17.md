# Venue Identity — Case Studies

**Date:** 2026-07-17 · Companion to `venue-identity-pipeline-audit-2026-07-17.md`
All records below were read live from Supabase project `zvtpamjbiqsfrmiuyidl` (read-only) on 2026-07-17. UUIDs abbreviated to first 8 chars. `[C]` = confirmed record data; `[SI]` = strongly inferred history; `[U]` = unknown.

Defect references (D1–D4, R1–R5) are defined in the main audit report.

---

## Case 1 — Club Paraguay (Córdoba, AR) — the full pathology in one venue

**Records `[C]`:**

| fingerprint | id | name | city | lat,lng | geo_entity | geo_conf | events | state |
|---|---|---|---|---|---|---|---|---|
| `club-paraguay-guemes::cordoba` | 8e88756a | Club Paraguay Guemes | Córdoba | **−31.4219, −64.1921** ✅ real venue location | `geo::city::cordoba-ar` | 1.0 | **41** | active |
| `club-paraguay::cordoba` | ce7431a4 | Club Paraguay | Córdoba | **−26.1853, −58.1675** ❌ **Formosa province, ~900 km away** | `geo::city::cordoba-ar` | **0.97** | 10 | active, aliases=[Club Paraguay Guemes, Club Paraguay] |
| `club-paraguay::unknown` | 8acb5eb6 | Club Paraguay | null | −26.1853, −58.1675 (same wrong coords) | null | 0.97 | 1 | **merged into** ce7431a4 (2026-07-13, candidate 89cab375) |

**Reconstructed history `[SI unless noted]`:**
1. Scraped events arrive with venue strings "Club Paraguay Güemes" and "Club Paraguay" (R2: qualifier variance). The Güemes variant geocoded correctly (conf 1.0, real coords).
2. The bare "Club Paraguay" string was forward-geocoded name-first (`geocode.js:51-54`); Nominatim `limit=1` returned a Formosa-area match (a place literally named for Paraguay proximity) with **no confidence gate** (R3). Stored with `geo_confidence 0.97` — now armored against correction by the drift guard (`shouldUpgradeCoords` requires *strictly higher* confidence). `[C]` for the stored values and guard logic.
3. One ingest run failed city resolution → `club-paraguay::unknown` third row (R1/null_city).
4. Operator merged `::unknown` into `::cordoba` (candidate 89cab375, merged 2026-07-13). Note both rows carried the same wrong Formosa coords, so the merge looked clean at 0 m distance. `[C]`
5. **Pending candidate 4f01b81a (2026-07-13) proposes merging the 41-event correct venue (drop) into the 10-event wrong-coords venue (keep).** If executed as-is, Córdoba's flagship club would sit in Formosa on the public map, and the alias set of the wrong-coords venue would absorb the correct name. `[C]`
6. The merge-created rule `match_raw_location='Club Paraguay'` can never fire (D1), and any future scrape re-resolving city differently re-mints a fingerprint (R1) or re-attaches to the tombstone (D4).

**Lessons:** R1+R2+R3+D1+D4 in a single venue; also shows the authority defect — a wrong geocode with high stored confidence is *stronger* than every later correct signal except a manual edit.

---

## Case 2 — CC Bula (Buenos Aires, AR) — centroid identity + canonicalization split

**Records `[C]`:**

| fingerprint | id | city | lat,lng | events | state |
|---|---|---|---|---|---|
| `cc-bula::buenos-aires` | 93b069b2 | Buenos Aires | **−34.6037, −58.3816 = BA city centroid shared by 47 active venues** | 23 | active (winner) |
| `cc-bula::caba` | 8579fe45 | CABA | same centroid | 2 | merged into 93b069b2 (candidate ebab0173, 2026-07-12) |

**History:** one physical venue split purely by the city label (CABA vs Buenos Aires — R1; note `geo::city::buenos-aires-ar` is itself a *redirect* to `geo::city::caba-ar` in geo_entities, yet the fingerprints diverged anyway, proving the fingerprint consumes the label, not the entity). Its coordinates are not its own — they are the Buenos Aires **centroid** (R4), because the venue was never successfully geocoded.

**Consequences observed `[C]`:** because 47 venues share that centroid, CC Bula was proposed as a merge partner for **unrelated venues**: × Posadas 1017 (rejected "diferent venues"), × Tip Top Deluxe Bar & Grill, Grand Rapids US (rejected), × Algonquin Commons Theatre, Ottawa CA (rejected). Three operator cycles spent rejecting pairs the system should never have surfaced (H-class waste).

---

## Case 3 — Teatro Sergio Magaña (Mexico City, MX) — cross-country label corruption

**Records `[C]`:**

| fingerprint | id | city | lat,lng | geo_entity | events | state |
|---|---|---|---|---|---|---|
| `teatro-sergio-magana::mexico` | 78b5ea1f | México | 19.4457, −99.1607 ✅ CDMX | `geo::city::mexico-mx` | 5 | active |
| `teatro-sergio-magana::cordoba` | 34ca9b26 | **Córdoba (AR)** ❌ | 19.4457, −99.1607 (CDMX!) | **`geo::state::cordoba-province-ar`** ❌ (a *state*, wrong country) | 5 | active |
| `teatro-sergio-magana::unknown` | a2502853 | null | 19.4457, −99.1607 | null | 5 | merged into **34ca9b26 (the wrong-country one)** |

One Mexican theater, three fingerprints. The `::cordoba` variant has CDMX coordinates but an Argentine **state-level** geo entity and city label — canonicalization actively contradicting the coordinates (C-harm in the verdict doc). The operator merge folded the `::unknown` row into the **wrong-country-labeled** row, and the two "active" rows remain unmerged duplicates today. Coordinates were right all along; every label layer on top of them is wrong. `[C]` for records; `[SI]` for sequence.

---

## Case 4 — Centro Cultural Teatro II (Mexico City, MX) — required case "Teatro II Córdoba"

**Records `[C]`:**

| fingerprint | id | city | lat,lng | events | state |
|---|---|---|---|---|---|
| `centro-cultural-teatro-ii::mexico` | 75cbbcce | México | 19.4252, −99.1556 | 11 | active (winner of null_city merge) |
| `centro-cultural-teatro-ii::cordoba` | 9ff7a51f | Córdoba (AR) ❌ | 19.4252, −99.1556 (CDMX) | 3 | **active — still a duplicate** |
| `centro-cultural-teatro-ii::unknown` | df8413dc | null | 19.4252, −99.1556 | 7 | merged into 75cbbcce |

Same pattern as Case 3. Bonus finding: candidate **be3a4560 (rolled_back)** shows an operator once merged **CC Bula (keep) × Centro Cultural Teatro II ::unknown (drop)** — two venues on different continents — then rolled it back. The rollback machinery worked (events restored via `venue_merge_event_log`), but the alias "Centro Cultural Teatro II" union into CC Bula would **not** have been reverted (rollback does not touch winner aliases — Appendix B). This is the "aliases inherited from incorrect merges" symptom, mechanically explained. `[C]`

---

## Case 5 — Unrelated venues on shared fallback coordinates `[C]`

- **−31.4201, −64.1888 (Córdoba centroid): 51 active venues** — Centro Cultural Leonardo Favio, Holiday Cinema, Atenas, Teatro Ciudad de las Artes, Europa Disco, 990 Arte Club…
- **−34.6037, −58.3816 (BA centroid): 47 active venues** — Uniclub, Mutar Bar, CC Bula, El Padilla, SOS Estudio…
- **−34.9205, −57.9536 (La Plata centroid): 6 venues** — La Maga, Casa Unclan, Pura Vida…
- Also non-centroid provider clusters: Broadway block 40.7593,−73.9902 (21 TM theaters — TM itself pins many Broadway houses to one point; benign for TM because names differ, but lethal for the 200 m candidate rule if names collide).
- Event-level: 735 events at one Las Vegas point, 610 in Miami, 347 on the BA centroid.

35 coordinate points carry ≥3 active venues each. Every same-named pair inside such a cluster auto-qualifies for a merge candidate (distance < 200 m), and every proximity boost in matching is meaningless there. This is the quantified footprint of R4.

---

## Case 6 — A structured-API venue with a stable provider ID: Fenway Park (TM)

TM supplies `_embedded.venues[0].id` — a globally stable venue key — for every event. The pipeline **discards it** (D3). Result observed: `Fenway Park` existed as fingerprints in city "Houston" (!) and "Quincy" (!), merged 2026-07-12 (candidate d135346c) — the winner still says **Houston** while its coords 42.3469, −71.1025 are Boston. `Boshamer Stadium` (Chapel Hill NC) merged "Durban"×"Cary". `Comerica Park` (Detroit) needed a null_city merge. With `provider_venue_id` retained, all of these venues would have had a collision-proof identity for free, and TM's occasional garbage city strings (also Williams Center "Brno", Citizens House of Blues "Quincy"/"Houston", Berkeley Rep "Docklands"/"Napa") would have been display noise instead of identity splits. `[C]` records; `[C]` code discard; `[SI]` on TM city-string origin (could be TM data or pipeline city assignment — determinable by comparing raw `latest.json`, not done here).

---

## Case 7 — A scraped venue with only an ambiguous name: Uniclub (Buenos Aires)

Active duplicates today: `uniclub::buenos-aires` and `uniclub::caba` — both pinned to the BA centroid `[C]`. Scraped string, no coords, no address; the only evidence is a name and an unstable city label, and the label became half the identity. With coordinates absent, even a coordinate-anchored identity would need the geocoder — which is why Loop 1's geocoder gate and Loop 2's identity redesign have to land together for scraped sources.

---

## Case 8 — Manually corrected, then reprocessed

Composite case, mechanism confirmed, specific recurrence `[SI]`:
- Correction paths that exist: `edit_venue` RPC (field-level, protected via `manually_edited_fields`) and merge (identity-level).
- What re-ingestion does afterwards: (a) same name+city → `syncVenuesShadow` finds the **loser's fingerprint still present on the tombstoned row** and re-links new events to it (D4); (b) name/city variant → new fingerprint, and no rule intercepts it because VENUE_OVERRIDE rules never fire (D1) and provider-scoped rules never fire (D2).
- Concrete exhibit: Club Paraguay chain (Case 1) — post-merge state already shows a *new* pending candidate trying to re-reconcile the same physical venue two days after the last merge. The queue itself is the regression signal.

---

## Case 9 — A legitimate duplicate that should be merged (system working as intended)

`Salon Pueyrredon` — `::buenos-aires` (13 events) × `::caba` (1 event), identical coords −34.5886, −58.5101 (real geocoded point, not a centroid). Operator merged 2026-07-12 (candidate 345d73e3). Same for `El Lunario del Auditorio Nacional` (CDMX) null_city merge. These are the merges the tooling handles well: same name, same *real* coords, trivially safe. Note both are still **class F** (caused by the city-in-key defect) — "legitimate" here means the merge decision was correct, not that the duplicate was unavoidable. Truly unavoidable duplicates (class A) were not found in the sampled data. `[C]`

---

## Case 10 — Unrelated pairs the system proposed as duplicates

From `venue_merge_candidates` (all `manual` type, surfaced by the Workbench duplicates report, all correctly rejected by the operator) `[C]`:

| keep | drop | why proposed | why wrong |
|---|---|---|---|
| CC Bula (CABA) | Posadas 1017 (BA) | both near BA centroid coords | different real venues ~1.5 km apart; both coordinate-poor |
| Tip Top Deluxe (Grand Rapids, US) | CC Bula (CABA) | name-agnostic report pairing `[SI]` | different hemispheres |
| Algonquin Commons Theatre (Ottawa) | CC Bula (CABA) | same | different continents |

Every false pair involves at least one centroid-pinned venue. The candidate surface is only as good as the coordinates, and centroid coordinates are fiction (R4). Operator judgment is currently the only guard — it held (3/3 rejected), but it does not scale.

---

## Cross-case synthesis

| Symptom (from product brief) | Mechanically explained by | Case |
|---|---|---|
| Club Paraguay duplicates | R1+R2+R3, D1/D4 recurrence | 1 |
| CC Bula | R1 (caba/BA) + R4 (centroid) | 2 |
| Teatro Sergio Magaña | R1 + canonicalization contradicting coords | 3 |
| Teatro II Córdoba | same + alias pollution via bad merge/rollback asymmetry | 4 |
| Shared fallback coordinates | R4, quantified (51/47/6-venue clusters) | 5 |
| Incorrect merge candidates | R4 → 200 m rule over centroids | 5, 10 |
| Aliases inherited from incorrect merges | merge unions aliases; rollback doesn't revert them | 4 |
| Corrected venues recreated by ingestion | D1 + D2 + D4 | 1, 8 |
