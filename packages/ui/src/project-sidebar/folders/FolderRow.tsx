import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";
import type { useSortable } from "@dnd-kit/sortable";
import { ChevronRight, Folder } from "lucide-react";
import type { VirtualProject } from "@/project-sidebar/contract.js";
import { Input } from "@/components/ui/input.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { cn } from "@/components/lib/utils.js";

/** 每层缩进像素，与任务分组内容的缩进一致。 */
const INDENT_STEP = 16;
/** 视觉缩进上限：更深层级不再继续右移，避免窄侧栏被挤没。 */
const MAX_INDENT_DEPTH = 3;
/**
 * 行首留白：让顶层目录的折叠箭头与项目行的图标落在同一列。
 * 项目行的图标在 8px 行外边距 + 1px 按钮边框 + 10px 按钮内边距处，实测为 19px；
 * 这里的箭头是 8 + 11 - 4（负外边距）+ 4（居中），同样是 19px。
 */
const ROW_PADDING_LEFT = 11;
/** 折叠箭头的中心：行外边距 8px 加行首留白。层级参考线画在这条正下方。 */
export const FOLDER_ARROW_CENTER = 8 + ROW_PADDING_LEFT;
/** 目录树里拖动时原位置的透明度：跟随指针的是浮层，原元素只作占位。 */
export const DRAG_PLACEHOLDER_OPACITY = 0.4;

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

type SortableHandle = ReturnType<typeof useSortable>;

/**
 * 在目录树里渲染一个项目行。
 *
 * folderScope 是它所在容器的标识（目录 id 或「未归类」）。项目行的排序提示据此区分
 * 「同一目录内排序」与「从别的目录拖过来」，两者判断上沿、下沿的方式不同。
 */
export type RenderFolderProject = (project: VirtualProject, folderScope: string) => ReactNode;

/** 接到标题行上的拖拽手柄：排序钩子给出的无障碍属性与指针、键盘监听。 */
export interface FolderHeaderDrag {
  attributes: SortableHandle["attributes"];
  listeners: SortableHandle["listeners"];
}

/** 落点提示：排在目标的上沿或下沿，或者放进去。 */
export type FolderHeaderDrop = "before" | "after" | "into";

/**
 * 目录标题行的高度。
 *
 * 落点判定按标题行分段：目录的可排序节点是整棵子树，直接用它的矩形会把指针位置
 * 判到上半段去。子树 div 的顶边就是标题行的顶边（标题是它的第一个子元素，没有外边距），
 * 所以标题矩形 = 子树顶边 + 这个高度。
 */
export const FOLDER_HEADER_HEIGHT = 32;

/**
 * 分组标题行：折叠箭头、名称、计数。
 *
 * 目录与「未归类」分组共用。结构与分组标题一致：整行同时是折叠按钮、拖拽手柄和
 * 右键菜单触发器——点击整行折叠，按住拖动排序，右键打开菜单。
 * 目录行会被 ContextMenuTrigger 直接套用，其余属性必须落到 DOM 上，否则右键菜单不会触发。
 */
export function FolderHeader({
  level,
  collapsed,
  count,
  onToggle,
  testId,
  name,
  editing,
  drag,
  drop,
  dropId,
  headerRef,
  className,
  style,
  ...rest
}: {
  level: number;
  collapsed: boolean;
  /** 直接归属的项目数；子目录各有自己的计数。 */
  count: number;
  onToggle(): void;
  /** testid 前缀：行用 `${testId}-row`，箭头用 `${testId}-toggle`。 */
  testId: string;
  /** 名称；行内编辑时换成 editing。 */
  name: ReactNode;
  /** 行内编辑态：渲染输入框，此时这一行不再是可以折叠、可以拖动的按钮。 */
  editing?: ReactNode;
  /** 拖拽手柄；不提供时这一行不可拖动。 */
  drag?: FolderHeaderDrag | null;
  /** 落点提示；当前没有命中任何落点时为 null。 */
  drop: FolderHeaderDrop | null;
  /**
   * 这一行作为落点时的标识，与拖拽库的落点 id 一致。
   *
   * 落点判定要读拖动开始时这一行的位置：让位动画会让它实时移动，
   * 用移动后的位置和指针位置比较会判错段。
   */
  dropId?: string;
  /**
   * 标题行的 DOM 引用。
   *
   * 落点判定要用标题行自己的矩形：目录的可排序节点是整个子树，容器矩形比标题行高得多。
   * 这里显式传引用，不用 ref 转发——函数组件收不到 ref，传了也是空的；
   * 也因此不能把它混进 DOM 属性的透传里，否则会覆盖掉落点用的引用。
   */
  headerRef?: Ref<HTMLDivElement>;
} & Omit<ComponentProps<"div">, "ref">) {
  const { intl } = useZCodeIntl();
  const line = drop === "before" || drop === "after" ? drop : null;
  const toggleOnKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    // 空格在有拖拽手柄时留给键盘排序拾起，折叠只用回车。
    if (event.key !== "Enter" && !(event.key === " " && !drag)) return;
    event.preventDefault();
    onToggle();
  };
  return (
    <div
      {...rest}
      ref={headerRef}
      {...(drag?.attributes ?? {})}
      {...(drag?.listeners ?? {})}
      // 拖拽激活时 dnd-kit 会标 aria-disabled：那只表示「此刻不能再拖」，不代表这一行不能折叠，
      // 也不能让行内的改名输入框继承禁用语义。
      aria-disabled={undefined}
      role={editing ? undefined : "button"}
      tabIndex={editing ? undefined : 0}
      aria-label={intl.formatMessage({
        id: collapsed ? "project.folder.expand" : "project.folder.collapse",
      })}
      aria-expanded={!collapsed}
      data-testid={`${testId}-row`}
      data-folder-drop-id={dropId}
      data-drop-position={line ?? undefined}
      data-drop-into={drop === "into" ? "true" : undefined}
      className={cn(
        "relative mx-2 flex min-w-0 items-center gap-1 rounded-lg pr-1 hover:bg-surface-hover",
        drag && "touch-none",
        drop === "into" && "bg-accent",
        className,
      )}
      style={{
        ...style,
        height: FOLDER_HEADER_HEIGHT,
        paddingLeft: ROW_PADDING_LEFT + folderIndent(level),
      }}
      onClick={editing ? undefined : onToggle}
      onKeyDown={
        editing
          ? undefined
          : (event) => {
              drag?.listeners?.onKeyDown?.(event);
              toggleOnKeyDown(event);
            }
      }
    >
      {/* 负外边距抵消行首留白，箭头仍落在行首图标的列上。 */}
      <span
        aria-hidden="true"
        data-testid={`${testId}-toggle`}
        className="-ml-1 flex size-6 shrink-0 items-center justify-center rounded-md text-foreground-subtle"
      >
        <ChevronRight
          className={cn("size-4 transition-transform", !collapsed && "rotate-90")}
          aria-hidden="true"
        />
      </span>
      {editing ?? name}
      <span
        className="shrink-0 text-ui-sm text-foreground-subtlest"
        data-testid={`${testId}-count`}
      >
        {count}
      </span>
      {/* 落点提示沿用项目排序的蓝色插入线；不占布局，也不拦截指针。 */}
      {line ? (
        <span
          aria-hidden="true"
          data-testid={`${testId}-drop-line`}
          className={cn(
            "pointer-events-none absolute inset-x-0 z-20 h-0.5 bg-icon-blue",
            line === "before" ? "top-0 -translate-y-1/2" : "bottom-0 translate-y-1/2",
          )}
        >
          <span className="absolute -left-1 top-1/2 size-2 -translate-y-1/2 rounded-full border-2 border-icon-blue bg-sidebar" />
        </span>
      ) : null}
    </div>
  );
}
