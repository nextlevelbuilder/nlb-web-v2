import { memberWithdrawal } from "@/lib/referrals/http/withdrawal-http";

export function POST(request: Request) {
  return memberWithdrawal(request, "preview");
}
