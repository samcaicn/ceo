import type { BootstrapPayload, Capability, Organization, Wallet } from "@/types";

/**
 * Public read-only material for guests. The real payload comes from the ceoSaas cloud
 * (`GET /api/mobile/bootstrap`); this fixture keeps the hall browsable before a token
 * exists and while the endpoint is being wired. Nothing here promises an effect the cloud
 * does not have: every field maps to §3.2 of the design document.
 */
const capabilities: Capability[] = [
  {
    id: "marketing",
    name: "营销能力",
    category: "增长",
    description: "选题 → 提纲 → 初稿 → 校验 → 发布 → 复盘",
    mediaJson: {
      highlights: ["热点选题库", "多平台改写", "发布排期", "效果复盘"],
      boundary: "投放预算须走审批",
      demoScript: {
        question: "帮我把下周的开业活动做成一条推广文案",
        answer:
          "已按「开业 + 到店优惠」生成一版文案，并排好首发的两个平台版本。含活动时间、地址与预约方式，未添加任何未确认的折扣承诺。",
        resultCard: {
          title: "✓ 已生成：开业活动文案 v1",
          detail: "含 2 个平台版本与发布检查清单",
        },
      },
    },
  },
  {
    id: "service",
    name: "客服能力",
    category: "服务",
    description: "7×24 接待 → 答疑 → 工单 → 回访",
    mediaJson: {
      highlights: ["常见问题秒回", "复杂问题转人工", "会话记录归档"],
      boundary: "退款与赔付须人工确认",
      demoScript: {
        question: "有客户问发票怎么开，帮我回一下",
        answer:
          "已生成回复：说明开票入口、所需信息与到账时间，并附内部开票流程链接。涉及税率的部分按知识库口径回答，未作额外承诺。",
        resultCard: {
          title: "✓ 已生成：发票咨询回复 v1",
          detail: "可直接发送，含知识库引用",
        },
      },
    },
  },
  {
    id: "planning",
    name: "策划能力",
    category: "增长",
    description: "活动背景 → 方案 → 预算 → 排期 → 物料清单",
    mediaJson: {
      highlights: ["一页纸方案", "预算与排期", "物料清单"],
      boundary: "预算审批按组织流程执行",
      demoScript: {
        question: "周年庆想做一场线下活动，先给我一版方案",
        answer:
          "已产出方案草案：主题、流程、预算区间与两周排期。预算按往期规模估算，需负责人确认后才可对外使用。",
        resultCard: {
          title: "✓ 已生成：周年庆活动方案 v1",
          detail: "含预算与排期",
        },
      },
    },
  },
  {
    id: "monitor",
    name: "监测能力",
    category: "风控",
    description: "关键词布防 → 异常提醒 → 日报 → 处置建议",
    mediaJson: {
      highlights: ["品牌词监测", "异常实时提醒", "每日简报"],
      boundary: "仅监测公开渠道信息",
    },
  },
  {
    id: "search",
    name: "搜索能力",
    category: "效率",
    description: "一句话 → 多源检索 → 汇总 → 带出处回答",
    mediaJson: {
      highlights: ["多源汇总", "原文出处", "可追问"],
    },
  },
  {
    id: "takeout",
    name: "外卖能力",
    category: "经营",
    description: "菜单诊断 → 活动配置建议 → 评价回复 → 经营周报",
    mediaJson: {
      highlights: ["评分诊断", "活动建议", "评价回复草稿"],
      boundary: "上下架与改价须在商家后台操作",
    },
  },
  {
    id: "flight",
    name: "机票能力",
    category: "差旅",
    description: "航线比价 → 时刻推荐 → 差旅政策校验",
    mediaJson: {
      highlights: ["政策自动校验", "改签提醒"],
      boundary: "出票与支付须走企业差旅流程",
    },
  },
  {
    id: "shortvideo",
    name: "短视频能力",
    category: "增长",
    description: "脚本 → 分镜 → 口播文案 → 发布文案",
    mediaJson: {
      highlights: ["分镜脚本", "口播稿", "话题标签"],
    },
  },
];

const organizations: Organization[] = [];

// Offline fallback: no organization and a zeroed quota wallet. The real numbers come from the
// cloud (`GET /api/mobile/bootstrap`); nothing here is presented as the user's balance.
const wallet: Wallet = { remaining_msgs: 0, limit_msgs: 0, used_msgs: 0 };

export function mockBootstrap(): BootstrapPayload {
  return {
    organizations,
    currentOrgId: "",
    // Deep copy so enabling a capability in the demo never mutates the fixture.
    capabilities: capabilities.map((item) => ({ ...item })),
    wallet,
  };
}

export function mockCatalogOnly(): Capability[] {
  return capabilities.map((item) => ({ ...item }));
}
