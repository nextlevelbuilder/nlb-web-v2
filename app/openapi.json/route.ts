import { fullOpenApiSpec } from "@/lib/full-openapi";

export const dynamic = "force-static";

export function GET() {
  return Response.json(fullOpenApiSpec, {
    headers: { "Cache-Control": "public, max-age=300", "Access-Control-Allow-Origin": "*" },
  });
}
