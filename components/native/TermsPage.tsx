import terms from "@/content/terms.json";
import LegalDoc from "./LegalDoc";

export default function TermsPage() {
  return <LegalDoc content={terms as never} />;
}
