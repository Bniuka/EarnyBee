import { redirect } from "next/navigation";

export default async function SignupRedirectPage({
  searchParams,
}: {
  searchParams: Promise<{ ref?: string | string[] }>;
}) {
  const params = await searchParams;
  const rawRef = Array.isArray(params.ref) ? params.ref[0] : params.ref;
  const cleanRef = rawRef?.trim();
  if (cleanRef) {
    redirect(`/auth?mode=signup&ref=${encodeURIComponent(cleanRef)}`);
  }
  redirect("/auth?mode=signup");
}
