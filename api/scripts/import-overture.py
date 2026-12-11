#!/usr/bin/env python3
"""Load Nigerian health businesses from Overture Maps into the `places` table.

Run monthly by .github/workflows/overture-places.yml. Reads only the parts of
Overture's public places files that cover Nigeria (row groups are skipped by
their bounding-box statistics, so a run downloads tens of megabytes, not the
whole ~12 GB release), keeps the health businesses, and upserts them. Rows
from an older release that Overture no longer lists are removed.

    DATABASE_URL=postgres://... python api/scripts/import-overture.py [--force] [--release 2026-11-18.0] [--bbox s,n,w,e] [--dry-run]

Needs: pip install pyarrow fsspec aiohttp "psycopg[binary]"
Overture places data: Overture Maps Foundation, CDLA Permissive 2.0.
"""
import argparse, json, os, re, sys, urllib.parse, urllib.request
import fsspec, pyarrow as pa, pyarrow.compute as pc, pyarrow.parquet as pq

BUCKET = 'https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com'
NIGERIA = (4.2, 13.95, 2.65, 14.7)  # south, north, west, east

# Overture's category -> ours (clinic | hospital | pharmacy | dentist | laboratory)
CATEGORY = {
    'hospital': 'hospital', 'emergency_or_urgent_care_facility': 'hospital',
    'pharmacy_and_drug_store': 'pharmacy',
    'dental_clinic': 'dentist',
    'diagnostics_imaging_or_lab_service': 'laboratory',
    'health_care': 'clinic', 'outpatient_care_facility': 'clinic', 'medical_service': 'clinic', 'primary_care_or_general_clinic': 'clinic',
    'pediatric_clinic': 'clinic', 'specialized_health_care': 'clinic', 'specialized_medical_facility': 'clinic', 'vision_or_eye_care_clinic': 'clinic',
    'reproductive_perinatal_and_womens_care': 'clinic', 'physical_medicine_and_rehabilitation': 'clinic', 'behavioral_or_mental_health_clinic': 'clinic',
}
# A name says the kind more reliably than a category guessed from it
BY_NAME = [
    (r'pharm|chemist|\bdrugs?\b', 'pharmacy'),
    (r'diagnos|laborator|\blabs?\b|imaging|\bscan|radiolog|x-?ray|ultrasound', 'laboratory'),
    (r'dental|dentist', 'dentist'),
    (r'hospital|maternity|nursing home', 'hospital'),
    (r'clinic|medic|health|optic|optom|\beye|physio|fertility|specialist|surg|dialysis|psychiatr', 'clinic'),
]
HEALTH_NAME = re.compile('|'.join(p for p, _ in BY_NAME), re.I)
NOT_HEALTH = re.compile(r'\bauto\b|motor|marble|granite|tiles|police|engineering|estate\b|property|church|ministry|\bmin\.|logistics|electr|computer|television|provision|'
                        r'fashion|textile|restaurant|\bbar\b|lounge|hotel|school|college|academy|institute|union|insurance|\bhmo\b|beauty|salon|\bspa\b|barb|cosmetic|'
                        r'\bvet|animal|\bpet\b|gym|fitness', re.I)
# Lagos neighbourhoods, so a listing says "Surulere", not just "Lagos"
AREAS = [
    ('Ojuelegba', r'ojuelegba|tejuosho'), ('Yaba', r'\byaba\b|sabo|onike|akoka|iwaya|alagomeji|jibowu|fola agoro|igbobi|unilag|herbert macaulay'),
    ('Ebute Metta', r'ebute|oyingbo|otto\b|iddo|denton'),
    ('Surulere', r'surulere|aguda|itire|lawanson|ijesha|bode thomas|masha|ogunlana|adeniran|randle|eric moore|idi[- ]?araba|alaka|akerele|shitta|iponri|ikate'),
    ('Mushin', r'mushin|idi-?oro|papa ajao|olorunsogo'), ('Lekki', r'lekki|chevron|ikota|osapa|agungi|idado|sangotedo|\bvgc\b'), ('Ajah', r'\bajah\b'),
    ('Victoria Island', r'victoria island|\bv\.?i\.?\b|oniru|adeola odeku'), ('Ikoyi', r'ikoyi|banana island|parkview'),
    ('Ikeja', r'ikeja|allen ave|opebi|alausa|oregun|toyin st'), ('Maryland', r'maryland|anthony'), ('Gbagada', r'gbagada'), ('Magodo', r'magodo'),
    ('Ilupeju', r'ilupeju'), ('Oshodi', r'oshodi'), ('Isolo', r'isolo|ago palace|okota'), ('Festac', r'festac|amuwo'), ('Ikorodu', r'ikorodu town|ikorodu, lagos'),
    ('Apapa', r'\bapapa\b(?! road| rd)'), ('Ogba', r'\bogba\b|ifako|agege(?! mo?to?r)'), ('Egbeda', r'egbeda|idimu|ikotun|igando'), ('Lagos Island', r'lagos island|idumota|marina|broad st'),
]


def local_phone(p):
    d = re.sub(r'\D', '', p or '')
    if d.startswith('234'):
        d = '0' + d[3:]
    if len(d) == 10 and d[0] in '789':
        d = '0' + d
    return d if len(d) == 11 and d.startswith('0') else None


def classify(name, overture_cat):
    if not name or NOT_HEALTH.search(name):
        return None
    for rx, kind in BY_NAME:
        if re.search(rx, name, re.I):
            return kind
    # no health word in the name: trust Overture's category only for clearly medical ones
    return CATEGORY.get(overture_cat) if overture_cat in ('hospital', 'pharmacy_and_drug_store', 'dental_clinic', 'diagnostics_imaging_or_lab_service') else None


def neighbourhood(address, locality):
    text = f'{address or ""} {locality or ""}'
    for name, rx in AREAS:
        if re.search(rx, text, re.I):
            return name
    return locality or None


def latest_release():
    with urllib.request.urlopen(f'{BUCKET}/?list-type=2&prefix=release/&delimiter=/', timeout=60) as r:
        body = r.read().decode()
    rel = sorted(re.findall(r'<Prefix>release/([^<]+)/</Prefix>', body))
    if not rel:
        sys.exit('No Overture releases listed.')
    return rel[-1]


def place_files(release):
    files, token = [], None
    while True:
        url = f'{BUCKET}/?list-type=2&prefix=release/{release}/theme=places/type=place/' + (f'&continuation-token={urllib.parse.quote(token)}' if token else '')
        with urllib.request.urlopen(url, timeout=60) as r:
            body = r.read().decode()
        for key, size in re.findall(r'<Key>([^<]+\.parquet)</Key>.*?<Size>(\d+)</Size>', body, re.S):
            files.append((key, int(size)))
        m = re.search(r'<NextContinuationToken>([^<]+)</NextContinuationToken>', body)
        if not m:
            return files
        token = m.group(1)


def read_box(release, box):
    s, n, w, e = box
    fs = fsspec.filesystem('http', client_kwargs={'trust_env': True})
    tables = []
    for key, size in place_files(release):
        f = fs.open(f'{BUCKET}/{key}', 'rb', block_size=2 ** 20, cache_type='readahead', size=size)
        pf = pq.ParquetFile(f)
        md = pf.metadata
        names = [md.schema.column(i).path for i in range(md.num_columns)]
        ix, iy = names.index('bbox.xmin'), names.index('bbox.ymin')
        groups = []
        for g in range(md.num_row_groups):
            sx, sy = md.row_group(g).column(ix).statistics, md.row_group(g).column(iy).statistics
            if sx is not None and sx.has_min_max and (sx.max < w or sx.min > e):
                continue
            if sy is not None and sy.has_min_max and (sy.max < s or sy.min > n):
                continue
            groups.append(g)
        if not groups:
            continue
        cols = [c for c in ['id', 'names', 'categories', 'basic_category', 'confidence', 'phones', 'websites', 'socials', 'emails', 'addresses', 'bbox', 'operating_status'] if c in pf.schema_arrow.names]
        t = pf.read_row_groups(groups, columns=cols)
        b = t.column('bbox').combine_chunks()
        x, y = b.field('xmin'), b.field('ymin')
        t = t.filter(pc.and_(pc.and_(pc.greater_equal(x, w), pc.less_equal(x, e)), pc.and_(pc.greater_equal(y, s), pc.less_equal(y, n))))
        print(f'{key.rsplit("/", 1)[-1][:24]}: {len(groups)} row groups, {t.num_rows} places in the box', flush=True)
        if t.num_rows:
            tables.append(t)
    return pa.concat_tables(tables, promote_options='default').to_pylist() if tables else []


def health_rows(raw, release):
    out, seen = {}, set()
    for r in raw:
        name = ((r.get('names') or {}).get('primary') or '').strip()
        cat = r.get('basic_category') or ((r.get('categories') or {}).get('primary'))
        kind = classify(name, cat)
        if not kind:
            continue
        if (r.get('operating_status') or '') in ('permanently_closed', 'temporarily_closed'):
            continue
        ad = (r.get('addresses') or [{}])[0] or {}
        if ad.get('country') and ad.get('country') != 'NG':
            continue
        phones = [p for p in (local_phone(x) for x in (r.get('phones') or [])) if p]
        socials = [x for x in (r.get('socials') or []) if x]
        b = r['bbox']
        key = (re.sub(r'\W', '', name.lower()), phones[0] if phones else round(b['ymin'], 4))
        if key in seen:  # the same business listed twice
            continue
        seen.add(key)
        address = (ad.get('freeform') or '').strip() or None
        out[r['id']] = dict(
            id=r['id'], release=release, name=name[:200], category=kind, overture_category=cat, address=address,
            locality=neighbourhood(address, ad.get('locality')), region=ad.get('region'),
            phone=phones[0] if phones else None, phone2=phones[1] if len(phones) > 1 else None,
            email=((r.get('emails') or [None])[0] or None), website=((r.get('websites') or [None])[0] or None), socials=json.dumps(socials),
            lat=b['ymin'], lng=b['xmin'], confidence=r.get('confidence'))
    return list(out.values())


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--release')
    ap.add_argument('--force', action='store_true', help='import even if this release is already loaded')
    ap.add_argument('--bbox', help='south,north,west,east (default: Nigeria)')
    ap.add_argument('--dry-run', action='store_true', help='read and count, write nothing')
    a = ap.parse_args()
    release = a.release or latest_release()
    box = tuple(float(x) for x in a.bbox.split(',')) if a.bbox else NIGERIA
    print(f'Overture release {release}, box {box}', flush=True)

    if a.dry_run:
        rows = health_rows(read_box(release, box), release)
        print(f'{len(rows)} health businesses (dry run, nothing written)')
        return

    import psycopg
    url = os.environ.get('DATABASE_URL')
    if not url:
        sys.exit('DATABASE_URL is not set.')
    with psycopg.connect(url, autocommit=True) as db:
        done = db.execute("select 1 from places_imports where release = %s and finished_at is not null and error is null", (release,)).fetchone()
        if done and not a.force:
            print(f'Release {release} is already loaded. Use --force to load it again.')
            return
        run_id = db.execute("insert into places_imports (release) values (%s) returning id", (release,)).fetchone()[0]
        try:
            rows = health_rows(read_box(release, box), release)
            before = db.execute('select count(*) from places').fetchone()[0]
            # never wipe the table on a broken read: a run that found far fewer than last time stops here
            if before and len(rows) < before * 0.5:
                raise RuntimeError(f'Found {len(rows)} places, under half of the {before} loaded now. Nothing was changed.')
            cols = list(rows[0].keys()) if rows else []
            with db.transaction():
                with db.cursor() as cur:
                    for i in range(0, len(rows), 500):
                        cur.executemany(
                            f"insert into places ({', '.join(cols)}, updated_at) values ({', '.join('%(' + c + ')s' for c in cols)}, now()) "
                            f"on conflict (id) do update set {', '.join(f'{c} = excluded.{c}' for c in cols if c != 'id')}, updated_at = now()",
                            rows[i:i + 500])
                    removed = 0
                    if not a.bbox:  # a partial import must not remove the rest of the country
                        removed = cur.execute('delete from places where release <> %s', (release,)).rowcount
            db.execute('update places_imports set rows = %s, removed = %s, finished_at = now() where id = %s', (len(rows), removed, run_id))
            print(f'Loaded {len(rows)} health businesses; removed {removed} no longer listed.')
        except Exception as e:
            db.execute('update places_imports set error = %s, finished_at = now() where id = %s', (str(e)[:500], run_id))
            raise


if __name__ == '__main__':
    main()
