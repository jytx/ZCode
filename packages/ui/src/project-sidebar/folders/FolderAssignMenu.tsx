import { Check, Folder as FolderIcon, FolderPlus, Inbox } from "lucide-react";
import {
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@/components/ui/context-menu.js";
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { VirtualProject } from "@/project-sidebar/contract.js";
import { projectKey } from "@/project-sidebar/projectKey.js";
import { useOptionalFolderContext } from "@/project-sidebar/folders/FolderProvider.js";

/** 目录项缩进像素；与目录树的缩进步长保持一致。 */
const INDENT_STEP = 16;

/**
 * 项目菜单里的「移动到目录」子菜单。
 *
 * 目录来自控制端目录上下文；宿主没有目录能力或当前不提供目录（手机远控）时
 * 整块不渲染，菜单保持原样。
 *
 * 「新建目录并移入」会让行内输入框出现，必须等菜单卸载以后再发生，否则关闭动画
 * 期间的焦点转移会把输入框夺走。宿主菜单用 useMenuClosedFolderDraft 提供 afterMenuClose，
 * 并把 handleMenuCloseAutoFocus 接到菜单内容上。
 */
export function FolderAssignMenu({
  project,
  afterMenuClose,
  context = false,
}: {
  project: VirtualProject;
  /** 把动作推迟到菜单卸载之后执行，见 useMenuClosedFolderDraft。 */
  afterMenuClose(action: () => void): void;
  context?: boolean;
}) {
  const { intl } = useZCodeIntl();
  const msg = (id: string) => intl.formatMessage({ id: `project.${id}` });
  const folderContext = useOptionalFolderContext();
  if (!folderContext || folderContext.hidden) return null;
  const { targets, currentFolderId, assign, requestDraftForProject } = folderContext;
  const key = projectKey(project);
  const current = currentFolderId(key);
  const Sub = context ? ContextMenuSub : DropdownMenuSub;
  const SubTrigger = context ? ContextMenuSubTrigger : DropdownMenuSubTrigger;
  const SubContent = context ? ContextMenuSubContent : DropdownMenuSubContent;
  const Item = context ? ContextMenuItem : DropdownMenuItem;
  const ungroupedLabel = msg("folder.ungrouped");
  return (
    <Sub>
      <SubTrigger data-testid="project-folder-assign-trigger">
        <FolderIcon className="size-4 shrink-0" aria-hidden="true" />
        {msg("folder.moveTo")}
      </SubTrigger>
      <SubContent className="max-w-(--radix-context-menu-content-available-width) min-w-40">
        <Item
          data-testid="project-folder-assign-ungrouped"
          title={ungroupedLabel}
          onSelect={() => assign(key, null)}
        >
          <Inbox className="size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">{ungroupedLabel}</span>
          {current === null ? <Check className="size-4 shrink-0" aria-hidden="true" /> : null}
        </Item>
        {targets.map((target) => (
          <Item
            key={target.folderId}
            data-testid={`project-folder-assign-${target.folderId}`}
            // 同名目录靠路径消歧：悬停显示从顶层到自身的完整路径。
            title={target.path}
            onSelect={() => assign(key, target.folderId)}
          >
            <FolderIcon className="size-4 shrink-0" aria-hidden="true" />
            <span
              className="min-w-0 flex-1 truncate"
              style={{ paddingLeft: target.depth * INDENT_STEP }}
            >
              {target.name}
            </span>
            {current === target.folderId ? (
              <Check className="size-4 shrink-0" aria-hidden="true" />
            ) : null}
          </Item>
        ))}
        <Item
          data-testid="project-folder-assign-create"
          onSelect={() => afterMenuClose(() => requestDraftForProject(key))}
        >
          <FolderPlus className="size-4 shrink-0" aria-hidden="true" />
          {msg("folder.newAndMove")}
        </Item>
      </SubContent>
    </Sub>
  );
}
