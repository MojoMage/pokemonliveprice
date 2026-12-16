# PriceDex — what are my cards worth?

A phone web app for kids (8–14). Point the camera at a Pokémon card and it tells you which
card it is, what it costs to buy today, and — the number that matters — what you could
actually **sell** it for. Every card you scan goes into your deck with a running total.
Magic: The Gathering and Yu-Gi-Oh! cards work too.

**Open it on a phone:** https://mojomage.github.io/pokemonliveprice/

No accounts, no keys, no server: it is a static site on GitHub Pages. The deck is saved on
the device only.

## How a scan works

1. **Picture match.** The app keeps a tiny colour "fingerprint" (288 bytes) for about 20,500
   cards. A camera frame is compared against all of them in a few hundred milliseconds,
   trying many slightly shifted, scaled and tilted crops, so the card does not have to be
   lined up perfectly. This also finds exactly where the card is in the photo.
2. **Read the text, only if needed.** If the picture is not a clear winner — or the same
   artwork was printed in several sets — the bundled text reader (Tesseract) reads the name
   and the collector number (like `006/165`) from the located card, and the two kinds of
   evidence are combined.
3. **Never guess silently.** If it still is not sure, the app asks "Which one is yours?"
   instead of naming a card with confidence.
4. **Price.** Today's price is fetched live for that exact card and version.

Auto-scan adds a card as soon as it is recognised. It never adds the same card twice in a
row (the card is probably just still lying there); tap **Scan** to add a second copy.

## Where prices come from

| What you see | Source |
| --- | --- |
| Shop price (Pokémon) | TCGplayer market price — what buyers recently paid — via the free [TCGdex](https://tcgdex.dev) API, refreshed about once a day |
| Second opinion | [Cardmarket](https://www.cardmarket.com) trend price (Europe's TCGplayer), same API, converted with the day's ECB exchange rate |
| eBay | One tap to eBay's *sold* listings for the exact card, plus an estimate of what you would keep after eBay's fees and postage. See "Limits" below |
| Double-check | One tap to [PriceCharting](https://www.pricecharting.com), a price guide built from eBay sales |
| Magic | [Scryfall](https://scryfall.com) (TCGplayer and Cardmarket prices) |
| Yu-Gi-Oh! | [YGOPRODeck](https://ygoprodeck.com) (TCGplayer, eBay and Cardmarket prices) |

### The sell price

No free service publishes what shops will pay for every card, so the sell price is an
estimate built from the published buy-list policies of US card shops (checked December 2026).
Most pay about half of the TCGplayer market price in cash and about ten points more in store
credit; cheap cards go for less and "bulk" for pennies. The rule lives in one place,
`SELL_RULES` in [`js/core/price.js`](js/core/price.js):

| Card is worth | Shop pays in cash |
| --- | --- |
| under $2 | bulk: about 1¢, or 4¢ if shiny |
| $2 – $5 | about 40% |
| $5 – $20 | about 50% |
| $20 – $100 | about 55% |
| $100 and up | about 60% |

Condition changes the value before that rule is applied: like new 100%, a little worn 85%,
played a lot 70%, damaged 45%. The eBay estimate is the card's value minus eBay's 13.25% fee,
the per-order fee ($0.30 up to $10, $0.40 above) and postage ($1 envelope up to $20, $4.75
tracked above).

## Limits worth knowing

- **eBay sold prices are not fetched live.** eBay only gives sold-price data to approved
  partners and blocks automated reading, and its free API (current listings only) cannot be
  called from a web page without a secret key on a server. The app links straight to the sold
  listings and shows an after-fees estimate instead. Yu-Gi-Oh! is the exception: its data
  source includes an eBay price.
- About 900 of the 21,400 Pokémon cards have no picture available anywhere free, so they are
  recognised from their printed text only (slower, and more likely to ask "which one?").
- Prices are for ungraded cards. Graded slabs, misprints and 1st-edition stamps can be worth
  far more than the app shows.
- Glare on shiny cards, sleeves and very dim rooms make scanning harder. Tilting the card or
  using the Light button helps.

## Project layout

```
index.html, css/app.css      the app's screens and styling
js/app.js                    wires camera, scanning, prices and deck to the screen
js/recognizer.js             scan pipeline: picture match -> text reading -> decision
js/visual.worker.js          runs picture matching off the main thread
js/ocr.js                    text reading (Tesseract.js, bundled in vendor/)
js/camera.js, js/api.js      camera access; live price lookups
js/core/                     pure logic, fully unit-tested
  visual.js                  fingerprints and the picture search
  parse.js, text.js          making sense of messy OCR text
  match.js                   combines picture + text evidence; typed search
  price.js, deck.js          price maths; the deck and its totals
data/                        card list and fingerprints (rebuilt automatically)
scripts/                     builders that produce data/ and vendor/
tests/unit, tests/e2e        tests
```

## Tests

```bash
npm test                 # 69 unit tests, no dependencies needed
npm install              # once, for the browser tests
npm run test:e2e         # the whole app in a phone-sized Chrome with a fake camera
npm run test:live        # play-test against real card pictures and live prices
```

The browser tests feed Chrome a "camera" video of a card redrawn from its fingerprint, so
the real camera path is exercised without keeping any card scans in the repository. The
live suite downloads real card pictures, also roughs them up like phone photos (tilted,
dim, blurry, glare, off-centre), and checks that live prices are present, recent and
sensible. All three run on every push (`.github/workflows/test.yml`).

## Keeping the card list fresh

`.github/workflows/refresh-data.yml` runs twice a week. It rebuilds the card list from
TCGdex and fingerprints any new cards, so new sets show up on their own. Prices are never
stored in the repository.

## Credits and legal

Card data and prices: TCGdex, Scryfall, YGOPRODeck, with fallback card pictures from the
Pokémon TCG API. Text reading: Tesseract.js (Apache-2.0). Exchange rate: Frankfurter (ECB).

PriceDex is an unofficial fan-made tool. It is not affiliated with, sponsored or endorsed by
Nintendo, Creatures, GAME FREAK, The Pokémon Company, Wizards of the Coast, Konami,
TCGplayer, Cardmarket or eBay. Pokémon and all card names and images are trademarks and
copyrights of their respective owners. Tagg the price-tag mascot and the app's artwork are
original.
