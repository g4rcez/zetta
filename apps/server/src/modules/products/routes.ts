import { Elysia } from "elysia";
import { parseGtin } from "@zetta/core/gtin";

import { accessFail, createGuardedRoute, fail } from "../http-response";
import { AccessError, type createIdentityAccess } from "../identity/access";
import { lookUpProduct, ProductError } from "./open-food-facts";

export type ProductServices = {
  access: Pick<ReturnType<typeof createIdentityAccess>, "requireActive">;
  /** Replaced in tests. */
  lookUp?: typeof lookUpProduct;
};

/** A supermarket product by its barcode, with what ANVISA's front-label rule says about it. */
export function createProductRoutes(
  { access, lookUp = lookUpProduct }: ProductServices,
  trustedOrigins: readonly string[],
) {
  function mapError(e: unknown) {
    if (e instanceof AccessError) return accessFail(e);
    if (e instanceof ProductError)
      return e.code === "NOT_FOUND"
        ? fail(404, "NOT_FOUND", "Nobody has added this product yet.")
        : e.code === "BUSY"
          ? fail(429, "BUSY", "The product database is busy. Try again in a minute.")
          : fail(502, "UNREACHABLE", "The product database did not answer. Try again in a moment.");
    return fail(500, "UNAVAILABLE", "Something went wrong. Please retry.");
  }
  const g = createGuardedRoute({ access, trustedOrigins, mapError });
  return new Elysia({ prefix: "/api/products", normalize: false }).get(
    "/:gtin",
    g(async ({ params }) => {
      const gtin = parseGtin(params.gtin ?? "");
      if (!gtin) throw new ProductError("NOT_FOUND");
      return { product: await lookUp(gtin) };
    }),
  );
}
