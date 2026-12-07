import { NextResponse, type NextRequest } from "next/server";

/**
 * Legacy Supabase callback. Google sign-in, email confirmation and password
 * reset now land on Better Auth (/api/auth/*); this only forwards links that
 * still point here (old emails) to where they were going.
 */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const rawNext = searchParams.get("next") ?? "/inicio";

  // Sanitize `next` — must be a relative path, not a protocol-relative or absolute URL.
  const next =
    rawNext.startsWith("/") && !rawNext.startsWith("//") ? rawNext : "/inicio";

  if (searchParams.get("error")) {
    return NextResponse.redirect(new URL("/login?error=oauth", request.url));
  }
  return NextResponse.redirect(new URL(next, request.url));
}
