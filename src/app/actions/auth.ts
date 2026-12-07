"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth/better-auth";
import { setUserPassword } from "@/lib/auth/admin";
import { getSessionUser } from "@/lib/auth/session";

export async function signOut() {
  await auth.api.signOut({ headers: await headers() }).catch(() => {});
  redirect("/login");
}

export async function signInAsDemo(): Promise<{ ok: boolean }> {
  // Intentional public read-only demo credentials — not a secret.
  // The demo account is RLS-enforced read-only; "Ver demo" exposes these
  // to every visitor anyway. Hardcoding avoids stale env-var failures.
  const email = "demo.mangui@gmail.com";
  const password = "demo123";

  try {
    // nextCookies() sets the session cookie on this server action's response.
    await auth.api.signInEmail({ body: { email, password }, headers: await headers() });
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

/** Sets a new password for the signed-in user (settings → security). */
export async function updatePassword(password: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const user = await getSessionUser();
  if (!user) return { ok: false, error: "No autenticado." };
  if (user.isDemo) return { ok: false, error: "No disponible en el modo demo." };
  if (password.length < 6 || password.length > 128) {
    return { ok: false, error: "La contraseña debe tener entre 6 y 128 caracteres." };
  }
  await setUserPassword(user.id, password);
  return { ok: true };
}
