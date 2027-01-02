import { isReferralV2Enabled, optedOutOfTracking } from './lib/referrals/referral-env';
import createMiddleware from 'next-intl/middleware';
import { NextRequest, NextResponse } from 'next/server';
import { routing } from './i18n/routing';
import { discoveryLinkHeader } from './lib/discovery/discovery-link-header';

/**
 * EN is served at `/` and VI at `/vi` (see i18n/routing.ts). Locale detection uses the
 * NEXT_LOCALE cookie first, then Accept-Language, for unprefixed paths.
 */
const intlMiddleware = createMiddleware(routing);

export default function middleware(request: NextRequest) {
  // Markdown twins: `/any/path.md` is rendered by the markdown API route.
  if (request.nextUrl.pathname.endsWith('.md')) {
    const destination = request.nextUrl.clone();
    destination.pathname = '/api/markdown';
    destination.search = '';
    destination.searchParams.set('path', request.nextUrl.pathname);
    destination.searchParams.set('query', request.nextUrl.search);
    return NextResponse.rewrite(destination);
  }
  // Generated social cards: Next emits them with the internal locale prefix (/en/.../opengraph-image).
  // Serve those as-is instead of letting next-intl redirect /en/* to the unprefixed URL, and map an
  // unprefixed card URL onto the default locale, without cookie or Accept-Language detection.
  if (/\/opengraph-image(?:-[\w-]+)?$/.test(request.nextUrl.pathname)) {
    if (/^\/(?:en|vi)\//.test(request.nextUrl.pathname)) return NextResponse.next();
    const destination = request.nextUrl.clone();
    destination.pathname = `/${routing.defaultLocale}${request.nextUrl.pathname}`;
    return NextResponse.rewrite(destination);
  }
  // Route direct partner links through the same consent-aware handler as /r/<code>.
  // The destination is cleaned before redirecting so a reload cannot refresh attribution.
  const code = request.nextUrl.searchParams.get('ref')?.toLowerCase();
  if (request.method === 'GET' && !request.nextUrl.searchParams.has('ref_manual') && code && /^[a-z0-9-]{4,32}$/.test(code) &&
      !request.headers.has('next-router-prefetch') && request.headers.get('purpose') !== 'prefetch' &&
      !optedOutOfTracking(request) && isReferralV2Enabled()) {
    const clean = request.nextUrl.clone();
    clean.searchParams.delete('ref');
    const redirect = request.nextUrl.clone();
    redirect.pathname = '/r/' + code;
    redirect.search = '';
    redirect.searchParams.set('next', clean.pathname + clean.search);
    const result = NextResponse.redirect(redirect, 307);
    result.headers.set('Cache-Control', 'no-store');
    return result;
  }
  const response = intlMiddleware(request);
  // next-intl writes its own hreflang `Link` header, so discovery links are appended here rather than
  // configured in next.config headers (which the middleware header would replace).
  response.headers.append('Link', discoveryLinkHeader());
  return response;
}

export const config = {
  // Match all pathnames except for:
  // - api routes
  // - go redirects
  // - docs/* (root-level, non-localized redirects such as /docs/api -> /api-docs)
  // - llms.txt and sitemap.xml
  // - _next internals and static files
  matcher: ['/((?!api|go|r/|docs/|llms\\.txt|sitemap\\.xml|_next|.*\\..*).*)', '/:path*.md', '/.md'],
};
