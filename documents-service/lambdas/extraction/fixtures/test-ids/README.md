# Mock IDs for onboarding tests

Made by `scripts/make-test-ids.py`. Specimens only: no real person's details.

NRICs in `ic/` extract as ExtractionReady. Passports in `passport/` extract every field
correctly but currently land in Manual Review: the parser scores passport fields by the
MRZ lines' Textract confidence, which the `<` filler keeps below the 90% threshold
(ICAO's own specimen scores 82.55%).

| File | Number | Details / expected outcome |
|---|---|---|
| ic/ic-01.png | S8801031J | LIM WEI JIE, born 1988-03-14 in Singapore |
| ic/ic-02.png | S9502070D | NUR AISYAH BINTE RAHMAN, born 1995-07-02 in Singapore |
| ic/ic-03.png | S7903112G | RAJ KUMAR S/O SUBRAMANIAM, born 1979-11-23 in India |
| ic/ic-04.png | S9104013A | CHEN XIAO LING, born 1991-01-30 in China |
| ic/ic-05.png | S8505090G | SITI HAJAR BINTE OSMAN, born 1985-09-09 in Malaysia |
| ic/ic-06.png | S7206051B | ONG BOON KIAT, born 1972-05-18 in Singapore |
| ic/ic-07.png | S9307120D | MARIA CLARA SANTOS, born 1993-12-05 in Philippines |
| ic/ic-08.png | T0008042F | TAN JUN HAO, born 2000-04-27 in Singapore |
| ic/ic-09.png | S8309081B | KAVITHA D/O RAMASAMY, born 1983-08-16 in Singapore |
| ic/ic-10.png | S9810021J | NGUYEN VAN MINH, born 1998-02-11 in Vietnam |
| passport/passport-01.png | K7311611A | AHMAD FAIZAL HASSAN, MYS, expires 2031-06-20 |
| passport/passport-02.png | E7312982C | BUDI SANTOSO, IDN, expires 2030-10-02 |
| passport/passport-03.png | P7314353E | ANGELICA MAE REYES, PHL, expires 2032-03-27 |
| passport/passport-04.png | T7315724G | PRIYA SHARMA, IND, expires 2033-12-11 |
| passport/passport-05.png | X7317095J | HAORAN ZHIWEI WANG, CHN, expires 2034-08-07 |
| passport/passport-06.png | A7318466L | OLIVER JAMES TAYLOR, GBR, expires 2030-02-18 |
| passport/passport-07.png | M7319837N | EMILY ROSE JOHNSON, USA, expires 2035-05-29 |
| passport/passport-08.png | N7321208Q | THOMAS NGUYEN, AUS, expires 2031-10-31 |
| passport/passport-09.png | R7322579S | YUKI MARIKO TAKAHASHI, JPN, expires 2034-09-13 |
| passport/passport-10.png | B7323950V | LENA MUELLER, D, expires 2033-04-06 |
| fail/ic/ic-glare-over-number-and-name.png | | Manual Review: glare hides the NRIC number and name |
| fail/ic/ic-blurred.png | | Manual Review: too blurred to read reliably |
| fail/ic/ic-cropped-bottom.png | | Manual Review: date of birth, sex and country of birth are cut off |
| fail/ic/ic-wrong-check-letter.png | | Manual Review: the NRIC check letter is invalid, so the number is dropped |
| fail/ic/ic-under-18.png | | Extracts, but confirm is rejected: client must be 18-100 |
| fail/ic/ic-unknown-country-of-birth.png | | Extracts, but confirm is rejected until a listed country is chosen |
| fail/passport/passport-expired.png | | Extracts, but confirm is rejected: the passport has expired |
| fail/passport/passport-wrong-mrz-check-digit.png | | Manual Review: the passport number fails its MRZ check digit |
| fail/passport/passport-glare-over-mrz.png | | Manual Review: glare hides the machine-readable lines |
| fail/passport/passport-blurred.png | | Manual Review: too blurred to read reliably |
| fail/passport/passport-under-18.png | | Extracts, but confirm is rejected: client must be 18-100 |
| fail/passport/passport-stateless-xxa.png | | Extracts, but confirm is rejected until a listed nationality is chosen (XXA = stateless) |
