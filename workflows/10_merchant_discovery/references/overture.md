# Overture Maps listings

Status: implemented  
Last reviewed: 2026-12-12

- **What:** the Overture Maps Foundation's public places data. Nigerian health
  businesses are loaded into the `places` table each month by
  `.github/workflows/overture-places.yml`. About 5,800 for Nigeria in the
  November 2026 release; about 230 in Surulere and 130 in Yaba.
- **Trust:** a listing is a public record, not a check. A phone from Overture
  is `syntax_valid`, never `verified`. Listings can be out of date or closed.
- **Kinds:** clinic, hospital, pharmacy, laboratory, dentist, decided from the
  name first and Overture's category second. Beauty, vets, schools, auto and
  other non-health places are left out at import.
- **Ids:** a saved contact keeps `place_id = overture:<id>`, so the same
  listing is never saved twice.
- **Licence:** CDLA Permissive 2.0.
