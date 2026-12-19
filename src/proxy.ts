import { type NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/middleware";

// Next.js 16+: proxy replaces middleware
export async function proxy(request: NextRequest) {
  return await updateSession(request);
}

export const config = {
  matcher: [
    /*
     * Match all paths except:
     * - _next/static (static files)
     * - _next/image (image optimization)
     * - .well-known/* (OAuth metadata for the MCP connector) and api/mcp/*
     *   (the MCP endpoint and its consent page: bearer-token auth, never the
     *   browser session redirect to /login)
     * - Static public assets: images, icons, manifests, sw, fonts, etc.
     *   (anything with a file extension under the root or /icons/)
     */
    "/((?!_next/static|_next/image|\\.well-known|api/mcp|.*\\.(?:png|jpg|jpeg|gif|svg|ico|webp|avif|woff2?|ttf|otf|eot|json|xml|txt|js|css)).*)",
  ],
};
