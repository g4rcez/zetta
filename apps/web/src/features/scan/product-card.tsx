import { Alert } from "@g4rcez/components/alert";
import { CheckCircleIcon, MagnifyingGlassIcon, QuestionIcon } from "@phosphor-icons/react";
import type { LabelLine, LabelNutrient, LabelVerdict, Product } from "@zetta/core/product-label";

import { useTimeFormat } from "@/features/preferences/preferences";
import { formatDateTime } from "@/features/preferences/time-format";
import { intlLocale, useTranslation } from "@/i18n";
import { card } from "../shared/ui";

const NUTRIENT_KEY = {
  added_sugars: "scan:nutrient.addedSugars",
  saturated_fat: "scan:nutrient.saturatedFat",
  sodium: "scan:nutrient.sodium",
} as const satisfies Record<LabelNutrient, string>;
const VERDICT = {
  high: { key: "scan:verdict.high", Icon: MagnifyingGlassIcon, className: "text-destructive" },
  below: { key: "scan:verdict.below", Icon: CheckCircleIcon, className: "text-success" },
  unknown: { key: "scan:verdict.unknown", Icon: QuestionIcon, className: "text-muted-foreground" },
} as const satisfies Record<LabelVerdict, object>;
const SEAL_KEY = {
  applies: "scan:seal.applies",
  exempt: "scan:seal.exempt",
  depends: "scan:seal.depends",
} as const;
/** The allergens the database names in its own words. Any other shows as it was written. */
const ALLERGEN_KEY = {
  gluten: "scan:allergen.gluten",
  milk: "scan:allergen.milk",
  eggs: "scan:allergen.eggs",
  nuts: "scan:allergen.nuts",
  peanuts: "scan:allergen.peanuts",
  soybeans: "scan:allergen.soybeans",
  fish: "scan:allergen.fish",
  crustaceans: "scan:allergen.crustaceans",
  molluscs: "scan:allergen.molluscs",
  "sesame seeds": "scan:allergen.sesame",
  celery: "scan:allergen.celery",
  mustard: "scan:allergen.mustard",
  lupin: "scan:allergen.lupin",
  "sulphur dioxide and sulphites": "scan:allergen.sulphites",
} as const;
const isKnownAllergen = (name: string): name is keyof typeof ALLERGEN_KEY =>
  Object.hasOwn(ALLERGEN_KEY, name);
const FACTS = [
  { id: "energyKcal", key: "scan:nutrient.energy", unit: "kcal" },
  { id: "carbohydrates", key: "scan:nutrient.carbohydrates", unit: "g" },
  { id: "sugars", key: "scan:nutrient.sugars", unit: "g" },
  { id: "fat", key: "scan:nutrient.fat", unit: "g" },
  { id: "protein", key: "scan:nutrient.protein", unit: "g" },
  { id: "fiber", key: "scan:nutrient.fiber", unit: "g" },
] as const;

const RULE =
  "https://anvisalegis.datalegis.net/action/ActionDatalegis.php?acao=abrirTextoAto&tipo=INM&numeroAto=00000075&seqAto=000&valorAno=2020&orgao=DC/ANVISA/MS&cod_menu=9434&cod_modulo=310&pesquisa=true";
const IRREGULAR =
  "https://www.gov.br/anvisa/pt-br/assuntos/fiscalizacao-e-monitoramento/produtos-irregulares";

const amount = (value: number, unit: string) =>
  `${value.toLocaleString(intlLocale(), { maximumFractionDigits: 1 })} ${unit}`;

function OutLink({ href, children }: { href: string; children: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="font-medium underline underline-offset-2"
    >
      {children}
    </a>
  );
}

function LabelRow({ line }: { line: LabelLine }) {
  const { t } = useTranslation(["scan"]);
  const { key, Icon, className } = VERDICT[line.verdict];
  const unit = line.nutrient === "sodium" ? "mg" : "g";
  return (
    <li className="flex items-start gap-3 py-2.5">
      <Icon aria-hidden="true" weight="bold" className={`mt-0.5 size-5 shrink-0 ${className}`} />
      <span className="min-w-0 flex-1">
        <span className="font-medium">{t(NUTRIENT_KEY[line.nutrient])}</span>
        <span className="block text-muted-foreground">
          {line.value === null
            ? t("value.unknown")
            : line.limit === null
              ? amount(line.value, unit)
              : t("value.ofLimit", {
                  value: amount(line.value, unit),
                  limit: amount(line.limit, unit),
                })}
        </span>
      </span>
      <span className={`shrink-0 font-medium ${className}`}>{t(key)}</span>
    </li>
  );
}

function AllergenLine({ label, names }: { label: string; names: string[] }) {
  const { t } = useTranslation(["scan"]);
  if (!names.length) return null;
  return (
    <p>
      <span className="font-medium">{label}</span>{" "}
      {names.map((name) => (isKnownAllergen(name) ? t(ALLERGEN_KEY[name]) : name)).join(", ")}
    </p>
  );
}

/** A product read by its barcode, with what ANVISA's front-label rule says about it. What is not known is said, never read as good. */
export function ProductCard({ product }: { product: Product }) {
  const { t } = useTranslation(["scan"]);
  const format = useTimeFormat();
  const { label } = product;
  const facts = FACTS.filter((fact) => product.nutrition[fact.id] !== null);
  const per = t(product.form === "liquid" ? "per.liquid" : "per.solid");
  return (
    <article aria-label={product.name ?? product.gtin} className="space-y-4">
      <header>
        <h2 className="text-xl text-balance">{product.name ?? t("product.noName")}</h2>
        <p className="text-sm text-muted-foreground">
          {[product.brand, product.quantity, product.gtin].filter(Boolean).join(" · ")}
        </p>
      </header>

      {label ? (
        <section aria-labelledby="scan-label" className={card}>
          <h3 id="scan-label" className="text-base font-medium">
            {t("label.title")}
          </h3>
          <p className="text-pretty text-muted-foreground">{t(SEAL_KEY[label.seal])}</p>
          <ul className="mt-2 divide-y">
            {label.lines.map((line) => (
              <LabelRow key={line.nutrient} line={line} />
            ))}
          </ul>
          <p className="mt-1 text-xs text-muted-foreground">
            {per} <OutLink href={RULE}>{t("label.rule")}</OutLink>
          </p>
        </section>
      ) : (
        <Alert theme="info">{t("product.notFood")}</Alert>
      )}

      {product.kind === "food" && (
        <section aria-labelledby="scan-allergens" className={`${card} space-y-1`}>
          <h3 id="scan-allergens" className="text-base font-medium">
            {t("allergens.title")}
          </h3>
          <AllergenLine label={t("allergens.contains")} names={product.allergens} />
          <AllergenLine label={t("allergens.mayContain")} names={product.traces} />
          <p className="text-pretty text-muted-foreground">
            {product.allergens.length || product.traces.length
              ? t("allergens.check")
              : t("allergens.none")}
          </p>
        </section>
      )}

      {(facts.length > 0 || product.ingredients || product.additives.length > 0) && (
        <section aria-labelledby="scan-facts" className={`${card} space-y-3`}>
          <h3 id="scan-facts" className="text-base font-medium">
            {t("facts.title")}
          </h3>
          {facts.length > 0 && (
            <>
              <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
                {facts.map((fact) => (
                  <div key={fact.id} className="contents">
                    <dt>{t(fact.key)}</dt>
                    <dd className="text-right tabular-nums">
                      {amount(product.nutrition[fact.id]!, fact.unit)}
                    </dd>
                  </div>
                ))}
              </dl>
              <p className="text-xs text-muted-foreground">{per}</p>
            </>
          )}
          {product.ingredients && (
            <p className="break-words">
              <span className="font-medium">{t("facts.ingredients")}</span> {product.ingredients}
            </p>
          )}
          {product.additives.length > 0 && (
            <p>
              <span className="font-medium">{t("facts.additives")}</span>{" "}
              {product.additives.map((code) => `INS ${code}`).join(", ")}
            </p>
          )}
        </section>
      )}

      <footer className="space-y-1 text-xs text-pretty text-muted-foreground">
        <p>
          {t("source.pack")}{" "}
          <OutLink href={product.source.url}>{t("source.openFoodFacts")}</OutLink>
          {product.source.updatedAt &&
            ` ${t("source.updated", { when: formatDateTime(product.source.updatedAt, format, { dateStyle: "medium" }) })}`}
        </p>
        <p>
          {t("source.irregular")} <OutLink href={IRREGULAR}>{t("source.irregularLink")}</OutLink>
        </p>
      </footer>
    </article>
  );
}
