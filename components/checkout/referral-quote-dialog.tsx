"use client";

import { createRoot } from "react-dom/client";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export type Quote = {
  id: string;
  currency: "usd" | "vnd";
  priceMinor: number;
  baseDiscount: number;
  shared: number;
  buyerPays: number;
  memberDiscount: boolean;
  memberPriceEstimate?: number | null;
};

type Choice = "regular" | "accept" | "cancel";
const copy = {
  en: {
    title: "Review your referral offer",
    unavailable: "Offer unavailable",
    fallback: "We could not verify your referral price. Close to retry, or continue without this offer.",
    first: "Applies to this purchase only. Tax is calculated at checkout.",
    bank: "Confirm the transfer amount before generating your VietQR code.",
    price: "Price",
    base: "Referral discount",
    extra: "Extra savings",
    total: "Total before tax",
    accept: "Use this offer",
    other: "Continue without referral",
    member: "Use my member discount instead",
    estimate: "Estimated member price before tax",
    close: "Cancel",
    conflict: "Choose one offer. Referral discounts cannot be combined with other discount codes.",
  },
  vi: {
    title: "Kiểm tra ưu đãi giới thiệu",
    unavailable: "Ưu đãi chưa khả dụng",
    fallback: "Chưa xác minh được mức giảm. Đóng để thử lại hoặc tiếp tục mà không dùng ưu đãi giới thiệu.",
    first: "Ưu đãi chỉ áp dụng cho lần mua này. Thuế được tính tại bước thanh toán.",
    bank: "Xác nhận số tiền chuyển khoản trước khi tạo mã VietQR.",
    price: "Giá gốc",
    base: "Giảm giá giới thiệu",
    extra: "Giảm thêm",
    total: "Tổng trước thuế",
    accept: "Áp dụng ưu đãi",
    other: "Tiếp tục không dùng giới thiệu",
    member: "Dùng ưu đãi thành viên",
    estimate: "Giá thành viên dự kiến trước thuế",
    close: "Hủy",
    conflict: "Chọn một ưu đãi. Mức giảm giới thiệu không cộng dồn với mã giảm giá khác.",
  },
};

/** Mount only while confirming. The quote is never persisted in browser storage or sent to another origin. */
export function confirmReferral(quote: Quote | null): Promise<Choice> {
  const vi = document.documentElement.lang.startsWith("vi") || /^\/vi(\/|$)/.test(location.pathname);
  const t = copy[vi ? "vi" : "en"];
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const bank = quote?.currency === "vnd";
  const formatter = new Intl.NumberFormat(vi ? "vi-VN" : "en-US", { style: "currency", currency: bank ? "VND" : "USD" });
  const money = (n: number) => formatter.format(n / (bank ? 1 : 100));
  const previous = document.activeElement;
  return new Promise((resolve) => {
    function finish(choice: Choice) {
      root.unmount();
      host.remove();
      if (previous instanceof HTMLElement) previous.focus();
      resolve(choice);
    }
    root.render(
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) finish("cancel");
        }}
      >
        <DialogContent closeLabel={t.close} className="max-h-[90svh] w-[calc(100%-2rem)] overflow-auto p-5 sm:p-7">
          <DialogHeader className="pr-9">
            <DialogTitle>{quote ? t.title : t.unavailable}</DialogTitle>
            <DialogDescription>{quote ? (bank ? t.bank : t.first) : t.fallback}</DialogDescription>
          </DialogHeader>
          {quote && (
            <>
              <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 border-y border-line py-4 text-step-sm tabular-nums">
                <dt>{t.price}</dt>
                <dd className="text-right">{money(quote.priceMinor)}</dd>
                <dt>{t.base}</dt>
                <dd className="text-right">{money(-quote.baseDiscount)}</dd>
                <dt>{t.extra}</dt>
                <dd className="text-right">{money(-quote.shared)}</dd>
                <dt className="font-semibold">{bank ? "VietQR" : t.total}</dt>
                <dd className="text-right font-semibold">{money(quote.buyerPays)}</dd>
              </dl>
              {!bank && <p className="text-step-xs text-ink-2">{t.conflict}</p>}
              <button type="button" className="btn btn-primary w-full" onClick={() => finish("accept")}>
                {t.accept}
              </button>
            </>
          )}
          <button type="button" className="min-h-11 text-step-sm underline" onClick={() => finish("regular")}>
            {quote?.memberDiscount ? t.member : t.other}
            {quote?.memberPriceEstimate != null && <span className="block text-step-xs text-ink-2">{t.estimate} · {money(quote.memberPriceEstimate)}</span>}
          </button>
        </DialogContent>
      </Dialog>,
    );
  });
}
