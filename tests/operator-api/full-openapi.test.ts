import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { expect, it } from "vitest";
import { GET } from "@/app/openapi.json/route";

it("includes every API route and HTTP method, including site handlers and feature-gated paths", async () => {
  const response = GET();
  expect(response.headers.get("access-control-allow-origin")).toBe("*");
  const spec = await response.json();
  const normalize = (path: string) => path.replace(/\{[^}]+\}/g, "{}");
  const paths = new Map(Object.entries(spec.paths).map(([key, value]) => [normalize(key), value]));
  const root = join(process.cwd(), "app", "api");
  for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith("route.ts")) continue;
    const path = "/api/" + file.split(sep).slice(0, -1).join("/").replace(/\[[^\]]+\]/g, "{}");
    const source = readFileSync(join(root, file), "utf8");
    const methods = [...source.matchAll(/(?:export (?:async function |function |const )|\bas )(GET|POST|PUT|DELETE|PATCH|OPTIONS|HEAD)\b/g)];
    expect(methods.length, path).toBeGreaterThan(0);
    for (const [, method] of methods) expect(paths.get(path), path).toHaveProperty(method.toLowerCase());
  }
  for (const [, name] of JSON.stringify(spec).matchAll(/"#\/components\/schemas\/([^"]+)"/g)) {
    expect(spec.components.schemas, name).toHaveProperty(name);
  }
});
