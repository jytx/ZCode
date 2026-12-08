import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@/styles.css";
import { useZCodeIntl, ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import {
  DelegatedSessionBubbleView,
  resolveDelegatedSessionDetail,
} from "@/project-sidebar/delegated-session/DelegatedSessionBubble.js";

// 浏览器验收夹具（会话工具设计 0.16）：子会话气泡的四种状态形态。
// 只渲染气泡的纯展示层——状态与预览是给定的，不订阅目录树、不发导航请求，所以这张图能独立
// 回答「图标即状态」这件事；文案与配色走生产侧同一份判定，真实链路由桌面 E2E 覆盖。
const params = new URLSearchParams(location.search);
const locale = params.get("locale") === "zh-CN" ? "zh-CN" : "en-US";
const theme = params.get("theme") === "light" ? "light" : "dark";
document.documentElement.className = `${theme} theme-zai-${theme}`;

type BubbleState = "running" | "permission" | "userInput" | "idle" | "failed" | "unresolved";

interface BubbleSample {
  id: string;
  state: BubbleState;
  title: string;
  /** 子会话最新回复的预览；运行中与已结束显示它，其余状态显示状态词。 */
  preview?: string;
  clickable: boolean;
}

const PREVIEW = "《海风急单》0.9.2 已启动，停在欢迎页。点击「开始营业」就能试玩。";
const samples: BubbleSample[] = [
  {
    id: "running",
    state: "running",
    title: "实现漂移冲刺",
    preview: PREVIEW,
    clickable: true,
  },
  {
    id: "permission",
    state: "permission",
    title: "实现漂移冲刺",
    preview: PREVIEW,
    clickable: true,
  },
  {
    id: "userInput",
    state: "userInput",
    title: "实现漂移冲刺",
    preview: PREVIEW,
    clickable: true,
  },
  {
    id: "idle",
    state: "idle",
    title: "实现漂移冲刺",
    preview: PREVIEW,
    clickable: true,
  },
  {
    id: "failed",
    state: "failed",
    title: "实现漂移冲刺",
    preview: PREVIEW,
    clickable: true,
  },
  {
    id: "unresolved",
    state: "unresolved",
    title: "实现漂移冲刺（目录树里已找不到）",
    clickable: false,
  },
];

function Sample({ sample }: { sample: BubbleSample }) {
  const { intl } = useZCodeIntl();
  const detail = resolveDelegatedSessionDetail(sample.state, sample.preview, intl);
  return (
    <section className="flex flex-col gap-2 p-4">
      <h2 className="text-ui-base font-medium text-foreground">{sample.id}</h2>
      <div className="max-w-xl">
        <DelegatedSessionBubbleView
          sessionId={`sess_${sample.id}`}
          title={sample.title}
          state={sample.state}
          {...(detail ? { detail } : {})}
          {...(sample.clickable ? { onOpen: () => undefined } : {})}
        />
      </div>
    </section>
  );
}

function Samples() {
  return (
    <main className="flex flex-col bg-background">
      {samples.map((sample) => (
        <Sample key={sample.id} sample={sample} />
      ))}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ZCodeIntlProvider initialLocale={locale}>
      <Samples />
    </ZCodeIntlProvider>
  </StrictMode>,
);
