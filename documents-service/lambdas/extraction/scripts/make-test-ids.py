"""Draws a batch of mock NRICs and passports for trying client onboarding by hand.

Each card is a different made-up person with its own identity number, so the same
local database can onboard all of them without deleting clients in between.

  fixtures/test-ids/ic/           26 NRICs that should extract cleanly (ExtractionReady)
  fixtures/test-ids/ic-back/      the back (address side) of each of those NRICs
  fixtures/test-ids/passport/     26 passports that should extract cleanly
  fixtures/test-ids/fail/ic/      NRICs that should go to Manual Review or be rejected on confirm
  fixtures/test-ids/fail/passport/ the same for passports
The file name of each fail case says what should happen; README.md lists them all.

NRIC numbers carry a valid check letter and passports a valid MRZ (check digits
included), so extraction reads them like real documents. Passport nationalities
are real ICAO codes (including Germany's "D") to exercise the country list.
Every card says SPECIMEN. Cards 11-26 borrow public figures' names as test labels; every
other detail on them, including nationality and date of birth, is made up.

Run (needs Python 3 + Pillow) from this Lambda's folder, then save their Textract
responses so local fixture mode can read them (about US$0.0015 per image):
  python3 scripts/make-test-ids.py
  node scripts/capture-textract-fixture.js fixtures/test-ids/*/*.png fixtures/test-ids/fail/*/*.png
Images are drawn the same way every run, so their saved fixtures stay valid.
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

OUT = Path(__file__).resolve().parent.parent / "fixtures" / "test-ids"
FONTS = Path("/usr/share/fonts/truetype/dejavu")
SANS, BOLD, MONO = "DejaVuSans.ttf", "DejaVuSans-Bold.ttf", "DejaVuSansMono.ttf"
GREY, BLACK = (110, 110, 110), (15, 15, 15)
MONTHS = "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split()

# name, sex, date of birth, country of birth. Numbers are assigned below.
NRICS = [
    ("LIM WEI JIE", "M", "1988-03-14", "SINGAPORE"),
    ("NUR AISYAH BINTE RAHMAN", "F", "1995-07-02", "SINGAPORE"),
    ("RAJ KUMAR S/O SUBRAMANIAM", "M", "1979-11-23", "INDIA"),
    ("CHEN XIAO LING", "F", "1991-01-30", "CHINA"),
    ("SITI HAJAR BINTE OSMAN", "F", "1985-09-09", "MALAYSIA"),
    ("ONG BOON KIAT", "M", "1972-05-18", "SINGAPORE"),
    ("MARIA CLARA SANTOS", "F", "1993-12-05", "PHILIPPINES"),
    ("TAN JUN HAO", "M", "2000-04-27", "SINGAPORE"),
    ("KAVITHA D/O RAMASAMY", "F", "1983-08-16", "SINGAPORE"),
    ("NGUYEN VAN MINH", "M", "1998-02-11", "VIETNAM"),
    ("CHARLIE KIRK", "M", "1992-06-21", "SINGAPORE"),
    ("GEORGE FLOYD", "M", "1981-04-12", "SINGAPORE"),
    ("BENJAMIN NETANYAHU", "M", "1976-09-03", "MALAYSIA"),
    ("BEN SHAPIRO", "M", "1989-02-26", "SINGAPORE"),
    ("KILLIAN MBAPPE", "M", "1996-07-19", "SINGAPORE"),
    ("PAUL MILLER", "M", "1978-11-08", "PHILIPPINES"),
    ("MAO ZEDONG", "M", "1969-03-22", "SINGAPORE"),
    ("XI JINPING", "M", "1974-08-30", "MALAYSIA"),
    ("DONALD TRUMP", "M", "1982-05-16", "SINGAPORE"),
    ("KIM JONG UN", "M", "1990-12-01", "SINGAPORE"),
    ("JOSEPH STALIN", "M", "1977-10-27", "SINGAPORE"),
    ("ADOLF HITLER", "M", "1984-06-09", "SINGAPORE"),
    ("ZHANG XUEFENG", "M", "1986-05-14", "SINGAPORE"),
    ("SASAKI MAIKA", "F", "1994-01-17", "MALAYSIA"),
    ("MAX VERSTAPPEN", "M", "1991-08-05", "SINGAPORE"),
    ("CHARLES LECLERC", "M", "1988-12-13", "PHILIPPINES"),
]

# Back of each NRIC above, in the same order: made-up address lines, postal code, date of issue.
# Street names avoid the word SPECIMEN: the parser skips lines with it (the card watermark).
NRIC_BACKS = [
    (["BLK 101 SAMPLE AVENUE 1", "#03-12"], "560101", "2006-05-20"),
    (["BLK 22 MODEL ROAD", "#11-205"], "310022", "2011-08-14"),
    (["15 EXAMPLE GARDENS"], "289015", "1997-03-02"),
    (["BLK 456 MOCK STREET 41", "#07-88"], "520456", "2009-11-30"),
    (["BLK 7 TESTING CRESCENT", "#02-07"], "760007", "2003-02-17"),
    (["38 PLACEHOLDER LANE"], "456038", "1990-09-09"),
    (["BLK 210 DEMO DRIVE 3", "#15-321"], "640210", "2015-06-01"),
    (["BLK 88 FICTION WALK", "#09-14"], "820088", "2016-04-28"),
    (["BLK 333 SAMPLE RISE", "#05-56"], "680333", "2001-12-12"),
    (["9 PROTOTYPE PARK VIEW", "UNIT 12"], "598009", "2014-07-23"),
    (["BLK 77 SAMPLE CLOSE", "#06-19"], "530077", "2010-10-05"),
    (["BLK 12 MODEL CRESCENT", "#04-31"], "510012", "2005-03-18"),
    (["27 EXAMPLE TERRACE"], "467027", "2002-06-11"),
    (["BLK 305 MOCK AVENUE 6", "#10-142"], "460305", "2013-01-25"),
    (["BLK 64 TESTING DRIVE", "#08-09"], "650064", "2018-09-04"),
    (["BLK 518 DEMO STREET 2", "#12-77"], "730518", "2004-10-29"),
    (["51 PLACEHOLDER WALK"], "279051", "1999-02-07"),
    (["BLK 149 FICTION ROAD", "#03-226"], "380149", "2001-07-16"),
    (["BLK 90 SAMPLE PARK", "#14-05"], "570090", "2008-11-21"),
    (["BLK 233 PROTOTYPE LINK", "#06-48"], "750233", "2012-04-13"),
    (["BLK 41 EXAMPLE RISE", "#09-63"], "540041", "2007-08-19"),
    (["BLK 176 MOCK WALK", "#05-110"], "610176", "2011-03-08"),
    (["BLK 268 SAMPLE LINK", "#07-34"], "550268", "2006-09-12"),
    (["BLK 83 MODEL WALK", "#13-120"], "520083", "2014-02-20"),
    (["62 EXAMPLE PARK"], "488062", "2009-05-06"),
    (["BLK 427 DEMO ROAD", "#02-58"], "680427", "2008-01-15"),
]

# ICAO code, state name, nationality word, surname, given names, sex, date of birth, expiry.
PASSPORTS = [
    ("MYS", "MALAYSIA", "MALAYSIAN", "HASSAN", "AHMAD FAIZAL", "M", "1987-06-21", "2031-06-20"),
    ("IDN", "INDONESIA", "INDONESIAN", "SANTOSO", "BUDI", "M", "1990-10-03", "2030-10-02"),
    ("PHL", "PHILIPPINES", "FILIPINO", "REYES", "ANGELICA MAE", "F", "1994-03-28", "2032-03-27"),
    ("IND", "INDIA", "INDIAN", "SHARMA", "PRIYA", "F", "1989-12-12", "2033-12-11"),
    ("CHN", "CHINA", "CHINESE", "WANG", "HAORAN ZHIWEI", "M", "1992-08-08", "2034-08-07"),
    ("GBR", "UNITED KINGDOM", "BRITISH CITIZEN", "TAYLOR", "OLIVER JAMES", "M", "1985-02-19", "2030-02-18"),
    ("USA", "UNITED STATES", "UNITED STATES OF AMERICA", "JOHNSON", "EMILY ROSE", "F", "1997-05-30", "2035-05-29"),
    ("AUS", "AUSTRALIA", "AUSTRALIAN", "NGUYEN", "THOMAS", "M", "1980-11-01", "2031-10-31"),
    ("JPN", "JAPAN", "JAPANESE", "TAKAHASHI", "YUKI MARIKO", "F", "1996-09-14", "2034-09-13"),
    ("D", "GERMANY", "DEUTSCH", "MUELLER", "LENA", "F", "1991-04-07", "2033-04-06"),
    # The same people as the NRICs above, with the same date of birth. Nationalities
    # deliberately differ from the real public figures who share these names.
    ("AUS", "AUSTRALIA", "AUSTRALIAN", "KIRK", "CHARLIE", "M", "1992-06-21", "2032-06-20"),
    ("D", "GERMANY", "DEUTSCH", "FLOYD", "GEORGE", "M", "1981-04-12", "2031-04-11"),
    ("JPN", "JAPAN", "JAPANESE", "NETANYAHU", "BENJAMIN", "M", "1976-09-03", "2033-09-02"),
    ("PHL", "PHILIPPINES", "FILIPINO", "SHAPIRO", "BEN", "M", "1989-02-26", "2030-02-25"),
    ("IDN", "INDONESIA", "INDONESIAN", "MBAPPE", "KILLIAN", "M", "1996-07-19", "2034-07-18"),
    ("MYS", "MALAYSIA", "MALAYSIAN", "MILLER", "PAUL", "M", "1978-11-08", "2031-11-07"),
    ("GBR", "UNITED KINGDOM", "BRITISH CITIZEN", "MAO", "ZEDONG", "M", "1969-03-22", "2030-03-21"),
    ("IND", "INDIA", "INDIAN", "XI", "JINPING", "M", "1974-08-30", "2032-08-29"),
    ("AUS", "AUSTRALIA", "AUSTRALIAN", "TRUMP", "DONALD", "M", "1982-05-16", "2035-05-15"),
    ("GBR", "UNITED KINGDOM", "BRITISH CITIZEN", "KIM", "JONG UN", "M", "1990-12-01", "2033-11-30"),
    ("IDN", "INDONESIA", "INDONESIAN", "STALIN", "JOSEPH", "M", "1977-10-27", "2031-10-26"),
    ("PHL", "PHILIPPINES", "FILIPINO", "HITLER", "ADOLF", "M", "1984-06-09", "2032-06-08"),
    ("IDN", "INDONESIA", "INDONESIAN", "ZHANG", "XUEFENG", "M", "1986-05-14", "2031-05-13"),
    ("D", "GERMANY", "DEUTSCH", "SASAKI", "MAIKA", "F", "1994-01-17", "2033-01-16"),
    ("PHL", "PHILIPPINES", "FILIPINO", "VERSTAPPEN", "MAX", "M", "1991-08-05", "2032-08-04"),
    ("IND", "INDIA", "INDIAN", "LECLERC", "CHARLES", "M", "1988-12-13", "2034-12-12"),
]


def font(name, size):
    return ImageFont.truetype(str(FONTS / name), size)


def photo_box(draw, x, y, w, h):
    draw.rectangle([x, y, x + w, y + h], fill=(215, 215, 215), outline=GREY, width=2)
    draw.text((x + w // 2, y + h // 2), "PHOTO", font=font(SANS, 22), fill=GREY, anchor="mm")


def labelled(draw, x, y, label, value, value_size=34):
    draw.text((x, y), label, font=font(SANS, 20), fill=GREY)
    draw.text((x, y + 26), value, font=font(BOLD, value_size), fill=BLACK)


def nric_number(prefix, digits):
    """S/T NRIC with its check letter (weights 2765432; T adds 4)."""
    total = sum(int(d) * w for d, w in zip(digits, [2, 7, 6, 5, 4, 3, 2]))
    total += 4 if prefix == "T" else 0
    return f"{prefix}{digits}{'JZIHGFEDCBA'[total % 11]}"


def check_digit(text):
    """ICAO 9303 check digit: weights 7, 3, 1; A-Z = 10-35; '<' = 0."""
    value = lambda c: int(c) if c.isdigit() else 0 if c == "<" else ord(c) - 55
    return str(sum(value(c) * (7, 3, 1)[i % 3] for i, c in enumerate(text)) % 10)


def yymmdd(iso):
    return iso[2:4] + iso[5:7] + iso[8:10]


def pretty(iso):
    return f"{iso[8:10]} {MONTHS[int(iso[5:7]) - 1]} {iso[0:4]}"


def mrz(code, surname, given, number, sex, dob, expiry):
    state = code.ljust(3, "<")
    names = f"{surname}<<{given}".replace(" ", "<")
    line1 = f"P<{state}{names}".ljust(44, "<")
    number = number.ljust(9, "<")
    # The optional personal-number field, filled as in ICAO's specimen: long runs of
    # '<' filler read less reliably in Textract.
    personal = f"ZE{number[1:8]}".ljust(14, "<")
    parts = [number + check_digit(number), yymmdd(dob) + check_digit(yymmdd(dob)),
             yymmdd(expiry) + check_digit(yymmdd(expiry)), personal + check_digit(personal)]
    composite = check_digit(parts[0] + parts[1] + parts[2] + parts[3])
    line2 = f"{parts[0]}{state}{parts[1]}{sex}{parts[2]}{parts[3]}{composite}"
    assert len(line1) == len(line2) == 44, (line1, line2)
    return line1, line2


def draw_nric(number, name, sex, dob, birthplace):
    img = Image.new("RGB", (1012, 638), (238, 244, 250))
    d = ImageDraw.Draw(img)
    d.text((40, 30), "REPUBLIC OF SINGAPORE", font=font(BOLD, 34), fill=(150, 20, 20))
    d.text((40, 82), "IDENTITY CARD NO.", font=font(SANS, 22), fill=GREY)
    d.text((290, 76), number, font=font(BOLD, 34), fill=BLACK)
    photo_box(d, 40, 140, 230, 290)
    labelled(d, 310, 140, "Name", name, 34 if len(name) <= 20 else 26)
    labelled(d, 310, 220, "Race", "-")
    labelled(d, 310, 300, "Date of birth", f"{dob[8:10]}-{dob[5:7]}-{dob[0:4]}")
    labelled(d, 680, 300, "Sex", sex)
    labelled(d, 310, 380, "Country/Place of birth", birthplace)
    d.text((40, 580), "SPECIMEN - NOT A REAL DOCUMENT", font=font(SANS, 20), fill=GREY)
    return img


def draw_nric_back(number, address, postal, issued):
    """The address side: barcode, unlabelled address block ending SINGAPORE <postal>, date of issue."""
    img = Image.new("RGB", (1012, 638), (238, 244, 250))
    d = ImageDraw.Draw(img)
    for i in range(60):  # a barcode-like strip, not a real encoding
        x = 40 + i * 6
        d.rectangle([x, 40, x + (2 if i % 3 else 4), 110], fill=BLACK)
    d.text((40, 120), number, font=font(MONO, 26), fill=BLACK)
    lines = [*address, f"SINGAPORE {postal}"]
    for row, text in enumerate(lines):
        d.text((40, 230 + row * 48), text, font=font(BOLD, 32), fill=BLACK)
    labelled(d, 40, 430, "Date of issue", f"{issued[8:10]}-{issued[5:7]}-{issued[0:4]}", 28)
    d.rectangle([700, 200, 940, 470], fill=(225, 225, 225), outline=GREY, width=2)
    d.text((820, 335), "THUMBPRINT", font=font(SANS, 20), fill=GREY, anchor="mm")
    d.text((40, 580), "SPECIMEN - NOT A REAL DOCUMENT", font=font(SANS, 20), fill=GREY)
    return img


def draw_passport(code, state, nationality, surname, given, number, sex, dob, expiry):
    img = Image.new("RGB", (1250, 880), (246, 242, 232))
    d = ImageDraw.Draw(img)
    d.text((40, 30), state, font=font(BOLD, 36), fill=(30, 60, 120))
    d.text((40 + d.textlength(state, font=font(BOLD, 36)) + 30, 36), "PASSPORT", font=font(BOLD, 30), fill=(30, 60, 120))
    photo_box(d, 40, 110, 280, 360)
    labelled(d, 360, 110, "Type / Code / Passport No.", f"P   {code}   {number}", 30)
    labelled(d, 360, 185, "Surname", surname, 30)
    labelled(d, 360, 260, "Given names", given, 30)
    labelled(d, 360, 335, "Nationality", nationality, 30)
    labelled(d, 360, 410, "Date of birth / Sex", f"{pretty(dob)}   {sex}", 30)
    labelled(d, 360, 485, "Date of expiry", pretty(expiry), 30)
    d.text((40, 560), "SPECIMEN - NOT A REAL DOCUMENT", font=font(SANS, 20), fill=GREY)
    d.rectangle([0, 660, 1250, 880], fill=(255, 255, 255))
    line1, line2 = mrz(code, surname, given, number, sex, dob, expiry)
    d.text((40, 690), line1, font=font(MONO, 36), fill=BLACK)
    d.text((40, 770), line2, font=font(MONO, 36), fill=BLACK)
    return img


def glare(img, boxes):
    """Washes out each box with a soft white highlight, like light off a laminated card."""
    mask = Image.new("L", img.size, 0)
    d = ImageDraw.Draw(mask)
    for box in boxes:
        d.ellipse(box, fill=255)
    mask = mask.filter(ImageFilter.GaussianBlur(8))
    return Image.composite(Image.new("RGB", img.size, (255, 255, 255)), img, mask)


def nric_for(i, dob):
    return nric_number("S" if dob < "2000" else "T", f"{dob[2:4]}{i:02d}{dob[5:7]}{dob[8]}")


def passport_number(i):
    return f"{'KEPTXAMNRBHWCUZ'[(i - 1) % 15]}{7310240 + i * 1371:07d}{'ACEGJLNQSVXYDFH'[(i - 1) % 15]}"


def clean_passport_number(i):
    """Passports 11+ skip 11-15, which the fail cases use."""
    return passport_number(i if i <= 10 else i + 5)


# Fail cases: (file name, expected outcome, function returning the image).
def ic_fails():
    wrong_letter = nric_for(11, "1990-06-15")[:-1] + "Z"
    yield ("glare-over-number-and-name", "Manual Review: glare hides the NRIC number and name",
           lambda: glare(draw_nric(nric_for(12, "1987-02-02"), "GOH KAI LUN", "M", "1987-02-02", "SINGAPORE"),
                         [(230, 40, 560, 140), (270, 140, 680, 240)]))
    yield ("blurred", "Manual Review: too blurred to read reliably",
           lambda: draw_nric(nric_for(13, "1990-10-10"), "LEE HUI MIN", "F", "1990-10-10", "SINGAPORE").filter(ImageFilter.GaussianBlur(5)))
    yield ("cropped-bottom", "Manual Review: date of birth, sex and country of birth are cut off",
           lambda: draw_nric(nric_for(14, "1986-07-07"), "YEO CHEE KEONG", "M", "1986-07-07", "SINGAPORE").crop((0, 0, 1012, 290)))
    yield ("wrong-check-letter", "Manual Review: the NRIC check letter is invalid, so the number is dropped",
           lambda: draw_nric(wrong_letter, "PRAKASH S/O MUTHU", "M", "1990-06-15", "SINGAPORE"))
    yield ("under-18", "Extracts, but confirm is rejected: client must be 18-100",
           lambda: draw_nric(nric_for(15, "2012-03-03"), "CHUA EN QI", "F", "2012-03-03", "SINGAPORE"))
    yield ("unknown-country-of-birth", "Extracts, but confirm is rejected until a listed country is chosen",
           lambda: draw_nric(nric_for(16, "1984-12-24"), "HO WEN XUAN", "F", "1984-12-24", "ATLANTIS"))


def passport_fails():
    def bad_check(img_args):
        img = draw_passport(*img_args)
        # Repaint the MRZ with the passport-number check digit changed (0 -> 5 etc.).
        line1, line2 = mrz(img_args[0], img_args[3], img_args[4], img_args[5], img_args[6], img_args[7], img_args[8])
        line2 = line2[:9] + str((int(line2[9]) + 5) % 10) + line2[10:]
        d = ImageDraw.Draw(img)
        d.rectangle([0, 660, 1250, 880], fill=(255, 255, 255))
        d.text((40, 690), line1, font=font(MONO, 36), fill=BLACK)
        d.text((40, 770), line2, font=font(MONO, 36), fill=BLACK)
        return img
    yield ("expired", "Extracts, but confirm is rejected: the passport has expired",
           lambda: draw_passport("MYS", "MALAYSIA", "MALAYSIAN", "ISMAIL", "NURUL HUDA", passport_number(11), "F", "1988-01-20", "2024-01-19"))
    yield ("wrong-mrz-check-digit", "Manual Review: the passport number fails its MRZ check digit",
           lambda: bad_check(("IDN", "INDONESIA", "INDONESIAN", "WIJAYA", "ADI", passport_number(12), "M", "1993-05-05", "2032-05-04")))
    yield ("glare-over-mrz", "Manual Review: glare hides the machine-readable lines",
           lambda: glare(draw_passport("PHL", "PHILIPPINES", "FILIPINO", "DELA CRUZ", "JOSE", passport_number(13), "M", "1989-09-09", "2031-09-08"),
                         [(60, 650, 700, 880), (600, 650, 1200, 880)]))
    yield ("blurred", "Manual Review: too blurred to read reliably",
           lambda: draw_passport("THA", "THAILAND", "THAI", "SRISAI", "NANTANA", passport_number(14), "F", "1995-11-11", "2033-11-10").filter(ImageFilter.GaussianBlur(5)))
    yield ("under-18", "Extracts, but confirm is rejected: client must be 18-100",
           lambda: draw_passport("AUS", "AUSTRALIA", "AUSTRALIAN", "BROWN", "CHLOE", passport_number(15), "F", "2011-02-14", "2031-02-13"))
    yield ("stateless-xxa", "Extracts, but confirm is rejected until a listed nationality is chosen (XXA = stateless)",
           lambda: draw_passport("XXA", "TRAVEL DOCUMENT", "STATELESS", "PETROV", "IVAN", "Z7399999", "M", "1979-07-07", "2030-07-06"))


if __name__ == "__main__":
    folders = {name: OUT / name for name in ["ic", "ic-back", "passport", "fail/ic", "fail/passport"]}
    for folder in folders.values():
        folder.mkdir(parents=True, exist_ok=True)
    readme = ["# Mock IDs for onboarding tests", "",
              "Made by `scripts/make-test-ids.py`. Specimens only. Cards 11-26 borrow public figures'",
              "names as test labels; every other detail on them is made up.", "",
              "NRICs in `ic/` extract as ExtractionReady. Passports in `passport/` extract every field",
              "correctly but currently land in Manual Review: the parser scores passport fields by the",
              "MRZ lines' Textract confidence, which the `<` filler keeps below the 90% threshold",
              "(ICAO's own specimen scores 82.55%).", "",
              "Each NRIC in `ic/` has its back (address side) in `ic-back/`, e.g. `ic-01.png` with",
              "`ic-01-back.png`. Upload it as the optional back to fill in the address and postal code.", "",
              "| File | Number | Details / expected outcome |", "|---|---|---|"]
    for i, (name, sex, dob, birthplace) in enumerate(NRICS, start=1):
        number = nric_for(i, dob)
        draw_nric(number, name, sex, dob, birthplace).save(folders["ic"] / f"ic-{i:02d}.png")
        readme.append(f"| ic/ic-{i:02d}.png | {number} | {name}, born {dob} in {birthplace.title()} |")
    for i, (address, postal, issued) in enumerate(NRIC_BACKS, start=1):
        number = nric_for(i, NRICS[i - 1][2])
        draw_nric_back(number, address, postal, issued).save(folders["ic-back"] / f"ic-{i:02d}-back.png")
        readme.append(f"| ic-back/ic-{i:02d}-back.png | {number} | {', '.join(address)}, SINGAPORE {postal} |")
    for i, (code, state, nat, surname, given, sex, dob, expiry) in enumerate(PASSPORTS, start=1):
        number = clean_passport_number(i)
        draw_passport(code, state, nat, surname, given, number, sex, dob, expiry).save(folders["passport"] / f"passport-{i:02d}.png")
        readme.append(f"| passport/passport-{i:02d}.png | {number} | {given} {surname}, {code}, expires {expiry} |")
    for kind, cases in [("ic", ic_fails()), ("passport", passport_fails())]:
        for name, outcome, make in cases:
            file = f"{kind}-{name}.png"
            make().save(folders[f"fail/{kind}"] / file)
            readme.append(f"| fail/{kind}/{file} | | {outcome} |")
    (OUT / "README.md").write_text("\n".join(readme) + "\n")
    print("\n".join(readme[4:]))
