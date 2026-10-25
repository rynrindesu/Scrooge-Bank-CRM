"""Draws a batch of mock NRICs and passports for trying client onboarding by hand.

Each card is a different made-up person with its own identity number, so the same
local database can onboard all of them without deleting clients in between.
NRIC numbers carry a valid check letter and passports a valid MRZ (check digits
included), so extraction reads them like real documents. Passport nationalities
are real ICAO codes (including Germany's "D") to exercise the country list.
Every card says SPECIMEN; none shows a real person's details.

Run (needs Python 3 + Pillow) from this Lambda's folder:
  python3 scripts/make-test-ids.py
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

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
]

# ICAO code, state name, nationality word, surname, given names, sex, date of birth, expiry.
PASSPORTS = [
    ("MYS", "MALAYSIA", "MALAYSIAN", "HASSAN", "AHMAD FAIZAL", "M", "1987-06-21", "2031-06-20"),
    ("IDN", "INDONESIA", "INDONESIAN", "SANTOSO", "BUDI", "M", "1990-10-03", "2030-10-02"),
    ("PHL", "PHILIPPINES", "FILIPINO", "REYES", "ANGELICA MAE", "F", "1994-03-28", "2032-03-27"),
    ("IND", "INDIA", "INDIAN", "SHARMA", "PRIYA", "F", "1989-12-12", "2033-12-11"),
    ("CHN", "CHINA", "CHINESE", "WANG", "HAO", "M", "1992-08-08", "2034-08-07"),
    ("GBR", "UNITED KINGDOM", "BRITISH CITIZEN", "TAYLOR", "OLIVER JAMES", "M", "1985-02-19", "2030-02-18"),
    ("USA", "UNITED STATES", "UNITED STATES OF AMERICA", "JOHNSON", "EMILY ROSE", "F", "1997-05-30", "2035-05-29"),
    ("AUS", "AUSTRALIA", "AUSTRALIAN", "NGUYEN", "THOMAS", "M", "1980-11-01", "2031-10-31"),
    ("JPN", "JAPAN", "JAPANESE", "SATO", "YUKI", "F", "1996-09-14", "2034-09-13"),
    ("D", "GERMANY", "DEUTSCH", "MUELLER", "LENA", "F", "1991-04-07", "2033-04-06"),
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
    personal = "<" * 14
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


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    print(f"{'file':<16} {'number':<10} name")
    for i, (name, sex, dob, birthplace) in enumerate(NRICS, start=1):
        number = nric_number("S" if dob < "2000" else "T", f"{dob[2:4]}{i:02d}{dob[5:7]}{dob[8]}")
        draw_nric(number, name, sex, dob, birthplace).save(OUT / f"nric-{i:02d}.png")
        print(f"nric-{i:02d}.png     {number:<10} {name}, born {dob} in {birthplace}")
    for i, (code, state, nat, surname, given, sex, dob, expiry) in enumerate(PASSPORTS, start=1):
        number = f"{'KEPTXAMNRB'[i - 1]}{7310240 + i * 1371:07d}{'ACEGJLNQSV'[i - 1]}"
        draw_passport(code, state, nat, surname, given, number, sex, dob, expiry).save(OUT / f"passport-{i:02d}.png")
        print(f"passport-{i:02d}.png {number:<10} {given} {surname}, {code}, expires {expiry}")
    print(f"Wrote {len(NRICS) + len(PASSPORTS)} images to {OUT}")
