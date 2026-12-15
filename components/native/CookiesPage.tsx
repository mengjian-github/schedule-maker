import cookies from "@/content/cookies.json";
import LegalDoc from "./LegalDoc";

export default function CookiesPage() {
  return <LegalDoc content={cookies as never} />;
}
