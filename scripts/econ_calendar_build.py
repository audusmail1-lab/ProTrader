"""Build econ_calendar.json: the official release calendar for stage 1 (US and euro area).

Every date below was read from the publisher's own schedule on 14 Dec 2026:
  - FOMC: federalreserve.gov/monetarypolicy/fomccalendars.htm (page updated 9 Dec 2026) and the revised
    2027 schedule of 12 Nov 2026 (no decision at the 26-27 Oct strategy meeting).
    Statement time 14:00 New York is the Fed's usual time (the page lists dates only).
    Minutes: "released three weeks after the date of the policy decision" (same page).
  - US data: Schedule of Release Dates for Principal Federal Economic Indicators for 2027
    (whitehouse.gov FY2027-PFEI.pdf), cross-checked with bls.gov/schedule/2027/home.htm
    (January) and bea.gov/news/schedule/next-year. December 2026 rows: bls.gov/schedule/2026/12_sched_list.htm
    and bea.gov/news/schedule/full. Times are BLS/BEA's stated 8:30 or 10:00 New York;
    retail sales 8:30 is Census's usual time.
  - ECB: ecb.europa.eu/press/calendars/mgcgc (monetary policy meetings). Decision 14:15 Frankfurt
    is the ECB's usual time (the page lists dates only).
  - Euro area flash inflation: ecb.europa.eu/press/calendars/statscal/ges/html/sthicp.en.html
    (dates). Time 11:00 Luxembourg is Eurostat's usual release time: marked "usual time" until checked.

Run:  python3 scripts/econ_calendar_build.py   (writes econ_calendar.json next to dashboard.py)
"""
from __future__ import annotations

import json
import os
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

NY, FRA, LUX = ZoneInfo("America/New_York"), ZoneInfo("Europe/Berlin"), ZoneInfo("Europe/Luxembourg")
OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "econ_calendar.json")

PFEI = "https://www.whitehouse.gov/wp-content/uploads/2026/10/FY2027-PFEI.pdf"
FOMC_URL = "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm"
ECB_URL = "https://www.ecb.europa.eu/press/calendars/mgcgc/html/index.en.html"
HICP_URL = "https://www.ecb.europa.eu/press/calendars/statscal/ges/html/sthicp.en.html"
BLS_DEC = "https://www.bls.gov/schedule/2026/12_sched_list.htm"
BEA_FULL = "https://www.bea.gov/news/schedule/full"

MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
FULLM = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]

# series: what each release is, how much it usually matters, and what it is about
SERIES = {
    "us-cpi": dict(src="bls", cur="USD", kind="infl", imp="hi", unit="%", title="US Consumer Price Index", short="US CPI",
                   what="Prices people pay for goods and services: the main US inflation measure.", link="https://www.bls.gov/cpi/"),
    "us-ppi": dict(src="bls", cur="USD", kind="infl", imp="hi", unit="%", title="US Producer Price Index", short="US PPI",
                   what="What businesses pay for goods and services: an early sign of where inflation is heading.", link="https://www.bls.gov/ppi/"),
    "us-jobs": dict(src="bls", cur="USD", kind="jobs", imp="hi", unit="k", title="US Employment Situation (jobs report)", short="US jobs report",
                    what="How many jobs the US added and the unemployment rate. One of the biggest market movers.", link="https://www.bls.gov/ces/"),
    "us-jolts": dict(src="bls", cur="USD", kind="jobs", imp="md", unit="m", title="US Job Openings and Labor Turnover (JOLTS)", short="US job openings",
                     what="How many jobs US employers are trying to fill.", link="https://www.bls.gov/jlt/"),
    "us-impx": dict(src="bls", cur="USD", kind="infl", imp="md", unit="%", title="US Import and Export Price Indexes", short="US import prices",
                    what="Prices of goods the US buys and sells abroad: a smaller inflation clue.", link="https://www.bls.gov/mxp/"),
    "us-ecec": dict(src="bls", cur="USD", kind="jobs", imp="lo", unit="", title="US Employer Costs for Employee Compensation", short="US employment costs",
                    what="How much US employers spend on pay and benefits. Usually a small mover.", link="https://www.bls.gov/ncs/"),
    "us-state": dict(src="bls", cur="USD", kind="jobs", imp="lo", unit="", title="US State Employment and Unemployment", short="US state jobs data",
                     what="Jobs numbers for each US state. It rarely moves markets.", link="https://www.bls.gov/lau/"),
    "us-gdp": dict(src="bea", cur="USD", kind="growth", imp="hi", unit="%", title="US Gross Domestic Product", short="US GDP",
                   what="How fast the US economy grew. The first (advance) estimate moves markets most.", link="https://www.bea.gov/data/gdp/gross-domestic-product"),
    "us-pce": dict(src="bea", cur="USD", kind="infl", imp="hi", unit="%", title="US Personal Income and Outlays (PCE inflation)", short="US PCE inflation",
                   what="Household income, spending and PCE prices: the inflation measure the Fed targets.", link="https://www.bea.gov/data/personal-consumption-expenditures-price-index"),
    "us-retail": dict(src="census", cur="USD", kind="growth", imp="hi", unit="%", title="US Retail Sales (advance)", short="US retail sales",
                      what="How much US shoppers spent last month.", link="https://www.census.gov/retail/index.html"),
    "fomc": dict(src="fed", cur="USD", kind="cb", imp="hi", unit="", title="Fed interest-rate decision (FOMC statement)", short="the Fed decision",
                 what="The Federal Reserve sets US interest rates. The statement and outlook move every dollar market.", link=FOMC_URL),
    "fomc-min": dict(src="fed", cur="USD", kind="cb", imp="md", unit="", title="FOMC minutes", short="the Fed minutes",
                     what="The detailed record of the Fed's last meeting, three weeks later.", link=FOMC_URL),
    "ecb": dict(src="ecb", cur="EUR", kind="cb", imp="hi", unit="", title="ECB interest-rate decision", short="the ECB decision",
                what="The European Central Bank sets euro interest rates.", link=ECB_URL),
    "ea-hicp": dict(src="eurostat", cur="EUR", kind="infl", imp="hi", unit="%", title="Euro area inflation, flash estimate (HICP)", short="euro-area inflation",
                    what="The first estimate of euro-area inflation for last month.", link=HICP_URL),
}


def at(tz, y, m, d, hh, mm) -> int:
    return int(datetime(y, m, d, hh, mm, tzinfo=tz).astimezone(timezone.utc).timestamp())


ROWS: list[dict] = []


def add(series, y, m, d, hh, mm, tz, period="", note="", usual_time=False, src_url="", imp=None):
    s = SERIES[series]
    t = at(tz, y, m, d, hh, mm)
    ROWS.append(dict(id=f"{series}-{y:04d}{m:02d}{d:02d}", series=series, t=t, period=period,
                     note=note, usual_time=usual_time, source_url=src_url or s["link"], **({"imp": imp} if imp else {})))


def prev_month(y, m):
    return (y - 1, 12) if m == 1 else (y, m - 1)


def monthly(series, dates2027, hh, mm, src_url, tz=NY):
    for i, d in enumerate(dates2027):
        py, pm = prev_month(2027, i + 1)
        add(series, 2027, i + 1, d, hh, mm, tz, period=f"{FULLM[pm - 1]} {py}", src_url=src_url)


# ── December 2026 (bls.gov/schedule/2026/12_sched_list.htm; bea.gov/news/schedule/full) ──
add("us-cpi", 2026, 12, 10, 8, 30, NY, period="November 2026", src_url=BLS_DEC)
add("us-ppi", 2026, 12, 15, 8, 30, NY, period="November 2026", src_url=BLS_DEC)
add("us-ecec", 2026, 12, 16, 10, 0, NY, period="September 2026", src_url=BLS_DEC)
add("us-impx", 2026, 12, 17, 8, 30, NY, period="November 2026", src_url=BLS_DEC)
add("us-state", 2026, 12, 18, 10, 0, NY, period="November 2026", src_url=BLS_DEC)
add("us-gdp", 2026, 12, 23, 8, 30, NY, period="Q3 2026, third estimate", src_url=BEA_FULL, imp="lo")
add("us-pce", 2026, 12, 23, 8, 30, NY, period="November 2026", src_url=BEA_FULL)
add("us-jolts", 2027, 1, 5, 10, 0, NY, period="November 2026", src_url="https://www.bls.gov/schedule/2027/home.htm")

# ── US 2027 from the Principal Federal Economic Indicators schedule ──
monthly("us-jobs", [8, 5, 5, 2, 7, 4, 2, 6, 3, 8, 5, 3], 8, 30, PFEI)
monthly("us-cpi", [13, 11, 10, 13, 12, 10, 14, 11, 14, 14, 10, 10], 8, 30, PFEI)
monthly("us-ppi", [14, 12, 12, 14, 13, 11, 15, 10, 10, 15, 12, 15], 8, 30, PFEI)
monthly("us-pce", [28, 25, 31, 29, 27, 25, 29, 25, 30, 28, 24, 22], 8, 30, PFEI)
for i, d in enumerate([15, 17, 16, 16, 14, 16, 16, 16, 16, 15, 16, 15]):
    py, pm = prev_month(2027, i + 1)
    add("us-retail", 2027, i + 1, d, 8, 30, NY, period=f"{FULLM[pm - 1]} {py}", usual_time=True, src_url=PFEI)
GDP = [(1, 28, "Q4 2026, advance"), (2, 25, "Q4 2026, second estimate"), (3, 31, "Q4 2026, third estimate"),
       (4, 29, "Q1 2027, advance"), (5, 27, "Q1 2027, second estimate"), (6, 25, "Q1 2027, third estimate"),
       (7, 29, "Q2 2027, advance"), (8, 25, "Q2 2027, second estimate"), (9, 30, "Q2 2027, third estimate"),
       (10, 28, "Q3 2027, advance"), (11, 24, "Q3 2027, second estimate"), (12, 22, "Q3 2027, third estimate")]
for m, d, per in GDP:
    add("us-gdp", 2027, m, d, 8, 30, NY, period=per, src_url="https://www.bea.gov/news/schedule/next-year",
        imp=None if "advance" in per else ("md" if "second" in per else "lo"))

# ── FOMC: decision on the second day; minutes three weeks later ──
FOMC = [(2026, 12, 9, True), (2027, 1, 27, False), (2027, 3, 17, True), (2027, 4, 28, False), (2027, 6, 9, True),
        (2027, 7, 28, False), (2027, 9, 15, True), (2027, 11, 17, True)]
# 26-27 Oct 2027 is left out: the Fed's 12 Nov 2026 release says that meeting discusses strategy and
# no policy decision is announced at it (federalreserve.gov/newsevents/pressreleases/monetary20261112a.htm).
for y, m, d, sep in FOMC:
    add("fomc", y, m, d, 14, 0, NY, period="with new projections" if sep else "", usual_time=True,
        note="Each meeting date is tentative until confirmed at the meeting before it (Fed)." if y == 2027 else "")
    md = datetime(y, m, d).toordinal() + 21
    mdt = datetime.fromordinal(md)
    if (mdt.year, mdt.month) <= (2027, 12):
        add("fomc-min", mdt.year, mdt.month, mdt.day, 14, 0, NY, period=f"{FULLM[m - 1]} {y} meeting", usual_time=True,
            note="Three weeks after the decision, per the Fed's stated rule; the Fed confirms each date.")

# ── ECB monetary policy meetings (decision day) ──
for y, m, d in [(2026, 12, 17), (2027, 2, 4), (2027, 3, 18), (2027, 4, 29), (2027, 6, 10), (2027, 7, 22),
                (2027, 9, 9), (2027, 10, 28), (2027, 12, 16)]:
    add("ecb", y, m, d, 14, 15, FRA, usual_time=True)

# ── Euro area flash HICP (dates from the ECB statistical calendar) ──
for y, m, d, ref in [(2027, 1, 6, "December 2026"), (2027, 2, 2, "January 2027"), (2027, 3, 2, "February 2027"),
                     (2027, 4, 1, "March 2027"), (2027, 5, 3, "April 2027"), (2027, 6, 1, "May 2027"),
                     (2027, 7, 1, "June 2027"), (2027, 8, 3, "July 2027"), (2027, 9, 1, "August 2027"),
                     (2027, 10, 1, "September 2027"), (2027, 11, 4, "October 2027"), (2027, 12, 1, "November 2027")]:
    add("ea-hicp", y, m, d, 11, 0, LUX, period=ref, usual_time=True)

if __name__ == "__main__":
    ROWS.sort(key=lambda r: (r["t"], r["id"]))
    ids = [r["id"] for r in ROWS]
    assert len(ids) == len(set(ids)), "duplicate event id"
    doc = {"built": "2026-12-14", "covers_until": max(r["t"] for r in ROWS), "series": SERIES, "events": ROWS}
    with open(OUT, "w") as f:
        json.dump(doc, f, indent=1, sort_keys=True)
    print(f"{len(ROWS)} events → {OUT}")
