# Mock IDs for onboarding tests

Made by `scripts/make-test-ids.py`. Specimens only. Cards 11-26 borrow public figures'
names as test labels; every other detail on them is made up.

NRICs in `ic/` and passports in `passport/` extract as ExtractionReady. Textract can skip
MRZ lines on these images, so passports confirm the MRZ against the printed page and use
AnalyzeID as a second read (see `src/parser.js`). A lone "M" scores about 89.84% as a line,
and some name lines score below 90%, so NRICs confirm both with a direct Textract query.

Each NRIC in `ic/` has its back (address side) in `ic-back/`, e.g. `ic-01.png` with
`ic-01-back.png`. Upload it as the optional back to fill in the address and postal code.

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
| ic/ic-11.png | S9211062A | CHARLIE KIRK, born 1992-06-21 in Singapore |
| ic/ic-12.png | S8112041B | GEORGE FLOYD, born 1981-04-12 in Singapore |
| ic/ic-13.png | S7613090F | BENJAMIN NETANYAHU, born 1976-09-03 in Malaysia |
| ic/ic-14.png | S8914022F | BEN SHAPIRO, born 1989-02-26 in Singapore |
| ic/ic-15.png | S9615071G | KILLIAN MBAPPE, born 1996-07-19 in Singapore |
| ic/ic-16.png | S7816110H | PAUL MILLER, born 1978-11-08 in Philippines |
| ic/ic-17.png | S6917032C | MAO ZEDONG, born 1969-03-22 in Singapore |
| ic/ic-18.png | S7418083C | XI JINPING, born 1974-08-30 in Malaysia |
| ic/ic-19.png | S8219051A | DONALD TRUMP, born 1982-05-16 in Singapore |
| ic/ic-20.png | S9020120D | KIM JONG UN, born 1990-12-01 in Singapore |
| ic/ic-21.png | S7721102J | JOSEPH STALIN, born 1977-10-27 in Singapore |
| ic/ic-22.png | S8422060D | ADOLF HITLER, born 1984-06-09 in Singapore |
| ic/ic-23.png | S8623051H | ZHANG XUEFENG, born 1986-05-14 in Singapore |
| ic/ic-24.png | S9424011E | SASAKI MAIKA, born 1994-01-17 in Malaysia |
| ic/ic-25.png | S9125080B | MAX VERSTAPPEN, born 1991-08-05 in Singapore |
| ic/ic-26.png | S8826121F | CHARLES LECLERC, born 1988-12-13 in Philippines |
| ic-back/ic-01-back.png | S8801031J | BLK 101 SAMPLE AVENUE 1, #03-12, SINGAPORE 560101 |
| ic-back/ic-02-back.png | S9502070D | BLK 22 MODEL ROAD, #11-205, SINGAPORE 310022 |
| ic-back/ic-03-back.png | S7903112G | 15 EXAMPLE GARDENS, SINGAPORE 289015 |
| ic-back/ic-04-back.png | S9104013A | BLK 456 MOCK STREET 41, #07-88, SINGAPORE 520456 |
| ic-back/ic-05-back.png | S8505090G | BLK 7 TESTING CRESCENT, #02-07, SINGAPORE 760007 |
| ic-back/ic-06-back.png | S7206051B | 38 PLACEHOLDER LANE, SINGAPORE 456038 |
| ic-back/ic-07-back.png | S9307120D | BLK 210 DEMO DRIVE 3, #15-321, SINGAPORE 640210 |
| ic-back/ic-08-back.png | T0008042F | BLK 88 FICTION WALK, #09-14, SINGAPORE 820088 |
| ic-back/ic-09-back.png | S8309081B | BLK 333 SAMPLE RISE, #05-56, SINGAPORE 680333 |
| ic-back/ic-10-back.png | S9810021J | 9 PROTOTYPE PARK VIEW, UNIT 12, SINGAPORE 598009 |
| ic-back/ic-11-back.png | S9211062A | BLK 77 SAMPLE CLOSE, #06-19, SINGAPORE 530077 |
| ic-back/ic-12-back.png | S8112041B | BLK 12 MODEL CRESCENT, #04-31, SINGAPORE 510012 |
| ic-back/ic-13-back.png | S7613090F | 27 EXAMPLE TERRACE, SINGAPORE 467027 |
| ic-back/ic-14-back.png | S8914022F | BLK 305 MOCK AVENUE 6, #10-142, SINGAPORE 460305 |
| ic-back/ic-15-back.png | S9615071G | BLK 64 TESTING DRIVE, #08-09, SINGAPORE 650064 |
| ic-back/ic-16-back.png | S7816110H | BLK 518 DEMO STREET 2, #12-77, SINGAPORE 730518 |
| ic-back/ic-17-back.png | S6917032C | 51 PLACEHOLDER WALK, SINGAPORE 279051 |
| ic-back/ic-18-back.png | S7418083C | BLK 149 FICTION ROAD, #03-226, SINGAPORE 380149 |
| ic-back/ic-19-back.png | S8219051A | BLK 90 SAMPLE PARK, #14-05, SINGAPORE 570090 |
| ic-back/ic-20-back.png | S9020120D | BLK 233 PROTOTYPE LINK, #06-48, SINGAPORE 750233 |
| ic-back/ic-21-back.png | S7721102J | BLK 41 EXAMPLE RISE, #09-63, SINGAPORE 540041 |
| ic-back/ic-22-back.png | S8422060D | BLK 176 MOCK WALK, #05-110, SINGAPORE 610176 |
| ic-back/ic-23-back.png | S8623051H | BLK 268 SAMPLE LINK, #07-34, SINGAPORE 550268 |
| ic-back/ic-24-back.png | S9424011E | BLK 83 MODEL WALK, #13-120, SINGAPORE 520083 |
| ic-back/ic-25-back.png | S9125080B | 62 EXAMPLE PARK, SINGAPORE 488062 |
| ic-back/ic-26-back.png | S8826121F | BLK 427 DEMO ROAD, #02-58, SINGAPORE 680427 |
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
| passport/passport-11.png | K7332176A | CHARLIE KIRK, AUS, expires 2032-06-20 |
| passport/passport-12.png | E7333547C | GEORGE FLOYD, D, expires 2031-04-11 |
| passport/passport-13.png | P7334918E | BENJAMIN NETANYAHU, JPN, expires 2033-09-02 |
| passport/passport-14.png | T7336289G | BEN SHAPIRO, PHL, expires 2030-02-25 |
| passport/passport-15.png | X7337660J | KILLIAN MBAPPE, IDN, expires 2034-07-18 |
| passport/passport-16.png | A7339031L | PAUL MILLER, MYS, expires 2031-11-07 |
| passport/passport-17.png | M7340402N | ZEDONG MAO, GBR, expires 2030-03-21 |
| passport/passport-18.png | N7341773Q | JINPING XI, IND, expires 2032-08-29 |
| passport/passport-19.png | R7343144S | DONALD TRUMP, AUS, expires 2035-05-15 |
| passport/passport-20.png | B7344515V | JONG UN KIM, GBR, expires 2033-11-30 |
| passport/passport-21.png | H7345886X | JOSEPH STALIN, IDN, expires 2031-10-26 |
| passport/passport-22.png | W7347257Y | ADOLF HITLER, PHL, expires 2032-06-08 |
| passport/passport-23.png | C7348628D | XUEFENG ZHANG, IDN, expires 2031-05-13 |
| passport/passport-24.png | U7349999F | MAIKA SASAKI, D, expires 2033-01-16 |
| passport/passport-25.png | Z7351370H | MAX VERSTAPPEN, PHL, expires 2032-08-04 |
| passport/passport-26.png | K7352741A | CHARLES LECLERC, IND, expires 2034-12-12 |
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
