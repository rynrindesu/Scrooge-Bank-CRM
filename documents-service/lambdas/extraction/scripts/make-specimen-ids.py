"""Draws the fake ID images used as test fixtures for the crm-extraction Lambda.

Never use real NRICs or passports in fixtures. These images contain only:
  - NRIC: placeholder details (TAN AH KOW, S1234567D, the textbook example number)
  - Passport: ICAO Doc 9303's specimen holder and number (ERIKSSON ANNA MARIA, L898902C3),
    issued by a real country (Sweden, "SWE") so the nationality is on the country list

Variants for testing the extraction path:
  - nric-specimen-sideways.png: the NRIC turned 90 degrees (should still extract)
  - passport-specimen-upside-down.png: the passport turned 180 degrees (should still extract)
  - nric-specimen-glare.png: glare over the ID number and name (should go to ManualReview)
Back of the NRIC (address side), read with the front when the agent uploads it:
  - nric-specimen-back.png: the address block (address + postal code should extract)
  - nric-specimen-back-sideways.png: the back turned 90 degrees (should still extract)
  - nric-specimen-back-glare.png: glare over the postal code line (no address extracted)

Regenerate (needs Python 3 + Pillow) from this Lambda's folder:
  python3 scripts/make-specimen-ids.py
Then capture their Textract responses with scripts/capture-textract-fixture.js.
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

OUT = Path(__file__).resolve().parent.parent / "fixtures" / "images"
FONTS = Path("/usr/share/fonts/truetype/dejavu")


def font(name, size):
    return ImageFont.truetype(str(FONTS / name), size)


SANS, BOLD, MONO = "DejaVuSans.ttf", "DejaVuSans-Bold.ttf", "DejaVuSansMono.ttf"
GREY, BLACK = (110, 110, 110), (15, 15, 15)


def photo_box(draw, x, y, w, h):
    draw.rectangle([x, y, x + w, y + h], fill=(215, 215, 215), outline=GREY, width=2)
    draw.text((x + w // 2, y + h // 2), "PHOTO", font=font(SANS, 22), fill=GREY, anchor="mm")


def labelled(draw, x, y, label, value, value_size=34):
    draw.text((x, y), label, font=font(SANS, 20), fill=GREY)
    draw.text((x, y + 26), value, font=font(BOLD, value_size), fill=BLACK)


def nric():
    img = Image.new("RGB", (1012, 638), (238, 244, 250))
    d = ImageDraw.Draw(img)
    d.text((40, 30), "REPUBLIC OF SINGAPORE", font=font(BOLD, 34), fill=(150, 20, 20))
    d.text((40, 82), "IDENTITY CARD NO.", font=font(SANS, 22), fill=GREY)
    d.text((290, 76), "S1234567D", font=font(BOLD, 34), fill=BLACK)
    photo_box(d, 40, 140, 230, 290)
    labelled(d, 310, 140, "Name", "TAN AH KOW")
    labelled(d, 310, 220, "Race", "CHINESE")
    labelled(d, 310, 300, "Date of birth", "01-01-1990")
    labelled(d, 680, 300, "Sex", "M")
    labelled(d, 310, 380, "Country/Place of birth", "SINGAPORE")
    d.text((40, 580), "SPECIMEN - NOT A REAL DOCUMENT", font=font(SANS, 20), fill=GREY)
    return img


# ICAO Doc 9303 Part 4 specimen TD3 machine-readable zone, with the fictional state "UTO"
# replaced by "SWE". No check digit covers the issuing state or nationality, so they all still hold.
MRZ = (
    "P<SWEERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<",
    "L898902C36SWE7408122F1204159ZE184226B<<<<<10",
)


def passport():
    img = Image.new("RGB", (1250, 880), (246, 242, 232))
    d = ImageDraw.Draw(img)
    d.text((40, 30), "SWEDEN", font=font(BOLD, 36), fill=(30, 60, 120))
    d.text((300, 36), "PASSPORT", font=font(BOLD, 30), fill=(30, 60, 120))
    photo_box(d, 40, 110, 280, 360)
    labelled(d, 360, 110, "Type / Code / Passport No.", "P   SWE   L898902C3", 30)
    labelled(d, 360, 185, "Surname", "ERIKSSON", 30)
    labelled(d, 360, 260, "Given names", "ANNA MARIA", 30)
    labelled(d, 360, 335, "Nationality", "SWEDISH", 30)
    labelled(d, 360, 410, "Date of birth / Sex", "12 AUG 1974   F", 30)
    labelled(d, 360, 485, "Date of expiry", "15 APR 2012", 30)
    d.text((40, 560), "SPECIMEN - NOT A REAL DOCUMENT", font=font(SANS, 20), fill=GREY)
    mrz_font = font(MONO, 36)
    d.rectangle([0, 660, 1250, 880], fill=(255, 255, 255))
    d.text((40, 690), MRZ[0], font=mrz_font, fill=BLACK)
    d.text((40, 770), MRZ[1], font=mrz_font, fill=BLACK)
    return img


def nric_back():
    """The back of the NRIC: barcode, unlabelled address block, date of issue, thumbprint."""
    img = Image.new("RGB", (1012, 638), (238, 244, 250))
    d = ImageDraw.Draw(img)
    for i in range(60):  # a barcode-like strip, not a real encoding
        x = 40 + i * 6
        d.rectangle([x, 40, x + (2 if i % 3 else 4), 110], fill=BLACK)
    d.text((40, 120), "S1234567D", font=font(MONO, 26), fill=BLACK)
    d.text((40, 230), "BLK 123 EXAMPLE AVENUE 4", font=font(BOLD, 32), fill=BLACK)
    d.text((40, 278), "#05-67", font=font(BOLD, 32), fill=BLACK)
    d.text((40, 326), "SINGAPORE 123456", font=font(BOLD, 32), fill=BLACK)
    labelled(d, 40, 430, "Date of issue", "01-01-2010", 28)
    d.rectangle([700, 200, 940, 470], fill=(225, 225, 225), outline=GREY, width=2)
    d.text((820, 335), "THUMBPRINT", font=font(SANS, 20), fill=GREY, anchor="mm")
    d.text((40, 580), "SPECIMEN - NOT A REAL DOCUMENT", font=font(SANS, 20), fill=GREY)
    return img


def glare(img, boxes):
    """Washes out each box with a soft white highlight, like light reflecting off a card."""
    mask = Image.new("L", img.size, 0)
    d = ImageDraw.Draw(mask)
    for box in boxes:
        d.ellipse(box, fill=255)
    mask = mask.filter(ImageFilter.GaussianBlur(8))
    return Image.composite(Image.new("RGB", img.size, (255, 255, 255)), img, mask)


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    card = nric()
    card.save(OUT / "nric-specimen-front.png")
    card.rotate(90, expand=True).save(OUT / "nric-specimen-sideways.png")
    glare(card, [(230, 40, 560, 140), (270, 140, 680, 240)]).save(OUT / "nric-specimen-glare.png")
    back = nric_back()
    back.save(OUT / "nric-specimen-back.png")
    back.rotate(90, expand=True).save(OUT / "nric-specimen-back-sideways.png")
    glare(back, [(20, 300, 420, 380)]).save(OUT / "nric-specimen-back-glare.png")
    book = passport()
    book.save(OUT / "passport-specimen.png")
    book.rotate(180).save(OUT / "passport-specimen-upside-down.png")
    print(f"Wrote images to {OUT}")
