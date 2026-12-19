import type { Metadata } from "next";
import { LoginForm } from "@/components/auth/login-form";

export const metadata: Metadata = {
  title: "Iniciar sesión",
};

interface Props {
  searchParams: Promise<{ error?: string; redirectTo?: string }>;
}

export default async function LoginPage({ searchParams }: Props) {
  const { error, redirectTo } = await searchParams;
  return <LoginForm oauthError={error === "oauth"} redirectTo={redirectTo} />;
}
