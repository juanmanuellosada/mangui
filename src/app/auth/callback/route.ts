import { NextResponse, type NextRequest } from "next/server";

/**
 * Legacy Supabase callback. Google sign-in, email confirmation and password
 * reset now land on Better Auth (/api/auth/*); this only forwards links that
 * still point here (old emails) to where they were going.
 */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const rawNext = searchParams.get("next") ?? "/inicio";

  // Only a plain app path: "/\\evil.com" or "/%09/evil.com" would otherwise
  // resolve to another host.
  const next = /^\/[A-Za-z0-9_\-/]*$/.test(rawNext) && !rawNext.startsWith("//") ? rawNext : "/inicio";
  const base = process.env.BETTER_AUTH_URL ?? request.nextUrl.origin;

  if (searchParams.get("error")) {
    return NextResponse.redirect(new URL("/login?error=oauth", base));
  }
  return NextResponse.redirect(new URL(next, base));
}
