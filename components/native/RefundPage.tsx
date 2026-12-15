import refund from "@/content/refund.json";
import LegalDoc from "./LegalDoc";

export default function RefundPage() {
  return <LegalDoc content={refund as never} />;
}
