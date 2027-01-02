import { affiliateAgreementPolicy } from "./affiliate-agreement";
import type { PolicyLocale, PolicySection } from "./policy-types";

// Preserve V1 wording for already accepted agreements. V2 replaces only the affected clauses.
const clauses: Record<PolicyLocale, Record<number, PolicySection>> = {
  en: {
    0: {
      heading: "Status · pending legal review",
      content:
        "Version 2026-11-02. This agreement applies to new referral sharing orders. Earlier purchases keep their original terms. Payouts remain disabled until legal and finance reviews are complete.",
    },
    2: {
      heading: "2. Who can join",
      content:
        "You must be able to enter a binding agreement, have a verified NLB account in good standing and have made a paid purchase that has not been fully refunded, or receive an invitation from NLB. Only one affiliate account is allowed per person.",
    },
    3: {
      heading: "3. Links and level",
      content:
        "Share your personal link or create campaign links with valid NLB destinations. Your automatic level depends on eligible sales after discounts and refunds, converted to USD once the 30-day hold and reviews end. A new level changes future quotes only. A late refund may trigger review. Personal or campaign terms can change your rate.",
    },
    4: {
      heading: "4. Eligible purchases",
      content:
        "All eligible products, including courses and membership plans, can qualify. A repeat purchase with a valid referral counts. Automatic renewals, upgrades, tax, shipping and self-referrals are excluded. The signed-in buyer must pay successfully. Each order credits one affiliate. The latest valid click within 24 hours applies unless a qualifying campaign overrides it. Some promotions cannot be combined.",
    },
    5: {
      heading: "5. Commission sharing",
      content:
        "After compatible promotions, we deduct the base discount, normally 20%. Your rate applies to the remainder before tax. Share 0–100% of this commission pool as an extra discount and keep the rest. Each link inherits the account setting unless you choose a different share. We round down each calculation to the smallest currency unit. Giving the whole pool to a buyer still counts toward your sales.",
    },
    6: {
      heading: "6. Refunds and review",
      content:
        "Commission stays pending for 30 days after successful payment and until outstanding checks end. Refunds and chargebacks reverse commission proportionally, up to the original amount. We pause affected pending payouts for review. We recover already paid amounts from future earnings.",
    },
    7: {
      heading: "7. Payout requests",
      content:
        "You may request all or part of your available balance from US$50. Payment requires approval and confirmation. PayPal normally carries a 20% NLB service fee. Vietnamese bank transfers require local residency, identity verification and approved withholding rules. Review applicable fees, tax and net proceeds before confirming. You are responsible for accurate payout details and any applicable tax obligations.",
    },
    9: {
      heading: "9. Privacy and notices",
      content:
        "We record referral activity, order attribution and payment history to run this program. We respect GPC and Do Not Track for passive tracking. Buyer identity stays private. We encrypt payout details and restrict access. Identity documents stay with the verification provider. Service emails may inform you of a level change, commission approval, payout details change or withdrawal status.",
    },
  },
  vi: {
    0: {
      heading: "Đang chờ rà soát pháp lý",
      content:
        "Phiên bản 2026-11-02 áp dụng cho đơn hàng mới trong chương trình chia sẻ hoa hồng. Đơn cũ giữ nguyên điều khoản đã chốt. Việc chi trả chỉ bắt đầu sau khi hoàn tất rà soát pháp lý và tài chính.",
    },
    2: {
      heading: "2. Điều kiện tham gia",
      content:
        "Bạn phải đủ năng lực giao kết thỏa thuận, có tài khoản NLB đã xác minh và không bị đình chỉ. Bạn cần có đơn đã thanh toán chưa hoàn toàn bộ hoặc được NLB mời. Mỗi người chỉ được có một tài khoản giới thiệu.",
    },
    3: {
      heading: "3. Liên kết và hạng",
      content:
        "Chia sẻ liên kết cá nhân hoặc tạo liên kết chiến dịch đến các trang NLB hợp lệ. Hạng tự động dựa trên doanh thu đủ điều kiện sau giảm giá và hoàn tiền, quy đổi sang USD khi hết 30 ngày giữ và hoàn tất kiểm tra. Hạng mới chỉ áp dụng cho báo giá mới. Hoàn muộn có thể dẫn tới rà soát. Điều khoản cá nhân hoặc chiến dịch có thể thay đổi tỷ lệ của bạn.",
    },
    4: {
      heading: "4. Giao dịch hợp lệ",
      content:
        "Áp dụng cho mọi sản phẩm đủ điều kiện, kể cả khóa học, gói thành viên và đơn mua lại có nguồn giới thiệu hợp lệ. Loại trừ gia hạn tự động, nâng cấp, thuế, phí giao hàng và tự giới thiệu. Người mua phải đăng nhập và thanh toán thành công. Mỗi đơn chỉ ghi nhận một người giới thiệu. Lượt nhấp hợp lệ gần nhất trong 24 giờ được ghi nhận trừ khi có chiến dịch ưu tiên. Một số ưu đãi không thể kết hợp.",
    },
    5: {
      heading: "5. Chia sẻ hoa hồng",
      content:
        "Sau các ưu đãi tương thích, chúng tôi trừ giảm giá cơ bản, thường là 20%. Tỷ lệ hoa hồng áp dụng cho phần còn lại trước thuế. Bạn có thể nhường từ 0 đến 100% quỹ hoa hồng cho người mua dưới dạng giảm thêm và giữ phần còn lại. Liên kết dùng mức của tài khoản trừ khi bạn đặt riêng. Mỗi bước tính làm tròn xuống đơn vị tiền nhỏ nhất. Đơn nhường hết vẫn được tính vào doanh thu.",
    },
    6: {
      heading: "6. Hoàn tiền và kiểm tra",
      content:
        "Hoa hồng ở trạng thái chờ trong 30 ngày sau khi thanh toán thành công và cho tới khi hoàn tất kiểm tra. Hoàn tiền và bồi hoàn làm giảm hoa hồng theo tỷ lệ, tối đa bằng số ban đầu. Yêu cầu rút liên quan sẽ tạm dừng để kiểm tra. Khoản đã chi được cấn trừ từ thu nhập sau này.",
    },
    7: {
      heading: "7. Yêu cầu rút tiền",
      content:
        "Bạn có thể yêu cầu rút một phần hoặc toàn bộ số dư khả dụng, tối thiểu 50 USD. Khoản chi cần được duyệt và xác nhận. Phí dịch vụ NLB qua PayPal thường là 20%. Chuyển khoản ngân hàng Việt Nam yêu cầu cư trú tại Việt Nam, xác minh danh tính và quy tắc khấu trừ thuế đã duyệt. Hãy kiểm tra phí, thuế và số thực nhận trước khi xác nhận. Bạn chịu trách nhiệm về thông tin nhận tiền và nghĩa vụ thuế của mình.",
    },
    9: {
      heading: "9. Dữ liệu và thông báo",
      content:
        "Chúng tôi lưu hoạt động giới thiệu, nguồn đơn và lịch sử thanh toán để vận hành chương trình. Chúng tôi tôn trọng GPC và Do Not Track khi theo dõi thụ động. Danh tính người mua được giữ riêng tư. Thông tin nhận tiền được mã hóa và giới hạn quyền xem. Giấy tờ do nhà cung cấp xác minh xử lý. Bạn có thể nhận email khi lên hạng, được duyệt hoa hồng, thay đổi thông tin nhận tiền hoặc trạng thái rút tiền.",
    },
  },
};

export function sharingAgreement(locale: PolicyLocale) {
  const base = affiliateAgreementPolicy.content[locale];
  return {
    ...base,
    slug: "affiliate-agreement" as const,
    group: affiliateAgreementPolicy.group,
    lastUpdated: "2026-11-02",
    summary:
      locale === "vi"
        ? "Điều kiện giới thiệu sản phẩm và chia sẻ hoa hồng với người mua."
        : "Terms for referring NLB products and sharing commission with buyers.",
    sections: base.sections.map((section, i) => clauses[locale][i] ?? section),
  };
}
