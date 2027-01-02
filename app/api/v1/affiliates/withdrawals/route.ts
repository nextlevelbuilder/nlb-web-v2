import { memberWithdrawal } from "@/lib/referrals/http/withdrawal-http";

export function GET(request: Request) {
  return memberWithdrawal(request, "list");
}

export function POST(request: Request) {
  return memberWithdrawal(request, "create");
}
