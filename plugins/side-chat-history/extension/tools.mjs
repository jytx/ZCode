// 辅助对话历史扩展的视图工具实现（打开原生辅助对话、刷新与请求授权）。

/**
 * 宿主抛出的扩展错误形状：带 code 与 message。
 * @typedef {{ code?: unknown, message?: unknown }} HostErrorLike
 */

/**
 * 从未知异常中提取扩展标准错误码。
 * @param {unknown} error
 * @returns {string}
 */
export function readErrorCode(error) {
  if (error && typeof error === "object") {
    const { code } = /** @type {HostErrorLike} */ (error);
    if (typeof code === "string" && code) return code;
  }
  return "internal";
}

/**
 * 从未知异常中提取可读错误说明。
 * @param {unknown} error
 * @returns {string}
 */
export function readErrorMessage(error) {
  if (error instanceof Error && error.message) return error.message;
  if (error && typeof error === "object") {
    const { message } = /** @type {HostErrorLike} */ (error);
    if (typeof message === "string" && message) return message;
  }
  return String(error);
}

/**
 * 校验非空字符串入参。
 * @param {unknown} raw
 * @returns {string | null}
 */
function readNonEmptyString(raw) {
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
}

/**
 * 构造视图暴露给沙箱页面的 MCP 工具集合。
 * @param {{
 *   ctx: {
 *     workbench: {
 *       visibleSessions(): Promise<Array<{ sessionId: string, isDraft: boolean, focused: boolean }>>,
 *       openSelectionSideChat(input: { parentSessionId: string, childSessionId: string }): Promise<void>,
 *     },
 *     sessions: {
 *       openSession(input: { sessionId: string }): Promise<{ status: string, reason?: string }>,
 *     },
 *     grants: {
 *       request(): Promise<{ granted: string[] }>,
 *     },
 *   },
 *   reload(options: { includeEmpty?: boolean }): Promise<void>,
 * }} deps
 */
export function createSideChatTools(deps) {
  const { ctx, reload } = deps;

  return {
    refresh: {
      description: "重新从本地会话库读取辅助对话历史列表",
      inputSchema: {
        type: "object",
        properties: {
          includeEmpty: { type: "boolean" },
        },
      },
      /** @param {unknown} input */
      async run(input) {
        const record = input && typeof input === "object" ? input : {};
        const includeEmpty =
          typeof (/** @type {{ includeEmpty?: unknown }} */ (record).includeEmpty) === "boolean"
            ? /** @type {{ includeEmpty: boolean }} */ (record).includeEmpty
            : undefined;
        await reload(includeEmpty === undefined ? {} : { includeEmpty });
        return { ok: true };
      },
    },

    openSideChat: {
      description: "在右侧 Side Pane 以原生标签页重新打开指定的辅助对话",
      inputSchema: {
        type: "object",
        properties: {
          parentSessionId: { type: "string" },
          childSessionId: { type: "string" },
        },
        required: ["parentSessionId", "childSessionId"],
      },
      /** @param {unknown} input */
      async run(input) {
        const record = input && typeof input === "object" ? input : {};
        const parentSessionId = readNonEmptyString(
          /** @type {{ parentSessionId?: unknown }} */ (record).parentSessionId,
        );
        const childSessionId = readNonEmptyString(
          /** @type {{ childSessionId?: unknown }} */ (record).childSessionId,
        );
        if (!parentSessionId || !childSessionId) {
          return {
            ok: false,
            stage: "validate",
            code: "invalid-input",
            message: "parentSessionId and childSessionId are required",
          };
        }

        // 若目标辅助对话归属其他主会话，先切主窗口到其父会话，再在右侧弹出对应原生辅助对话 tab。
        let focusedSessionId = null;
        try {
          const visible = await ctx.workbench.visibleSessions();
          const focused = visible.find((session) => session.focused && !session.isDraft);
          focusedSessionId = focused ? focused.sessionId : null;
        } catch {
          focusedSessionId = null;
        }

        if (focusedSessionId !== parentSessionId) {
          try {
            const opened = await ctx.sessions.openSession({ sessionId: parentSessionId });
            if (opened.status !== "opened") {
              return {
                ok: false,
                stage: "parent",
                code: "unavailable",
                message: opened.reason ?? opened.status,
              };
            }
          } catch (error) {
            return {
              ok: false,
              stage: "parent",
              code: readErrorCode(error),
              message: readErrorMessage(error),
            };
          }
        }

        try {
          await ctx.workbench.openSelectionSideChat({ parentSessionId, childSessionId });
          return { ok: true };
        } catch (error) {
          return {
            ok: false,
            stage: "sideChat",
            code: readErrorCode(error),
            message: readErrorMessage(error),
          };
        }
      },
    },

    requestGrant: {
      description: "请求用户授予本插件所需的会话访问权限",
      inputSchema: {
        type: "object",
        properties: {},
      },
      async run() {
        try {
          const result = await ctx.grants.request();
          await reload({});
          return { ok: true, granted: result.granted };
        } catch (error) {
          return {
            ok: false,
            code: readErrorCode(error),
            message: readErrorMessage(error),
          };
        }
      },
    },
  };
}
