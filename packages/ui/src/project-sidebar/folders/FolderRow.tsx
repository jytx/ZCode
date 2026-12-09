import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { ChevronRight, Folder } from "lucide-react";
import { Input } from "@/components/ui/input.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { cn } from "@/components/lib/utils.js";

/** 每层缩进像素，与任务分组内容的缩进一致。 */
const INDENT_STEP = 16;
/** 视觉缩进上限：更深层级不再继续右移，避免窄侧栏被挤没。 */
const MAX_INDENT_DEPTH = 3;
/** 行首留白：让顶层目录的折叠箭头与项目行的图标落在同一列。 */
const ROW_PADDING_LEFT = 10;

/**
 * 第 level 层的缩进像素。
 *
 * 每一行按自己的绝对层级缩进，嵌套的内容区不叠加外边距，层级封顶才真正生效。
 */
export function folderIndent(level: number): number {
  return Math.min(level, MAX_INDENT_DEPTH) * INDENT_STEP;
}

/** 目录名称行内输入：回车确认、Esc 取消、失焦按确认处理。 */
export function FolderNameInput({
  initialValue,
  placeholder,
  onConfirm,
  onCancel,
}: {
  initialValue: string;
  placeholder: string;
  onConfirm(name: string): void;
  onCancel(): void;
}) {
  const [value, setValue] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement>(null);
  // 回车后输入框卸载会再触发一次失焦；确认后置位，避免重复提交。
  const committed = useRef(false);
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);
  const finish = (name: string) => {
    if (committed.current) return;
    committed.current = true;
    onConfirm(name);
  };
  return (
    <Input
      ref={inputRef}
      value={value}
      placeholder={placeholder}
      aria-label={placeholder}
      data-testid="project-folder-name-input"
      className="h-7 min-w-0 flex-1 text-ui-base"
      onChange={(event) => setValue(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          finish(value);
        } else if (event.key === "Escape") {
          event.preventDefault();
          committed.current = true;
          onCancel();
        }
      }}
      onBlur={() => finish(value)}
    />
  );
}

/** 新建目录的行内输入行：文件夹图标占位，表示这一行即将成为目录。 */
export function NewFolderRow({
  level,
  placeholder,
  onConfirm,
  onCancel,
}: {
  /** 新目录将处的层级。 */
  level: number;
  placeholder: string;
  onConfirm(name: string): void;
  onCancel(): void;
}) {
  return (
    <div
      className="mx-2 flex h-8 items-center gap-1"
      style={{ paddingLeft: ROW_PADDING_LEFT + folderIndent(level) }}
    >
      <Folder className="size-4 shrink-0 text-foreground-subtlest" aria-hidden="true" />
      <FolderNameInput
        initialValue=""
        placeholder={placeholder}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    </div>
  );
}

/**
 * 分组标题行：折叠箭头、名称、计数。
 *
 * 目录与「未归类」分组共用；名称位置由调用方给出，重命名时可以换成行内输入。
 * 目录行会被 ContextMenuTrigger 直接套用，其余属性必须落到 DOM 上，否则右键菜单不会触发。
 */
export function FolderHeader({
  level,
  collapsed,
  count,
  onToggle,
  testId,
  className,
  style,
  children,
  ...rest
}: {
  level: number;
  collapsed: boolean;
  /** 直接归属的项目数；子目录各有自己的计数。 */
  count: number;
  onToggle(): void;
  /** testid 前缀：行用 `${testId}-row`，箭头用 `${testId}-toggle`。 */
  testId: string;
  children: ReactNode;
} & ComponentProps<"div">) {
  const { intl } = useZCodeIntl();
  return (
    <div
      {...rest}
      className={cn(
        "mx-2 flex h-8 min-w-0 items-center gap-1 rounded-lg pr-1 hover:bg-surface-hover",
        className,
      )}
      style={{ ...style, paddingLeft: ROW_PADDING_LEFT + folderIndent(level) }}
      data-testid={`${testId}-row`}
    >
      {/* 原生按钮而不是 ghost Button：后者带 aria-expanded 时会常驻高亮底色，那是给打开中的菜单触发器用的。
          负外边距抵消行首留白，箭头仍落在行首图标的列上，同时保留更大的点击区域。 */}
      <button
        type="button"
        aria-label={intl.formatMessage({
          id: collapsed ? "project.folder.expand" : "project.folder.collapse",
        })}
        aria-expanded={!collapsed}
        data-testid={`${testId}-toggle`}
        onClick={onToggle}
        className="-ml-1 flex size-6 shrink-0 items-center justify-center rounded-md text-foreground-subtle outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/30"
      >
        <ChevronRight
          className={cn("size-4 transition-transform", !collapsed && "rotate-90")}
          aria-hidden="true"
        />
      </button>
      {children}
      <span
        className="shrink-0 text-ui-sm text-foreground-subtlest"
        data-testid={`${testId}-count`}
      >
        {count}
      </span>
    </div>
  );
}
