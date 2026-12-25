/** The phone app's code reader: QR codes, and supermarket products by their barcode. */
export const scan = {
  title: "Scan",
  lede: "Read a QR code safely, or a product's barcode to see what ANVISA's label rule says about it.",
  camera: {
    product: "Scan a product",
    qr: "Scan a QR code",
    onlyApp: "The camera works in the Zetta phone app. Here you can type a product's number.",
    oldApp: "This version of the app cannot scan here. Update the Zetta app.",
    unavailable: "The camera is not available. Allow it in the phone's settings.",
  },
  qr: {
    result: "What the QR code says",
    goesTo: "This link goes to",
    text: "This is text. Zetta does not open it.",
    open: "Open in the browser",
    copy: "Copy",
    copied: "Copied",
    copyFailed: "Could not copy.",
    notEncrypted: "The link is not encrypted (http). Do not type a password or a card there.",
    lookalike:
      "The site's name has accents or letters of another alphabet, which can imitate a site you know. Check it before you open it.",
    ipAddress: "The link goes to a number, not to a site's name. Open it only if you know it.",
    credentials:
      "Zetta does not open this link: it hides the real site behind another name, a common trick.",
    signIn:
      "This is a Zetta sign-in code. If it is yours, scan it from the list of servers. Someone else's code would sign you in to their account.",
  },
  product: {
    number: "Number under the barcode",
    lookUp: "Look up",
    badCode: "That is not a product's number. Check the digits, or scan it again.",
    storeCode:
      "The shop made this code for its own goods, such as weighed cheese or bread. There is nothing to look up: read its label.",
    notFound: "Nobody has added {{code}} to the product database yet. Read the pack.",
    busy: "The product database is busy. Try again in a minute.",
    unreachable: "The product database did not answer. Try again in a moment.",
    noName: "Product with no name",
    notFood: "This is not a food, so the nutrition label rule is not about it.",
  },
  label: {
    title: "ANVISA front label",
    rule: "Rule: IN 75/2020",
  },
  seal: {
    applies: "A food at or over a limit must carry the magnifying glass with “ALTO EM” (high in).",
    exempt:
      "ANVISA does not allow the “ALTO EM” (high in) seal on this kind of food, whatever it holds. The amounts still count.",
    depends:
      "This kind of food carries the “ALTO EM” (high in) seal only if sugar, fat or sodium was added to it. Check the pack.",
  },
  verdict: { high: "High", below: "Below", unknown: "Not known" },
  value: {
    ofLimit: "{{value}} (limit {{limit}})",
    unknown: "No reliable amount: read the pack.",
  },
  per: { solid: "Amounts per 100 g.", liquid: "Amounts per 100 ml." },
  nutrient: {
    addedSugars: "Added sugar",
    saturatedFat: "Saturated fat",
    sodium: "Sodium",
    energy: "Energy",
    carbohydrates: "Carbohydrates",
    sugars: "Total sugar",
    fat: "Total fat",
    protein: "Protein",
    fiber: "Fibre",
  },
  allergens: {
    title: "Allergens",
    contains: "Contains:",
    mayContain: "May contain:",
    check: "Others may be missing here. If you have an allergy, read the pack.",
    none: "Nobody recorded allergens for this product. That does not mean it has none: read the pack.",
  },
  allergen: {
    gluten: "gluten",
    milk: "milk",
    eggs: "eggs",
    nuts: "tree nuts",
    peanuts: "peanuts",
    soybeans: "soy",
    fish: "fish",
    crustaceans: "crustaceans",
    molluscs: "molluscs",
    sesame: "sesame",
    celery: "celery",
    mustard: "mustard",
    lupin: "lupin",
    sulphites: "sulphites",
  },
  facts: {
    title: "Nutrition and ingredients",
    ingredients: "Ingredients:",
    additives: "Additives:",
  },
  source: {
    pack: "The pack is what counts. This comes from an open database that anyone can edit:",
    openFoodFacts: "Open Food Facts",
    updated: "(updated {{when}})",
    irregular: "Zetta does not check recalls or bans. Look the brand up at",
    irregularLink: "ANVISA, irregular products",
  },
} as const;
